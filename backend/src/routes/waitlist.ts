import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTenant } from '../db';
import { HttpError } from '../errors';
import { normalizeILPhone } from '../util';
import { validateAppointmentSelection } from '../appointmentRules';
import { processGoogleCalendarJobs } from '../googleCalendarService';
import { dispatchPushEventAfterCommit, enqueuePushEvent, issuePushCapability } from '../pushService';
import { dispatchCommunicationOutboxAfterCommit } from '../communicationQueue';
import { hasUniqueServiceIds, isValidCalendarDate } from '../waitlistRules';
import { resolveContactOptions } from '../crmRouting';
import { customerLeadSearchTokens, customerPhoneLookupHash, decryptCustomerPii, encryptCustomerPii } from '../customerPiiCrypto';
import { env } from '../config';
import { createCustomerAppointmentAccessToken } from '../customerAppointmentAccess';
import { buildAppointmentSms } from '../smsTemplates';
import { writeAuthorizedCommunicationBestEffort } from '../communicationOutbox';
import { recordBusinessActivity } from '../businessActivity';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const date = z.string().refine(isValidCalendarDate, { message: 'invalid_date' });
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const phone = z.string().trim().min(1).max(40).transform((value, ctx) => {
  const normalized = normalizeILPhone(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'invalid_il_phone' });
    return z.NEVER;
  }
  return normalized;
});

const PublicWaitlistInput = z.object({
  language: z.enum(['he', 'en', 'ru']).default('he'),
  customer_name: z.string().trim().max(100).optional(),
  customer_phone: phone,
  service_ids: z.array(z.string().uuid()).min(1).max(20).refine(hasUniqueServiceIds, { message: 'duplicate_service_id' }),
  preferred_date: date,
  preferred_time: time.optional(),
  note: z.string().trim().max(500).optional(),
  company_website: z.string().max(0).optional(),
}).strict();

const WaitlistStatus = z.enum(['waiting', 'rejected', 'closed', 'scheduled_without_booking']);

function idFrom(req: { params: unknown }): string {
  const id = (req.params as { id: string }).id;
  if (!UUID_RE.test(id)) throw new HttpError(404, 'not_found');
  return id;
}

