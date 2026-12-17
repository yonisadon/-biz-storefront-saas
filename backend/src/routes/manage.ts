import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { env } from '../config';
import { pool, withTenant } from '../db';
import { HttpError } from '../errors';
import { validateConfig } from '../configValidator';
import { resolveContactOptions, validateContactOptions } from '../crmRouting';
import { BusinessPatch, LeadListQuery, LeadNoteInput, LeadStatusPatch } from '../schemas';
import { resolveByToken } from '../tenant';
import { catalogRoutes } from './catalog';
import { appointmentRoutes } from './appointments';
import { manageWaitlistRoutes } from './waitlist';
import { googleCalendarManageRoutes } from './googleCalendar';
import { hashPushCapability, isSupportedPushEndpoint, type BrowserPushSubscription } from '../pushCrypto';
import { savePushSubscription } from '../pushService';
import { customerLeadQueryTokens, decryptCustomerPii, normalizeCustomerSearchText } from '../customerPiiCrypto';
import { CRM_LEADS_LIST_SQL } from '../crmLeadsQuery';
import { enqueuePushEvent, dispatchPushEventAfterCommit } from '../pushService';
import { processGoogleCalendarJobs } from '../googleCalendarService';
import { buildAppointmentSms } from '../smsTemplates';
import { recordBusinessActivity } from '../businessActivity';
import { supersedePendingAppointmentCommunicationsBestEffort, writeAuthorizedCommunicationBestEffort } from '../communicationOutbox';
import { cancelCommunicationDispatchJobsBestEffort, dispatchCommunicationOutboxAfterCommit } from '../communicationQueue';

