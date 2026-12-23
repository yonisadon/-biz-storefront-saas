import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { env } from '../config';
import { pool, withTenant } from '../db';
import { HttpError } from '../errors';
import { LeadInput, LegalDoc } from '../schemas';
import { resolveContactOptions, resolveLeadRoute } from '../crmRouting';
import { fiveMinuteStartMinutes, validateAppointmentSelection } from '../appointmentRules';
import { PublicCatalogQuery } from '../catalogSchemas';
import { ils, isOpenNow, mediaUrl, toLocalPhone } from '../util';
import { ogKey as ogVariant } from '../storage'; // <-- 1. הוספת אימפורט זה
import { processGoogleCalendarJobs } from '../googleCalendarService';
import { hashPushCapability, isSupportedPushEndpoint, type BrowserPushSubscription } from '../pushCrypto';
import { dispatchPushEventAfterCommit, enqueuePushEvent, issuePushCapability, savePushSubscription } from '../pushService';
import { cancelCommunicationDispatchJobsBestEffort, dispatchCommunicationOutboxAfterCommit } from '../communicationQueue';
import { publicWaitlistRoutes } from './waitlist';
import { customerLeadSearchTokens, decryptCommunicationPii, decryptCustomerPii, encryptCustomerPii } from '../customerPiiCrypto';
import { createCustomerAppointmentAccessToken, hashCustomerAppointmentAccessToken } from '../customerAppointmentAccess';
import { buildAppointmentSms } from '../smsTemplates';
import { isCustomerReviewsEnabled } from '../customerReviews';
import { recordBusinessActivity } from '../businessActivity';
import { supersedePendingAppointmentCommunicationsBestEffort, writeAuthorizedCommunicationBestEffort } from '../communicationOutbox';
import { scheduleAppointmentReminder } from '../appointmentReminderScheduling';

type StorefrontLanguage = 'he' | 'en' | 'ru';
function storefrontLanguage(value: unknown): StorefrontLanguage {
  return value === 'en' || value === 'ru' ? value : 'he';
}
function defaultWhatsappIntro(language: StorefrontLanguage, serviceOnly = false): string {
  if (serviceOnly) {
    return language === 'he' ? 'שלום, אשמח לקבל פרטים נוספים לגבי השירות:'
      : language === 'ru' ? 'Здравствуйте, я хотел(а) бы получить дополнительную информацию об этой услуге:'
      : 'Hello, I would like more information about this service:';
  }
  return language === 'he' ? 'שלום, אשמח לקבל פרטים נוספים לגבי המוצרים או השירותים הבאים:'
    : language === 'ru' ? 'Здравствуйте, я хотел(а) бы получить дополнительную информацию о следующих товарах или услугах:'
    : 'Hello, I would like more information about the following products or services:';
}
function defaultQuoteLabel(language: StorefrontLanguage): string {
  return language === 'he' ? 'המחיר מול העסק' : language === 'ru' ? 'Цена по запросу' : 'Price on request';
}

const PUBLIC_CATALOG_PAGE_SIZE = 12;
async function loadPublicCatalog(db: pg.PoolClient, kind: 'product' | 'service' | null, limit: number | null, offset = 0, search = '') {
  const term = search.trim();
  const where = `WHERE p.is_active AND ($1::text IS NULL OR p.kind = $1) AND ($2::text = '' OR p.name ILIKE '%' || $2 || '%' OR COALESCE(p.description, '') ILIKE '%' || $2 || '%')`;
  const columns = `p.id, p.kind, p.name, p.description, p.details, p.price_agorot, p.appointment_duration_minutes, m.storage_key, m.width, m.height,
         COALESCE((
           SELECT json_agg(json_build_object('id', pi.id, 'storage_key', pm.storage_key, 'width', pm.width, 'height', pm.height, 'position', pi.position) ORDER BY pi.position)
             FROM product_images pi
             JOIN media_assets pm ON pm.tenant_id = pi.tenant_id AND pm.id = pi.asset_id
            WHERE pi.tenant_id = p.tenant_id AND pi.product_id = p.id
         ), '[]'::json) AS extra_images`;
  const select = limit === null
    ? `SELECT ${columns} FROM products p LEFT JOIN media_assets m ON m.tenant_id = p.tenant_id AND m.id = p.image_asset_id ${where} ORDER BY p.sort_order, p.created_at`
    : `SELECT ${columns}, count(*) OVER()::int AS total FROM products p LEFT JOIN media_assets m ON m.tenant_id = p.tenant_id AND m.id = p.image_asset_id ${where} ORDER BY p.sort_order, p.created_at LIMIT $3 OFFSET $4`;
  const result = await db.query(select, limit === null ? [kind, term] : [kind, term, limit, offset]);
  const items = result.rows.map((r) => ({
    id: r.id, kind: r.kind, name: r.name, description: r.description, details: r.details ?? [], price_agorot: r.price_agorot,
    appointment_duration_minutes: r.appointment_duration_minutes ?? 30,
    image: r.storage_key ? { url: mediaUrl(env.MEDIA_BASE_URL, r.storage_key), width: r.width, height: r.height } : null,
    additional_images: (r.extra_images ?? []).map((image: any) => ({ id: image.id, url: mediaUrl(env.MEDIA_BASE_URL, image.storage_key), width: image.width, height: image.height, position: image.position })),
  }));
  let total = limit === null ? items.length : (result.rows[0] ? Number(result.rows[0].total) : 0);
  if (limit !== null && items.length === 0 && offset > 0) {
    const count = await db.query(`SELECT count(*)::int AS total FROM products p ${where}`, [kind, term]);
    total = Number(count.rows[0].total);
  }
  return { items, total, limit, offset, has_more: limit !== null && offset + items.length < total };
}

async function loadBusiness(db: pg.PoolClient) {
  const { rows } = await db.query(
    `SELECT name, slug, phone, whatsapp_number, email, about_text, locale, timezone, config
       FROM businesses WHERE id = app.current_tenant_id()`,
  );
  if (!rows[0]) throw new HttpError(404, 'not_found');
  return rows[0];
}

