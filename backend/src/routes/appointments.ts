import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { withTenant } from '../db';
import { env } from '../config';
import { HttpError } from '../errors';
import { normalizeILPhone } from '../util';
import { hasConfiguredOpeningHours, isServiceDurationStartAllowed, validateAppointmentSelection, validateCalendarDateRange } from '../appointmentRules';
import { loadBusyMinuteRanges } from '../appointmentAvailability';
import { processGoogleCalendarJobs } from '../googleCalendarService';
import { cleanupDeletedAppointmentPushTargets, dispatchPushEventAfterCommit, enqueuePushEvent } from '../pushService';
import { decryptCustomerPii, encryptCustomerPii } from '../customerPiiCrypto';
import { createCustomerAppointmentAccessToken } from '../customerAppointmentAccess';
import { buildAppointmentSms } from '../smsTemplates';
import { supersedePendingAppointmentCommunicationsBestEffort, writeAuthorizedCommunicationBestEffort } from '../communicationOutbox';
import { cancelCommunicationDispatchJobsBestEffort, dispatchCommunicationOutboxAfterCommit } from '../communicationQueue';
import { recordBusinessActivity, type BusinessActivityOrigin } from '../businessActivity';
import { scheduleAppointmentReminder } from '../appointmentReminderScheduling';


const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/);
const phoneInput = z.string().trim().min(1).max(40).transform((value, ctx) => {
  const phone = normalizeILPhone(value);
  if (!phone) { ctx.addIssue({ code: 'custom', message: 'invalid_il_phone' }); return z.NEVER; }
  return phone;
});
const phoneRequired = phoneInput;
const ManualAppointmentInput = z.object({
  service_id: z.string().uuid(),
  customer_name: z.string().trim().max(100).optional().transform((value) => value || undefined),
  customer_phone: phoneRequired,
  start_at: localDateTime,
  notify_customer: z.boolean().default(false),
}).strict();
const AppointmentPatchInput = z.object({
  service_id: z.string().uuid().optional(),
  customer_phone: phoneInput.optional(),
  start_at: localDateTime.optional(),
  status: z.enum(['reserved', 'cancelled']).optional(),
  notify_customer: z.boolean().optional(),
}).strict().refine((value) => value.service_id !== undefined || value.customer_phone !== undefined || value.start_at !== undefined || value.status !== undefined, { message: 'empty_patch' });
const BlockInput = z.object({
  start_at: localDateTime,
  end_at: localDateTime,
  reason: z.string().trim().max(300).optional().transform((v) => v || null),
}).strict();

function idFrom(req: { params: unknown }): string {
  const id = (req.params as { id: string }).id;
  if (!UUID_RE.test(id)) throw new HttpError(404, 'not_found');
  return id;
}

function validateSlot(args: {
  startAt: string; duration: number; bufferMinutes?: number; openingHours: unknown; timezone: string;
}) {
  const error = validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: args.startAt,
    durationMinutes: args.duration,
    bufferMinutes: args.bufferMinutes ?? 0,
    openingHoursDays: args.openingHours as Record<string, unknown> | null,
    timezone: args.timezone,
  });
  if (error) throw new HttpError(400, error);
}

function slotConflict(error: unknown): never | void {
  const code = (error as { code?: string }).code;
  if (code === '23P01' || code === '23505') throw new HttpError(409, 'slot_taken', 'המועד כבר נתפס. בחרו שעה אחרת.');
}