export const publicWaitlistRoutes: FastifyPluginAsync = async (app) => {
  app.post('/waitlist', {
    config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
  }, async (req, reply) => {
    const input = PublicWaitlistInput.parse(req.body);
    try {
      const result = await withTenant(req.tenantId, async (db) => {
        const business = (await db.query(
          'SELECT timezone, config, (now() AT TIME ZONE timezone)::date::text AS today FROM businesses WHERE id = app.current_tenant_id()',
        )).rows[0];
        if (!business) throw new HttpError(404, 'not_found');
        if (input.preferred_date < business.today) throw new HttpError(400, 'preferred_date_in_past');
        const services = (await db.query(
          `SELECT id, name, kind, price_agorot, appointment_duration_minutes
             FROM products
            WHERE id = ANY($1::uuid[]) AND is_active = true
            ORDER BY id`,
          [input.service_ids],
        )).rows;
        if (services.length !== input.service_ids.length || services.some((service) => service.kind !== 'service')) {
          throw new HttpError(400, 'invalid_waitlist_services');
        }
        const contactOptions = resolveContactOptions(business.config);
        if (!contactOptions.services.calendar_enabled) throw new HttpError(403, 'calendar_booking_disabled');

        let leadId: string | null = null;
        if (contactOptions.services.crm_enabled) {
          const total = services.reduce((sum, service) => sum + (service.price_agorot ?? 0), 0);
          const hasQuote = services.some((service) => service.price_agorot === null);
          const lead = await db.query(
            `INSERT INTO leads (tenant_id, customer_name, customer_phone, customer_name_encrypted, customer_phone_encrypted, submission_channel, status, estimated_total_agorot, metadata)
             VALUES (app.current_tenant_id(), NULL, NULL, $1, $2, 'site', 'pending_approval', $3, $4::jsonb)
             RETURNING id`,
            [encryptCustomerPii(req.tenantId, 'leads', 'customer_name', input.customer_name || null),
             encryptCustomerPii(req.tenantId, 'leads', 'customer_phone', input.customer_phone),
             total > 0 ? total : null,
             JSON.stringify({ domain: 'services', action: 'waitlist', has_quote_items: hasQuote, preferred_date: input.preferred_date, preferred_time: input.preferred_time ?? null })],
          );
          leadId = lead.rows[0].id as string;
          const leadTokens = customerLeadSearchTokens(req.tenantId, input.customer_name || null, input.customer_phone);
          if (leadTokens.length) {
            await db.query(
              'INSERT INTO lead_customer_search_grams (tenant_id, lead_id, token) SELECT app.current_tenant_id(), $1, token FROM unnest($2::text[]) AS token ON CONFLICT DO NOTHING',
              [leadId, leadTokens],
            );
          }
          await db.query(
            `INSERT INTO lead_items (tenant_id, lead_id, product_id, item_name, unit_price_agorot, quantity)
             SELECT app.current_tenant_id(), $1, x.pid, x.nm, x.pr, 1
               FROM unnest($2::uuid[], $3::text[], $4::int[]) AS x(pid, nm, pr)`,
            [leadId, services.map((service) => service.id), services.map((service) => service.name), services.map((service) => service.price_agorot)],
          );
        }

        const phoneLookupHash = customerPhoneLookupHash(req.tenantId, input.customer_phone);
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 724112))', [req.tenantId + ':' + phoneLookupHash]);
        const possibleDuplicates = await db.query(
          `SELECT w.id, w.customer_phone, w.customer_phone_encrypted
             FROM waitlist_entries w
            WHERE w.status = 'waiting'
              AND w.service_ids = $2::uuid[]
              AND w.preferred_date = $3::date
              AND COALESCE(w.preferred_time, TIME '00:00') = COALESCE($4::time, TIME '00:00')
              AND (w.customer_phone_lookup_hash = $1 OR w.customer_phone_lookup_hash IS NULL)`,
          [phoneLookupHash, services.map((service) => service.id), input.preferred_date, input.preferred_time ?? null],
        );
        const duplicateFound = possibleDuplicates.rows.some((row) => {
          const existingPhone = decryptCustomerPii(
            req.tenantId, 'waitlist_entries', 'customer_phone',
            row.customer_phone_encrypted, row.customer_phone,
          );
          return existingPhone !== null && normalizeILPhone(existingPhone) === input.customer_phone;
        });
        if (duplicateFound) throw new HttpError(409, 'duplicate_waitlist_request');
        const entry = (await db.query(
          `INSERT INTO waitlist_entries
            (tenant_id, lead_id, customer_name, customer_phone, customer_name_encrypted, customer_phone_encrypted,
             customer_phone_lookup_hash, service_ids, service_names, preferred_date, preferred_time, note, customer_language)
           VALUES (app.current_tenant_id(), $1, NULL, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, created_at, lead_id`,
          [
            leadId,
            encryptCustomerPii(req.tenantId, 'waitlist_entries', 'customer_name', input.customer_name || null),
            encryptCustomerPii(req.tenantId, 'waitlist_entries', 'customer_phone', input.customer_phone),
            phoneLookupHash,
            services.map((service) => service.id), services.map((service) => service.name), input.preferred_date,
            input.preferred_time ?? null, input.note || null, input.language,
          ],
        )).rows[0];
        await recordBusinessActivity(db, {
          eventType: 'waitlist_requested', actor: 'customer', origin: 'website',
          timezone: business.timezone, waitlistEntryId: entry.id,
          serviceName: services.map((service) => service.name).join(' + '),
          idempotencyKey: 'waitlist:' + entry.id + ':requested',
        });
        const pushCapabilityToken = await issuePushCapability(db, req.tenantId, 'waitlist', entry.id);
        const pushEventId = await enqueuePushEvent(db, req.tenantId, {
          audience: 'seller',
          eventType: 'seller.waitlist_created',
          targetType: 'waitlist',
          targetId: entry.id,
          payload: { title: 'BTime', body: 'לקוח הצטרף לרשימת המתנה', url: '/account' },
        });
        return { ...entry, push_capability_token: pushCapabilityToken, push_event_id: pushEventId };
      });
      const response = result as Record<string, unknown>;
      const pushEventId = typeof response.push_event_id === 'string' ? response.push_event_id : null;
      delete response.push_event_id;
      if (pushEventId) await dispatchPushEventAfterCommit(req.tenantId, pushEventId, req.log);
      return reply.code(201).send({ ...response, message: 'waitlist_request_received' });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new HttpError(409, 'duplicate_waitlist_request', 'כבר קיימת בקשה פעילה עם אותם פרטים.');
      }
      throw error;
    }
  });
};

