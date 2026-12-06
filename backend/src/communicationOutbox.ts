import type pg from 'pg';
import { encryptCustomerPii } from './customerPiiCrypto';
import type { SmsLength } from './smsTemplates';
import { normalizeILPhone } from './util';

type DbClient = pg.PoolClient;
export type CommunicationChannel = 'sms' | 'whatsapp';

export interface DryRunCommunicationInput {
  channel: CommunicationChannel;
  appointmentId: string | null;
  eventType: 'appointment_confirmation' | 'appointment_reminder' | 'appointment_updated' | 'appointment_updated_by_business' | 'appointment_cancelled';
  language: 'he' | 'en' | 'ru';
  recipientPhone: string;
  messageText: string;
  managementUrl?: string | null;
  smsLength?: SmsLength;
}

/**
 * SMS preview/dry-run is available only when the platform has granted the
 * business an effective SMS entitlement and enough remaining monthly quota.
 */
export async function isCommunicationChannelEnabled(
  tenantId: string,
  channel: CommunicationChannel,
  db?: DbClient,
  requestedUnits = 1,
): Promise<boolean> {
  try {
    // Load the registry pool lazily so pure outbox tests do not require runtime
    // database environment variables merely to import this module.
    const { pool } = await import('./db');
    const result = await pool.query(
      `SELECT
         COALESCE((SELECT e.enabled FROM public.platform_channel_entitlements e
                    WHERE e.tenant_id = b.id AND e.channel = $2), false) AS entitled,
         (COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END
                      FROM public.platform_communication_plan_limits l
                     WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = $2), 0)
          + COALESCE((SELECT sum(a.quantity_delta) FROM public.platform_business_communication_allowances a
                       WHERE a.tenant_id = b.id AND a.channel = $2
                         AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)) AS effective_limit,
         app.is_tenant_subscription_accessible(b.id) AS subscription_accessible
       FROM public.businesses b
       LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
      WHERE b.id = $1 AND b.status = 'active'`,
      [tenantId, channel],
    );
    const entitlement = result.rows[0];
    if (entitlement?.entitled !== true || entitlement.subscription_accessible !== true) return false;
    const units = Math.max(1, requestedUnits);
    const effectiveLimit = Math.max(0, Number(entitlement.effective_limit ?? 0));
    if (effectiveLimit < units) return false;
    if (!db) return true;

    // Legacy provider-accepted usage is retained for compatibility. Simulation
    // reservations are added as a separate atomic ledger in the simulation phase.
    const usage = await db.query(
      `SELECT COALESCE(SUM(
                CASE WHEN channel = 'sms' THEN billable_units ELSE 1 END
              ), 0)::int AS used_units
         FROM communication_outbox
        WHERE channel = $1 AND status IN ('sent', 'delivered', 'provider_accepted')
          AND created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
          AND created_at < ((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')`,
      [channel],
    );
    const usedUnits = Number(usage.rows[0]?.used_units ?? 0);
    return effectiveLimit - usedUnits >= units;
  } catch {
    // Registry or usage lookup failures must never prevent appointment operations.
    return false;
  }
}

/** Compatibility wrapper for the existing SMS route call sites. */
export async function isSmsChannelEnabled(
  tenantId: string,
  db?: DbClient,
  requestedUnits = 1,
): Promise<boolean> {
  return isCommunicationChannelEnabled(tenantId, 'sms', db, requestedUnits);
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

  // Enforce Israeli-only SMS recipients centrally, including legacy appointment and waitlist records.
  const normalizedRecipientPhone = input.channel === 'sms'
    ? normalizeILPhone(input.recipientPhone)
    : input.recipientPhone;
  if (input.channel === 'sms' && !normalizedRecipientPhone) return;

  const preferenceEventType = input.eventType === 'appointment_updated_by_business'
    ? 'appointment_updated'
    : input.eventType;
  try {
    const preference = await db.query(
      `SELECT channel, enabled
         FROM customer_communication_preferences
        WHERE tenant_id = app.current_tenant_id() AND event_type = $1`,
      [preferenceEventType],
    );
    const selected = preference.rows[0];
    // One channel is selected per event. Missing settings fail closed; a channel
    // mismatch must never create a second message through another transport.
    if (!selected || selected.enabled !== true || selected.channel !== input.channel) return;
  } catch {
    // Missing/outdated tenant migrations must not break appointment operations.
    return;
  }

  const smsLength = input.channel === 'sms' ? input.smsLength! : null;
  // A message may use multiple segments; Dry Run records the exact estimate.
  const status = 'dry_run';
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
      encryptCustomerPii(tenantId, 'communication_outbox', 'recipient_phone', normalizedRecipientPhone),
      encryptCustomerPii(tenantId, 'communication_outbox', 'message_text', input.messageText),
      encryptCustomerPii(tenantId, 'communication_outbox', 'management_url', input.managementUrl ?? null),
      smsLength?.encoding ?? null,
      smsLength?.units ?? null,
      smsLength?.fitsSingleUnit ?? null,
      status,
    ],
  );
}


/** Savepoint wrapper: optional preview persistence cannot abort the caller's tenant transaction. */
/** Low-level savepoint wrapper. Route handlers should use the authorized wrapper below. */
export async function writeDryRunCommunicationBestEffort(db: DbClient, tenantId: string, input: DryRunCommunicationInput): Promise<boolean> {
  const savepoint = 'btime_communication_preview';
  await db.query('SAVEPOINT ' + savepoint);
  try {
    await writeDryRunCommunication(db, tenantId, input);
    await db.query('RELEASE SAVEPOINT ' + savepoint);
    return true;
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT ' + savepoint);
    await db.query('RELEASE SAVEPOINT ' + savepoint);
    console.warn('Optional communication preview could not be persisted; the business operation was preserved.', error);
    return false;
  }
}

/**
 * Mandatory route-level gate for SMS. A preview is recorded only when platform
 * entitlement, remaining monthly provider quota and the seller event preference
 * all permit it. The underlying appointment action never depends on this result.
 */
export async function writeAuthorizedCommunicationBestEffort(
  db: DbClient,
  tenantId: string,
  input: DryRunCommunicationInput,
): Promise<boolean> {
  const requestedUnits = input.channel === 'sms' ? input.smsLength?.units ?? 1 : 1;
  if (!(await isCommunicationChannelEnabled(tenantId, input.channel, db, requestedUnits))) return false;
  return writeDryRunCommunicationBestEffort(db, tenantId, input);
}

/** Compatibility wrapper for existing SMS route call sites. */
export async function writeAuthorizedSmsCommunicationBestEffort(
  db: DbClient,
  tenantId: string,
  input: DryRunCommunicationInput,
): Promise<boolean> {
  if (input.channel !== 'sms') return false;
  return writeAuthorizedCommunicationBestEffort(db, tenantId, input);
}
