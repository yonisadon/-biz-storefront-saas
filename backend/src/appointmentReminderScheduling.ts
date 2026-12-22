import type pg from 'pg';
import { decryptCustomerPii } from './customerPiiCrypto';
import { appointmentReminderDispatchWindow, appointmentReminderKey, appointmentReminderTiming, DEFAULT_APPOINTMENT_REMINDER_LEAD_MINUTES, isValidBusinessReminderLeadMinutes } from './appointmentReminderTiming';
import { writeAuthorizedCommunicationBestEffort } from './communicationOutbox';
import { buildAppointmentSms } from './smsTemplates';

type DbClient = pg.PoolClient;

/**
 * Creates a reminder intent in the normal tenant Outbox. The Relay and central
 * Worker remain responsible for delivery, authorization, quotas and provider
 * lifecycle. Existing appointments keep the lead-time snapshot stored in the
 * Outbox's dispatch_not_before timestamp.
 *
 * allowDueNow is used only after a reschedule: a reminder already inside its
 * permitted grace window can be dispatched immediately. Initial bookings made
 * inside the reminder lead window rely on their confirmation and do not get a
 * second, near-immediate reminder.
 */
export async function scheduleAppointmentReminder(
  db: DbClient,
  tenantId: string,
  appointmentId: string,
  options: { allowDueNow?: boolean } = {},
): Promise<boolean> {
  const row = (await db.query(
    `SELECT a.id, a.status, a.start_at, a.customer_phone, a.customer_phone_encrypted,
            a.customer_language, a.service_name,
            b.name AS business_name, b.timezone,
            p.enabled AS reminder_enabled, p.reminder_lead_minutes,
            to_char(a.start_at AT TIME ZONE b.timezone, 'DD/MM/YYYY') AS local_date,
            to_char(a.start_at AT TIME ZONE b.timezone, 'HH24:MI') AS local_time
       FROM public.appointments a
       JOIN public.businesses b ON b.id = app.current_tenant_id()
       LEFT JOIN public.customer_communication_preferences p
         ON p.tenant_id = app.current_tenant_id() AND p.event_type = 'appointment_reminder'
      WHERE a.id = $1 AND a.tenant_id = app.current_tenant_id()`,
    [appointmentId],
  )).rows[0] as {
    id: string; status: string; start_at: Date; customer_phone: string | null;
    customer_phone_encrypted: string | null; customer_language: string | null;
    service_name: string | null; business_name: string; timezone: string;
    reminder_enabled: boolean | null; reminder_lead_minutes: number | null;
    local_date: string; local_time: string;
  } | undefined;

  if (!row || row.status !== 'reserved' || row.reminder_enabled !== true) return false;
  const recipientPhone = decryptCustomerPii(
    tenantId, 'appointments', 'customer_phone', row.customer_phone_encrypted, row.customer_phone,
  );
  if (!recipientPhone) return false;

  const leadMinutes = row.reminder_lead_minutes == null
    ? DEFAULT_APPOINTMENT_REMINDER_LEAD_MINUTES
    : Number(row.reminder_lead_minutes);
  if (!isValidBusinessReminderLeadMinutes(leadMinutes)) {
    console.warn('Appointment reminder skipped because the stored lead time is outside the supported range.', { tenantId, appointmentId });
    return false;
  }

  const startAt = new Date(row.start_at);
  const now = new Date();
  const timing = appointmentReminderTiming({ startAt, now, leadMinutes, active: true });
  const dueAt = timing.dueAt;
  if (timing.state === 'past') return false;
  if (timing.state === 'due' && (!options.allowDueNow ||
      appointmentReminderDispatchWindow({ startAt, now, leadMinutes }) !== 'eligible')) {
    return false;
  }

  const language = row.customer_language === 'en' || row.customer_language === 'ru'
    ? row.customer_language : 'he';
  const sms = buildAppointmentSms('appointment_reminder', {
    language, businessName: row.business_name, serviceName: row.service_name,
    localDate: row.local_date, localTime: row.local_time,
  });

  return writeAuthorizedCommunicationBestEffort(db, tenantId, {
    channel: 'sms',
    appointmentId,
    eventType: 'appointment_reminder',
    idempotencyKey: appointmentReminderKey(appointmentId, startAt),
    language,
    recipientPhone,
    messageText: sms.text,
    smsLength: sms.length,
    dispatchNotBefore: dueAt,
  });
}