export const manageRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', resolveByToken);
  // The token lives in the URL: never cache, never leak via Referer
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
  });

  await app.register(catalogRoutes);
  await app.register(appointmentRoutes);
  await app.register(manageWaitlistRoutes);
  await app.register(googleCalendarManageRoutes);

  // Seller-facing usage is intentionally limited to provider-accepted messages and
  // BTime quota actually consumed. Blocked, failed, and reservation diagnostics
  // remain internal and are available only in the platform admin view.
  app.get('/sms/usage', async (req) => {
    const now = new Date();
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const entitlement = await pool.query(
      `SELECT COALESCE(CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END, 0)::int AS base_quota,
              COALESCE(a.adjustments, 0)::int AS adjustments,
              COALESCE(e.enabled, false) AS channel_enabled
         FROM public.businesses b
         LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
         LEFT JOIN public.platform_communication_plan_limits l
           ON l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'sms'
         LEFT JOIN public.platform_channel_entitlements e
           ON e.tenant_id = b.id AND e.channel = 'sms'
         LEFT JOIN (
           SELECT tenant_id, sum(quantity_delta)::int AS adjustments
             FROM public.platform_business_communication_allowances
            WHERE channel = 'sms' AND period_start = $2
            GROUP BY tenant_id
         ) a ON a.tenant_id = b.id
        WHERE b.id = $1 AND b.status = 'active'`,
      [req.tenantId, periodStart],
    );
    const aggregate = await withTenant(req.tenantId, async (db) => (
      (await db.query(
        `SELECT provider_accepted_count, provider_quota_units_reserved,
                provider_quota_units_consumed
           FROM public.communication_monthly_summaries
          WHERE tenant_id = app.current_tenant_id()
            AND channel = 'sms' AND period_start = $1`,
        [periodStart],
      )).rows[0]
    ));
    const channelEnabled = entitlement.rows[0]?.channel_enabled === true;
    const baseQuota = Number(entitlement.rows[0]?.base_quota ?? 0);
    const adjustments = Number(entitlement.rows[0]?.adjustments ?? 0);
    const monthlyQuota = channelEnabled ? Math.max(0, baseQuota + adjustments) : 0;
    const providerQuotaReserved = Number(aggregate?.provider_quota_units_reserved ?? 0);
    const providerQuotaUsed = Number(aggregate?.provider_quota_units_consumed ?? 0);
    return {
      period_start: periodStart.toISOString(),
      period_end: periodEnd.toISOString(),
      timezone: 'UTC',
      channel_enabled: channelEnabled,
      monthly_quota: monthlyQuota,
      provider_accepted_count: Number(aggregate?.provider_accepted_count ?? 0),
      provider_quota_units_used: providerQuotaUsed,
      remaining_units: Math.max(0, monthlyQuota - providerQuotaUsed - providerQuotaReserved),
    };
  });

  // Compatibility API for the seller SMS panel. The channel-neutral preference
  // table is the source of truth; this endpoint projects only SMS-selected events.
  app.get('/sms/settings', async (req) => withTenant(req.tenantId, async (db) => {
    const rows = (await db.query(
      `SELECT event_type, channel, enabled
         FROM customer_communication_preferences
        WHERE tenant_id = app.current_tenant_id()`,
    )).rows as Array<{ event_type: string; channel: 'sms' | 'whatsapp'; enabled: boolean }>;
    const preferences = new Map(rows.map((row) => [row.event_type, row]));
    const settings = {
      appointment_confirmation: preferences.get('appointment_confirmation')?.channel === 'sms' && preferences.get('appointment_confirmation')?.enabled === true,
      appointment_reminder: preferences.get('appointment_reminder')?.channel === 'sms' && preferences.get('appointment_reminder')?.enabled === true,
      appointment_updated: preferences.get('appointment_updated')?.channel === 'sms' && preferences.get('appointment_updated')?.enabled === true,
      appointment_cancelled: preferences.get('appointment_cancelled')?.channel === 'sms' && preferences.get('appointment_cancelled')?.enabled === true,
      waitlist_rejected: preferences.get('waitlist_rejected')?.channel === 'sms' && preferences.get('waitlist_rejected')?.enabled === true,
    };
    return { settings, channel: 'sms' };
  }));

  app.patch('/sms/settings', async (req) => {
    const input = z.object({
      appointment_confirmation: z.boolean().optional(),
      appointment_reminder: z.boolean().optional(),
      appointment_updated: z.boolean().optional(),
      appointment_cancelled: z.boolean().optional(),
      waitlist_rejected: z.boolean().optional(),
    }).strict().refine((value) => Object.values(value).some((item) => item !== undefined)).parse(req.body);
    return withTenant(req.tenantId, async (db) => {
      const currentRows = (await db.query(
        `SELECT event_type, channel, enabled
           FROM customer_communication_preferences
          WHERE tenant_id = app.current_tenant_id() FOR UPDATE`,
      )).rows as Array<{ event_type: string; channel: 'sms' | 'whatsapp'; enabled: boolean }>;
      const current = new Map(currentRows.map((row) => [row.event_type, row]));
      const fields = [
        'appointment_confirmation',
        'appointment_reminder',
        'appointment_updated',
        'appointment_cancelled',
        'waitlist_rejected',
      ] as const;
      const savedSettings: Record<(typeof fields)[number], boolean> = {
        appointment_confirmation: false,
        appointment_reminder: false,
        appointment_updated: false,
        appointment_cancelled: false,
        waitlist_rejected: false,
      };
      for (const eventType of fields) {
        const existing = current.get(eventType);
        const requested = input[eventType];
        const enabled = requested ?? (existing?.enabled === true && existing.channel === 'sms');
        const channel = requested === true ? 'sms' : existing?.channel ?? 'sms';
        if (requested !== undefined || !existing) {
          await db.query(
            `INSERT INTO customer_communication_preferences
               (tenant_id, event_type, channel, enabled)
             VALUES (app.current_tenant_id(), $1, $2, $3)
             ON CONFLICT (tenant_id, event_type) DO UPDATE
               SET channel = CASE WHEN $3 THEN 'sms' ELSE customer_communication_preferences.channel END,
                   enabled = EXCLUDED.enabled,
                   updated_at = now()`,
            [eventType, channel, enabled],
          );
        }
        savedSettings[eventType] = enabled && channel === 'sms';
      }
      return { settings: savedSettings };
    });
  });


  // Seller communication preferences: exactly one channel per event (SMS, WhatsApp, or off).
  // A channel is selectable only when the platform entitlement, plan quota, and subscription are active.
  const getCommunicationChannelAccess = async (tenantId: string, channel: 'sms') => {
    const now = new Date();
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const result = await pool.query(
      `SELECT COALESCE(e.enabled, false) AS entitled,
              GREATEST(0,
                COALESCE(CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END, 0)
                + COALESCE(a.adjustments, 0)
              )::int AS monthly_quota,
              app.is_tenant_subscription_accessible(b.id) AS subscription_accessible
         FROM public.businesses b
         LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
         LEFT JOIN public.platform_communication_plan_limits l
           ON l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = $2
         LEFT JOIN public.platform_channel_entitlements e
           ON e.tenant_id = b.id AND e.channel = $2
         LEFT JOIN (
           SELECT tenant_id, sum(quantity_delta)::int AS adjustments
             FROM public.platform_business_communication_allowances
            WHERE channel = $2 AND period_start = $3
            GROUP BY tenant_id
         ) a ON a.tenant_id = b.id
        WHERE b.id = $1 AND b.status = 'active'`,
      [tenantId, channel, periodStart],
    );
    const row = result.rows[0];
    const entitled = row?.entitled === true;
    const monthlyQuota = Number(row?.monthly_quota ?? 0);
    const subscriptionAccessible = row?.subscription_accessible === true;
    return {
      entitled,
      monthly_quota: monthlyQuota,
      available: entitled && monthlyQuota > 0 && subscriptionAccessible,
      subscription_accessible: subscriptionAccessible,
      period_start: periodStart.toISOString(),
      period_end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
    };
  };

  app.get('/communication/settings', async (req) => {
    const smsAccess = await getCommunicationChannelAccess(req.tenantId, 'sms');
    const tenantData = await withTenant(req.tenantId, async (db) => {
      const preferences = await db.query(
        `SELECT event_type, channel, enabled
           FROM customer_communication_preferences
          WHERE tenant_id = app.current_tenant_id()`,
      );
      // Check the relation before querying it: a 42P01 inside this transaction
      // would abort the transaction even if the error were caught in JavaScript.
      const summaryTable = await db.query(
        "SELECT to_regclass('public.communication_monthly_summaries') IS NOT NULL AS available",
      );
      const usageAvailable = summaryTable.rows[0]?.available === true;
      const summaries = usageAvailable
        ? await db.query(
            `SELECT channel, provider_accepted_count, provider_quota_units_reserved,
                    provider_quota_units_consumed
               FROM communication_monthly_summaries
              WHERE tenant_id = app.current_tenant_id()
                AND period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
                AND channel = 'sms'`,
          )
        : { rows: [] };
      return {
        preferences: preferences.rows,
        summaries: summaries.rows,
        usageAvailable,
      };
    });
    const preferenceMap = new Map(
      (tenantData.preferences as Array<{ event_type: string; channel: 'sms' | 'whatsapp'; enabled: boolean }>)
        .map((row) => [row.event_type, row]),
    );
    const summary = (tenantData.summaries as Array<{ channel: 'sms'; provider_accepted_count: number; provider_quota_units_reserved: number; provider_quota_units_consumed: number }>)[0];
    const channelUsage = (access: Awaited<ReturnType<typeof getCommunicationChannelAccess>>) => {
      const reserved = Number(summary?.provider_quota_units_reserved ?? 0);
      const consumed = Number(summary?.provider_quota_units_consumed ?? 0);
      return {
        entitled: access.entitled,
        available: access.available,
        subscription_accessible: access.subscription_accessible,
        monthly_quota: access.entitled ? access.monthly_quota : 0,
        provider_accepted_count: Number(summary?.provider_accepted_count ?? 0),
        provider_quota_units_used: consumed,
        remaining_units: access.entitled ? Math.max(0, access.monthly_quota - consumed - reserved) : 0,
        period_start: access.period_start,
        period_end: access.period_end,
      };
    };
    const eventTypes = ['appointment_confirmation', 'appointment_updated', 'appointment_cancelled', 'waitlist_rejected'] as const;
    const preferences = Object.fromEntries(eventTypes.map((eventType) => {
      const row = preferenceMap.get(eventType);
      return [eventType, row?.enabled === true && row.channel === 'sms' ? 'sms' : null];
    }));
    return {
      channels: { sms: channelUsage(smsAccess) },
      preferences,
      usage_available: tenantData.usageAvailable,
      provider_delivery_available: false,
    };
  });

  app.patch('/communication/settings', async (req) => {
    const input = z.object({
      event_type: z.enum(['appointment_confirmation', 'appointment_updated', 'appointment_cancelled', 'waitlist_rejected']),
      channel: z.literal('sms').nullable(),
    }).strict().parse(req.body);
    if (input.channel) {
      const access = await getCommunicationChannelAccess(req.tenantId, input.channel);
      if (!access.available) throw new HttpError(403, 'communication_channel_not_available');
    }
    await withTenant(req.tenantId, async (db) => {
      await db.query(
        `INSERT INTO customer_communication_preferences
           (tenant_id, event_type, channel, enabled)
         VALUES (app.current_tenant_id(), $1, COALESCE($2, 'sms'), $2 IS NOT NULL)
         ON CONFLICT (tenant_id, event_type) DO UPDATE
           SET channel = CASE WHEN EXCLUDED.enabled THEN EXCLUDED.channel
                              ELSE customer_communication_preferences.channel END,
               enabled = EXCLUDED.enabled,
               updated_at = now()`,
        [input.event_type, input.channel],
      );
    });
    return { event_type: input.event_type, channel: input.channel };
  });

  app.get('/push/settings', async (req) => {
    const entitlement = await pool.query(
      "SELECT enabled FROM public.platform_channel_entitlements WHERE tenant_id = $1 AND channel = 'push'",
      [req.tenantId],
    );
    const tenantState = await withTenant(req.tenantId, async (db) => {
      await db.query(
        "INSERT INTO public.push_settings (tenant_id) VALUES (app.current_tenant_id()) ON CONFLICT (tenant_id) DO NOTHING",
      );
      const settings = (await db.query(
        "SELECT seller_enabled, customer_enabled FROM public.push_settings WHERE tenant_id = app.current_tenant_id()",
      )).rows[0];
      return { settings };
    });
    const settings = tenantState.settings;
    const entitled = entitlement.rows[0]?.enabled === true;
    const configured = Boolean(env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY &&
      env.WEB_PUSH_VAPID_SUBJECT && env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY && env.PUSH_CAPABILITY_HMAC_KEY);
    return {
      entitled, configured, public_key: entitled && configured ? env.WEB_PUSH_VAPID_PUBLIC_KEY : null,
      seller_enabled: settings?.seller_enabled === true,
      customer_enabled: settings?.customer_enabled === true,
      seller_effective: entitled && configured && settings?.seller_enabled === true,
      customer_effective: entitled && configured && settings?.customer_enabled === true,
    };
  });

  app.patch('/push/settings', async (req) => {
    const input = z.object({
      seller_enabled: z.boolean().optional(),
      customer_enabled: z.boolean().optional(),
    }).strict().refine((value) => value.seller_enabled !== undefined || value.customer_enabled !== undefined).parse(req.body);
    const entitlement = await pool.query(
      "SELECT enabled FROM public.platform_channel_entitlements WHERE tenant_id = $1 AND channel = 'push'",
      [req.tenantId],
    );
    if (entitlement.rows[0]?.enabled !== true && (input.seller_enabled === true || input.customer_enabled === true)) {
      throw new HttpError(403, 'push_not_available');
    }
    return withTenant(req.tenantId, async (db) => {
      const current = (await db.query(
        "SELECT seller_enabled, customer_enabled FROM public.push_settings WHERE tenant_id = app.current_tenant_id() FOR UPDATE",
      )).rows[0] ?? { seller_enabled: true, customer_enabled: true };
      const sellerEnabled = input.seller_enabled ?? current.seller_enabled;
      const customerEnabled = input.customer_enabled ?? current.customer_enabled;
      const updated = await db.query(
        "INSERT INTO public.push_settings (tenant_id, seller_enabled, customer_enabled) " +
        "VALUES (app.current_tenant_id(), $1, $2) ON CONFLICT (tenant_id) DO UPDATE SET " +
        "seller_enabled = EXCLUDED.seller_enabled, customer_enabled = EXCLUDED.customer_enabled, updated_at = now() " +
        "RETURNING seller_enabled, customer_enabled",
        [sellerEnabled, customerEnabled],
      );
      return updated.rows[0];
    });
  });

  app.post('/push/subscriptions', async (req) => {
    const input = z.object({
      language: z.enum(['he', 'en', 'ru']).default('he'),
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
    return withTenant(req.tenantId, async (db) => {
      const settings = (await db.query(
        "SELECT seller_enabled FROM public.push_settings WHERE tenant_id = app.current_tenant_id()",
      )).rows[0];
      if (settings?.seller_enabled !== true) throw new HttpError(403, 'seller_push_disabled');
      const id = await savePushSubscription(db, req.tenantId, 'seller', input.subscription as BrowserPushSubscription, input.language);
      return { ok: true, subscription_id: id };
    });
  });

  app.post('/push/subscriptions/status', async (req) => {
    const input = z.object({
      endpoint: z.string().url().max(2048),
      language: z.enum(['he', 'en', 'ru']).default('he'),
    }).strict().parse(req.body);
    if (!isSupportedPushEndpoint(input.endpoint)) throw new HttpError(400, 'invalid_push_subscription');
    return withTenant(req.tenantId, async (db) => {
      const result = await db.query(
        "UPDATE public.push_subscriptions SET language = $1, updated_at = now() " +
        "WHERE tenant_id = app.current_tenant_id() AND audience = 'seller' AND endpoint_hash = $2 AND disabled_at IS NULL " +
        "RETURNING id",
        [input.language, hashPushCapability(input.endpoint)],
      );
      return { active: result.rowCount === 1 };
    });
  });

  app.delete('/push/subscriptions', async (req) => {
    const input = z.object({ endpoint: z.string().url().max(2048) }).strict().parse(req.body);
    if (!isSupportedPushEndpoint(input.endpoint)) throw new HttpError(400, 'invalid_push_subscription');
    return withTenant(req.tenantId, async (db) => {
      await db.query(
        "UPDATE public.push_subscriptions SET disabled_at = now(), updated_at = now() " +
        "WHERE tenant_id = app.current_tenant_id() AND audience = 'seller' AND endpoint_hash = $1 AND disabled_at IS NULL",
        [hashPushCapability(input.endpoint)],
      );
      return { ok: true };
    });
  });

  // ---- Business profile ----
  app.get('/business', async (req) => {
    const biz = await withTenant(req.tenantId, async (db) => {
      const result = await db.query(
        `SELECT name, slug, status, phone, whatsapp_number, email, about_text,
                locale, timezone, config
           FROM businesses WHERE id = app.current_tenant_id()`,
      );
      const business = result.rows[0];
      if (!business) return null;
      return {
        ...business,
        config: { ...business.config, contact_options: resolveContactOptions(business.config) },
      };
    });
    if (!biz) throw new HttpError(404, 'not_found');
    const onboarding = await pool.query(
      'SELECT app.get_tenant_onboarding_completed_at($1) AS completed_at',
      [req.tenantId],
    );
    return { ...biz, onboarding_completed_at: onboarding.rows[0]?.completed_at ?? null };
  });

  app.post('/onboarding/complete', async (req) => {
    const result = await pool.query(
      'SELECT app.complete_tenant_onboarding($1) AS completed_at',
      [req.tenantId],
    );
    if (!result.rows[0]?.completed_at) throw new HttpError(404, 'not_found');
    return { completed_at: result.rows[0].completed_at };
  });

  app.patch('/business', async (req) => {
    const patch = BusinessPatch.parse(req.body);

    return withTenant(req.tenantId, async (db) => {
      const cur = (await db.query(
        'SELECT config FROM businesses WHERE id = app.current_tenant_id() FOR UPDATE',
      )).rows[0];
      if (!cur) throw new HttpError(404, 'not_found');

      const sets: string[] = [];
      const vals: unknown[] = [];
      let futureReservedAppointments = 0;
      let openingHoursChanged = false;
      // column names below are hard-coded, never user input
      const set = (col: string, v: unknown, cast = '') => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}${cast}`);
      };

      if (patch.name !== undefined) set('name', patch.name);
      if (patch.phone !== undefined) set('phone', patch.phone);
      if (patch.whatsapp_number !== undefined) set('whatsapp_number', patch.whatsapp_number);
      if (patch.email !== undefined) set('email', patch.email);
      if (patch.about_text !== undefined) set('about_text', patch.about_text || null);

      if (patch.config) {
        // Sections you send replace the whole section; others are kept. version is fixed.
        openingHoursChanged = Object.prototype.hasOwnProperty.call(patch.config, 'opening_hours');
        if (openingHoursChanged) {
          futureReservedAppointments = Number((await db.query(
            "SELECT count(*)::int AS n FROM appointments WHERE status = 'reserved' AND end_at > now()",
          )).rows[0].n);
        }
        const merged = { ...cur.config, ...patch.config, version: 1 };
        const errors = validateConfig(merged);
        if (errors) throw new HttpError(422, 'invalid_config', 'Config failed validation', errors);
        if (merged.contact_options) {
          const contactErrors = validateContactOptions(merged);
          if (contactErrors.length) throw new HttpError(422, 'invalid_contact_options', 'Contact settings are inconsistent', contactErrors);
        }
        set('config', JSON.stringify(merged), '::jsonb');
      }

      if (!sets.length) throw new HttpError(400, 'empty_patch');

      // DB CHECKs (route needs number, at least one route) are the final guard
      const r = await db.query(
        `UPDATE businesses SET ${sets.join(', ')}
          WHERE id = app.current_tenant_id()
          RETURNING name, phone, whatsapp_number, email, about_text, config`,
        vals,
      );
      return {
        ...r.rows[0],
        ...(openingHoursChanged && futureReservedAppointments > 0
          ? { warnings: { future_reserved_appointments: futureReservedAppointments } }
          : {}),
      };
    });
  });

  app.get('/crm-retention', async (req) => {
    const planResult = await pool.query(
      'SELECT app.get_tenant_plan_code($1) AS plan_code',
      [req.tenantId],
    );
    const planCode = planResult.rows[0]?.plan_code as string | undefined;
    if (!planCode) throw new HttpError(503, 'retention_policy_unavailable');
    const policies = await pool.query(
      'SELECT record_status, delete_enabled, retention_days FROM public.platform_retention_policies WHERE plan_code = $1 AND record_type = $2',
      [planCode, 'lead'],
    );
    const byStatus = new Map(policies.rows.map((row) => [row.record_status, row]));
    const open = byStatus.get('open');
    const closed = byStatus.get('closed');
    if (!open || !closed) throw new HttpError(503, 'retention_policy_unavailable');
    const openDays = open.delete_enabled ? Number(open.retention_days) : null;
    const closedDays = closed.delete_enabled ? Number(closed.retention_days) : null;

    return withTenant(req.tenantId, async (db) => {
      const result = await db.query(
        `SELECT
           count(*) FILTER (WHERE expires_at <= now())::int AS overdue,
           count(*) FILTER (WHERE expires_at > now() AND expires_at <= now() + interval '24 hours')::int AS due_within_24_hours,
           count(*) FILTER (WHERE expires_at > now() AND expires_at <= now() + interval '7 days')::int AS due_within_7_days,
           min(expires_at) AS next_expiry_at
         FROM (
           SELECT CASE
             WHEN status IN ('rejected', 'cancelled', 'completed')
               THEN CASE WHEN $1::int IS NULL OR retention_closed_at IS NULL THEN NULL
                         ELSE retention_closed_at + ($1::int * interval '1 day') END
             ELSE CASE WHEN $2::int IS NULL OR retention_opened_at IS NULL THEN NULL
                       ELSE retention_opened_at + ($2::int * interval '1 day') END
           END AS expires_at
           FROM leads
         ) deadlines`,
        [closedDays, openDays],
      );
      return {
        policy: 'platform-retention-v1',
        plan_code: planCode,
        automatic_deletion_enabled: openDays !== null || closedDays !== null,
        ...result.rows[0],
      };
    });
  });

  // Lightweight calendar attention summary. It returns counts only and never loads CRM or waitlist records.
  app.get('/calendar/attention', async (req) => withTenant(req.tenantId, async (db) => {
    const [inquiries, waitlist] = await Promise.all([
      db.query("SELECT count(*)::int AS total FROM leads WHERE status = 'pending_approval'"),
      db.query("SELECT count(*)::int AS total FROM waitlist_entries WHERE status = 'waiting' AND appointment_id IS NULL"),
    ]);
    return {
      inquiries: Number(inquiries.rows[0]?.total ?? 0),
      waitlist: Number(waitlist.rows[0]?.total ?? 0),
    };
  }));

  // Reviews are stored independently from CRM leads and appointments.
  app.get('/reviews', async (req) => withTenant(req.tenantId, async (db) => {
    const available = (await db.query("SELECT to_regclass('public.customer_reviews') IS NOT NULL AS available")).rows[0]?.available === true;
    if (!available) return { available: false, reviews: [] };
    const result = await db.query(
      `SELECT r.id, r.rating, r.display_name, r.body, r.is_hidden, r.created_at, r.updated_at,
              count(p.id)::int AS report_count
         FROM customer_reviews r
         LEFT JOIN customer_review_reports p
           ON p.tenant_id = r.tenant_id AND p.review_id = r.id
        GROUP BY r.tenant_id, r.id
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 100`,
    );
    return { available: true, reviews: result.rows };
  }));

  app.patch('/reviews/:id', async (req) => {
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw new HttpError(404, 'not_found');
    }
    const input = z.object({ is_hidden: z.boolean() }).strict().parse(req.body);
    return withTenant(req.tenantId, async (db) => {
      const result = await db.query(
        `UPDATE customer_reviews
            SET is_hidden = $1, updated_at = now()
          WHERE id = $2
          RETURNING id, is_hidden, updated_at`,
        [input.is_hidden, id],
      );
      if (!result.rowCount) throw new HttpError(404, 'not_found');
      return result.rows[0];
    });
  });

  // ---- Leads ----
  app.get('/leads', async (req) => {
    const q = LeadListQuery.parse(req.query);
    // The API enforces the same 25-row maximum as the management UI.
    const limit = Math.min(q.limit, 25);
    return withTenant(req.tenantId, async (db) => {
      const search = normalizeCustomerSearchText(q.search || '');
      if (!search) {
        const totalResult = await db.query(
          'SELECT count(*)::int AS total FROM leads WHERE ($1::text IS NULL OR status = $1)',
          [q.status ?? null],
        );
        const { rows } = await db.query(
          CRM_LEADS_LIST_SQL,
          [q.status ?? null, null, limit, q.offset],
        );
        const leads = rows.map(({ customer_name_legacy, customer_phone_legacy, customer_name_encrypted, customer_phone_encrypted, ...lead }) => ({
          ...lead,
          customer_name: decryptCustomerPii(req.tenantId, 'leads', 'customer_name', customer_name_encrypted, customer_name_legacy),
          customer_phone: decryptCustomerPii(req.tenantId, 'leads', 'customer_phone', customer_phone_encrypted, customer_phone_legacy),
        }));
        return { total: Number(totalResult.rows[0]?.total ?? 0), limit, offset: q.offset, leads };
      }

      const tokens = customerLeadQueryTokens(req.tenantId, search);
      if (!tokens.length) return { total: 0, limit, offset: q.offset, leads: [] };

      // PII is encrypted, so exact substring matching must happen after decryption.
      // Read candidates in bounded batches instead of loading every matching candidate at once.
      const batchSize = 25;
      let candidateOffset = 0;
      let total = 0;
      const page: Record<string, unknown>[] = [];
      while (true) {
        const batch = await db.query(
          `SELECT l.id, l.customer_name AS customer_name_legacy, l.customer_phone AS customer_phone_legacy,
                  l.customer_name_encrypted, l.customer_phone_encrypted,
                  l.customer_email, l.message, l.submission_channel, l.status,
                  l.estimated_total_agorot, l.metadata, l.created_at,
                  COALESCE((
                    SELECT json_agg(json_build_object(
                      'name', i.item_name, 'unit_price_agorot', i.unit_price_agorot, 'quantity', i.quantity
                    ) ORDER BY i.created_at)
                    FROM lead_items i WHERE i.lead_id = l.id
                  ), '[]'::json) AS items,
                  COALESCE((
                    SELECT json_agg(json_build_object('body', n.body, 'created_at', n.created_at) ORDER BY n.created_at)
                    FROM lead_notes n WHERE n.lead_id = l.id
                  ), '[]'::json) AS notes
             FROM leads l
            WHERE ($1::text IS NULL OR l.status = $1)
              AND (
                l.id IN (
                  SELECT lead_id
                    FROM lead_customer_search_grams
                   WHERE tenant_id = app.current_tenant_id() AND token = ANY($2::text[])
                   GROUP BY lead_id
                  HAVING count(DISTINCT token) = $3
                )
                OR NOT EXISTS (
                  SELECT 1 FROM lead_customer_search_grams g
                   WHERE g.tenant_id = l.tenant_id AND g.lead_id = l.id
                )
              )
            ORDER BY l.created_at DESC, l.id DESC
            LIMIT $4::bigint OFFSET $5::bigint`,
          [q.status ?? null, tokens, tokens.length, batchSize, candidateOffset],
        );
        if (!batch.rows.length) break;
        for (const row of batch.rows) {
          const lead = {
            ...row,
            customer_name: decryptCustomerPii(req.tenantId, 'leads', 'customer_name', row.customer_name_encrypted, row.customer_name_legacy),
            customer_phone: decryptCustomerPii(req.tenantId, 'leads', 'customer_phone', row.customer_phone_encrypted, row.customer_phone_legacy),
          };
          const matches = normalizeCustomerSearchText(String(lead.customer_name ?? '') + ' ' + String(lead.customer_phone ?? '')).includes(search);
          if (matches) {
            total += 1;
            if (total > q.offset && page.length < limit) {
              const { customer_name_legacy: _nameLegacy, customer_phone_legacy: _phoneLegacy,
                customer_name_encrypted: _nameEncrypted, customer_phone_encrypted: _phoneEncrypted, ...safeLead } = lead;
              page.push(safeLead);
            }
          }
        }
        candidateOffset += batch.rows.length;
      }
      return { total, limit, offset: q.offset, leads: page };
    });
  });

  app.get('/leads/:id/notes', async (req) => {
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'not_found');
    return withTenant(req.tenantId, async (db) => {
      const exists = await db.query('SELECT 1 FROM leads WHERE id = $1', [id]);
      if (!exists.rowCount) throw new HttpError(404, 'not_found');
      return (await db.query(
        'SELECT id, body, created_at, updated_at FROM lead_notes WHERE lead_id = $1 ORDER BY created_at DESC, id DESC',
        [id],
      )).rows;
    });
  });

  app.post('/leads/:id/notes', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'not_found');
    const { body } = LeadNoteInput.parse(req.body);
    const note = await withTenant(req.tenantId, async (db) => {
      const exists = await db.query('SELECT 1 FROM leads WHERE id = $1', [id]);
      if (!exists.rowCount) throw new HttpError(404, 'not_found');
      const result = await db.query(
        'INSERT INTO lead_notes (tenant_id, lead_id, body) VALUES (app.current_tenant_id(), $1, $2) RETURNING id, body, created_at, updated_at',
        [id, body],
      );
      return result.rows[0];
    });
    return reply.code(201).send(note);
  });

  // Permanently delete one lead and its related items/notes (FKs cascade).
  // The tenant-specific DB and RLS context ensure a seller cannot delete another tenant's lead.
  app.delete('/leads/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'not_found');
    await withTenant(req.tenantId, async (db) => {
      // This tenant database is isolated to one business. Clear calendar links before deleting the CRM lead.
      await db.query('UPDATE public.appointments SET lead_id = NULL WHERE lead_id = $1', [id]);
      const result = await db.query('DELETE FROM leads WHERE id = $1 RETURNING id', [id]);
      if (!result.rowCount) throw new HttpError(404, 'not_found');
    });
    // Send the response only after withTenant has committed the unlink and delete.
    return reply.code(204).send();
  });

  app.patch('/leads/:id', async (req) => {
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'not_found');
    const { status, notify_customer } = LeadStatusPatch.parse(req.body);
    const result = await withTenant(req.tenantId, async (db) => {
      const lead = (await db.query('SELECT id, status FROM leads WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!lead) throw new HttpError(404, 'not_found'); // also hit for other tenants' ids
      const cancelledAppointments = [];
      const pushEventIds: string[] = [];
      const supersededCommunicationIds: string[] = [];

      // Rejecting or cancelling an appointment-linked CRM record must not leave
      // its customer appointment reserved. Calendar state remains the source of truth.
      if (status === 'cancelled' || status === 'rejected') {
        const business = (await db.query(
          'SELECT name, slug, timezone FROM businesses WHERE id = app.current_tenant_id()',
        )).rows[0];
        if (!business) throw new HttpError(404, 'not_found');
        const linked = (await db.query(
          `SELECT id, source, service_name, customer_phone, customer_phone_encrypted,
                  customer_language, start_at
             FROM appointments
            WHERE lead_id = $1 AND status = 'reserved'
            ORDER BY start_at
            FOR UPDATE`,
          [id],
        )).rows;
        for (const appointment of linked) {
          const cancelled = await db.query(
            `UPDATE appointments
                SET status = 'cancelled', cancelled_by = 'seller', status_changed_at = now()
              WHERE id = $1 AND status = 'reserved'
              RETURNING id, service_name, customer_phone, customer_phone_encrypted,
                        customer_language, start_at, xmin::text AS event_version`,
            [appointment.id],
          );
          if (!cancelled.rows[0]) continue;
          const current = cancelled.rows[0];
          const waitlistOrigin = (await db.query(
            'SELECT EXISTS (SELECT 1 FROM waitlist_entries WHERE appointment_id = $1) AS found',
            [appointment.id],
          )).rows[0]?.found === true;
          await recordBusinessActivity(db, {
            eventType: 'appointment_cancelled_by_business', actor: 'business',
            origin: appointment.source === 'website' ? 'website' : waitlistOrigin ? 'waitlist' : 'manual',
            timezone: business.timezone, appointmentId: appointment.id, serviceName: current.service_name,
            idempotencyKey: 'appointment:' + appointment.id + ':cancelled:business:' + String(current.event_version),
          });
          const superseded = await supersedePendingAppointmentCommunicationsBestEffort(db, appointment.id);
          supersededCommunicationIds.push(...superseded);

          if (appointment.source === 'website' || waitlistOrigin) {
            const pushEventId = await enqueuePushEvent(db, req.tenantId, {
              audience: 'customer', eventType: 'customer.appointment_cancelled',
              targetType: 'appointment', targetId: appointment.id,
              payload: { title: 'BTime', body: 'התור שלך בוטל', url: '/biz/' + business.slug },
            });
            if (pushEventId) pushEventIds.push(pushEventId);
          }
          if (notify_customer !== false) {
            const phone = decryptCustomerPii(
              req.tenantId, 'appointments', 'customer_phone',
              current.customer_phone_encrypted, current.customer_phone,
            );
            if (phone) {
              const local = (await db.query(
                'SELECT to_char($1::timestamptz AT TIME ZONE $2, \'YYYY-MM-DD"T"HH24:MI\') AS value',
                [current.start_at, business.timezone],
              )).rows[0].value as string;
              const language = current.customer_language ?? 'he';
              const sms = buildAppointmentSms('appointment_cancelled', {
                language, businessName: business.name,
                localDate: local.slice(8, 10) + '/' + local.slice(5, 7),
                localTime: local.slice(11, 16),
              });
              await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
                channel: 'sms', appointmentId: appointment.id, eventType: 'appointment_cancelled',
                idempotencyKey: 'appointment:' + appointment.id + ':appointment_cancelled:' + String(current.event_version),
                language, recipientPhone: phone, messageText: sms.text, smsLength: sms.length,
              });
            }
          }
          cancelledAppointments.push(appointment.id);
        }
      }

      const updated = await db.query(
        'UPDATE leads SET status = $1 WHERE id = $2 RETURNING id, status, updated_at',
        [status, id],
      );
      return {
        lead: updated.rows[0],
        cancelledAppointmentIds: cancelledAppointments,
        pushEventIds,
        supersededCommunicationIds,
      };
    });
    if (result.supersededCommunicationIds.length) {
      void cancelCommunicationDispatchJobsBestEffort(req.tenantId, result.supersededCommunicationIds);
    }
    if (result.cancelledAppointmentIds.length) {
      void processGoogleCalendarJobs(req.tenantId, 5).catch((error) =>
        req.log.warn({ err: error }, 'Google Calendar sync after CRM cancellation failed'));
    }
    if (result.cancelledAppointmentIds.length) void dispatchCommunicationOutboxAfterCommit(req.tenantId);
    for (const eventId of result.pushEventIds) await dispatchPushEventAfterCommit(req.tenantId, eventId, req.log);
    return result.lead;
  });
};