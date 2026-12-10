import type pg from 'pg';
import { createHash } from 'node:crypto';
import { encryptCustomerPii } from './customerPiiCrypto';
import type { SmsLength } from './smsTemplates';
import { normalizeILPhone } from './util';

type DbClient = pg.PoolClient;
export type CommunicationChannel = 'sms' | 'whatsapp';

export interface CommunicationInput {
  channel: CommunicationChannel;
  appointmentId: string | null;
  eventType: 'appointment_confirmation' | 'appointment_reminder' | 'appointment_updated' | 'appointment_updated_by_business' | 'appointment_cancelled' | 'waitlist_rejected';
  idempotencyKey: string;
  language: 'he' | 'en' | 'ru';
  recipientPhone: string;
  messageText: string;
  managementUrl?: string | null;
  smsLength?: SmsLength;
}

async function resolveMonthlyQuota(tenantId: string, channel: CommunicationChannel): Promise<number | null> {
  try {
    const { queryRegistryWithRetry } = await import('./db');
    const result = await queryRegistryWithRetry(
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
  // SMS may legitimately span multiple segments. Quota is measured in actual
  // billable segments; block only when the tenant lacks enough remaining units.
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

  // A nested savepoint also rolls back the summary-trigger effects if the
  // concurrent quota check loses the race. Deleting the row would leave a
  // false created_count in the monthly read model.
  const reservationSavepoint = 'btime_communication_insert_reservation';
  await db.query('SAVEPOINT ' + reservationSavepoint);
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
  if (!outboxId) {
    await db.query('RELEASE SAVEPOINT ' + reservationSavepoint);
    return false;
  }

  const reservation = await db.query(
    `INSERT INTO communication_quota_counters
       (tenant_id, channel, period_start, simulation_units_used)
     SELECT app.current_tenant_id(), $1::text,
            date_trunc('month', now() AT TIME ZONE 'UTC')::date, $2::integer
      WHERE $3::integer >= $2::integer
     ON CONFLICT (tenant_id, channel, period_start) DO UPDATE
       SET simulation_units_used = communication_quota_counters.simulation_units_used + EXCLUDED.simulation_units_used,
           updated_at = now()
     WHERE communication_quota_counters.simulation_units_used
         + communication_quota_counters.provider_quota_units_reserved
         + communication_quota_counters.provider_quota_units_used
         + EXCLUDED.simulation_units_used <= $3::integer
     RETURNING simulation_units_used`,
    [input.channel, units, monthlyQuota],
  );

  if (!reservation.rowCount) {
    // Roll back the Outbox INSERT and its monthly-summary trigger together.
    await db.query('ROLLBACK TO SAVEPOINT ' + reservationSavepoint);
    await db.query('RELEASE SAVEPOINT ' + reservationSavepoint);
    return false;
  }

  await db.query(
    `UPDATE communication_outbox
        SET simulation_units_consumed = $1, updated_at = now()
      WHERE id = $2`,
    [units, outboxId],
  );
  await db.query('RELEASE SAVEPOINT ' + reservationSavepoint);
  return true;
}

export async function reserveCommunicationProviderQuota(
  db: DbClient,
  communicationId: string,
  monthlyQuota: number,
  providerUnitsToReserve?: number,
): Promise<boolean> {
  const message = (await db.query(
    `SELECT tenant_id, channel, quota_units, created_at
       FROM public.communication_outbox
      WHERE id = $1 AND delivery_mode = 'provider'
        AND status = 'pending_dispatch'
        AND provider_quota_units_reserved = 0
        AND provider_quota_units_consumed = 0
      FOR UPDATE`,
    [communicationId],
  )).rows[0] as { tenant_id: string; channel: CommunicationChannel; quota_units: number; created_at: Date } | undefined;
  if (!message) return false;

  const quotaUnits = Math.max(1, Number(message.quota_units) || 1);
  const providerUnits = providerUnitsToReserve ?? quotaUnits;
  if (!Number.isInteger(providerUnits) || providerUnits < 0) {
    throw new Error('communication_provider_reservation_invalid');
  }

  const reserved = await db.query(
    `INSERT INTO public.communication_quota_counters
       (tenant_id, channel, period_start, provider_quota_units_reserved, provider_units_reserved)
     SELECT app.current_tenant_id(), $1,
            date_trunc('month', $2::timestamptz AT TIME ZONE 'UTC')::date,
            $3, $4
      WHERE $5 >= $3
     ON CONFLICT (tenant_id, channel, period_start) DO UPDATE
       SET provider_quota_units_reserved = communication_quota_counters.provider_quota_units_reserved + EXCLUDED.provider_quota_units_reserved,
           provider_units_reserved = communication_quota_counters.provider_units_reserved + EXCLUDED.provider_units_reserved,
           updated_at = now()
     WHERE communication_quota_counters.simulation_units_used
         + communication_quota_counters.provider_quota_units_reserved
         + communication_quota_counters.provider_quota_units_used
         + EXCLUDED.provider_quota_units_reserved <= $5::integer
     RETURNING provider_quota_units_reserved`,
    [message.channel, message.created_at, quotaUnits, providerUnits, Math.max(0, monthlyQuota)],
  );
  if (!reserved.rowCount) return false;

  const updated = await db.query(
    `UPDATE public.communication_outbox
        SET provider_quota_units_reserved = $2,
            provider_quota_units_reserved_total = $2,
            provider_units_reserved = $3,
            provider_units_reserved_total = $3,
            updated_at = now()
      WHERE id = $1 AND status = 'pending_dispatch'
        AND delivery_mode = 'provider'
        AND provider_quota_units_reserved = 0
      RETURNING id`,
    [communicationId, quotaUnits, providerUnits],
  );
  if (!updated.rowCount) throw new Error('communication_provider_reservation_outbox_update_failed');
  return true;
}

export async function reopenFailedSimulationCommunication(
  tenantId: string,
  communicationId: string,
  monthlyQuota: number,
): Promise<boolean> {
  if (!Number.isInteger(monthlyQuota) || monthlyQuota < 0) return false;
  const { withTenant } = await import('./db');
  return withTenant(tenantId, async (db) => {
    const row = (await db.query(
      `SELECT channel, quota_units, created_at, status, simulation_units_consumed
         FROM public.communication_outbox
        WHERE id = $1 AND status IN ('failed', 'queued', 'pending_dispatch') AND delivery_mode = 'simulation'
        FOR UPDATE`,
      [communicationId],
    )).rows[0] as { channel: CommunicationChannel; quota_units: number; created_at: Date; status: string; simulation_units_consumed: number } | undefined;
    if (!row) return false;

    const createdAt = new Date(row.created_at);
    const currentPeriod = new Date();
    if (createdAt.getUTCFullYear() !== currentPeriod.getUTCFullYear() ||
        createdAt.getUTCMonth() !== currentPeriod.getUTCMonth()) return false;
    if (['queued', 'pending_dispatch'].includes(row.status) && Number(row.simulation_units_consumed) > 0) return true;

    const units = Math.max(1, Number(row.quota_units) || 1);
    const reservation = await db.query(
      `INSERT INTO public.communication_quota_counters
         (tenant_id, channel, period_start, simulation_units_used)
       SELECT app.current_tenant_id(), $1,
              date_trunc('month', $2::timestamptz AT TIME ZONE 'UTC')::date, $3
        WHERE $4 >= $3
       ON CONFLICT (tenant_id, channel, period_start) DO UPDATE
         SET simulation_units_used = communication_quota_counters.simulation_units_used + EXCLUDED.simulation_units_used,
             updated_at = now()
       WHERE communication_quota_counters.simulation_units_used
           + communication_quota_counters.provider_quota_units_reserved
           + communication_quota_counters.provider_quota_units_used
           + EXCLUDED.simulation_units_used <= $4::integer
       RETURNING simulation_units_used`,
      [row.channel, row.created_at, units, monthlyQuota],
    );
    if (!reservation.rowCount) return false;

    const reopened = await db.query(
      `UPDATE public.communication_outbox
          SET status = 'pending_dispatch', dispatch_enqueued_at = NULL,
              simulation_units_consumed = $2, failed_at = NULL,
              last_error_code = NULL, updated_at = now()
        WHERE id = $1 AND status IN ('failed', 'pending_dispatch') AND delivery_mode = 'simulation'
        RETURNING id`,
      [communicationId, units],
    );
    if (!reopened.rowCount) throw new Error('communication_manual_retry_outbox_update_failed');
    return true;
  });
}

export type CommunicationProviderStatus =
  | 'submitted' | 'accepted' | 'sent' | 'delivered' | 'failed' | 'rejected' | 'unknown';

/**
 * Provider "sent" means the provider reports forwarding the message, not that
 * BTime itself sent it. Keep that value in provider_status and normalize the
 * Outbox lifecycle to provider_accepted. The legacy Outbox "sent" value is
 * read only by compatibility/reconciliation paths.
 */
export function mapProviderStatusToOutboxStatus(input: {
  providerStatus: CommunicationProviderStatus;
  wasAccepted: boolean;
  responseIsNewer: boolean;
  currentStatus: string;
}): string {
  if (!input.responseIsNewer) return input.currentStatus;
  if (input.providerStatus === 'delivered') return 'delivered';
  if (['accepted', 'sent'].includes(input.providerStatus)) return 'provider_accepted';
  if (input.providerStatus === 'failed' || input.providerStatus === 'rejected') return 'failed';
  if (input.providerStatus === 'unknown') return input.wasAccepted ? input.currentStatus : 'unknown';
  return input.wasAccepted ? input.currentStatus : 'processing';
}

export async function reserveCommunicationProviderQuotaForDispatch(input: {
  tenantId: string;
  communicationId: string;
  monthlyQuota: number;
  providerUnitsToReserve?: number;
}): Promise<boolean> {
  const { withTenant } = await import('./db');
  const reservation = await withTenant(input.tenantId, async (db) => {
    const saved = await reserveCommunicationProviderQuota(
      db, input.communicationId, input.monthlyQuota, input.providerUnitsToReserve,
    );
    const row = (await db.query(
      `SELECT channel, date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start,
              provider_quota_units_reserved, provider_units_reserved, provider_units_reserved_total, updated_at
         FROM public.communication_outbox WHERE id = $1`,
      [input.communicationId],
    )).rows[0] as {
      channel: CommunicationChannel; period_start: Date;
      provider_quota_units_reserved: number; provider_units_reserved: number; provider_units_reserved_total: number; updated_at: Date;
    } | undefined;
    if (!row) return null;
    if (!saved && Number(row.provider_quota_units_reserved) <= 0) return null;
    return row;
  });
  if (!reservation) return false;

  const { recordPlatformCommunicationSummaryEvent } = await import('./communicationQueue');
  await recordPlatformCommunicationSummaryEvent({
    tenantId: input.tenantId,
    eventKey: 'communication:' + input.communicationId + ':provider_quota_reserved:' + new Date(reservation.updated_at).getTime(),
    periodStart: new Date(reservation.period_start).toISOString().slice(0, 10),
    channel: reservation.channel,
    eventType: 'quota_reserved',
    units: Number(reservation.provider_quota_units_reserved),
  });
  if (Number(reservation.provider_units_reserved) > 0) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':supplier_units_reserved:' + new Date(reservation.updated_at).getTime(),
      periodStart: new Date(reservation.period_start).toISOString().slice(0, 10),
      channel: reservation.channel,
      eventType: 'provider_reserved',
      units: Number(reservation.provider_units_reserved_total),
    });
  }
  return true;
}