async function buildPublicPayload(db: pg.PoolClient) {
  const biz = await loadBusiness(db);
  const cfg = biz.config ?? {};
  const flow = cfg.order_flow ?? {};
  const language = storefrontLanguage(cfg.storefront_language);
  // Missing flags preserve legacy behavior for existing businesses.
  const hours = cfg.opening_hours ?? {};

  const contactOptions = resolveContactOptions(cfg);
  const products = await loadPublicCatalog(db, 'product', PUBLIC_CATALOG_PAGE_SIZE);
  const services = await loadPublicCatalog(db, 'service', PUBLIC_CATALOG_PAGE_SIZE);

  const galleryRows = (await db.query(
    `SELECT pi.id, pi.position, pi.alt_text, pi.caption, m.storage_key, m.width, m.height
       FROM portfolio_images pi
       JOIN media_assets m ON m.tenant_id = pi.tenant_id AND m.id = pi.asset_id
      ORDER BY pi.position`,
  )).rows;
  const gallery = galleryRows.map((r) => ({
    id: r.id,
    url: mediaUrl(env.MEDIA_BASE_URL, r.storage_key),
    alt: r.alt_text, caption: r.caption, width: r.width, height: r.height,
  }));

  // Existing tenants remain storefront-safe until the separately approved tenant migration is applied.
  const reviewsTableAvailable = (await db.query(
    "SELECT to_regclass('public.customer_reviews') IS NOT NULL AS available",
  )).rows[0]?.available === true;
  // Existing businesses keep the current public behavior until they explicitly turn reviews off.
  const reviewsEnabled = reviewsTableAvailable && isCustomerReviewsEnabled(cfg);
  const reviewSummary = reviewsEnabled ? (await db.query(
    `SELECT count(*)::int AS count, COALESCE(round(avg(rating)::numeric, 1), 0) AS average_rating
       FROM customer_reviews WHERE is_hidden = false`,
  )).rows[0] : { count: 0, average_rating: 0 };
  const publicReviews = reviewsEnabled ? (await db.query(
    `SELECT id, rating, display_name, body, created_at
       FROM customer_reviews
      WHERE is_hidden = false
      ORDER BY created_at DESC, id DESC
      LIMIT 10`,
  )).rows : [];

  // Open Graph data (the frontend/SSR layer renders the <meta> tags from this)
  let ogKey: string | null = null;
  if (cfg.seo?.og_image_asset_id) {
    const r = await db.query('SELECT storage_key FROM media_assets WHERE id = $1', [cfg.seo.og_image_asset_id]);
    ogKey = r.rows[0]?.storage_key ?? null;
  }
  const selectedHeroId = cfg.branding?.hero_gallery_image_id;
  const selectedHero = selectedHeroId ? galleryRows.find((r) => r.id === selectedHeroId) : null;
  ogKey = selectedHero?.storage_key ?? ogKey ?? galleryRows[0]?.storage_key ?? null;

  const openNow = isOpenNow(hours, biz.timezone);
  return {
    business: {
      name: biz.name, slug: biz.slug, phone: biz.phone,
      whatsapp_number: biz.whatsapp_number, email: biz.email,
      locale: biz.locale, timezone: biz.timezone,
      storefront_language: language,
    },
    about: biz.about_text,                       // null => component hidden
    branding: cfg.branding ?? {},
    social_links: cfg.social_links ?? {},
    business_profile: cfg.business_profile ?? {},
    business_announcement: {
      enabled: cfg.business_announcement?.enabled === true,
      message: typeof cfg.business_announcement?.message === 'string' ? cfg.business_announcement.message : '',
    },
    contact_options: contactOptions,
    order_flow: {
      whatsapp_enabled: contactOptions.products.whatsapp_enabled || contactOptions.services.whatsapp_enabled,
      site_inquiry_enabled: contactOptions.products.crm_enabled,
      // The same seller-defined opening is used for general contact and order messages.
      whatsapp_intro: String(flow.whatsapp_intro ?? '').trim() || defaultWhatsappIntro(language),
    },
    opening_hours: {
      days: hours.days ?? null,
      open_now: openNow,
      show_out_of_hours_banner: false,
      banner_message: null,
    },
    catalog: { quote_label: cfg.catalog?.quote_label ?? defaultQuoteLabel(language), products, services },
    gallery,                                      // [] => component hidden
    reviews: {
      enabled: reviewsEnabled,
      count: Number(reviewSummary?.count ?? 0),
      average_rating: Number(reviewSummary?.average_rating ?? 0),
      items: publicReviews,
    },
    sections: { about: !!biz.about_text, gallery: gallery.length > 0 },
    og: {
      title: cfg.seo?.title ?? biz.name,
      description: cfg.seo?.description ?? (biz.about_text ? String(biz.about_text).slice(0, 160) : null),
      // <-- 2. עדכון השורה הזו להשתמש ב-ogVariant:
      image_url: ogKey ? mediaUrl(env.MEDIA_BASE_URL, ogVariant(ogKey)) : null,
    },
  };
}