export const appointmentRoutes: FastifyPluginAsync = async (app) => {
  // Calendar reads are read-only; retention cleanup runs only through the central scheduled worker.
  app.get('/appointments', async (req) => {
    const query = z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).strict().refine((value) => Boolean(value.date) !== Boolean(value.from || value.to), { message: 'provide_date_or_range' })
      .refine((value) => !value.from || !value.to || value.from <= value.to, { message: 'invalid_date_range' })
      .parse(req.query);
    const from = query.date ?? query.from!;
    const to = query.date ?? query.to!;
    if (!query.date && (!query.from || !query.to)) throw new HttpError(400, 'invalid_date_range');

    // The calendar's month view requests a maximum 42-day grid.
    const rangeError = validateCalendarDateRange(from, to, 42);
    if (rangeError) throw new HttpError(400, rangeError);
    return withTenant(req.tenantId, async (db) => {
      const biz = (await db.query('SELECT timezone FROM businesses WHERE id = app.current_tenant_id()')).rows[0];
      if (!biz) throw new HttpError(404, 'not_found');
      const appointments = (await db.query(
        `SELECT a.id, a.service_id, a.service_name, a.customer_name AS customer_name_legacy,
                a.customer_name_encrypted, a.customer_phone AS customer_phone_legacy,
                a.customer_phone_encrypted,
                to_char(a.start_at AT TIME ZONE $3, 'YYYY-MM-DD"T"HH24:MI') AS start_at,
                to_char(a.end_at AT TIME ZONE $3, 'YYYY-MM-DD"T"HH24:MI') AS end_at,
                a.appointment_buffer_minutes_snapshot, a.source, a.status, a.cancelled_by, a.created_at
           FROM appointments a
          WHERE a.start_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE $3)
            AND a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute') > ($1::date::timestamp AT TIME ZONE $3)
            AND a.status = 'reserved'
          ORDER BY a.start_at`,
        [from, to, biz.timezone],
      )).rows;
      const blocks = (await db.query(
        `SELECT id,
                to_char(start_at AT TIME ZONE $3, 'YYYY-MM-DD"T"HH24:MI') AS start_at,
                to_char(end_at AT TIME ZONE $3, 'YYYY-MM-DD"T"HH24:MI') AS end_at,
                reason
           FROM appointment_blocks
          WHERE start_at < (($2::date + interval '1 day')::timestamp AT TIME ZONE $3)
            AND end_at > ($1::date::timestamp AT TIME ZONE $3)
          ORDER BY start_at`,
        [from, to, biz.timezone],
      )).rows;
      const decryptedAppointments = appointments.map(({ customer_name_legacy, customer_name_encrypted, customer_phone_legacy, customer_phone_encrypted, ...appointment }) => ({
        ...appointment,
        customer_name: decryptCustomerPii(req.tenantId, 'appointments', 'customer_name', customer_name_encrypted, customer_name_legacy),
        customer_phone: decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', customer_phone_encrypted, customer_phone_legacy),
      }));
      return { date: from, from, to, timezone: biz.timezone, appointments: decryptedAppointments, blocks };
    });
  });

  // Create an appointment manually from the seller calendar; it does not create a lead.
  app.post('/appointments', async (req, reply) => {
    const input = ManualAppointmentInput.parse(req.body);
    try {
      const appointment = await withTenant(req.tenantId, async (db) => {
        const biz = (await db.query(
          'SELECT name, slug, timezone, config FROM businesses WHERE id = app.current_tenant_id()',
        )).rows[0];
        const service = (await db.query(
          `SELECT id, name, kind, appointment_duration_minutes, appointment_buffer_minutes
             FROM products WHERE id = $1 AND is_active = true FOR SHARE`,
          [input.service_id],
        )).rows[0];
        if (!biz) throw new HttpError(404, 'not_found');
        if (!service || service.kind !== 'service') throw new HttpError(400, 'invalid_service');
        const duration = service.appointment_duration_minutes ?? 30;
        const bufferMinutes = service.appointment_buffer_minutes ?? 0;
        validateSlot({ startAt: input.start_at, duration, bufferMinutes, openingHours: biz.config?.opening_hours?.days, timezone: biz.timezone });
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended(app.current_tenant_id()::text, 724110))");
        const openingDays = biz.config?.opening_hours?.days;
        if (hasConfiguredOpeningHours(openingDays)) {
          const busyByDate = await loadBusyMinuteRanges(db, input.start_at.slice(0, 10), input.start_at.slice(0, 10), biz.timezone);
          if (!isServiceDurationStartAllowed(input.start_at, openingDays, duration, bufferMinutes, busyByDate.get(input.start_at.slice(0, 10)) ?? [])) {
            throw new HttpError(400, 'invalid_appointment_time');
          }
        }
        const conflict = await db.query(
          `SELECT EXISTS (
             SELECT 1 FROM appointments a
              WHERE a.status = 'reserved'
                AND tstzrange(a.start_at, a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute'), '[)') &&
                    tstzrange(($1::timestamp AT TIME ZONE $2),
                      (($1::timestamp AT TIME ZONE $2) + (($3::int + $4::int) * interval '1 minute')), '[)')
           ) OR EXISTS (
             SELECT 1 FROM appointment_blocks b
              WHERE tstzrange(b.start_at, b.end_at, '[)') &&
                    tstzrange(($1::timestamp AT TIME ZONE $2),
                      (($1::timestamp AT TIME ZONE $2) + (($3::int + $4::int) * interval '1 minute')), '[)')
           ) AS conflicted`,
          [input.start_at, biz.timezone, duration, bufferMinutes],
        );
        if (conflict.rows[0]?.conflicted === true) throw new HttpError(409, 'slot_taken', 'המועד כבר תפוס. בחרו שעה אחרת.');
        const appointment = (await db.query(
          `INSERT INTO appointments
             (tenant_id, service_id, service_name, service_items_snapshot, customer_name, customer_name_encrypted, customer_phone, customer_phone_encrypted, customer_language, start_at, end_at, appointment_buffer_minutes_snapshot, source, status)
           VALUES
             (app.current_tenant_id(), $1, $2, $3::jsonb, NULL, $4, NULL, $5, $6,
              ($7::timestamp AT TIME ZONE $8),
              (($7::timestamp AT TIME ZONE $8) + ($9::int * interval '1 minute')),
              $10, 'manual', 'reserved')
           RETURNING id, service_id, service_name, customer_name, customer_name_encrypted, customer_phone, customer_phone_encrypted, start_at, end_at, source, status`,
          [service.id, service.name, JSON.stringify([{ product_id: service.id, quantity: 1 }]),
            encryptCustomerPii(req.tenantId, 'appointments', 'customer_name', input.customer_name),
            encryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', input.customer_phone),
            ['he', 'en', 'ru'].includes(biz.config?.storefront_language) ? biz.config.storefront_language : 'he',
            input.start_at, biz.timezone, duration, bufferMinutes],
        )).rows[0];
        await recordBusinessActivity(db, {
          eventType: 'appointment_created_manually', actor: 'business', origin: 'manual',
          timezone: biz.timezone, appointmentId: appointment.id, serviceName: service.name,
          idempotencyKey: 'appointment:' + appointment.id + ':created:manual',
        });
        const customerLanguage = ['he', 'en', 'ru'].includes(biz.config?.storefront_language) ? biz.config.storefront_language : 'he';
        // The personal appointment link exists independently of SMS eligibility.
        const access = createCustomerAppointmentAccessToken();
        const managementUrl = `${env.PUBLIC_BASE_URL?.replace(/\/+$/, '') ?? ''}/t/${biz.slug}/${access.token}`;
        await db.query(
          `INSERT INTO customer_appointment_access (tenant_id, appointment_id, token_hash, language, expires_at)
           SELECT app.current_tenant_id(), $1, $2, $3, end_at + interval '90 days' FROM appointments WHERE id = $1`,
          [appointment.id, access.tokenHash, customerLanguage],
        );
        if (input.customer_phone && input.notify_customer) {
          const sms = buildAppointmentSms('appointment_confirmation', {
            language: customerLanguage, businessName: biz.name, customerName: input.customer_name ?? null, serviceName: service.name,
            localDate: input.start_at.slice(8, 10) + '/' + input.start_at.slice(5, 7),
            localTime: input.start_at.slice(11, 16), managementUrl,
          });
          await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
            channel: 'sms', appointmentId: appointment.id, eventType: 'appointment_confirmation',
            idempotencyKey: 'appointment:' + appointment.id + ':appointment_confirmation:created',
            language: customerLanguage, recipientPhone: input.customer_phone,
            messageText: sms.text, managementUrl, smsLength: sms.length,
          });
        }
        await scheduleAppointmentReminder(db, req.tenantId, appointment.id);
        const { customer_name_encrypted, customer_phone_encrypted, ...safeAppointment } = appointment;
        return { ...safeAppointment,
          customer_name: decryptCustomerPii(req.tenantId, 'appointments', 'customer_name', customer_name_encrypted, appointment.customer_name),
          customer_phone: decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', customer_phone_encrypted, appointment.customer_phone), customer_management_url: managementUrl };
      });
      void dispatchCommunicationOutboxAfterCommit(req.tenantId);
      void processGoogleCalendarJobs(req.tenantId, 5).catch((error) => req.log.warn({ err: error }, 'Google Calendar sync after appointment create failed'));
      return reply.code(201).send(appointment);
    } catch (error) { slotConflict(error); throw error; }
  });

  app.patch('/appointments/:id', async (req) => {
    const id = idFrom(req);
    const patch = AppointmentPatchInput.parse(req.body);
    try {
      const updateResult = await withTenant(req.tenantId, async (db) => {
        const current = (await db.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!current) throw new HttpError(404, 'not_found');
        const biz = (await db.query(
          'SELECT name, timezone, config FROM businesses WHERE id = app.current_tenant_id()',
        )).rows[0];
        if (!biz) throw new HttpError(404, 'not_found');
        const serviceId = patch.service_id ?? current.service_id;
        const service = serviceId ? (await db.query(
          'SELECT id, name, kind, appointment_duration_minutes, appointment_buffer_minutes FROM products WHERE id = $1 AND is_active = true FOR SHARE',
          [serviceId],
        )).rows[0] : null;
        if ((!service || service.kind !== 'service') && patch.status === 'cancelled' && !patch.service_id && !patch.start_at) {
          const cancelled = await db.query(
            "UPDATE appointments SET status = 'cancelled', cancelled_by = 'seller', status_changed_at = now() WHERE id = $1 AND status IS DISTINCT FROM 'cancelled' RETURNING id, service_id, service_name, customer_name, customer_name_encrypted, customer_phone, customer_phone_encrypted, start_at, end_at, source, status, cancelled_by, xmin::text AS event_version",
            [id],
          );
          let pushEventId: string | null = null;
          if (cancelled.rows[0]) {
            const waitlistOrigin = await db.query(
              "SELECT EXISTS (SELECT 1 FROM waitlist_entries WHERE appointment_id = $1) OR " +
              "EXISTS (SELECT 1 FROM public.push_target_link_capabilities WHERE tenant_id = app.current_tenant_id() " +
              "AND target_type = 'appointment' AND target_id = $1) AS found",
              [id],
            );
            await recordBusinessActivity(db, {
              eventType: 'appointment_cancelled_by_business', actor: 'business',
              origin: current.source === 'website' ? 'website' : waitlistOrigin.rows[0]?.found ? 'waitlist' : 'manual',
              timezone: biz.timezone, appointmentId: id, serviceName: cancelled.rows[0].service_name,
              idempotencyKey: 'appointment:' + id + ':cancelled:business:' + String(cancelled.rows[0].event_version),
            });
            const eligible = current.source === 'website' || waitlistOrigin.rows[0]?.found === true;
            if (eligible) {
              const business = (await db.query('SELECT slug FROM businesses WHERE id = app.current_tenant_id()')).rows[0];
              pushEventId = await enqueuePushEvent(db, req.tenantId, {
                audience: 'customer', eventType: 'customer.appointment_cancelled',
                targetType: 'appointment', targetId: id,
                payload: { title: 'BTime', body: 'התור שלך בוטל', url: '/biz/' + business.slug },
              });
            }
          }
          const cancelledAppointment = cancelled.rows[0] ?? current;
          const supersededCommunicationIds = cancelled.rows[0]
            ? await supersedePendingAppointmentCommunicationsBestEffort(db, id)
            : [];
          if (cancelled.rows[0] && patch.notify_customer === true) {
            const phone = decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', current.customer_phone_encrypted, current.customer_phone);
            if (phone) {
              const local = (await db.query(
                'SELECT to_char($1::timestamptz AT TIME ZONE $2, \'YYYY-MM-DD"T"HH24:MI\') AS value',
                [current.start_at, biz.timezone],
              )).rows[0].value as string;
              const sms = buildAppointmentSms('appointment_cancelled', {
                language: current.customer_language ?? 'he', businessName: biz.name,
                localDate: local.slice(8, 10) + '/' + local.slice(5, 7), localTime: local.slice(11, 16),
              });
              await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
                channel: 'sms', appointmentId: id, eventType: 'appointment_cancelled',
                idempotencyKey: 'appointment:' + id + ':appointment_cancelled:' + String(cancelled.rows[0].event_version),
                language: current.customer_language ?? 'he', recipientPhone: phone,
                messageText: sms.text, smsLength: sms.length,
              });
}
          }
          const { customer_name_encrypted, customer_phone_encrypted, ...safeCancelledAppointmentWithVersion } = cancelledAppointment;
          const safeCancelledAppointment = Object.fromEntries(Object.entries(safeCancelledAppointmentWithVersion).filter(([key]) => key !== 'event_version'));
          return {
            appointment: {
              ...safeCancelledAppointment,
              customer_name: decryptCustomerPii(req.tenantId, 'appointments', 'customer_name', customer_name_encrypted, cancelledAppointment.customer_name),
              customer_phone: decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', customer_phone_encrypted, cancelledAppointment.customer_phone),
            },
            push_event_id: pushEventId,
            superseded_communication_ids: supersededCommunicationIds,
          };
        }
        const isMultiServiceAppointment = !service && current.service_id === null && !patch.service_id;
        if ((!service || service.kind !== 'service') && !isMultiServiceAppointment) throw new HttpError(400, 'invalid_service');
        const startAt = patch.start_at ?? (await db.query(
          'SELECT to_char($1::timestamptz AT TIME ZONE $2, \'YYYY-MM-DD"T"HH24:MI\') AS value',
          [current.start_at, biz.timezone],
        )).rows[0].value;
        const preservedDuration = Math.round((new Date(current.end_at).getTime() - new Date(current.start_at).getTime()) / 60_000);
        const duration = service?.appointment_duration_minutes ?? (isMultiServiceAppointment ? preservedDuration : 30);
        const bufferMinutes = patch.service_id !== undefined && patch.service_id !== current.service_id
          ? (service?.appointment_buffer_minutes ?? 0)
          : (current.appointment_buffer_minutes_snapshot ?? 0);
        const serviceName = service?.name ?? current.service_name;
        const status = patch.status ?? current.status;
        const schedulingChanged = patch.start_at !== undefined ||
          (patch.service_id !== undefined && patch.service_id !== current.service_id) ||
          current.status !== 'reserved';
        if (status === 'reserved' && schedulingChanged) {
          validateSlot({
            startAt, duration, bufferMinutes, openingHours: biz.config?.opening_hours?.days, timezone: biz.timezone,
          });
        }

        // Serialize every reserved-time mutation with public/manual booking and block creation.
        // The buffer participates in both the candidate and existing appointment ranges.
        if (status === 'reserved') {
          await db.query(
            "SELECT pg_advisory_xact_lock(hashtextextended(app.current_tenant_id()::text, 724110))",
          );
          const openingDays = biz.config?.opening_hours?.days;
          if (schedulingChanged && hasConfiguredOpeningHours(openingDays)) {
            const busyByDate = await loadBusyMinuteRanges(db, startAt.slice(0, 10), startAt.slice(0, 10), biz.timezone, id);
            if (!isServiceDurationStartAllowed(startAt, openingDays, duration, bufferMinutes, busyByDate.get(startAt.slice(0, 10)) ?? [])) {
              throw new HttpError(400, 'invalid_appointment_time');
            }
          }
          const blocked = await db.query(
            `SELECT EXISTS (
               SELECT 1 FROM appointment_blocks
                WHERE tstzrange(start_at, end_at, '[)') &&
                      tstzrange(
                        ($1::timestamp AT TIME ZONE $3),
                        (($1::timestamp AT TIME ZONE $3) + (($2::int + $4::int) * interval '1 minute')),
                        '[)'
                      )
             ) AS blocked`,
            [startAt, duration, biz.timezone, bufferMinutes],
          );
          if (blocked.rows[0]?.blocked) throw new HttpError(409, 'appointment_blocked');
          const conflict = await db.query(
            `SELECT EXISTS (
               SELECT 1 FROM appointments a
                WHERE a.id <> $5 AND a.status = 'reserved'
                  AND tstzrange(a.start_at, a.end_at + (a.appointment_buffer_minutes_snapshot * interval '1 minute'), '[)') &&
                      tstzrange(
                        ($1::timestamp AT TIME ZONE $3),
                        (($1::timestamp AT TIME ZONE $3) + (($2::int + $4::int) * interval '1 minute')),
                        '[)'
                      )
             ) AS conflicted`,
            [startAt, duration, biz.timezone, bufferMinutes, id],
          );
          if (conflict.rows[0]?.conflicted) throw new HttpError(409, 'slot_taken');
        }
        const oldStartAt = (await db.query(
          'SELECT to_char($1::timestamptz AT TIME ZONE $2, \'YYYY-MM-DD"T"HH24:MI\') AS value',
          [current.start_at, biz.timezone],
        )).rows[0].value as string;
        const phoneWasPatched = patch.customer_phone !== undefined;
        const currentPhone = phoneWasPatched
          ? decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', current.customer_phone_encrypted, current.customer_phone)
          : null;
        const nextPhone = phoneWasPatched ? patch.customer_phone! : currentPhone;
        const nextLegacyPhone = phoneWasPatched ? null : current.customer_phone;
        const nextEncryptedPhone = phoneWasPatched
          ? encryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', nextPhone)
          : current.customer_phone_encrypted ?? null;
        const nextServiceId = service?.id ?? null;
        const customerRelevantChange = nextServiceId !== current.service_id || serviceName !== current.service_name ||
          startAt !== oldStartAt || status !== current.status;
        const updated = await db.query(
          'UPDATE appointments SET service_id = $1, service_name = $2, customer_phone = $3, customer_phone_encrypted = $4, status_changed_at = CASE WHEN status IS DISTINCT FROM $8 THEN now() ELSE status_changed_at END, ' +
          'start_at = ($5::timestamp AT TIME ZONE $6), ' +
          'end_at = (($5::timestamp AT TIME ZONE $6) + ($7::int * interval \'1 minute\')), appointment_buffer_minutes_snapshot = $10, ' +
          "status = $8, cancelled_by = CASE WHEN $8 = 'cancelled' AND status IS DISTINCT FROM 'cancelled' THEN 'seller' WHEN $8 = 'reserved' THEN NULL ELSE cancelled_by END WHERE id = $9 " +
          'RETURNING id, service_id, service_name, customer_name, customer_name_encrypted, customer_phone, customer_phone_encrypted, start_at, end_at, source, status, cancelled_by, xmin::text AS event_version',
          [nextServiceId, serviceName, nextLegacyPhone, nextEncryptedPhone, startAt, biz.timezone, duration, status, id, bufferMinutes],
        );
        let pushEventId: string | null = null;
        const shouldNotifyCustomer = customerRelevantChange && (current.status !== 'cancelled' || status !== 'cancelled');
        const supersededCommunicationIds = shouldNotifyCustomer
          ? await supersedePendingAppointmentCommunicationsBestEffort(db, id, {
              preserveReminderForSameStart: current.status === 'reserved' && status === 'reserved' && startAt === oldStartAt,
            })
          : [];
        let activityOrigin: BusinessActivityOrigin = current.source === 'website' ? 'website' : 'manual';
        if (shouldNotifyCustomer) {
          const waitlistOrigin = await db.query(
            "SELECT EXISTS (SELECT 1 FROM waitlist_entries WHERE appointment_id = $1) AS waitlist_found, " +
            "EXISTS (SELECT 1 FROM public.push_target_link_capabilities WHERE tenant_id = app.current_tenant_id() " +
            "AND target_type = 'appointment' AND target_id = $1) AS push_found",
            [id],
          );
          if (waitlistOrigin.rows[0]?.waitlist_found === true) activityOrigin = 'waitlist';
          const eligible = current.source === 'website' || waitlistOrigin.rows[0]?.push_found === true;
          if (eligible) {
            const business = (await db.query('SELECT slug FROM businesses WHERE id = app.current_tenant_id()')).rows[0];
            pushEventId = await enqueuePushEvent(db, req.tenantId, {
              audience: 'customer',
              eventType: status === 'cancelled' && current.status !== 'cancelled' ? 'customer.appointment_cancelled' : 'customer.appointment_updated',
              targetType: 'appointment',
              targetId: id,
              payload: {
                title: 'BTime',
                body: status === 'cancelled' && current.status !== 'cancelled' ? 'התור שלך בוטל' : 'התור שלך עודכן',
                url: '/biz/' + business.slug,
              },
            });
          }
        }
        const updatedAppointment = updated.rows[0];
        if (current.status !== 'cancelled' && status === 'cancelled') {
          await recordBusinessActivity(db, {
            eventType: 'appointment_cancelled_by_business', actor: 'business',
            origin: activityOrigin,
            timezone: biz.timezone, appointmentId: id,
            idempotencyKey: 'appointment:' + id + ':cancelled:business:' + String(updatedAppointment.event_version),
          });
        } else if (current.status === 'reserved' && status === 'reserved' && startAt !== oldStartAt) {
          await recordBusinessActivity(db, {
            eventType: 'appointment_rescheduled', actor: 'business',
            origin: activityOrigin,
            timezone: biz.timezone, appointmentId: id,
            idempotencyKey: 'appointment:' + id + ':rescheduled:business:' + String(updatedAppointment.event_version),
          });
        }
        await db.query(
          "UPDATE public.customer_appointment_access SET expires_at = (SELECT end_at + interval '90 days' FROM appointments WHERE id = $1) " +
          "WHERE tenant_id = app.current_tenant_id() AND appointment_id = $1 AND revoked_at IS NULL",
          [id],
        );
        if (shouldNotifyCustomer && patch.notify_customer === true) {
          const phone = decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', updatedAppointment.customer_phone_encrypted, updatedAppointment.customer_phone);
          if (phone) {
            const smsEvent = status === 'cancelled' && current.status !== 'cancelled' ? 'appointment_cancelled' : 'appointment_updated_by_business';
            const sms = buildAppointmentSms(smsEvent, {
              language: current.customer_language ?? 'he', businessName: biz.name,
              localDate: startAt.slice(8, 10) + '/' + startAt.slice(5, 7), localTime: startAt.slice(11, 16),
            });
            await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
              channel: 'sms', appointmentId: id, eventType: smsEvent,
              idempotencyKey: 'appointment:' + id + ':' + smsEvent + ':' + String(updatedAppointment.event_version),
              language: current.customer_language ?? 'he', recipientPhone: phone,
              messageText: sms.text, smsLength: sms.length,
            });
}
        }
        if (status === 'reserved' && (current.status !== 'reserved' || startAt !== oldStartAt)) {
          await scheduleAppointmentReminder(db, req.tenantId, id, { allowDueNow: true });
        }
        const { customer_name_encrypted, customer_phone_encrypted, ...safeAppointmentWithVersion } = updatedAppointment;
        const safeAppointment = Object.fromEntries(Object.entries(safeAppointmentWithVersion).filter(([key]) => key !== 'event_version'));
        return {
          appointment: {
            ...safeAppointment,
            customer_name: decryptCustomerPii(req.tenantId, 'appointments', 'customer_name', customer_name_encrypted, updatedAppointment.customer_name),
            customer_phone: decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', customer_phone_encrypted, updatedAppointment.customer_phone),
          },
          push_event_id: pushEventId,
          superseded_communication_ids: supersededCommunicationIds,
        };
      });
      await cancelCommunicationDispatchJobsBestEffort(req.tenantId, updateResult.superseded_communication_ids ?? []);
      await dispatchCommunicationOutboxAfterCommit(req.tenantId);
      void processGoogleCalendarJobs(req.tenantId, 5).catch((error) => req.log.warn({ err: error }, 'Google Calendar sync after appointment update failed'));
      const response = updateResult as { appointment: Record<string, unknown>; push_event_id: string | null; superseded_communication_ids?: string[] };
      if (response.push_event_id) await dispatchPushEventAfterCommit(req.tenantId, response.push_event_id, req.log);
      return response.appointment;
    } catch (error) { slotConflict(error); throw error; }
  });

  app.delete('/appointments/:id', async (req, reply) => {
    const id = idFrom(req);
    const input = z.object({ notify_customer: z.boolean().optional() }).strict().parse(req.body ?? {});
    const result = await withTenant(req.tenantId, async (db) => {
      const current = (await db.query('SELECT id, source, status, service_name, customer_phone, customer_phone_encrypted, customer_language, start_at, end_at, (SELECT timezone FROM businesses WHERE id = app.current_tenant_id()) AS timezone FROM appointments WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!current) throw new HttpError(404, 'not_found');
      const waitlistOrigin = await db.query(
        "SELECT EXISTS (SELECT 1 FROM waitlist_entries WHERE appointment_id = $1) OR " +
        "EXISTS (SELECT 1 FROM public.push_target_link_capabilities WHERE tenant_id = app.current_tenant_id() " +
        "AND target_type = 'appointment' AND target_id = $1) AS found",
        [id],
      );
      const eligible = current.source === 'website' || waitlistOrigin.rows[0]?.found === true;
      if (current.status === 'reserved') {
        await recordBusinessActivity(db, {
          eventType: 'appointment_cancelled_by_business', actor: 'business',
          origin: current.source === 'website' ? 'website' : waitlistOrigin.rows[0]?.found ? 'waitlist' : 'manual',
          timezone: current.timezone, appointmentId: id, serviceName: current.service_name,
          idempotencyKey: 'appointment:' + id + ':cancelled:business:deleted',
        });
      }
      const supersededCommunicationIds = await supersedePendingAppointmentCommunicationsBestEffort(db, id);
      let pushEventId: string | null = null;
      if (current.status === 'reserved' && input.notify_customer === true) {
        const phone = decryptCustomerPii(req.tenantId, 'appointments', 'customer_phone', current.customer_phone_encrypted, current.customer_phone);
        if (phone) {
          const business = (await db.query('SELECT name, timezone FROM businesses WHERE id = app.current_tenant_id()')).rows[0];
          const local = (await db.query(
            'SELECT to_char($1::timestamptz AT TIME ZONE $2, \'YYYY-MM-DD"T"HH24:MI\') AS value',
            [current.start_at, business.timezone],
          )).rows[0].value as string;
          const language = current.customer_language ?? 'he';
          const sms = buildAppointmentSms('appointment_cancelled', {
            language, businessName: business.name,
            localDate: local.slice(8, 10) + '/' + local.slice(5, 7), localTime: local.slice(11, 16),
          });
          await writeAuthorizedCommunicationBestEffort(db, req.tenantId, {
              channel: 'sms', appointmentId: id, eventType: 'appointment_cancelled',
              idempotencyKey: 'appointment:' + id + ':appointment_cancelled:deleted',
              language, recipientPhone: phone, messageText: sms.text, smsLength: sms.length,
            });
}
      }
      if (eligible && current.status === 'reserved') {
        const business = (await db.query('SELECT slug FROM businesses WHERE id = app.current_tenant_id()')).rows[0];
        pushEventId = await enqueuePushEvent(db, req.tenantId, {
          audience: 'customer', eventType: 'customer.appointment_cancelled',
          targetType: 'appointment', targetId: id,
          payload: { title: 'BTime', body: 'התור שלך בוטל', url: '/biz/' + business.slug },
        });
      }
      await db.query(
        "UPDATE public.push_target_link_capabilities SET revoked_at = COALESCE(revoked_at, now()) " +
        "WHERE tenant_id = app.current_tenant_id() AND target_type = 'appointment' AND target_id = $1",
        [id],
      );
      await db.query(
        "UPDATE waitlist_entries SET appointment_id = NULL WHERE appointment_id = $1",
        [id],
      );
      const deleted = await db.query('DELETE FROM appointments WHERE id = $1 RETURNING id', [id]);
      if (!deleted.rowCount) throw new HttpError(404, 'not_found');
      return { ...deleted.rows[0], push_event_id: pushEventId, superseded_communication_ids: supersededCommunicationIds };
    });
    await cancelCommunicationDispatchJobsBestEffort(req.tenantId, result.superseded_communication_ids ?? []);
    void processGoogleCalendarJobs(req.tenantId, 5).catch((error) => req.log.warn({ err: error }, 'Google Calendar sync after appointment delete failed'));
    await dispatchCommunicationOutboxAfterCommit(req.tenantId);
    if (result.push_event_id) await dispatchPushEventAfterCommit(req.tenantId, result.push_event_id, req.log);
    // A hard-deleted appointment no longer needs a device-target link. Keep it
    // only while an associated Push event/delivery is still pending or processing.
    await cleanupDeletedAppointmentPushTargets(req.tenantId, id);
    return reply.code(204).send();
  });

  app.post('/appointment-blocks', async (req, reply) => {
    const input = BlockInput.parse(req.body);
    if (input.end_at <= input.start_at) throw new HttpError(400, 'invalid_block_range');
    const block = await withTenant(req.tenantId, async (db) => {
      // Serialize block creation with public customer reservations for this tenant.
      // The public reservation path takes the same transaction-scoped advisory lock.
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended(app.current_tenant_id()::text, 724110))",
      );
      const biz = (await db.query('SELECT timezone FROM businesses WHERE id = app.current_tenant_id()')).rows[0];
      if (!biz) throw new HttpError(404, 'not_found');
      const created = (await db.query(
        `INSERT INTO appointment_blocks (tenant_id, start_at, end_at, reason)
         VALUES (app.current_tenant_id(), ($1::timestamp AT TIME ZONE $3), ($2::timestamp AT TIME ZONE $3), $4)
         RETURNING id, start_at, end_at, reason`,
        [input.start_at, input.end_at, biz.timezone, input.reason],
      )).rows[0];
      const conflicts = Number((await db.query(
        `SELECT count(*)::int AS n FROM appointments
          WHERE status = 'reserved'
            AND tstzrange(start_at, end_at + (appointment_buffer_minutes_snapshot * interval '1 minute'), '[)') &&
                tstzrange(($1::timestamp AT TIME ZONE $3), ($2::timestamp AT TIME ZONE $3), '[)')`,
        [input.start_at, input.end_at, biz.timezone],
      )).rows[0].n);
      return { ...created, conflicting_appointments: conflicts };
    });
    return reply.code(201).send(block);
  });

  app.delete('/appointment-blocks/:id', async (req, reply) => {
    const id = idFrom(req);
    return withTenant(req.tenantId, async (db) => {
      const result = await db.query('DELETE FROM appointment_blocks WHERE id = $1 RETURNING id', [id]);
      if (!result.rowCount) throw new HttpError(404, 'not_found');
      return reply.code(204).send();
    });
  });
};
