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

  // Read-only monthly SMS allowance and usage; no message bodies or recipient data are returned.
  app.get('/sms/usage', async (req) => {
    const now = new Date();
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const entitlement = await pool.query(
      `SELECT COALESCE(CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END, 0)::int AS base_quota,
              COALESCE(a.adjustments, 0)::int AS adjustments, COALESCE(e.enabled, false) AS channel_enabled
         FROM public.businesses b
         LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
         LEFT JOIN public.platform_communication_plan_limits l ON l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = 'sms'
         LEFT JOIN public.platform_channel_entitlements e ON e.tenant_id = b.id AND e.channel = 'sms'
         LEFT JOIN (SELECT tenant_id, sum(quantity_delta)::int AS adjustments FROM public.platform_business_communication_allowances WHERE channel = 'sms' AND period_start = $2 GROUP BY tenant_id) a ON a.tenant_id = b.id
        WHERE b.id = $1 AND b.status = 'active'`,
      [req.tenantId, periodStart],
    );
    const aggregate = await withTenant(req.tenantId, async (db) => {
      const messages = (await db.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'dry_run')::int AS preview_count,
                COUNT(*) FILTER (WHERE status = 'simulated_sent')::int AS simulated_count,
                COUNT(*) FILTER (WHERE status IN ('pending_dispatch', 'processing'))::int AS pending_count,
                COUNT(*) FILTER (WHERE status IN ('blocked', 'failed', 'blocked_length'))::int AS blocked_count,
                COALESCE(SUM(billable_units) FILTER (WHERE status = 'dry_run'), 0)::int AS preview_sms_units,
                COALESCE(SUM(provider_billed_units), 0)::int AS provider_billed_units
           FROM communication_outbox
          WHERE tenant_id = app.current_tenant_id() AND channel = 'sms'
            AND created_at >= $1 AND created_at < $2`,
        [periodStart, periodEnd],
      )).rows[0];
      const quota = (await db.query(
        `SELECT simulation_units_used, provider_units_reserved, provider_units_billed
           FROM communication_quota_counters
          WHERE tenant_id = app.current_tenant_id() AND channel = 'sms' AND period_start = $1`,
        [periodStart],
      )).rows[0];
      return { ...messages, ...quota };
    });
    const baseQuota = Number(entitlement.rows[0]?.base_quota ?? 0);
    const adjustments = Number(entitlement.rows[0]?.adjustments ?? 0);
    const monthlyQuota = Math.max(0, baseQuota + adjustments);
    const simulatedUnitsUsed = Number(aggregate?.simulation_units_used ?? 0);
    const providerBilledUnits = Number(aggregate?.provider_units_billed ?? aggregate?.provider_billed_units ?? 0);
    return { period_start: periodStart.toISOString(), period_end: periodEnd.toISOString(), timezone: 'UTC',
      channel_enabled: entitlement.rows[0]?.channel_enabled === true, base_quota: baseQuota, adjustments,
      monthly_quota: monthlyQuota, simulated_units_used: simulatedUnitsUsed,
      provider_billed_units: providerBilledUnits,
      remaining_units: Math.max(0, monthlyQuota - simulatedUnitsUsed),
      preview_count: Number(aggregate?.preview_count ?? 0), simulated_count: Number(aggregate?.simulated_count ?? 0),
      pending_count: Number(aggregate?.pending_count ?? 0), blocked_count: Number(aggregate?.blocked_count ?? 0),
      preview_sms_units: Number(aggregate?.preview_sms_units ?? 0), delivery_mode: 'simulation', provider_delivery_available: false };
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
    };
    return { settings, channel: 'sms', delivery_mode: 'simulation' };
  }));

  app.patch('/sms/settings', async (req) => {
    const input = z.object({
      appointment_confirmation: z.boolean().optional(),
      appointment_reminder: z.boolean().optional(),
      appointment_updated: z.boolean().optional(),
      appointment_cancelled: z.boolean().optional(),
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
      ] as const;
      const savedSettings: Record<(typeof fields)[number], boolean> = {
        appointment_confirmation: false,
        appointment_reminder: false,
        appointment_updated: false,
        appointment_cancelled: false,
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
      // Keep the legacy SMS settings projection synchronized until all old
      // references are retired in a later cleanup migration.
      await db.query(
        `UPDATE customer_sms_settings
            SET appointment_confirmation = $1, appointment_reminder = $2,
                appointment_updated = $3, appointment_cancelled = $4, updated_at = now()
          WHERE tenant_id = app.current_tenant_id()`,
        [savedSettings.appointment_confirmation, savedSettings.appointment_reminder,
         savedSettings.appointment_updated, savedSettings.appointment_cancelled],
      );
      return { settings: savedSettings, delivery_mode: 'simulation' };
    });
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
    const { status } = LeadStatusPatch.parse(req.body);
    const updatedLead = await withTenant(req.tenantId, async (db) => {
      const r = await db.query(
        'UPDATE leads SET status = $1 WHERE id = $2 RETURNING id, status, updated_at',
        [status, id],
      );
      if (!r.rows[0]) throw new HttpError(404, 'not_found'); // also hit for other tenants' ids
      return r.rows[0];
    });
    return updatedLead;
  });
};