export async function recordCommunicationProviderResponse(input: {
  tenantId: string;
  communicationId: string;
  providerName: string;
  providerMessageId?: string | null;
  providerStatus: CommunicationProviderStatus;
  responseCode?: string | null;
  responseAt: Date | string;
  source: 'api_response' | 'webhook' | 'reconciliation';
  eventId: string;
  providerBilledUnits?: number;
  metadata?: Record<string, string | number | boolean | null>;
}): Promise<boolean> {
  if (!input.eventId.trim() || input.eventId.length > 256) throw new Error('communication_provider_event_id_invalid');
  if (!input.providerName.trim() || input.providerName.length > 64) throw new Error('communication_provider_name_invalid');
  const responseAt = new Date(input.responseAt);
  if (Number.isNaN(responseAt.getTime())) throw new Error('communication_provider_response_time_invalid');
  const billedUnitsInput = input.providerBilledUnits ?? 0;
  if (!Number.isInteger(billedUnitsInput) || billedUnitsInput < 0) throw new Error('communication_provider_billed_units_invalid');

  const allowedMetadata = new Set([
    'provider_status', 'provider_error_code', 'provider_message_type',
    'segments', 'currency', 'price', 'network_code', 'delivery_attempt',
  ]);
  const safeMetadata: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(input.metadata ?? {})) {
    if (!allowedMetadata.has(key)) continue;
    if (typeof value === 'string' && value.length > 128) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) safeMetadata[key] = value;
  }
  if (Buffer.byteLength(JSON.stringify(safeMetadata), 'utf8') > 4096) {
    throw new Error('communication_provider_metadata_too_large');
  }

  const providerEventKey = createHash('sha256').update(input.providerName).update('\0').update(input.eventId).digest('hex');
  const { withTenant } = await import('./db');
  const result = await withTenant(input.tenantId, async (db) => {
    const row = (await db.query(
      `SELECT id, channel, created_at, status, delivery_mode, provider_status, provider_response_at,
              quota_units, simulation_units_consumed,
              provider_quota_units_reserved, provider_quota_units_consumed,
              provider_units_reserved, provider_units_reserved_total, provider_billed_units,
              accepted_at, delivered_at
         FROM public.communication_outbox
        WHERE id = $1
        FOR UPDATE`,
      [input.communicationId],
    )).rows[0] as {
      id: string; channel: CommunicationChannel; created_at: Date; status: string; delivery_mode: string;
      provider_status: CommunicationProviderStatus | null; provider_response_at: Date | null;
      quota_units: number; simulation_units_consumed: number;
      provider_quota_units_reserved: number; provider_quota_units_consumed: number;
      provider_units_reserved: number; provider_units_reserved_total: number; provider_billed_units: number;
      accepted_at: Date | null; delivered_at: Date | null;
    } | undefined;
    if (!row) return null;

    const periodStart = new Date(row.created_at).toISOString().slice(0, 7) + '-01';
    const ledgerInsert = await db.query(
      `INSERT INTO public.communication_provider_event_ledger
         (tenant_id, provider_name, provider_event_id, communication_id, channel,
          period_start, provider_status, response_at, provider_billed_units)
       VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5::date, $6, $7, $8)
       ON CONFLICT (tenant_id, provider_name, provider_event_id) DO NOTHING
       RETURNING provider_event_id`,
      [input.providerName, input.eventId, input.communicationId, row.channel,
        periodStart, input.providerStatus, responseAt, billedUnitsInput],
    );

    let eventBilledUnits = billedUnitsInput;
    let eventStatus = input.providerStatus;
    let quotaReservedRelease = 0;
    let providerReservedRelease = 0;
    if (!ledgerInsert.rowCount) {
      const existingEvent = (await db.query(
        `SELECT communication_id, provider_status, response_at, provider_billed_units
           FROM public.communication_provider_event_ledger
          WHERE tenant_id = app.current_tenant_id()
            AND provider_name = $1 AND provider_event_id = $2`,
        [input.providerName, input.eventId],
      )).rows[0] as {
        communication_id: string; provider_status: CommunicationProviderStatus;
        response_at: Date; provider_billed_units: number;
      } | undefined;
      if (!existingEvent || existingEvent.communication_id !== input.communicationId) {
        throw new Error('communication_provider_event_id_conflict');
      }
      eventBilledUnits = Number(existingEvent.provider_billed_units);
      eventStatus = existingEvent.provider_status;
    } else {
      const statusRank: Record<CommunicationProviderStatus, number> = {
        submitted: 1, unknown: 1, accepted: 2, sent: 3, delivered: 4, failed: 4, rejected: 4,
      };
      const providerStatus = row.provider_status === 'delivered'
        ? 'delivered'
        : row.provider_status && input.providerStatus !== 'delivered' &&
            statusRank[input.providerStatus] < statusRank[row.provider_status]
          ? row.provider_status
          : input.providerStatus;
      const responseIsNewer = !row.provider_response_at || responseAt >= new Date(row.provider_response_at);
      const acceptedStatuses = new Set<CommunicationProviderStatus>(['accepted', 'sent', 'delivered']);
      const wasAccepted = Boolean(row.accepted_at) ||
        acceptedStatuses.has(row.provider_status ?? 'submitted');
      const wasUnknown = row.provider_status === 'unknown';
      const isAccepted = acceptedStatuses.has(providerStatus);
      const isDelivered = providerStatus === 'delivered';
      const isProviderFailure = providerStatus === 'failed' || providerStatus === 'rejected';
      const quotaUnits = Math.max(1, Number(row.quota_units) || 1);
      const reservedQuota = Number(row.provider_quota_units_reserved ?? 0); // legacy provider-BTime reservation only
      const reservedProvider = Number(row.provider_units_reserved ?? 0);
      const releaseReservation = responseIsNewer && !wasAccepted && (isAccepted || isProviderFailure);
      const quotaConsumedDelta = releaseReservation && isAccepted && reservedQuota > 0 ? reservedQuota : 0;
      quotaReservedRelease = releaseReservation ? reservedQuota : 0;
      providerReservedRelease = releaseReservation ? reservedProvider : 0;
      // The BTime allocation is taken when the Outbox row is created. It is
      // retained on acceptance and released only on a definitive provider failure.
      const btimeQuotaRelease = responseIsNewer && !wasAccepted && isProviderFailure
        ? Math.max(0, Number(row.simulation_units_consumed) || 0)
        : 0;

      if (btimeQuotaRelease > 0 || quotaConsumedDelta > 0 || quotaReservedRelease > 0 ||
          providerReservedRelease > 0 || eventBilledUnits > 0) {
        await db.query(
          `UPDATE public.communication_quota_counters
              SET simulation_units_used = GREATEST(0, simulation_units_used - $3),
                  provider_quota_units_reserved = GREATEST(0, provider_quota_units_reserved - $4),
                  provider_quota_units_used = provider_quota_units_used + $5,
                  provider_units_reserved = GREATEST(0, provider_units_reserved - $6),
                  provider_units_billed = provider_units_billed + $7,
                  updated_at = now()
            WHERE tenant_id = app.current_tenant_id()
              AND channel = $1 AND period_start = $2::date`,
          [row.channel, periodStart, btimeQuotaRelease, quotaReservedRelease,
            quotaConsumedDelta, providerReservedRelease, eventBilledUnits],
        );
      }

      await db.query(
        `UPDATE public.communication_outbox
            SET provider_name = $2,
                provider_message_id = COALESCE($3, provider_message_id),
                provider_status = CASE WHEN $16 THEN $4 ELSE provider_status END,
                provider_response_code = CASE WHEN $16 THEN $5 ELSE provider_response_code END,
                provider_response_at = CASE WHEN $16 THEN $6 ELSE provider_response_at END,
                provider_status_source = CASE WHEN $16 THEN $7 ELSE provider_status_source END,
                provider_response_metadata = CASE WHEN $14 THEN $8::jsonb ELSE provider_response_metadata END,
                accepted_at = CASE WHEN $14 AND $9 THEN COALESCE(accepted_at, $6) ELSE accepted_at END,
                delivered_at = CASE WHEN $14 AND $10 THEN COALESCE(delivered_at, $6) ELSE delivered_at END,
                failed_at = CASE WHEN $14 AND $11 THEN COALESCE(failed_at, $6) ELSE failed_at END,
                provider_quota_units_reserved = CASE WHEN $17 THEN 0 ELSE provider_quota_units_reserved END,
                provider_quota_units_consumed = CASE WHEN $14 AND $9 AND NOT $12 THEN $13 ELSE provider_quota_units_consumed END,
                provider_units_reserved = CASE WHEN $17 THEN 0 ELSE provider_units_reserved END,
                simulation_units_consumed = CASE WHEN $15 THEN 0 ELSE simulation_units_consumed END,
                provider_billed_units = provider_billed_units + $16,
                updated_at = now()
          WHERE id = $1`,
        [
          input.communicationId, input.providerName.slice(0, 64), input.providerMessageId?.slice(0, 255) ?? null,
          providerStatus, input.responseCode?.slice(0, 128) ?? null, responseAt, input.source,
          JSON.stringify(safeMetadata), isAccepted, isDelivered, isProviderFailure,
          wasAccepted, quotaUnits, responseIsNewer, btimeQuotaRelease > 0,
          eventBilledUnits, releaseReservation, releaseReservation,
        ],
      );
      eventStatus = providerStatus;

    }

    const responseIsNewer = !row.provider_response_at || responseAt >= new Date(row.provider_response_at);
    const eventApplied = Boolean(ledgerInsert.rowCount) && responseIsNewer;
    const effectiveProviderStatus = eventApplied ? eventStatus : row.provider_status ?? 'unknown';
    const acceptedEver = Boolean(row.accepted_at)
      || (eventApplied && ['accepted', 'sent', 'delivered'].includes(eventStatus));
    const deliveredEver = Boolean(row.delivered_at)
      || (eventApplied && eventStatus === 'delivered');
    const wasUnknown = row.provider_status === 'unknown';
    const providerUnknown = eventApplied && !wasUnknown && eventStatus === 'unknown';
    const providerUnknownResolved = eventApplied && wasUnknown && eventStatus !== 'unknown';
    const providerFailed = effectiveProviderStatus === 'failed' || effectiveProviderStatus === 'rejected';
    const quotaUnits = Math.max(1, Number(row.provider_quota_units_consumed || row.provider_quota_units_reserved || row.quota_units) || 1);
    return {
      periodStart,
      channel: row.channel,
      quotaUnits,
      providerStatus: effectiveProviderStatus,
      acceptedEver,
      deliveredEver,
      providerFailed,
      providerUnknown,
      providerUnknownResolved,
      quotaReservedRelease,
      providerReservedRelease,
      btimeQuotaRelease: eventApplied && !Boolean(row.accepted_at) &&
        (effectiveProviderStatus === 'failed' || effectiveProviderStatus === 'rejected')
          ? Math.max(0, Number(row.simulation_units_consumed) || 0) : 0,
      providerEventKey,
      eventBilledUnits,
    };
  });
  if (!result) return false;

  const { recordPlatformCommunicationSummaryEvent } = await import('./communicationQueue');
  if (result.acceptedEver) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':provider_accepted',
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'provider_accepted',
      units: result.quotaUnits,
    });
  }
  if (result.deliveredEver) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':delivered',
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'delivered',
    });
  }
  if (result.btimeQuotaRelease > 0) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':btime-quota-released:' + result.providerEventKey,
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'simulation_quota_released',
      units: result.btimeQuotaRelease,
    });
  }
  if (result.quotaReservedRelease > 0) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':provider_quota_released:' + result.providerEventKey,
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'quota_released',
      units: result.quotaReservedRelease,
    });
  }
  if (result.providerReservedRelease > 0) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':supplier_units_released:' + result.providerEventKey,
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'provider_released',
      units: result.providerReservedRelease,
    });
  }
  if (result.providerUnknown) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':provider-unknown:' + result.providerEventKey,
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'provider_unknown',
    });
  }
  if (result.providerUnknownResolved) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':provider-unknown-resolved:' + result.providerEventKey,
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'provider_unknown_resolved',
    });
  }
  if (result.providerFailed) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':provider_failed',
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'provider_failed',
      errorCode: input.responseCode ?? null,
    });
  }
  if (result.eventBilledUnits > 0) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':provider_billed:' + result.providerEventKey,
      periodStart: result.periodStart,
      channel: result.channel,
      eventType: 'provider_billed',
      units: result.eventBilledUnits,
    });
  }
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



