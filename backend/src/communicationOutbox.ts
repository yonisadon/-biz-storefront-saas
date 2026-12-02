import type pg from 'pg';
import { encryptCustomerPii } from './customerPiiCrypto';
import type { SmsLength } from './smsTemplates';

type DbClient = pg.PoolClient;
export type CommunicationChannel = 'sms' | 'whatsapp';

export interface DryRunCommunicationInput {
  channel: CommunicationChannel;
  appointmentId: string | null;
  eventType: 'appointment_confirmation' | 'appointment_reminder' | 'appointment_updated' | 'appointment_cancelled';
  language: 'he' | 'en' | 'ru';
  recipientPhone: string;
  messageText: string;
  managementUrl?: string | null;
  smsLength?: SmsLength;
}

/**
 * Persists a channel-neutral dry-run communication record inside the caller's
 * tenant transaction. It never calls a provider or performs network I/O.
 *
 * SMS records require segment metadata; WhatsApp records deliberately do not
 * reuse GSM/UCS-2 metrics. Real WhatsApp delivery still requires approved
 * Meta templates and a separately authorized provider adapter.
 */
export async function writeDryRunCommunication(
  db: DbClient,
  tenantId: string,
  input: DryRunCommunicationInput,
): Promise<void> {
  if (input.channel === 'sms' && !input.smsLength) {
    throw new Error('sms_length_metadata_required');
  }
  if (input.channel === 'whatsapp' && input.smsLength) {
    throw new Error('whatsapp_must_not_use_sms_length_metadata');
  }

  if (input.channel === 'sms') {
    const preference = await db.query(
      `SELECT appointment_confirmation, appointment_reminder, appointment_updated, appointment_cancelled
         FROM customer_sms_settings WHERE tenant_id = app.current_tenant_id()`,
    );
    const settings = preference.rows[0];
    if (settings && settings[input.eventType] === false) return;
  }

  const smsLength = input.channel === 'sms' ? input.smsLength! : null;
  const status = smsLength && !smsLength.fitsSingleUnit ? 'blocked_length' : 'dry_run';
  await db.query(
    `INSERT INTO communication_outbox
       (tenant_id, appointment_id, channel, event_type, language, recipient_phone_encrypted,
        message_text, management_url, encoding, billable_units, fits_single_unit, status)
     VALUES
       (app.current_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      input.appointmentId,
      input.channel,
      input.eventType,
      input.language,
      encryptCustomerPii(tenantId, 'communication_outbox', 'recipient_phone', input.recipientPhone),
      encryptCustomerPii(tenantId, 'communication_outbox', 'message_text', input.messageText),
      encryptCustomerPii(tenantId, 'communication_outbox', 'management_url', input.managementUrl ?? null),
      smsLength?.encoding ?? null,
      smsLength?.units ?? null,
      smsLength?.fitsSingleUnit ?? null,
      status,
    ],
  );
}