export const publicRoutes = (resolver: preHandlerAsyncHookHandler): FastifyPluginAsync =>
  async (app) => {
    app.addHook('preHandler', resolver);
    await app.register(publicWaitlistRoutes);

    app.get('/push/config', async (req) => {
      const entitlement = await pool.query(
        "SELECT enabled FROM public.platform_channel_entitlements WHERE tenant_id = $1 AND channel = 'push'",
        [req.tenantId],
      );
      const settings = await withTenant(req.tenantId, async (db) => (await db.query(
        "SELECT customer_enabled FROM public.push_settings WHERE tenant_id = app.current_tenant_id()",
      )).rows[0]);
      const configured = Boolean(env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY &&
        env.WEB_PUSH_VAPID_SUBJECT && env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY && env.PUSH_CAPABILITY_HMAC_KEY);
      const enabled = entitlement.rows[0]?.enabled === true && settings?.customer_enabled === true && configured;
      return { enabled, public_key: enabled ? env.WEB_PUSH_VAPID_PUBLIC_KEY : null };
    });

    app.post('/push/subscriptions/customer/status', async (req) => {
      const input = z.object({
        endpoint: z.string().url().max(2048),
        language: z.enum(['he', 'en', 'ru']).default('he'),
      }).strict().parse(req.body);
      if (!isSupportedPushEndpoint(input.endpoint)) throw new HttpError(400, 'invalid_push_subscription');
      return withTenant(req.tenantId, async (db) => {
        const result = await db.query(
          "SELECT s.id FROM public.push_subscriptions s " +
          "JOIN public.push_device_consents c ON c.tenant_id = s.tenant_id AND c.subscription_id = s.id " +
          "WHERE s.tenant_id = app.current_tenant_id() AND s.audience = 'customer' " +
          "AND s.endpoint_hash = $1 AND s.disabled_at IS NULL AND c.revoked_at IS NULL",
          [hashPushCapability(input.endpoint)],
        );
        const subscriptionId = result.rows[0]?.id as string | undefined;
        if (subscriptionId) {
          await db.query(
            "UPDATE public.push_subscription_targets SET language = $1 " +
            "WHERE tenant_id = app.current_tenant_id() AND subscription_id = $2 AND revoked_at IS NULL",
            [input.language, subscriptionId],
          );
        }
        return { active: Boolean(subscriptionId) };
      });
    });

    app.post('/push/consent', async (req) => {
      const input = z.object({
        token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
        language: z.enum(['he', 'en', 'ru']).default('he'),
        explicit_consent: z.boolean().default(false),
        subscription: z.object({
          endpoint: z.string().url().max(2048),
          keys: z.object({ p256dh: z.string().min(80).max(120), auth: z.string().min(20).max(40) }).strict(),
        }).strict(),
      }).strict().parse(req.body);
      if (!isSupportedPushEndpoint(input.subscription.endpoint)) throw new HttpError(400, 'invalid_push_subscription');
      const entitlement = await pool.query(
        "SELECT enabled FROM public.platform_channel_entitlements WHERE tenant_id = $1 AND channel = 'push'",
        [req.tenantId],
      );
      if (entitlement.rows[0]?.enabled !== true) throw new HttpError(403, 'push_not_available');
      if (!env.WEB_PUSH_VAPID_PUBLIC_KEY || !env.WEB_PUSH_VAPID_PRIVATE_KEY ||
          !env.WEB_PUSH_VAPID_SUBJECT || !env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY || !env.PUSH_CAPABILITY_HMAC_KEY) {
        throw new HttpError(503, 'push_not_configured');
      }

      const consentResult = await withTenant(req.tenantId, async (db) => {
        const customerSettings = (await db.query(
          "SELECT customer_enabled FROM public.push_settings WHERE tenant_id = app.current_tenant_id()",
        )).rows[0];
        if (customerSettings?.customer_enabled !== true) throw new HttpError(403, 'customer_push_disabled');
        const capability = (await db.query(
          "SELECT id, target_type, target_id, linked_at, subscription_id FROM public.push_target_link_capabilities " +
          "WHERE tenant_id = app.current_tenant_id() AND token_hash = $1 AND expires_at > now() AND revoked_at IS NULL FOR UPDATE",
          [hashPushCapability(input.token)],
        )).rows[0];
        if (!capability) throw new HttpError(404, 'push_consent_expired');

        const subscriptionId = await savePushSubscription(
          db, req.tenantId, 'customer', input.subscription as BrowserPushSubscription, input.language,
        );
        const deviceConsent = (await db.query(
          "SELECT id, revoked_at FROM public.push_device_consents " +
          "WHERE tenant_id = app.current_tenant_id() AND subscription_id = $1 FOR UPDATE",
          [subscriptionId],
        )).rows[0];
        const hasActiveConsent = Boolean(deviceConsent && !deviceConsent.revoked_at);
        if (!hasActiveConsent && !input.explicit_consent) {
          throw new HttpError(403, 'push_device_consent_required');
        }
        if (deviceConsent) {
          if (deviceConsent.revoked_at && input.explicit_consent) {
            await db.query(
              "UPDATE public.push_device_consents SET consented_at = now(), revoked_at = NULL, updated_at = now() WHERE id = $1",
              [deviceConsent.id],
            );
          }
        } else {
          await db.query(
            "INSERT INTO public.push_device_consents (tenant_id, subscription_id, purpose) " +
            "VALUES (app.current_tenant_id(), $1, 'operational')",
            [subscriptionId],
          );
        }

        if (capability.linked_at && capability.subscription_id !== subscriptionId) {
          throw new HttpError(409, 'push_target_already_linked');
        }
        await db.query(
          "INSERT INTO public.push_subscription_targets (tenant_id, target_type, target_id, subscription_id, language, revoked_at) " +
          "VALUES (app.current_tenant_id(), $1, $2, $3, $4, NULL) " +
          "ON CONFLICT (tenant_id, target_type, target_id, subscription_id) " +
          "DO UPDATE SET language = EXCLUDED.language, revoked_at = NULL, consented_at = now()",
          [capability.target_type, capability.target_id, subscriptionId, input.language],
        );
        await db.query(
          "UPDATE public.push_target_link_capabilities SET linked_at = COALESCE(linked_at, now()), subscription_id = $1 WHERE id = $2",
          [subscriptionId, capability.id],
        );
        return {
          target_type: capability.target_type as 'appointment' | 'waitlist',
          target_id: capability.target_id as string,
          already_enabled: hasActiveConsent,
        };
      });

      if (consentResult.target_type === 'appointment') {
        const pendingEvents = await withTenant(req.tenantId, async (db) => (await db.query(
          "SELECT id FROM public.push_outbox WHERE tenant_id = app.current_tenant_id() " +
          "AND audience = 'customer' AND event_type = 'customer.waitlist_scheduled' " +
          "AND target_type = 'appointment' AND target_id = $1 AND status = 'pending' ORDER BY created_at",
          [consentResult.target_id],
        )).rows.map((row) => row.id as string));
        for (const eventId of pendingEvents) {
          await dispatchPushEventAfterCommit(req.tenantId, eventId, req.log);
        }
      }
      return { ok: true, already_enabled: consentResult.already_enabled };
    });

    app.delete('/push/subscriptions/customer', async (req) => {
      const input = z.object({ endpoint: z.string().url().max(2048) }).strict().parse(req.body);
      if (!isSupportedPushEndpoint(input.endpoint)) throw new HttpError(400, 'invalid_push_subscription');
      return withTenant(req.tenantId, async (db) => {
        const subscription = (await db.query(
          "SELECT id FROM public.push_subscriptions WHERE tenant_id = app.current_tenant_id() " +
          "AND audience = 'customer' AND endpoint_hash = $1 FOR UPDATE",
          [hashPushCapability(input.endpoint)],
        )).rows[0];
        if (!subscription) return { ok: true };
        await db.query(
          "UPDATE public.push_subscriptions SET disabled_at = COALESCE(disabled_at, now()), updated_at = now() WHERE id = $1",
          [subscription.id],
        );
        await db.query(
          "UPDATE public.push_device_consents SET revoked_at = COALESCE(revoked_at, now()), updated_at = now() " +
          "WHERE tenant_id = app.current_tenant_id() AND subscription_id = $1",
          [subscription.id],
        );
        await db.query(
          "UPDATE public.push_subscription_targets SET revoked_at = COALESCE(revoked_at, now()) " +
          "WHERE tenant_id = app.current_tenant_id() AND subscription_id = $1 AND revoked_at IS NULL",
          [subscription.id],
        );
        return { ok: true };
      });
    });

    // Business config + first catalog page + gallery in one round trip.
    app.post('/reviews', {
      config: { rateLimit: { max: 3, timeWindow: '1 hour' } },
    }, async (req, reply) => {
      const input = z.object({
        rating: z.number().int().min(1).max(5),
        display_name: z.string().trim().max(80).optional().transform((value) => value || null),
        body: z.string().trim().max(500).optional().default(''),
      }).strict().parse(req.body);
      const review = await withTenant(req.tenantId, async (db) => {
        const business = await loadBusiness(db);
        if (!isCustomerReviewsEnabled(business.config)) throw new HttpError(403, 'reviews_disabled');
        const available = (await db.query("SELECT to_regclass('public.customer_reviews') IS NOT NULL AS available")).rows[0]?.available === true;
        if (!available) throw new HttpError(503, 'reviews_not_available');
        return (await db.query(
          `INSERT INTO customer_reviews (tenant_id, rating, display_name, body)
           VALUES (app.current_tenant_id(), $1, $2, $3)
           RETURNING id, rating, display_name, body, created_at`,
          [input.rating, input.display_name, input.body],
        )).rows[0];
      });
      return reply.code(201).send({ review });
    });

    app.post('/reviews/:id/report', {
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
    }, async (req, reply) => {
      const id = (req.params as { id: string }).id;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new HttpError(404, 'not_found');
      }
      const input = z.object({
        reason: z.enum(['spam', 'abuse', 'inappropriate', 'other']).default('inappropriate'),
        details: z.string().trim().max(300).optional(),
      }).strict().parse(req.body ?? {});
      await withTenant(req.tenantId, async (db) => {
        const business = await loadBusiness(db);
        if (business.config?.reviews?.enabled === false) throw new HttpError(403, 'reviews_disabled');
        const available = (await db.query("SELECT to_regclass('public.customer_review_reports') IS NOT NULL AS available")).rows[0]?.available === true;
        if (!available) throw new HttpError(503, 'reviews_not_available');
        const result = await db.query(
          `INSERT INTO customer_review_reports (tenant_id, review_id, reason, details)
           SELECT app.current_tenant_id(), id, $2, $3
             FROM customer_reviews
            WHERE id = $1 AND is_hidden = false`,
          [id, input.reason, input.details || null],
        );
        if (!result.rowCount) throw new HttpError(404, 'not_found');
      });
      return reply.code(201).send({ ok: true });
    });

    app.get('/', async (req) => withTenant(req.tenantId, buildPublicPayload));
    app.get('/catalog', async (req) => {
      const q = PublicCatalogQuery.parse(req.query);
      return withTenant(req.tenantId, async (db) => loadPublicCatalog(db, q.kind ?? null, q.limit, q.offset, q.search));
    });

    // Legal texts are fetched separately (can be large). null => use platform default.
    app.get('/legal/:doc', async (req) => {
      const doc = LegalDoc.parse((req.params as { doc: string }).doc);
      return withTenant(req.tenantId, async (db) => {
        const biz = await loadBusiness(db);
        return { doc, custom_text: biz.config?.legal?.[doc]?.custom_text ?? null };
      });
    });

    // Minimal month summary for the customer calendar. It returns dates only (never
    // appointment/customer data); exact times are still loaded by /availability.
    app.get('/availability/month', async (req) => {
      const query = z.object({
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        items: z.string().min(1).max(3000),
      }).parse(req.query);
      const selected = query.items.split(',').map((entry) => {
        const match = /^([0-9a-f-]{36}):(\d{1,4})$/i.exec(entry);
        if (!match) throw new HttpError(400, 'invalid_items');
        const quantity = Number(match[2]);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999) throw new HttpError(400, 'invalid_items');
        return { id: match[1], quantity };
      });
      if (!selected.length || selected.length > 50 || new Set(selected.map((item) => item.id)).size !== selected.length) {
        throw new HttpError(400, 'invalid_items');
      }

      return withTenant(req.tenantId, async (db) => {
        const biz = await loadBusiness(db);
        const ids = selected.map((item) => item.id);
        const rows = (await db.query(
          'SELECT id, kind, appointment_duration_minutes, appointment_buffer_minutes FROM products WHERE is_active AND id = ANY($1::uuid[])',
          [ids],
        )).rows;
        if (rows.length !== ids.length) throw new HttpError(400, 'unknown_product');
        if (rows.some((item) => item.kind !== 'service')) throw new HttpError(400, 'mixed_catalog_types');
        if (!resolveContactOptions(biz.config).services.calendar_enabled) throw new HttpError(403, 'calendar_booking_disabled');
        const qty = new Map(selected.map((item) => [item.id, item.quantity]));
        const duration = rows.reduce((sum, item) => sum + (item.appointment_duration_minutes ?? 30) * (qty.get(item.id) ?? 1), 0);
        const bufferMinutes = Math.max(0, ...rows.map((item) => Number(item.appointment_buffer_minutes) || 0));
        if (duration <= 0 || duration > 480) throw new HttpError(400, 'invalid_appointment_time');

        const days = biz.config?.opening_hours?.days;
        const [year, monthNumber] = query.month.split('-').map(Number);
        const monthStart = new Date(Date.UTC(year, monthNumber - 1, 1, 12));
        if (!Number.isFinite(monthStart.getTime()) || monthStart.toISOString().slice(0, 7) !== query.month) throw new HttpError(400, 'invalid_month');
        const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
        const candidates: { date: string; slot: string }[] = [];
        const toMinutes = (value: unknown) => {
          if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return Number.NaN;
          return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
        };
        for (let day = 1; day <= daysInMonth; day++) {
          const date = new Date(Date.UTC(year, monthNumber - 1, day, 12)).toISOString().slice(0, 10);
          const weekday = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${date}T12:00:00Z`).getUTCDay()];
          const ranges = days && typeof days === 'object' ? days[weekday] : undefined;
          if (!Array.isArray(ranges)) continue;
          for (const range of ranges) {
            if (!range || typeof range !== 'object') continue;
            const open = toMinutes((range as { open?: unknown }).open);
            const close = toMinutes((range as { close?: unknown }).close);
            if (!Number.isFinite(open) || !Number.isFinite(close)) continue;
            for (const minute of fiveMinuteStartMinutes(open, close, duration, bufferMinutes)) {
              const slot = `${date}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
              if (!validateAppointmentSelection({ needsAppointment: true, appointmentAt: slot, durationMinutes: duration, bufferMinutes, openingHoursDays: days, timezone: biz.timezone })) {
                candidates.push({ date, slot: slot.slice(11) });
              }
            }
          }
        }
        if (!candidates.length) return { month: query.month, available_dates: [] };
        const candidateSlots = candidates.map((item) => `${item.date}T${item.slot}`);
        const available = await db.query(
          `SELECT candidate.slot
             FROM unnest($1::text[]) AS candidate(slot)
            WHERE NOT EXISTS (
              SELECT 1 FROM appointments a
               WHERE a.status = 'reserved'
                 AND tstzrange(a.start_at, a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute'), '[)') &&
                     tstzrange((candidate.slot::timestamp AT TIME ZONE $2),
                       ((candidate.slot::timestamp AT TIME ZONE $2) + (($3::int + $4::int) * interval '1 minute')), '[)')
            ) AND NOT EXISTS (
              SELECT 1 FROM appointment_blocks b
               WHERE tstzrange(b.start_at, b.end_at, '[)') &&
                     tstzrange((candidate.slot::timestamp AT TIME ZONE $2),
                       ((candidate.slot::timestamp AT TIME ZONE $2) + (($3::int + $4::int) * interval '1 minute')), '[)')
            )`,
          [candidateSlots, biz.timezone, duration, bufferMinutes],
        );
        const availableDates = new Set<string>(available.rows.map((row: { slot: string }) => String(row.slot).slice(0, 10)));
        return { month: query.month, available_dates: [...availableDates] };
      });
    });

    // Return candidate times for the selected service cart, checking appointments and seller time blocks.
    app.get('/availability', async (req) => {
      const query = z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        items: z.string().min(1).max(3000),
      }).parse(req.query);
      const selected = query.items.split(',').map((entry) => {
        const match = /^([0-9a-f-]{36}):(\d{1,4})$/i.exec(entry);
        if (!match) throw new HttpError(400, 'invalid_items');
        const quantity = Number(match[2]);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999) throw new HttpError(400, 'invalid_items');
        return { id: match[1], quantity };
      });
      if (selected.length > 50 || new Set(selected.map((item) => item.id)).size !== selected.length) {
        throw new HttpError(400, 'invalid_items');
      }

      return withTenant(req.tenantId, async (db) => {
        const biz = await loadBusiness(db);
        const ids = selected.map((item) => item.id);
        const rows = ids.length ? (await db.query(
          'SELECT id, kind, name, appointment_duration_minutes, appointment_buffer_minutes FROM products WHERE is_active AND id = ANY($1::uuid[])',
          [ids],
        )).rows : [];
        if (rows.length !== ids.length) throw new HttpError(400, 'unknown_product');
        if (rows.some((item) => item.kind !== 'service')) throw new HttpError(400, 'mixed_catalog_types');
        if (!resolveContactOptions(biz.config).services.calendar_enabled) throw new HttpError(403, 'calendar_booking_disabled');
        const qty = new Map(selected.map((item) => [item.id, item.quantity]));
        const duration = rows.reduce((sum, item) => sum + (item.appointment_duration_minutes ?? 30) * (qty.get(item.id) ?? 1), 0);
        const bufferMinutes = Math.max(0, ...rows.map((item) => Number(item.appointment_buffer_minutes) || 0));
        if (duration <= 0 || duration > 480) throw new HttpError(400, 'invalid_appointment_time');

        const days = biz.config?.opening_hours?.days;
        const date = new Date(`${query.date}T12:00:00Z`);
        if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== query.date) {
          throw new HttpError(400, 'invalid_date');
        }
        const dayKey = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][date.getUTCDay()];
        const ranges = days && typeof days === 'object' ? days[dayKey] : undefined;
        if (!Array.isArray(ranges)) return { date: query.date, duration_minutes: duration, slots: [] };

        const toMinutes = (value: unknown) => {
          if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return Number.NaN;
          return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
        };
        const candidateSlots: string[] = [];
        for (const range of ranges) {
          if (!range || typeof range !== 'object') continue;
          const open = toMinutes((range as { open?: unknown }).open);
          const close = toMinutes((range as { close?: unknown }).close);
          if (!Number.isFinite(open) || !Number.isFinite(close)) continue;
          // Offer starts on a fixed five-minute wall-clock grid, independent of service duration.
          for (const minute of fiveMinuteStartMinutes(open, close, duration, bufferMinutes)) {
            const slot = `${query.date}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
            if (validateAppointmentSelection({
              needsAppointment: true, appointmentAt: slot, durationMinutes: duration, bufferMinutes,
              openingHoursDays: days, timezone: biz.timezone,
            })) continue;
            candidateSlots.push(slot);
          }
        }

        // Evaluate all candidate slots in one round trip instead of issuing one
        // overlap query per five-minute slot. The half-open ranges preserve the exact
        // boundary behavior used by booking and appointment-block validation.
        const uniqueCandidates = [...new Set(candidateSlots)];
        if (!uniqueCandidates.length) return { date: query.date, duration_minutes: duration, slots: [] };
        const available = await db.query(
          `WITH candidates AS (
             SELECT local_start,
                    local_start AT TIME ZONE $2 AS starts_at,
                    (local_start AT TIME ZONE $2) + (($3::int + $4::int) * interval '1 minute') AS ends_at
               FROM (SELECT unnest($1::text[])::timestamp AS local_start) input
           )
           SELECT to_char(c.local_start, 'HH24:MI') AS slot
             FROM candidates c
            WHERE NOT EXISTS (
              SELECT 1 FROM appointments a
               WHERE a.status = 'reserved'
                 AND tstzrange(a.start_at, a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute'), '[)') &&
                     tstzrange(c.starts_at, c.ends_at, '[)')
            )
              AND NOT EXISTS (
                SELECT 1 FROM appointment_blocks b
                 WHERE tstzrange(b.start_at, b.end_at, '[)') &&
                       tstzrange(c.starts_at, c.ends_at, '[)')
              )
            ORDER BY c.local_start`,
          [uniqueCandidates, biz.timezone, duration, bufferMinutes],
        );
        return { date: query.date, duration_minutes: duration, slots: available.rows.map((row: { slot: string }) => row.slot) };
      });
    });

    // Submit one product inquiry, service WhatsApp request, or service reservation.
    app.post(
      '/leads',
      { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
      async (req, reply) => {
        const body = LeadInput.parse(req.body);
        if (body.company_website) return reply.code(201).send({ ok: true });

        const result = await withTenant(req.tenantId, async (db) => {
          const biz = await loadBusiness(db);
          const flow = biz.config?.order_flow ?? {};
          const qty = new Map<string, number>();
          for (const item of body.items) {
            qty.set(item.product_id, Math.min(9999, (qty.get(item.product_id) ?? 0) + item.quantity));
          }
          const ids = [...qty.keys()];
          const found = ids.length ? (await db.query(
            'SELECT id, kind, name, price_agorot, appointment_duration_minutes, appointment_buffer_minutes ' +
            'FROM products WHERE is_active AND id = ANY($1::uuid[])',
            [ids],
          )).rows : [];
          if (found.length !== ids.length) throw new HttpError(400, 'unknown_product');
          const kinds = new Set(found.map((item) => item.kind));
          if (kinds.size > 1) throw new HttpError(400, 'mixed_catalog_types');

          const domain = found[0]?.kind === 'service' ? 'services' : 'products';
          if ((body.route === 'reserve' || (body.route === 'whatsapp' && domain === 'services')) && domain !== 'services') {
            throw new HttpError(400, 'invalid_contact_flow');
          }
          if (body.route === 'site' && domain !== 'products') throw new HttpError(400, 'invalid_contact_flow');
          if (body.route !== 'reserve' && body.appointment_at) throw new HttpError(400, 'invalid_contact_flow');

          const routeSettings = resolveLeadRoute(biz.config, body.route, domain);
          if ((body.route !== 'whatsapp' || routeSettings.options[domain].crm_enabled) && !body.customer_phone) {
            throw new HttpError(400, 'contact_required');
          }
          if (!routeSettings.routeEnabled) throw new HttpError(403, 'route_disabled');
          if (body.route === 'whatsapp' && !biz.whatsapp_number) throw new HttpError(409, 'whatsapp_not_configured');

          let total = 0, priced = 0, hasQuote = false;
          for (const item of found) {
            const quantity = qty.get(item.id)!;
            if (item.price_agorot === null) hasQuote = true;
            else { total += item.price_agorot * quantity; priced++; }
          }
          if (total > 2_000_000_000) throw new HttpError(400, 'total_too_large');
          const estimated = priced > 0 ? total : null;

          const serviceDurationMinutes = domain === 'services'
            ? found.reduce((sum, item) => sum + (item.appointment_duration_minutes ?? 30) * (qty.get(item.id) ?? 1), 0)
            : 0;
          const serviceBufferMinutes = domain === 'services'
            ? Math.max(0, ...found.map((item) => Number(item.appointment_buffer_minutes) || 0))
            : 0;
          if (body.route === 'reserve') {
            if (!body.appointment_at) throw new HttpError(400, 'appointment_required');
            if (serviceDurationMinutes <= 0 || serviceDurationMinutes > 480) throw new HttpError(400, 'invalid_appointment_time');

            // Match the lock used by POST /appointment-blocks. This closes the
            // race where a block is created after availability was checked but
            // before the customer reservation is inserted.
            await db.query(
              "SELECT pg_advisory_xact_lock(hashtextextended(app.current_tenant_id()::text, 724110))",
            );
            const blocked = await db.query(
              `SELECT EXISTS (
                 SELECT 1 FROM appointment_blocks b
                  WHERE tstzrange(b.start_at, b.end_at, '[)') &&
                        tstzrange(($1::timestamp AT TIME ZONE $2),
                          (($1::timestamp AT TIME ZONE $2) + (($3::int + $4::int) * interval '1 minute')), '[)')
               ) AS blocked`,
              [body.appointment_at, biz.timezone, serviceDurationMinutes, serviceBufferMinutes],
            );
            if (blocked.rows[0]?.blocked === true) {
              throw new HttpError(409, 'slot_blocked', 'המועד נחסם בינתיים. בחרו מועד אחר.');
            }
            const appointmentConflict = await db.query(
              `SELECT EXISTS (
                 SELECT 1 FROM appointments a
                  WHERE a.status = 'reserved'
                    AND tstzrange(a.start_at, a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute'), '[)') &&
                        tstzrange(($1::timestamp AT TIME ZONE $2),
                          (($1::timestamp AT TIME ZONE $2) + (($3::int + $4::int) * interval '1 minute')), '[)')
               ) AS conflicted`,
              [body.appointment_at, biz.timezone, serviceDurationMinutes, serviceBufferMinutes],
            );
            if (appointmentConflict.rows[0]?.conflicted === true) {
              throw new HttpError(409, 'slot_taken', 'המועד נתפס בינתיים. בחרו מועד אחר.');
            }

            const appointmentError = validateAppointmentSelection({
              needsAppointment: true,
              appointmentAt: body.appointment_at,
              durationMinutes: serviceDurationMinutes,
              bufferMinutes: serviceBufferMinutes,
              openingHoursDays: biz.config?.opening_hours?.days,
              timezone: biz.timezone,
            });
            if (appointmentError === 'appointment_required') throw new HttpError(400, 'appointment_required');
            if (appointmentError) throw new HttpError(400, 'invalid_appointment_time');
          }

          const shouldCreateLead = routeSettings.createLead;
          // WhatsApp without CRM opens the chat directly. With CRM, a callback
          // number is required even for clients bypassing the storefront form.
          if (body.route === 'whatsapp' && shouldCreateLead && !body.customer_phone) {
            throw new HttpError(400, 'contact_required');
          }
          const status = body.route === 'whatsapp' ? 'whatsapp_initiated' : 'pending_approval';
          let leadId: string | null = null;
          if (shouldCreateLead) {
            const lead = await db.query(
              `INSERT INTO leads (tenant_id, customer_name, customer_phone, customer_name_encrypted, customer_phone_encrypted, customer_email, message,
                                  submission_channel, status, estimated_total_agorot, metadata, idempotency_key)
               VALUES (app.current_tenant_id(), NULL, NULL, $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::uuid)
               ON CONFLICT DO NOTHING
               RETURNING id`,
              [encryptCustomerPii(req.tenantId, 'leads', 'customer_name', body.customer_name ?? null),
               encryptCustomerPii(req.tenantId, 'leads', 'customer_phone', body.customer_phone ?? null),
               body.customer_email ?? null,
               body.message ?? null, body.route === 'whatsapp' ? 'whatsapp' : 'site', status, estimated,
               JSON.stringify({
                 domain,
                 action: body.route,
                 has_quote_items: hasQuote,
                 ...(body.route === 'reserve' ? {
                   appointment_duration_minutes: serviceDurationMinutes,
                   appointment_at: body.appointment_at,
                 } : {}),
               }), body.idempotency_key ?? null],
            );
            if (!lead.rows[0]) {
              const existing = body.idempotency_key ? (await db.query(
                'SELECT id, status, estimated_total_agorot, metadata FROM leads WHERE idempotency_key = $1',
                [body.idempotency_key],
              )).rows[0] : null;
              if (!existing) throw new HttpError(409, 'duplicate_request');
              const duplicateAppointment = body.route === 'reserve' ? (await db.query(
                "SELECT id, status FROM appointments WHERE tenant_id = app.current_tenant_id() AND idempotency_key = $1",
                [body.idempotency_key],
              )).rows[0] : null;
              const duplicatePushToken = duplicateAppointment?.status === 'reserved'
                ? await issuePushCapability(db, req.tenantId, 'appointment', duplicateAppointment.id)
                : null;
              const duplicateSms = duplicateAppointment?.status === 'reserved'
                ? (await db.query(
                    "SELECT management_url FROM communication_outbox " +
                    "WHERE appointment_id = $1 AND event_type = 'appointment_confirmation' ORDER BY created_at DESC LIMIT 1",
                    [duplicateAppointment.id],
                  )).rows[0]
                : null;
              let duplicateManagementUrl: string | null = duplicateSms
                ? decryptCommunicationPii(req.tenantId, 'management_url', duplicateSms.management_url)
                : null;
              if (duplicateAppointment?.status === 'reserved' && !duplicateManagementUrl) {
                const access = createCustomerAppointmentAccessToken();
                duplicateManagementUrl = `${env.PUBLIC_BASE_URL?.replace(/\/+$/, '') ?? ''}/t/${biz.slug}/${access.token}`;
                await db.query(
                  `INSERT INTO customer_appointment_access
                     (tenant_id, appointment_id, token_hash, language, expires_at)
                   SELECT app.current_tenant_id(), $1, $2, $3, end_at + interval '90 days'
                     FROM appointments WHERE id = $1
                   ON CONFLICT (tenant_id, appointment_id) DO UPDATE
                     SET token_hash = EXCLUDED.token_hash, language = EXCLUDED.language,
                         expires_at = EXCLUDED.expires_at, revoked_at = NULL`,
                  [duplicateAppointment.id, access.tokenHash, body.language],
                );
              }
              return {
                lead_id: existing.id, route: body.route, status: existing.status,
                ...(duplicatePushToken ? { push_capability_token: duplicatePushToken } : {}),
                ...(duplicateManagementUrl ? { customer_management_url: duplicateManagementUrl } : {}),

                estimated_total_agorot: existing.estimated_total_agorot,
                has_quote_items: existing.metadata?.has_quote_items === true,
                duplicate: true,
                appointment_reserved: duplicateAppointment?.status === 'reserved',
                crm_record_created: true,
                success_message: body.route === 'reserve'
                  ? 'התור כבר נשמר ביומן. לשינוי או לביטול יש לפנות לעסק ישירות.'
                  : body.route === 'whatsapp'
                    ? 'הפנייה כבר תועדה. יש לשלוח את הודעת WhatsApp כדי להשלים את הפנייה.'
                    : 'הפנייה כבר נשמרה בהצלחה.',
              };
            }
            leadId = lead.rows[0].id as string;
            const leadTokens = customerLeadSearchTokens(req.tenantId, body.customer_name ?? null, body.customer_phone ?? null);
            if (leadTokens.length) {
              await db.query(
                'INSERT INTO lead_customer_search_grams (tenant_id, lead_id, token) SELECT app.current_tenant_id(), $1, token FROM unnest($2::text[]) AS token ON CONFLICT DO NOTHING',
                [leadId, leadTokens],
              );
            }
            if (found.length) {
              await db.query(
                `INSERT INTO lead_items (tenant_id, lead_id, product_id, item_name, unit_price_agorot, quantity)
                 SELECT app.current_tenant_id(), $1, x.pid, x.nm, x.pr, x.q
                   FROM unnest($2::uuid[], $3::text[], $4::int[], $5::int[]) AS x(pid, nm, pr, q)`,
                [leadId, found.map((item) => item.id), found.map((item) => item.name),
                 found.map((item) => item.price_agorot), found.map((item) => qty.get(item.id)!)],
              );
            }
          }

          let appointmentId: string | null = null;
          let appointmentCreated = false;
          let existingSmsManagementUrl: string | null = null;
          if (body.route === 'reserve') {
            try {
              const inserted = await db.query(
                `INSERT INTO appointments
                   (tenant_id, service_id, service_name, service_items_snapshot, customer_name, customer_name_encrypted, customer_phone, customer_phone_encrypted, customer_language, start_at, end_at, appointment_buffer_minutes_snapshot, source, status, idempotency_key)
                 VALUES
                   (app.current_tenant_id(), $1, $2, $3::jsonb, NULL, $4, NULL, $5, $6,
                    ($7::timestamp AT TIME ZONE $8),
                    (($7::timestamp AT TIME ZONE $8) + ($9::int * interval '1 minute')),
                    $10, 'website', 'reserved', $11::uuid)
                 ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
                 RETURNING id`,
                [found.length === 1 ? found[0].id : null,
                 found.map((item) => item.name).join(' + '), JSON.stringify(found.map((item) => ({ product_id: item.id, quantity: qty.get(item.id) ?? 1 }))),
                 encryptCustomerPii(req.tenantId, 'appointments', 'customer_name', body.customer_name ?? null),
                 encryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', body.customer_phone),
                 body.language, body.appointment_at, biz.timezone, serviceDurationMinutes, serviceBufferMinutes, body.idempotency_key],
              );
              if (inserted.rows[0]) {
                appointmentId = inserted.rows[0].id as string;
                appointmentCreated = true;
                await recordBusinessActivity(db, {
                  eventType: 'appointment_booked', actor: 'customer', origin: 'website',
                  timezone: biz.timezone, appointmentId,
                  serviceName: found.map((item) => item.name).join(' + '),
                  idempotencyKey: 'appointment:' + appointmentId + ':booked:website',
                });
              } else {
                const existingAppointment = (await db.query(
                  "SELECT id, status FROM appointments WHERE tenant_id = app.current_tenant_id() AND idempotency_key = $1",
                  [body.idempotency_key],
                )).rows[0];
                if (!existingAppointment || existingAppointment.status !== 'reserved') throw new HttpError(409, 'duplicate_request');
                appointmentId = existingAppointment.id as string;
                const savedSms = (await db.query(
                  "SELECT management_url FROM communication_outbox " +
                  "WHERE appointment_id = $1 AND event_type = 'appointment_confirmation' ORDER BY created_at DESC LIMIT 1",
                  [appointmentId],
                )).rows[0];
                if (savedSms) existingSmsManagementUrl = decryptCommunicationPii(req.tenantId, 'management_url', savedSms.management_url);
              }
            } catch (error) {
              if ((error as { code?: string }).code === '23P01' || (error as { code?: string }).code === '23505') {
                throw new HttpError(409, 'slot_taken', 'המועד נתפס בינתיים. בחרו מועד אחר.');
              }
              throw error;
            }
          }

          let pushCapabilityToken: string | null = null;
          let pushEventId: string | null = null;
          let customerManagementUrl: string | null = existingSmsManagementUrl;
          if (appointmentId) {
            pushCapabilityToken = await issuePushCapability(db, req.tenantId, 'appointment', appointmentId);
            if (appointmentCreated) {
              pushEventId = await enqueuePushEvent(db, req.tenantId, {
                audience: 'seller',
                eventType: 'seller.appointment_created',
                targetType: 'appointment',
                targetId: appointmentId,
                payload: { title: 'BTime', body: 'נקבע תור חדש', url: '/account' },
              });

              // The personal management link is part of the appointment, not the SMS channel.
              // Create it for every new customer booking, even when SMS is disabled or unavailable.
              const access = createCustomerAppointmentAccessToken();
              customerManagementUrl = `${env.PUBLIC_BASE_URL?.replace(/\/+$/, '') ?? ''}/t/${biz.slug}/${access.token}`;
              await db.query(
                `INSERT INTO customer_appointment_access
                   (tenant_id, appointment_id, token_hash, language, expires_at)
                 SELECT app.current_tenant_id(), $1, $2, $3, a.end_at + interval '90 days'
                   FROM appointments a WHERE a.id = $1
                 ON CONFLICT (tenant_id, appointment_id) DO UPDATE
                   SET token_hash = EXCLUDED.token_hash, language = EXCLUDED.language,
                       expires_at = EXCLUDED.expires_at, revoked_at = NULL`,
                [appointmentId, access.tokenHash, body.language],
              );
            }
            if (!customerManagementUrl) {
              // An idempotent retry after a booking with SMS disabled can still
              // receive a fresh personal link without creating any SMS record.
              const access = createCustomerAppointmentAccessToken();
              customerManagementUrl = `${env.PUBLIC_BASE_URL?.replace(/\/+$/, '') ?? ''}/t/${biz.slug}/${access.token}`;
              await db.query(
                `INSERT INTO customer_appointment_access
                   (tenant_id, appointment_id, token_hash, language, expires_at)
                 SELECT app.current_tenant_id(), $1, $2, $3, a.end_at + interval '90 days'
                   FROM appointments a WHERE a.id = $1
                 ON CONFLICT (tenant_id, appointment_id) DO UPDATE
                   SET token_hash = EXCLUDED.token_hash, language = EXCLUDED.language,
                       expires_at = EXCLUDED.expires_at, revoked_at = NULL`,
                [appointmentId, access.tokenHash, body.language],
              );
            }
            if (body.customer_phone) {
              const datePart = body.appointment_at!.slice(8, 10) + '/' + body.appointment_at!.slice(5, 7);
              const sms = buildAppointmentSms('appointment_confirmation', {
                language: body.language, businessName: biz.name, customerName: body.customer_name,
                serviceName: found.map((item) => { const quantity = qty.get(item.id) ?? 1; return quantity > 1 ? `${quantity} ${item.name}` : item.name; }).join(', '),
                localDate: datePart, localTime: body.appointment_at!.slice(11, 16),
                managementUrl: customerManagementUrl!,
              });
              await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
                channel: 'sms', appointmentId, eventType: 'appointment_confirmation',
                idempotencyKey: 'appointment:' + appointmentId + ':appointment_confirmation:created',
                language: body.language, recipientPhone: body.customer_phone,
                messageText: sms.text, managementUrl: customerManagementUrl, smsLength: sms.length,
              });
            }
            await scheduleAppointmentReminder(db, req.tenantId, appointmentId);
          }
          const out: Record<string, unknown> = {
            ...(pushCapabilityToken ? { push_capability_token: pushCapabilityToken } : {}),
            ...(customerManagementUrl ? { customer_management_url: customerManagementUrl } : {}),
            ...(pushEventId ? { push_event_id: pushEventId } : {}),
            ...(leadId ? { lead_id: leadId, status } : {}),
            route: body.route,
            ...(shouldCreateLead ? { estimated_total_agorot: estimated, has_quote_items: hasQuote } : {}),
            appointment_reserved: Boolean(appointmentId),
            crm_record_created: Boolean(leadId),
        
  };

          if (body.route === 'reserve') {
            out.success_message = 'התור נקבע ונשמר ביומן העסק בהצלחה.';
          } else if (body.route === 'site') {
            out.success_message = 'הפנייה נשלחה בהצלחה, נחזור אליך בהקדם.';
          } else {
            const language = storefrontLanguage(biz.config?.storefront_language);
            const quoteLabel = biz.config?.catalog?.quote_label ?? defaultQuoteLabel(language);
            const itemsText = found.map((item) => {
              const quantity = qty.get(item.id)!;
              const price = item.price_agorot === null ? quoteLabel : ils(item.price_agorot * quantity);
              const duration = item.kind === 'service' ? ` · משך השירות: ${(item.appointment_duration_minutes ?? 30) * quantity} דקות` : '';
              return `• ${item.name} × ${quantity}${duration} — ${price}`;
            }).join('\n');
            const totalText = estimated === null ? quoteLabel : hasQuote ? `${ils(estimated)} + ${quoteLabel}` : ils(estimated);
            const intro = String(flow.whatsapp_intro ?? '').trim() || defaultWhatsappIntro(language, domain === 'services');
            const messageLines = [intro, '', domain === 'services' ? 'שירותים שנבחרו:' : 'פריטים שנבחרו:', itemsText || '-'];
            if (body.customer_name) messageLines.push(`שם: ${body.customer_name}`);
            if (body.customer_phone) messageLines.push(`טלפון: ${toLocalPhone(body.customer_phone)}`);
            messageLines.push('', `סכום משוער: ${totalText}`);
            if (body.message) messageLines.push('', `הערה: ${body.message}`);
            out.whatsapp_url = `https://wa.me/${String(biz.whatsapp_number).replace(/\D/g, '').replace(/^0/, '')}?text=${encodeURIComponent(messageLines.join('\n'))}`;
            out.success_message = shouldCreateLead
              ? 'הפנייה תועדה במערכת. יש לשלוח את הודעת WhatsApp כדי להשלים את הפנייה.'
              : 'הודעת WhatsApp מוכנה. יש לשלוח אותה כדי לפנות לעסק.';
          }
          return out;
        });

        const response = result as Record<string, unknown>;
        if (response.appointment_reserved === true) {
          void processGoogleCalendarJobs(req.tenantId, 5).catch((error) =>
            req.log.warn({ err: error }, 'Google Calendar sync after public reservation failed'));
        }
        const pushEventId = typeof response.push_event_id === 'string' ? response.push_event_id : null;
        delete response.push_event_id;
        void dispatchCommunicationOutboxAfterCommit(req.tenantId);
        if (pushEventId) await dispatchPushEventAfterCommit(req.tenantId, pushEventId, req.log);
        return reply.code(201).send(response);
      },
    );
    // Customer appointment capability: read-only GET plus explicit POST actions.
    // The token is scoped to one appointment and never grants seller access.
    app.get('/customer-appointments/:token', async (req) => {
      const rawToken = String((req.params as { token?: string }).token ?? '');
      let tokenHash: string;
      try { tokenHash = hashCustomerAppointmentAccessToken(rawToken); }
      catch { throw new HttpError(404, 'appointment_link_unavailable'); }
      const appointment = await withTenant(req.tenantId, async (db) => (await db.query(
        `SELECT b.name AS business_name, b.slug AS business_slug,
                a.status, a.cancelled_by, a.source,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved' THEN b.timezone END AS timezone,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved' THEN c.language END AS language,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved' THEN (a.end_at <= now()) ELSE false END AS is_past,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved' THEN a.service_id END AS service_id,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved' THEN
                  COALESCE(
                    NULLIF(a.service_items_snapshot, '[]'::jsonb),
                    CASE WHEN a.service_id IS NOT NULL
                      THEN jsonb_build_array(jsonb_build_object('product_id', a.service_id, 'quantity', 1))
                      ELSE '[]'::jsonb END
                  ) ELSE NULL END AS service_items,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved' THEN a.service_name END AS service_name,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved'
                  THEN to_char(a.start_at AT TIME ZONE b.timezone, 'YYYY-MM-DD"T"HH24:MI') END AS start_at,
                CASE WHEN c.revoked_at IS NULL AND a.status = 'reserved'
                  THEN to_char(a.end_at AT TIME ZONE b.timezone, 'YYYY-MM-DD"T"HH24:MI') END AS end_at
           FROM customer_appointment_access c
           JOIN appointments a ON a.tenant_id = c.tenant_id AND a.id = c.appointment_id
           JOIN businesses b ON b.id = a.tenant_id
          WHERE c.tenant_id = app.current_tenant_id()
            AND c.token_hash = $1 AND c.expires_at > now()
            AND (c.revoked_at IS NULL OR a.status = 'cancelled')
            AND a.status IN ('reserved', 'cancelled')
          LIMIT 1`,
        [tokenHash],
      )).rows[0]);
      if (!appointment) throw new HttpError(404, 'appointment_link_unavailable');
      return appointment;
    });

    app.post('/customer-appointments/:token/cancel', async (req) => {
      const rawToken = String((req.params as { token?: string }).token ?? '');
      let tokenHash: string;
      try { tokenHash = hashCustomerAppointmentAccessToken(rawToken); }
      catch { throw new HttpError(404, 'appointment_link_unavailable'); }
      const result = await withTenant(req.tenantId, async (db) => {
        const current = (await db.query(
          `SELECT c.id AS access_id, a.id, a.status, a.end_at, a.source, a.service_name, b.timezone,
                  EXISTS (SELECT 1 FROM waitlist_entries w WHERE w.appointment_id = a.id) AS from_waitlist
             FROM customer_appointment_access c
             JOIN appointments a ON a.tenant_id = c.tenant_id AND a.id = c.appointment_id
             JOIN businesses b ON b.id = a.tenant_id
            WHERE c.tenant_id = app.current_tenant_id()
              AND c.token_hash = $1 AND c.revoked_at IS NULL AND c.expires_at > now()
            FOR UPDATE OF c, a`,
          [tokenHash],
        )).rows[0];
        if (!current || current.status !== 'reserved' || new Date(current.end_at).getTime() <= Date.now()) {
          throw new HttpError(404, 'appointment_link_unavailable');
        }
        const supersededCommunicationIds = await supersedePendingAppointmentCommunicationsBestEffort(db, current.id);
        await db.query(
          "UPDATE appointments SET status = 'cancelled', cancelled_by = 'customer', status_changed_at = now() WHERE id = $1",
          [current.id],
        );
        await recordBusinessActivity(db, {
          eventType: 'appointment_cancelled_by_customer', actor: 'customer',
          origin: current.source === 'website' ? 'website' : current.from_waitlist ? 'waitlist' : 'manual',
          timezone: current.timezone, appointmentId: current.id, serviceName: current.service_name,
          idempotencyKey: 'appointment:' + current.id + ':cancelled:customer:' + current.access_id,
        });
        const pushEventId = await enqueuePushEvent(db, req.tenantId, {
          audience: 'seller', eventType: 'seller.appointment_cancelled_by_customer',
          targetType: 'appointment', targetId: current.id,
          payload: { title: 'BTime', body: 'לקוח ביטל תור', url: '/account' },
        });
        // A customer cancelling their own appointment does not need a follow-up SMS.
        return { ok: true, superseded_communication_ids: supersededCommunicationIds, push_event_id: pushEventId };
      });
      void cancelCommunicationDispatchJobsBestEffort(req.tenantId, result.superseded_communication_ids);
      void processGoogleCalendarJobs(req.tenantId, 5).catch((error) => req.log.warn({ err: error }, 'Google Calendar sync after customer cancellation failed'));
      await dispatchPushEventAfterCommit(req.tenantId, result.push_event_id, req.log);
      return { ok: true };
    });

    app.post('/customer-appointments/:token/update', async (req) => {
      const rawToken = String((req.params as { token?: string }).token ?? '');
      let tokenHash: string;
      try { tokenHash = hashCustomerAppointmentAccessToken(rawToken); }
      catch { throw new HttpError(404, 'appointment_link_unavailable'); }
      const input = z.object({ start_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/) }).strict().parse(req.body);
      const result = await withTenant(req.tenantId, async (db) => {
        const current = (await db.query(
          `SELECT c.id AS access_id, c.language, a.id, a.service_id, a.service_items_snapshot, a.status, a.service_name,
                  a.customer_phone, a.customer_phone_encrypted, a.start_at, a.end_at, a.source,
                  to_char(a.start_at AT TIME ZONE b.timezone, 'YYYY-MM-DD\"T\"HH24:MI') AS start_at_local,
                  EXISTS (SELECT 1 FROM waitlist_entries w WHERE w.appointment_id = a.id) AS from_waitlist,
                  b.name AS business_name, b.timezone, b.config
             FROM customer_appointment_access c
             JOIN appointments a ON a.tenant_id = c.tenant_id AND a.id = c.appointment_id
             JOIN businesses b ON b.id = a.tenant_id
            WHERE c.tenant_id = app.current_tenant_id()
              AND c.token_hash = $1 AND c.revoked_at IS NULL AND c.expires_at > now()
            FOR UPDATE OF c, a`,
          [tokenHash],
        )).rows[0];
        if (!current || current.status !== 'reserved' || new Date(current.end_at).getTime() <= Date.now()) {
          throw new HttpError(404, 'appointment_link_unavailable');
        }
        const snapshotItems = Array.isArray(current.service_items_snapshot) ? current.service_items_snapshot : [];
        const serviceItems = snapshotItems.length
          ? snapshotItems
          : current.service_id ? [{ product_id: current.service_id, quantity: 1 }] : [];
        if (!serviceItems.length) throw new HttpError(409, 'appointment_reschedule_unavailable');
        const activeServices = await db.query(
          "SELECT id, kind FROM products WHERE is_active = true AND id = ANY($1::uuid[])",
          [serviceItems.map((item: { product_id: string }) => item.product_id)],
        );
        if (activeServices.rows.length !== serviceItems.length || activeServices.rows.some((item: { kind: string }) => item.kind !== 'service')) {
          throw new HttpError(409, 'appointment_service_unavailable');
        }
        if (!resolveContactOptions(current.config).services.calendar_enabled) {
          throw new HttpError(403, 'calendar_booking_disabled');
        }
        const duration = Math.round((new Date(current.end_at).getTime() - new Date(current.start_at).getTime()) / 60_000);
        const selectionError = validateAppointmentSelection({
          needsAppointment: true, appointmentAt: input.start_at, durationMinutes: duration,
          openingHoursDays: current.config?.opening_hours?.days, timezone: current.timezone,
        });
        if (selectionError) throw new HttpError(400, selectionError);
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended(app.current_tenant_id()::text, 724110))");
        const conflict = (await db.query(
          `SELECT EXISTS (
             SELECT 1 FROM appointments a
              WHERE a.id <> $1 AND a.status = 'reserved'
                AND tstzrange(a.start_at, a.end_at, '[)') &&
                    tstzrange(($2::timestamp AT TIME ZONE $3),
                      (($2::timestamp AT TIME ZONE $3) + ($4::int * interval '1 minute')), '[)')
           ) OR EXISTS (
             SELECT 1 FROM appointment_blocks b
              WHERE tstzrange(b.start_at, b.end_at, '[)') &&
                    tstzrange(($2::timestamp AT TIME ZONE $3),
                      (($2::timestamp AT TIME ZONE $3) + ($4::int * interval '1 minute')), '[)')
           ) AS conflict`,
          [current.id, input.start_at, current.timezone, duration],
        )).rows[0]?.conflict;
        if (conflict) throw new HttpError(409, 'slot_taken');
        const supersededCommunicationIds = await supersedePendingAppointmentCommunicationsBestEffort(db, current.id, {
          preserveReminderForSameStart: input.start_at === current.start_at_local,
        });
        const rescheduled = await db.query(
          `UPDATE appointments
              SET start_at = ($1::timestamp AT TIME ZONE $2),
                  end_at = (($1::timestamp AT TIME ZONE $2) + ($3::int * interval '1 minute')),
                  cancelled_by = NULL
            WHERE id = $4
            RETURNING xmin::text AS event_version`,
          [input.start_at, current.timezone, duration, current.id],
        );
        if (input.start_at !== current.start_at_local) {
          await recordBusinessActivity(db, {
            eventType: 'appointment_rescheduled', actor: 'customer',
            origin: current.source === 'website' ? 'website' : current.from_waitlist ? 'waitlist' : 'manual',
            timezone: current.timezone, appointmentId: current.id, serviceName: current.service_name,
            idempotencyKey: 'appointment:' + current.id + ':rescheduled:customer:' + String(rescheduled.rows[0]?.event_version),
          });
        }
        await db.query(
          "UPDATE customer_appointment_access SET expires_at = (SELECT end_at + interval '90 days' FROM appointments WHERE id = $1) WHERE id = $2",
          [current.id, current.access_id],
        );
        if (input.start_at !== current.start_at_local) {
          await scheduleAppointmentReminder(db, req.tenantId, current.id, { allowDueNow: true });
        }
        // Customer-initiated rescheduling is confirmed in the page itself;
        // do not spend the business SMS quota on notifying the customer about their own action.
        const updated = (await db.query('SELECT to_char(start_at AT TIME ZONE $2, \'YYYY-MM-DD\"T\"HH24:MI\') AS start_at, to_char(end_at AT TIME ZONE $2, \'YYYY-MM-DD\"T\"HH24:MI\') AS end_at FROM appointments WHERE id = $1', [current.id, current.timezone])).rows[0];
        return { ok: true, language: current.language, start_at: updated.start_at, end_at: updated.end_at, superseded_communication_ids: supersededCommunicationIds };
      });
      await cancelCommunicationDispatchJobsBestEffort(req.tenantId, result.superseded_communication_ids);
      await dispatchCommunicationOutboxAfterCommit(req.tenantId);
      void processGoogleCalendarJobs(req.tenantId, 5).catch((error) => req.log.warn({ err: error }, 'Google Calendar sync after customer appointment update failed'));
      const { superseded_communication_ids: _supersededCommunicationIds, ...safeResult } = result;
      return safeResult;
    });
  };