/**
 * Cancels still-pending notifications for an appointment when a newer appointment
 * state replaces them. Quota release is transactional and happens only for rows
 * that were still pending_dispatch; already simulated rows cannot be retracted.
 */
export async function supersedePendingAppointmentCommunicationsBestEffort(
  db: DbClient,
  appointmentId: string,
): Promise<string[]> {
  const savepoint = 'btime_supersede_appointment_messages';
  try {
    await db.query('SAVEPOINT ' + savepoint);
    const cancelled = await db.query(
      `WITH pending AS (
         SELECT id, channel, date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start,
                simulation_units_consumed, provider_quota_units_reserved, provider_units_reserved
           FROM communication_outbox
          WHERE appointment_id = $1
            AND status IN ('pending_dispatch', 'queued', 'processing')
            AND event_type IN (
              'appointment_confirmation', 'appointment_reminder',
              'appointment_updated', 'appointment_updated_by_business', 'appointment_cancelled'
            )
          FOR UPDATE
       ), cancelled AS (
         UPDATE communication_outbox o
            SET status = 'cancelled',
                last_error_code = 'superseded_by_newer_appointment_event',
                simulation_units_consumed = 0,
                provider_quota_units_reserved = 0,
                provider_units_reserved = 0,
                updated_at = now()
           FROM pending p
          WHERE o.id = p.id AND o.status IN ('pending_dispatch', 'queued', 'processing')
          RETURNING o.id, p.channel, p.period_start, p.simulation_units_consumed,
                    p.provider_quota_units_reserved, p.provider_units_reserved
       ), totals AS (
         SELECT channel, period_start, sum(simulation_units_consumed)::int AS units,
                sum(provider_quota_units_reserved)::int AS provider_quota_units,
                sum(provider_units_reserved)::int AS provider_units,
                count(*)::int AS cancelled_count
           FROM cancelled
          GROUP BY channel, period_start
       ), adjusted AS (
         UPDATE communication_quota_counters c
            SET simulation_units_used = GREATEST(0, c.simulation_units_used - totals.units),
                provider_quota_units_reserved = GREATEST(0, c.provider_quota_units_reserved - totals.provider_quota_units),
                provider_units_reserved = GREATEST(0, c.provider_units_reserved - totals.provider_units),
                updated_at = now()
           FROM totals
          WHERE c.tenant_id = app.current_tenant_id()
            AND c.channel = totals.channel
            AND c.period_start = totals.period_start
          RETURNING c.channel
       )
       SELECT cancelled.id FROM cancelled`,
      [appointmentId],
    );
    await db.query('RELEASE SAVEPOINT ' + savepoint);
    return cancelled.rows.map((row: { id: string }) => String(row.id));
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT ' + savepoint).catch(() => {});
    await db.query('RELEASE SAVEPOINT ' + savepoint).catch(() => {});
    console.warn('Optional appointment communication supersession failed; appointment action was preserved.', error instanceof Error ? error.message : 'unknown error');
    return [];
  }
}