export const manageWaitlistRoutes: FastifyPluginAsync = async (app) => {
  app.get('/waitlist', async (req) => {
    const query = z.object({
      status: WaitlistStatus.optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).max(10000).default(0),
    }).parse(req.query);
    return withTenant(req.tenantId, async (db) => {
      const business = (await db.query(
        'SELECT timezone FROM businesses WHERE id = app.current_tenant_id()',
      )).rows[0];
      if (!business) throw new HttpError(404, 'not_found');
      const result = await db.query(
        `SELECT w.id, w.customer_name AS customer_name_legacy, w.customer_phone AS customer_phone_legacy,
                w.customer_name_encrypted, w.customer_phone_encrypted, w.service_ids, w.service_names, w.preferred_date,
                w.preferred_time, w.note, w.status, w.created_at, w.updated_at,
                w.appointment_id, a.start_at AS appointment_start_at,
                count(*) OVER()::int AS total
           FROM waitlist_entries w
           LEFT JOIN appointments a ON a.id = w.appointment_id AND a.tenant_id = w.tenant_id
          WHERE ($1::text IS NULL OR w.status = $1)
          ORDER BY w.created_at DESC, w.id DESC
          LIMIT $2 OFFSET $3`,
        [query.status ?? null, query.limit, query.offset],
      );
      return {
        timezone: business.timezone,
        total: result.rows[0] ? Number(result.rows[0].total) : 0,
        limit: query.limit,
        offset: query.offset,
        entries: result.rows.map(({ total: _total, customer_name_legacy, customer_phone_legacy, customer_name_encrypted, customer_phone_encrypted, ...entry }) => ({
          ...entry,
          customer_name: decryptCustomerPii(req.tenantId, 'waitlist_entries', 'customer_name', customer_name_encrypted, customer_name_legacy),
          customer_phone: decryptCustomerPii(req.tenantId, 'waitlist_entries', 'customer_phone', customer_phone_encrypted, customer_phone_legacy),
        })),
      };
    });
  });

  app.patch('/waitlist/:id', async (req) => {
    const id = idFrom(req);
    const input = z.object({ status: z.enum(['waiting', 'rejected', 'scheduled_without_booking']), notify_customer: z.boolean().optional() }).strict().parse(req.body);
    const result = await withTenant(req.tenantId, async (db) => {
      const exists = await db.query(
        'SELECT status, appointment_id, service_names FROM waitlist_entries WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!exists.rowCount) throw new HttpError(404, 'not_found');
      if (exists.rows[0].status === 'closed' || exists.rows[0].appointment_id) {
        throw new HttpError(409, 'waitlist_already_scheduled', 'בקשה שכבר שובצה ביומן מנוהלת דרך התור עצמו.');
      }
      const previousStatus = exists.rows[0].status as string;
      const updated = await db.query(
        'UPDATE waitlist_entries SET status = $1, updated_at = now() WHERE id = $2 RETURNING id, status, appointment_id, updated_at',
        [input.status, id],
      );
      if (input.status !== previousStatus && (input.status === 'rejected' || input.status === 'scheduled_without_booking')) {
        const timezone = (await db.query('SELECT timezone FROM businesses WHERE id = app.current_tenant_id()')).rows[0]?.timezone;
        if (!timezone) throw new HttpError(404, 'not_found');
        await recordBusinessActivity(db, {
          eventType: input.status === 'rejected' ? 'waitlist_rejected' : 'waitlist_closed_without_booking',
          actor: 'business', origin: 'website', timezone, waitlistEntryId: id,
          serviceName: Array.isArray(exists.rows[0].service_names) ? exists.rows[0].service_names.join(' + ') : '',
          idempotencyKey: 'waitlist:' + id + ':' + input.status,
        });
      }
      let communicationQueued = false;
      if (input.status === 'rejected' && previousStatus !== 'rejected' && input.notify_customer !== false) {
        const entry = (await db.query(
          `SELECT customer_name, customer_phone, customer_name_encrypted, customer_phone_encrypted,
                  customer_language, preferred_date, preferred_time
             FROM waitlist_entries WHERE id = $1`, [id],
        )).rows[0];
        const business = (await db.query(
          'SELECT name FROM businesses WHERE id = app.current_tenant_id()',
        )).rows[0];
        const recipientPhone = decryptCustomerPii(req.tenantId, 'waitlist_entries', 'customer_phone', entry.customer_phone_encrypted, entry.customer_phone);
        if (recipientPhone && business) {
          const language = (entry.customer_language ?? 'he') as 'he' | 'en' | 'ru';
          const preferredDate = entry.preferred_date instanceof Date
            ? entry.preferred_date.toISOString().slice(0, 10)
            : String(entry.preferred_date).slice(0, 10);
          const sms = buildAppointmentSms('waitlist_rejected', {
            language, businessName: business.name,
            localDate: preferredDate.split('-').reverse().join('/'),
            localTime: entry.preferred_time ? String(entry.preferred_time).slice(0, 5) : '',
          });
          communicationQueued = await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
            channel: 'sms', appointmentId: null, eventType: 'waitlist_rejected',
            idempotencyKey: 'waitlist:' + id + ':waitlist_rejected',
            language, recipientPhone, messageText: sms.text, smsLength: sms.length,
          });
        }
      }
      return { updated: updated.rows[0], communicationQueued };
    });
    if (result.communicationQueued) void dispatchCommunicationOutboxAfterCommit(req.tenantId);
    return result.updated;
  });
  app.post('/waitlist/:id/schedule', async (req, reply) => {
    const id = idFrom(req);
    const input = z.object({
      start_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/),
      notify_customer: z.boolean().optional(),
    }).strict().parse(req.body);
    if (!isValidCalendarDate(input.start_at.slice(0, 10))) throw new HttpError(400, 'invalid_appointment_time');

    try {
      const result = await withTenant(req.tenantId, async (db) => {
        const entry = (await db.query(
          'SELECT * FROM waitlist_entries WHERE id = $1 FOR UPDATE',
          [id],
        )).rows[0];
        if (!entry) throw new HttpError(404, 'not_found');
        if (entry.appointment_id || entry.status === 'closed') {
          throw new HttpError(409, 'waitlist_already_scheduled', 'כבר קיים תור המשויך לבקשה זו.');
        }
        if (entry.status !== 'waiting') {
          throw new HttpError(409, 'waitlist_not_active', 'ניתן לשבץ רק בקשה שממתינה לטיפול.');
        }

        const business = (await db.query(
          'SELECT name, timezone, config, slug FROM businesses WHERE id = app.current_tenant_id()',
        )).rows[0];
        if (!business) throw new HttpError(404, 'not_found');

        const services = (await db.query(
          `SELECT id, name, kind, appointment_duration_minutes
             FROM products
            WHERE id = ANY($1::uuid[]) AND is_active = true
            ORDER BY id
            FOR SHARE`,
          [entry.service_ids],
        )).rows;
        if (services.length !== entry.service_ids.length ||
            services.some((service) => service.kind !== 'service')) {
          throw new HttpError(409, 'waitlist_services_unavailable', 'אחד השירותים בבקשה אינו זמין עוד לשיבוץ.');
        }

        const duration = services.reduce(
          (sum, service) => sum + (service.appointment_duration_minutes ?? 30),
          0,
        );
        const validationError = validateAppointmentSelection({
          needsAppointment: true,
          appointmentAt: input.start_at,
          durationMinutes: duration,
          openingHoursDays: business.config?.opening_hours?.days,
          timezone: business.timezone,
          requireQuarterHour: false,
          ignoreOpeningHours: true,
        });
        if (validationError) throw new HttpError(400, validationError);

        // Seller-confirmed waitlist scheduling intentionally ignores explicit calendar blocks.
        // Existing reserved appointments are still protected by the appointments overlap constraint.

        const serviceNames = services.map((service) => service.name);
        const waitlistPhone = decryptCustomerPii(req.tenantId, 'waitlist_entries', 'customer_phone', entry.customer_phone_encrypted, entry.customer_phone);
        const appointment = (await db.query(
`INSERT INTO appointments
             (tenant_id, lead_id, service_id, service_name, service_items_snapshot, customer_phone, customer_phone_encrypted, customer_language, start_at, end_at, source, status)
           VALUES
             (app.current_tenant_id(), $1, $2, $3, $4::jsonb, NULL, $5, $6,
              ($7::timestamp AT TIME ZONE $8),
              (($7::timestamp AT TIME ZONE $8) + ($9::int * interval '1 minute')),
              'manual', 'reserved')
           RETURNING id, start_at, end_at, status`,
          [
            entry.lead_id ?? null,
            services.length === 1 ? services[0].id : null,
            serviceNames.join(' + '),
            JSON.stringify(services.map((service) => ({ product_id: service.id, quantity: 1 }))),
            encryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', waitlistPhone),
            entry.customer_language ?? 'he',
            input.start_at,
            business.timezone,
            duration,
          ],
        )).rows[0];

        await recordBusinessActivity(db, {
          eventType: 'appointment_booked_from_waitlist', actor: 'business', origin: 'waitlist',
          timezone: business.timezone, appointmentId: appointment.id, waitlistEntryId: id,
          serviceName: serviceNames.join(' + '),
          idempotencyKey: 'appointment:' + appointment.id + ':booked:waitlist',
        });
        await recordBusinessActivity(db, {
          eventType: 'waitlist_converted', actor: 'business', origin: 'waitlist',
          timezone: business.timezone, appointmentId: appointment.id, waitlistEntryId: id,
          serviceName: serviceNames.join(' + '),
          idempotencyKey: 'waitlist:' + id + ':converted',
        });
        const customerLanguage = entry.customer_language ?? 'he';
        // A scheduled appointment always gets its own management link; SMS is optional.
        const access = createCustomerAppointmentAccessToken();
        const managementUrl = `${env.PUBLIC_BASE_URL?.replace(/\/+$/, '') ?? ''}/t/${business.slug}/${access.token}`;
        await db.query(
          `INSERT INTO customer_appointment_access
             (tenant_id, appointment_id, token_hash, language, expires_at)
           SELECT app.current_tenant_id(), $1, $2, $3, end_at + interval '90 days' FROM appointments WHERE id = $1`,
          [appointment.id, access.tokenHash, customerLanguage],
        );
        if (waitlistPhone && input.notify_customer !== false) {
          const profile = business.config?.business_profile ?? {};
          const address = profile.show_address
            ? [profile.street_address, profile.city].filter((part) => typeof part === 'string' && part.trim()).join(', ')
            : '';
          const customerName = decryptCustomerPii(req.tenantId, 'waitlist_entries', 'customer_name', entry.customer_name_encrypted, entry.customer_name);
          const sms = buildAppointmentSms('appointment_confirmation', {
            language: customerLanguage, businessName: business.name, customerName,
            serviceName: serviceNames.join(' + '),
            localDate: input.start_at.slice(8, 10) + '/' + input.start_at.slice(5, 7),
            localTime: input.start_at.slice(11, 16), address, managementUrl,
          });
          await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
            channel: 'sms', appointmentId: appointment.id, eventType: 'appointment_confirmation',
            idempotencyKey: 'appointment:' + appointment.id + ':appointment_confirmation:created',
            language: customerLanguage, recipientPhone: waitlistPhone,
            messageText: sms.text, managementUrl, smsLength: sms.length,
          });
        }
        await db.query(
          "UPDATE waitlist_entries SET status = 'closed', appointment_id = $1, updated_at = now() WHERE id = $2",
          [appointment.id, id],
        );
        await db.query(
          "UPDATE public.push_target_link_capabilities SET target_type = 'appointment', target_id = $1 " +
          "WHERE tenant_id = app.current_tenant_id() AND target_type = 'waitlist' AND target_id = $2",
          [appointment.id, id],
        );
        await db.query(
          "UPDATE public.push_subscription_targets SET target_type = 'appointment', target_id = $1 " +
          "WHERE tenant_id = app.current_tenant_id() AND target_type = 'waitlist' AND target_id = $2",
          [appointment.id, id],
        );
        const pushEventId = await enqueuePushEvent(db, req.tenantId, {
          audience: 'customer',
          eventType: 'customer.waitlist_scheduled',
          targetType: 'appointment',
          targetId: appointment.id,
          payload: { title: 'BTime', body: 'יש עדכון לגבי רשימת ההמתנה שלך', url: '/biz/' + business.slug },
        });
        return { ...appointment, service_name: serviceNames.join(' + '), customer_management_url: managementUrl, message: 'waitlist_scheduled', push_event_id: pushEventId };
      });
      void processGoogleCalendarJobs(req.tenantId, 5).catch((error) =>
        req.log.warn({ err: error }, 'Google Calendar sync after waitlist scheduling failed'));
      const response = result as Record<string, unknown>;
      const pushEventId = typeof response.push_event_id === 'string' ? response.push_event_id : null;
      delete response.push_event_id;
      void dispatchCommunicationOutboxAfterCommit(req.tenantId);
      if (pushEventId) await dispatchPushEventAfterCommit(req.tenantId, pushEventId, req.log);
      return reply.code(201).send(response);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23P01' || code === '23505') {
        throw new HttpError(409, 'slot_taken', 'המועד כבר נתפס. בחרו שעה אחרת.');
      }
      throw error;
    }
  });

  app.delete('/waitlist/:id', async (req, reply) => {
    const id = idFrom(req);
    return withTenant(req.tenantId, async (db) => {
      await db.query(
        "UPDATE public.push_target_link_capabilities SET revoked_at = COALESCE(revoked_at, now()) " +
        "WHERE tenant_id = app.current_tenant_id() AND target_type = 'waitlist' AND target_id = $1",
        [id],
      );
      await db.query(
        "UPDATE public.push_subscription_targets SET revoked_at = COALESCE(revoked_at, now()) " +
        "WHERE tenant_id = app.current_tenant_id() AND target_type = 'waitlist' AND target_id = $1",
        [id],
      );
      const result = await db.query('DELETE FROM waitlist_entries WHERE id = $1 RETURNING id', [id]);
      if (!result.rowCount) throw new HttpError(404, 'not_found');
      return reply.code(204).send();
    });
  });
};
