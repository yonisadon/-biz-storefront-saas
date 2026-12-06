import type pg from 'pg';
import { encryptCustomerPii } from './customerPiiCrypto';
import type { SmsLength } from './smsTemplates';
import { normalizeILPhone } from './util';

type DbClient = pg.PoolClient;
export type CommunicationChannel = 'sms' | 'whatsapp';

export interface CommunicationInput {
  channel: CommunicationChannel;
  appointmentId: string | null;
  eventType: 'appointment_confirmation' | 'appointment_reminder' | 'appointment_updated' | 'appointment_updated_by_business' | 'appointment_cancelled';
  idempotencyKey: string;
  language: 'he' | 'en' | 'ru';
  recipientPhone: string;
  messageText: string;
  managementUrl?: string | null;
  smsLength?: SmsLength;
}

async function resolveMonthlyQuota(tenantId: string, channel: CommunicationChannel): Promise<number | null> {
  try {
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
    const row = result.rows[0];
    if (row?.entitled !== true || row.subscription_accessible !== true) return null;
    return Math.max(0, Number(row.effective_limit ?? 0));
  } catch {
    // Communication authorization is optional; registry failures never block bookings.
    return null;
  }
}

/**
 * Persists a provider-free simulation event and atomically consumes simulated
 * quota. The outbox row and quota counter share the caller's tenant transaction.
 * This function performs no network I/O.
 */
export async function writeSimulationCommunication(
  db: DbClient,
  tenantId: string,
  input: CommunicationInput,
  monthlyQuota: number,
): Promise<boolean> {
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 256) {
    throw new Error('communication_idempotency_key_required');
  }
  if (input.channel === 'sms' && !input.smsLength) {
    throw new Error('sms_length_metadata_required');
  }
  // Current operational SMS policy is one billable segment maximum. Templates
  // trim optional fields before reaching this boundary; oversized messages stop here.
  if (input.channel === 'sms' && (!input.smsLength!.fitsSingleUnit || input.smsLength!.units !== 1)) return false;
  if (input.channel === 'whatsapp' && input.smsLength) {
    throw new Error('whatsapp_must_not_use_sms_length_metadata');
  }

  const recipientPhone = input.channel === 'sms'
    ? normalizeILPhone(input.recipientPhone)
    : input.recipientPhone.trim();
  if (!recipientPhone) return false;

  const units = input.channel === 'sms' ? input.smsLength!.units : 1;
  if (!Number.isInteger(units) || units < 1 || units > monthlyQuota) return false;

  const preferenceEventType = input.eventType === 'appointment_updated_by_business'
    ? 'appointment_updated'
    : input.eventType;
  const preference = await db.query(
    `SELECT channel, enabled
       FROM customer_communication_preferences
      WHERE tenant_id = app.current_tenant_id() AND event_type = $1`,
    [preferenceEventType],
  );
  const selected = preference.rows[0];
  if (!selected || selected.enabled !== true || selected.channel !== input.channel) return false;

  const inserted = await db.query(
    `INSERT INTO communication_outbox
       (tenant_id, appointment_id, channel, event_type, language, recipient_phone_encrypted,
        message_text, management_url, encoding, billable_units, fits_single_unit,
        status, idempotency_key, delivery_mode, quota_units)
     VALUES
       (app.current_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        'pending_dispatch', $11, 'simulation', $12)
     ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      input.appointmentId,
      input.channel,
      input.eventType,
      input.language,
      encryptCustomerPii(tenantId, 'communication_outbox', 'recipient_phone', recipientPhone),
      encryptCustomerPii(tenantId, 'communication_outbox', 'message_text', input.messageText),
      encryptCustomerPii(tenantId, 'communication_outbox', 'management_url', input.managementUrl ?? null),
      input.smsLength?.encoding ?? null,
      input.smsLength?.units ?? null,
      input.smsLength?.fitsSingleUnit ?? null,
      input.idempotencyKey,
      units,
    ],
  );
  const outboxId = inserted.rows[0]?.id as string | undefined;
  // Duplicate API/browser retries must not consume another unit.
  if (!outboxId) return false;

  const reservation = await db.query(
    `INSERT INTO communication_quota_counters
       (tenant_id, channel, period_start, simulation_units_used)
     VALUES (
       app.current_tenant_id(), $1,
       date_trunc('month', now() AT TIME ZONE 'UTC')::date,
       $2
     )
     ON CONFLICT (tenant_id, channel, period_start) DO UPDATE
       SET simulation_units_used = communication_quota_counters.simulation_units_used + EXCLUDED.simulation_units_used,
           updated_at = now()
     WHERE communication_quota_counters.simulation_units_used + EXCLUDED.simulation_units_used <= $3
     RETURNING simulation_units_used`,
    [input.channel, units, monthlyQuota],
  );

  if (!reservation.rowCount) {
    // The event row and counter are in the same savepoint; remove the row when
    // another concurrent booking consumed the last available units first.
    await db.query('DELETE FROM communication_outbox WHERE id = $1', [outboxId]);
    return false;
  }

  await db.query(
    `UPDATE communication_outbox
        SET simulation_units_consumed = $1, updated_at = now()
      WHERE id = $2`,
    [units, outboxId],
  );
  return true;
}

/**
 * Route-level best-effort gate. Platform entitlement/plan/add-on data is read
 * centrally; the tenant counter performs the concurrency-safe reservation.
 */
export async function writeAuthorizedCommunicationBestEffort(
  db: DbClient,
  tenantId: string,
  input: CommunicationInput,
): Promise<boolean> {
  const savepoint = 'btime_communication_simulation';
  try {
    await db.query('SAVEPOINT ' + savepoint);
  } catch (error) {
    console.warn('Optional communication simulation savepoint could not be created; the business operation was preserved.', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
  try {
    const monthlyQuota = await resolveMonthlyQuota(tenantId, input.channel);
    if (monthlyQuota === null) {
      await db.query('RELEASE SAVEPOINT ' + savepoint);
      return false;
    }
    const saved = await writeSimulationCommunication(db, tenantId, input, monthlyQuota);
    await db.query('RELEASE SAVEPOINT ' + savepoint);
    return saved;
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT ' + savepoint).catch(() => {});
    await db.query('RELEASE SAVEPOINT ' + savepoint).catch(() => {});
    console.warn('Optional communication simulation could not be persisted; the business operation was preserved.', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}

/** Compatibility wrapper while existing appointment routes are SMS-specific. */
export async function writeAuthorizedSmsCommunicationBestEffort(
  db: DbClient,
  tenantId: string,
  input: CommunicationInput,
): Promise<boolean> {
  if (input.channel !== 'sms') return false;
  return writeAuthorizedCommunicationBestEffort(db, tenantId, input);
}
