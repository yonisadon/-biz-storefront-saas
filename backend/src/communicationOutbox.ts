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
  /** Original scheduled time; NULL preserves immediate dispatch for existing events. */
  dispatchNotBefore?: Date | null;
}

export async function hasCommunicationEntitlement(tenantId: string, channel: CommunicationChannel): Promise<boolean> {
  try {
    const { queryRegistryWithRetry } = await import('./db');
    const result = await queryRegistryWithRetry(
      `SELECT
         COALESCE((SELECT e.enabled FROM public.platform_channel_entitlements e
                    WHERE e.tenant_id = b.id AND e.channel = $2), false) AS entitled,
         app.is_tenant_subscription_accessible(b.id) AS subscription_accessible
       FROM public.businesses b
      WHERE b.id = $1 AND b.status = 'active'`,
      [tenantId, channel],
    );
    const row = result.rows[0];
    return row?.entitled === true && row.subscription_accessible === true;
  } catch {
    // Communication authorization is optional; Registry failures never block bookings.
    return false;
  }
}

/** Validate appointment presence and event-specific time before platform entitlement lookup. */
export async function isAppointmentCommunicationDateEligible(
  db: DbClient,
  appointmentId: string | null,
  eventType: CommunicationInput['eventType'],
): Promise<boolean> {
  if (!appointmentId) return eventType === 'waitlist_rejected';
  const appointmentDate = await db.query(
    `SELECT CASE
                  WHEN $2::text IN ('appointment_confirmation', 'appointment_reminder') THEN a.start_at > now()
                  ELSE a.start_at > now()
                END AS communication_date_is_current_or_future
       FROM appointments a
       JOIN businesses b ON b.id = app.current_tenant_id()
      WHERE a.id = $1 AND a.tenant_id = app.current_tenant_id()`,
    [appointmentId, eventType],
  );
  return appointmentDate.rows[0]?.communication_date_is_current_or_future === true;
}

/**
 * Persists one eligible communication intent in the tenant Outbox.
 * Quota availability and both quota reservations are handled by the central
 * dispatch worker immediately before provider dispatch.
 */
export async function writeCommunicationOutbox(
  db: DbClient,
  tenantId: string,
  input: CommunicationInput,
  appointmentDateAlreadyValidated = false,
): Promise<boolean> {
  // WhatsApp is intentionally unavailable until its provider adapter is implemented.
  if (input.channel !== 'sms') return false;
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 256) {
    throw new Error('communication_idempotency_key_required');
  }
  if (!input.smsLength) {
    throw new Error('sms_length_metadata_required');
  }
  // SMS may legitimately span multiple segments. Quota availability is checked
  // by the central worker immediately before provider dispatch, not at Outbox creation.

  // Historical appointments remain manageable; appointment messages are gated by their event-specific validity window.
  if (!appointmentDateAlreadyValidated && !(await isAppointmentCommunicationDateEligible(db, input.appointmentId, input.eventType))) return false;

  const recipientPhone = normalizeILPhone(input.recipientPhone);
  if (!recipientPhone) return false;

  const units = input.smsLength!.units;
  if (!Number.isInteger(units) || units < 1) return false;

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

  // The Outbox records eligible intent. Both business and platform inventory
  // are reserved later by the central worker in one guarded dispatch step.
  const inserted = await db.query(
    `INSERT INTO communication_outbox
       (tenant_id, appointment_id, appointment_start_at_snapshot, appointment_updated_at_snapshot, dispatch_not_before,
        channel, event_type, language, recipient_phone_encrypted,
        message_text, management_url, encoding, billable_units, fits_single_unit,
        status, idempotency_key, quota_units,
        provider_quota_units_reserved, provider_quota_units_reserved_total)
     VALUES
       (app.current_tenant_id(), $1,
        (SELECT a.start_at FROM public.appointments a WHERE a.id = $1 AND a.tenant_id = app.current_tenant_id()),
        (SELECT a.updated_at FROM public.appointments a WHERE a.id = $1 AND a.tenant_id = app.current_tenant_id()),
        $2,
        $3, $4, $5, $6, $7, $8, $9, $10, $11,
        'pending_dispatch', $12, $13, 0, 0)
     ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      input.appointmentId,
      input.dispatchNotBefore ?? null,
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
  // Duplicate API/browser retries must not create a second Outbox row.
  return Boolean(outboxId);
}

export async function reopenFailedCommunication(
  tenantId: string,
  communicationId: string,
): Promise<boolean> {
  // Re-open only the intent. The central worker re-checks entitlement and
  // reserves current business/platform capacity before provider dispatch.
  const { withTenant } = await import('./db');
  return withTenant(tenantId, async (db) => {
    const row = (await db.query(
      `SELECT created_at, status, provider_status
         FROM public.communication_outbox
        WHERE id = $1 AND status = 'failed' AND provider_status IS NULL
          AND provider_quota_units_reserved = 0 AND provider_units_reserved = 0
        FOR UPDATE`,
      [communicationId],
    )).rows[0] as { created_at: Date; status: string; provider_status: CommunicationProviderStatus | null } | undefined;
    if (!row) return false;

    const createdAt = new Date(row.created_at);
    const currentPeriod = new Date();
    if (createdAt.getUTCFullYear() !== currentPeriod.getUTCFullYear() ||
        createdAt.getUTCMonth() !== currentPeriod.getUTCMonth()) return false;

    const reopened = await db.query(
      `UPDATE public.communication_outbox
          SET status = 'pending_dispatch', dispatch_enqueued_at = NULL,
              provider_quota_units_reserved = 0, provider_units_reserved = 0,
              provider_quota_units_consumed = 0, provider_quota_period_start = NULL,
              provider_quota_units_last_released = 0, failed_at = NULL,
              last_error_code = NULL, updated_at = now()
        WHERE id = $1 AND status = 'failed' AND provider_status IS NULL
        RETURNING id`,
      [communicationId],
    );
    return reopened.rowCount === 1;
  });
}

export type CommunicationProviderStatus =
  | 'submitted' | 'accepted' | 'sent' | 'delivered' | 'failed' | 'rejected' | 'unknown';

const PROVIDER_STATUS_RANK: Record<CommunicationProviderStatus, number> = {
  submitted: 1,
  unknown: 2,
  accepted: 3,
  sent: 4,
  failed: 5,
  rejected: 5,
  delivered: 6,
};

/**
 * Provider events may arrive late or out of order. Never let a later timestamp
 * move the lifecycle backwards (for example, submitted after accepted), and
 * keep delivered as the strongest terminal confirmation.
 */
export function isProviderStatusProgressionAllowed(
  current: CommunicationProviderStatus | null,
  incoming: CommunicationProviderStatus,
): boolean {
  if (!current) return true;
  if (['delivered', 'failed', 'rejected'].includes(current)) return false;
  return PROVIDER_STATUS_RANK[incoming] >= PROVIDER_STATUS_RANK[current];
}

/**
 * A forward lifecycle transition wins even if provider clocks differ slightly.
 * For the same stage, only a newer timestamp may refresh the response snapshot.
 */
export function shouldApplyProviderStatusEvent(
  current: CommunicationProviderStatus | null,
  incoming: CommunicationProviderStatus,
  responseIsNewer: boolean,
): boolean {
  if (!isProviderStatusProgressionAllowed(current, incoming)) return false;
  if (!current) return true;
  return PROVIDER_STATUS_RANK[incoming] > PROVIDER_STATUS_RANK[current] || responseIsNewer;
}

/** Settle admin inventory only from positive billing, sent/delivered, or explicit non-billing evidence. */
export function resolveProviderInventorySettlement(input: {
  providerSentEver: boolean;
  providerBilledUnits: number;
  providerBillingConfirmed: boolean;
  providerFailed: boolean;
}): 'consume' | 'release' | 'retain' {
  if (input.providerSentEver || input.providerBilledUnits > 0) return 'consume';
  if (input.providerFailed && input.providerBillingConfirmed) return 'release';
  return 'retain';
}

export function calculateBTimeQuotaRelease(input: {
  currentProviderStatus: CommunicationProviderStatus | null;
  acceptedAt: Date | null;
  incomingProviderStatus: CommunicationProviderStatus;
  responseIsNewer: boolean;
  allocatedUnits: number;
}): number {
  // Acceptance is only provider acknowledgement. The reservation is consumed
  // only after an actual sent/delivered status; failures before that release it.
  const wasSent = ['sent', 'delivered'].includes(input.currentProviderStatus ?? '');
  const definitiveFailure = input.incomingProviderStatus === 'failed' ||
    input.incomingProviderStatus === 'rejected';
  if (!input.responseIsNewer || wasSent || !definitiveFailure) return 0;
  return Math.max(0, Number(input.allocatedUnits) || 0);
}

/**
 * Provider responses are accepted only after internal Outbox processing
 * succeeded. They update provider_status and quota accounting without changing
 * the internal Outbox status.
 */
export async function recordCommunicationProviderResponse(input: {
  tenantId: string;
  communicationId: string;
  providerName: string;
  providerMessageId?: string | null;
  providerRunId?: string | null;
  providerStatus: CommunicationProviderStatus;
  responseCode?: string | null;
  responseAt: Date | string;
  source: 'api_response' | 'webhook' | 'reconciliation';
  eventId: string;
  /** Event-level billed-unit delta. Omit when unknown; pass 0 only when the supplier explicitly confirms this communication attempt was not billed (not merely when the event omits billing data). */
  providerBilledUnits?: number;
  metadata?: Record<string, string | number | boolean | null>;
}): Promise<boolean> {
  if (!input.eventId.trim() || input.eventId.length > 256) throw new Error('communication_provider_event_id_invalid');
  if (!input.providerName.trim() || input.providerName.length > 64) throw new Error('communication_provider_name_invalid');
  const responseAt = new Date(input.responseAt);
  if (Number.isNaN(responseAt.getTime())) throw new Error('communication_provider_response_time_invalid');
  const billingEvidenceProvided = input.providerBilledUnits !== undefined;
  if (billingEvidenceProvided &&
      (!Number.isInteger(input.providerBilledUnits) || Number(input.providerBilledUnits) < 0)) {
    throw new Error('communication_provider_billed_units_invalid');
  }
  const billedUnitsInput = billingEvidenceProvided ? Number(input.providerBilledUnits) : 0;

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
      `SELECT id, status, channel, created_at, provider_status, provider_response_at,
              provider_name, provider_message_id, provider_response_code, provider_status_source,
              quota_units, provider_quota_units_reserved, provider_quota_units_consumed,
              provider_quota_period_start, provider_units_reserved, provider_billed_units, provider_billing_confirmed, accepted_at, delivered_at
         FROM public.communication_outbox
        WHERE id = $1
        FOR UPDATE`,
      [input.communicationId],
    )).rows[0] as {
      id: string; status: string; channel: CommunicationChannel; created_at: Date;
      provider_status: CommunicationProviderStatus | null; provider_response_at: Date | null;
      provider_name: string | null; provider_message_id: string | null;
      provider_response_code: string | null; provider_status_source: 'api_response' | 'webhook' | 'reconciliation' | null;
      quota_units: number; provider_quota_units_reserved: number; provider_quota_units_consumed: number;
      provider_quota_period_start: Date | null; provider_units_reserved: number; provider_billed_units: number;
      provider_billing_confirmed: boolean; accepted_at: Date | null; delivered_at: Date | null;
    } | undefined;
    if (!row) return null;
    // A supplier response is valid only after BTime completed internal processing.
    if (row.status !== 'ready_for_provider') return null;

    const periodStart = new Date(row.created_at).toISOString().slice(0, 7) + '-01';
    const quotaPeriodStart = row.provider_quota_period_start
      ? new Date(row.provider_quota_period_start).toISOString().slice(0, 10)
      : periodStart;
    const ledgerInsert = await db.query(
      `INSERT INTO public.communication_provider_event_ledger
         (tenant_id, provider_name, provider_event_id, communication_id, channel,
          period_start, provider_status, response_at, provider_billed_units, provider_billing_confirmed)
       VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5::date, $6, $7, $8, $9)
       ON CONFLICT (tenant_id, provider_name, provider_event_id) DO NOTHING
       RETURNING provider_event_id`,
      [input.providerName, input.eventId, input.communicationId, row.channel,
        periodStart, input.providerStatus, responseAt, billedUnitsInput, billingEvidenceProvided],
    );

    let eventBilledUnits = billedUnitsInput;
    let eventStatus = input.providerStatus;
    let providerBilledEver = Number(row.provider_billed_units ?? 0) > 0;
    let providerBilledUnits = Number(row.provider_billed_units ?? 0);
    let providerBillingConfirmed = Boolean(row.provider_billing_confirmed);
    let providerReservedRelease = 0;
    let btimeQuotaRelease = 0;
    let btimeQuotaConsume = 0;
    let providerStateIsNewer = false;
    if (!ledgerInsert.rowCount) {
      const existingEvent = (await db.query(
        `SELECT communication_id, provider_status, response_at, provider_billed_units, provider_billing_confirmed
           FROM public.communication_provider_event_ledger
          WHERE tenant_id = app.current_tenant_id()
            AND provider_name = $1 AND provider_event_id = $2`,
        [input.providerName, input.eventId],
      )).rows[0] as {
        communication_id: string; provider_status: CommunicationProviderStatus;
        response_at: Date; provider_billed_units: number; provider_billing_confirmed: boolean;
      } | undefined;
      if (!existingEvent || existingEvent.communication_id !== input.communicationId) {
        throw new Error('communication_provider_event_id_conflict');
      }
      eventBilledUnits = Number(existingEvent.provider_billed_units);
      providerBilledUnits = Number(row.provider_billed_units ?? 0);
      providerBilledEver = providerBilledUnits > 0;
      providerBillingConfirmed = Boolean(row.provider_billing_confirmed) || existingEvent.provider_billing_confirmed;
      eventStatus = existingEvent.provider_status;
    } else {
      const responseIsNewer = !row.provider_response_at || responseAt >= new Date(row.provider_response_at);
      providerStateIsNewer = shouldApplyProviderStatusEvent(
        row.provider_status, input.providerStatus, responseIsNewer,
      );
      const providerStatus = providerStateIsNewer ? input.providerStatus : row.provider_status ?? input.providerStatus;
      const acceptedStatuses = new Set<CommunicationProviderStatus>(['accepted', 'sent', 'delivered']);
      const wasAccepted = Boolean(row.accepted_at) ||
        acceptedStatuses.has(row.provider_status ?? 'submitted');
      const isAccepted = acceptedStatuses.has(providerStatus);
      const isSent = providerStatus === 'sent' || providerStatus === 'delivered';
      const wasSent = ['sent', 'delivered'].includes(row.provider_status ?? '') ||
        Number(row.provider_quota_units_consumed ?? 0) > 0;
      const isDelivered = providerStatus === 'delivered';
      const isProviderFailure = providerStatus === 'failed' || providerStatus === 'rejected';
      providerBilledUnits = Number(row.provider_billed_units ?? 0) + eventBilledUnits;
      providerBilledEver = providerBilledUnits > 0;
      providerBillingConfirmed = Boolean(row.provider_billing_confirmed) || billingEvidenceProvided;
      const reservedProvider = Number(row.provider_units_reserved ?? 0);
      const releaseReservation = !wasSent && !providerBilledEver && providerBillingConfirmed && isProviderFailure;
      const consumeReservation = reservedProvider > 0 && (providerBilledEver || wasSent || isSent);
      const providerUnitsToSettle = releaseReservation || consumeReservation ? reservedProvider : 0;
      providerReservedRelease = releaseReservation ? reservedProvider : 0;
      const btimeReserved = Math.max(0, Number(row.provider_quota_units_reserved) || 0);
      btimeQuotaConsume = providerStateIsNewer && !wasSent && isSent
        ? btimeReserved
        : 0;
      btimeQuotaRelease = calculateBTimeQuotaRelease({
        currentProviderStatus: row.provider_status,
        acceptedAt: row.accepted_at,
        incomingProviderStatus: providerStatus,
        responseIsNewer: providerStateIsNewer,
        allocatedUnits: btimeReserved,
      });

      if (btimeQuotaConsume > 0 || btimeQuotaRelease > 0 || providerUnitsToSettle > 0 || eventBilledUnits > 0 || billingEvidenceProvided) {
        await db.query(
          `UPDATE public.communication_quota_counters
              SET provider_quota_units_reserved = GREATEST(0, provider_quota_units_reserved - $3),
                  provider_quota_units_used = provider_quota_units_used + $4,
                  provider_units_reserved = GREATEST(0, provider_units_reserved - $5),
                  provider_units_billed = provider_units_billed + $6,
                  updated_at = now()
            WHERE tenant_id = app.current_tenant_id()
              AND channel = $1 AND period_start = $2::date`,
          [row.channel, quotaPeriodStart, btimeQuotaConsume + btimeQuotaRelease, btimeQuotaConsume,
            providerUnitsToSettle, eventBilledUnits],
        );
      }

      await db.query(
        `UPDATE public.communication_outbox
            SET provider_name = $2,
                provider_message_id = COALESCE($3, provider_message_id),
                provider_run_id = COALESCE($19, provider_run_id),
                provider_status = CASE WHEN $12 THEN $4 ELSE provider_status END,
                provider_response_code = CASE WHEN $12 THEN $5 ELSE provider_response_code END,
                provider_response_at = CASE WHEN $12 THEN GREATEST(COALESCE(provider_response_at, $6), $6) ELSE provider_response_at END,
                provider_status_source = CASE WHEN $12 THEN $7 ELSE provider_status_source END,
                provider_response_metadata = CASE WHEN $12 THEN $8::jsonb ELSE provider_response_metadata END,
                accepted_at = CASE WHEN $12 AND $9 THEN COALESCE(accepted_at, $6) ELSE accepted_at END,
                delivered_at = CASE WHEN $12 AND $10 THEN COALESCE(delivered_at, $6) ELSE delivered_at END,
                failed_at = CASE WHEN $12 AND $11 THEN COALESCE(failed_at, $6) ELSE failed_at END,
                provider_units_reserved = CASE WHEN $15 OR $18 THEN 0 ELSE provider_units_reserved END,
                provider_quota_units_reserved = CASE WHEN $13 OR $16 > 0 THEN 0 ELSE provider_quota_units_reserved END,
                provider_quota_units_consumed = provider_quota_units_consumed + $16,
                provider_billed_units = provider_billed_units + $14,
                provider_billing_confirmed = provider_billing_confirmed OR $17,
                updated_at = now()
          WHERE id = $1`,
        [
          input.communicationId, input.providerName.slice(0, 64), input.providerMessageId?.slice(0, 255) ?? null,
          providerStatus, input.responseCode?.slice(0, 128) ?? null, responseAt, input.source,
          JSON.stringify(safeMetadata), isAccepted, isDelivered, isProviderFailure,
          providerStateIsNewer, btimeQuotaRelease > 0, eventBilledUnits,
          releaseReservation, btimeQuotaConsume, billingEvidenceProvided,
          releaseReservation || consumeReservation,
          input.providerRunId?.slice(0, 255) ?? null,
        ],
      );
      eventStatus = providerStatus;

    }

    const eventApplied = Boolean(ledgerInsert.rowCount) && providerStateIsNewer;
    const effectiveProviderStatus = eventApplied ? eventStatus : row.provider_status;
    const acceptedEver = Boolean(row.accepted_at)
      || (eventApplied && ['accepted', 'sent', 'delivered'].includes(eventStatus));
    const providerSentEver = ['sent', 'delivered'].includes(row.provider_status ?? '')
      || Number(row.provider_quota_units_consumed ?? 0) > 0
      || (eventApplied && ['sent', 'delivered'].includes(eventStatus));
    const deliveredEver = Boolean(row.delivered_at)
      || (eventApplied && eventStatus === 'delivered');
    const acceptedAt = row.accepted_at ?? (acceptedEver
      ? (eventApplied && ['accepted', 'sent', 'delivered'].includes(eventStatus) ? responseAt : row.provider_response_at ?? responseAt)
      : null);
    const deliveredAt = row.delivered_at ?? (deliveredEver
      ? (eventApplied && eventStatus === 'delivered' ? responseAt : row.provider_response_at ?? responseAt)
      : null);
    const wasUnknown = row.provider_status === 'unknown';
    const providerUnknown = eventApplied && !wasUnknown && eventStatus === 'unknown';
    const providerUnknownResolved = eventApplied && wasUnknown && eventStatus !== 'unknown';
    const providerFailed = effectiveProviderStatus === 'failed' || effectiveProviderStatus === 'rejected';
    return {
      periodStart,
      quotaPeriodStart,
      acceptedPeriodStart: acceptedAt ? acceptedAt.toISOString().slice(0, 7) + '-01' : periodStart,
      deliveredPeriodStart: deliveredAt ? deliveredAt.toISOString().slice(0, 7) + '-01' : periodStart,
      channel: row.channel,
      acceptedEver,
      providerSentEver,
      providerBilledEver,
      providerBilledUnits,
      providerBillingConfirmed,
      deliveredEver,
      providerFailed,
      providerUnknown,
      providerUnknownResolved,
      providerReservedRelease,
      btimeQuotaRelease: eventApplied ? btimeQuotaRelease : 0,
      btimeQuotaConsume: eventApplied ? btimeQuotaConsume : 0,
      providerEventKey,
      eventBilledUnits,
      providerStatus: effectiveProviderStatus,
      providerName: row.provider_name ?? input.providerName.slice(0, 64),
      providerMessageId: input.providerMessageId?.slice(0, 255) ?? row.provider_message_id,
      providerRunId: input.providerRunId?.slice(0, 255) ?? null,
      providerResponseCode: eventApplied ? input.responseCode?.slice(0, 128) ?? null : row.provider_response_code,
      providerResponseAt: eventApplied ? responseAt : row.provider_response_at,
      providerStatusSource: eventApplied ? input.source : row.provider_status_source,
    };
  });
  if (!result) return false;

  // Outbox commits first and remains authoritative. A failed Registry mirror is
  // repaired by the targeted wakeup's tenant-to-registry reconciliation.
  if (result.providerStatus && result.providerResponseAt) {
    const queue = await import('./communicationQueue');
    try {
      const mirrored = await queue.syncCommunicationProviderStateToRegistry({
        tenantId: input.tenantId,
        communicationId: input.communicationId,
        providerName: result.providerName,
        providerMessageId: result.providerMessageId,
        providerRunId: result.providerRunId,
        providerStatus: result.providerStatus,
        providerResponseCode: result.providerResponseCode,
        providerResponseAt: new Date(result.providerResponseAt),
        providerStatusSource: result.providerStatusSource ?? 'reconciliation',
      });
      if (!mirrored) throw new Error('communication_central_queue_provider_mirror_missing');
    } catch (error) {
      console.error('Provider state persisted in Tenant Outbox but central mirror needs reconciliation.', {
        tenantId: input.tenantId, communicationId: input.communicationId,
        error: error instanceof Error ? error.message : 'unknown error',
      });
      await queue.enqueueCommunicationRelayWakeup(input.tenantId).catch((wakeupError) => {
        console.error('Could not enqueue provider-state reconciliation wakeup.', {
          tenantId: input.tenantId,
          error: wakeupError instanceof Error ? wakeupError.message : 'unknown error',
        });
      });
    }
  }

  const inventorySettlement = resolveProviderInventorySettlement({
    providerSentEver: result.providerSentEver,
    providerBilledUnits: result.providerBilledUnits,
    providerBillingConfirmed: result.providerBillingConfirmed,
    providerFailed: result.providerFailed,
  });
  if (inventorySettlement !== 'retain') {
    const queue = await import('./communicationQueue');
    const inventoryOutcome = inventorySettlement;
    try {
      await queue.settleCommunicationAdminInventoryForCommunication(
        input.tenantId,
        input.communicationId,
        inventoryOutcome,
        inventoryOutcome === 'consume'
          ? (result.providerBilledEver ? 'provider_billed' : 'provider_sent')
          : 'provider_rejected_before_billing',
      );
    } catch (error) {
      console.error('Provider response was saved but platform inventory settlement needs targeted recovery.', {
        tenantId: input.tenantId,
        communicationId: input.communicationId,
        error: error instanceof Error ? error.message : 'unknown error',
      });
      await queue.enqueueCommunicationRelayWakeup(input.tenantId).catch(() => {});
    }
  }

  const { recordPlatformCommunicationSummaryEvent } = await import('./communicationQueue');
  if (result.acceptedEver) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':provider_accepted',
      periodStart: result.acceptedPeriodStart,
      channel: result.channel,
      eventType: 'provider_accepted',
      units: 1,
    });
  }
  if (result.deliveredEver) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':delivered',
      periodStart: result.deliveredPeriodStart,
      channel: result.channel,
      eventType: 'delivered',
    });
  }
  if (result.btimeQuotaRelease > 0) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':btime-quota-released:' + result.providerEventKey,
      periodStart: result.quotaPeriodStart,
      channel: result.channel,
      eventType: 'quota_released',
      units: result.btimeQuotaRelease,
    });
  }
  if (result.btimeQuotaConsume > 0) {
    await recordPlatformCommunicationSummaryEvent({
      tenantId: input.tenantId,
      eventKey: 'communication:' + input.communicationId + ':btime-quota-consumed:' + result.providerEventKey,
      periodStart: result.quotaPeriodStart,
      channel: result.channel,
      eventType: 'quota_consumed',
      units: result.btimeQuotaConsume,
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
 * Apply a provider-confirmed credit refund for a Vibrate SMS that failed before
 * leaving the provider. Gross billed units remain immutable; refunded units are
 * tracked separately and credited back to the central provider inventory.
 */
export async function recordCommunicationProviderRefund(input: {
  tenantId: string;
  communicationId: string;
  providerMessageId: string;
  eventId: string;
  responseAt: Date | string;
  source?: 'webhook' | 'reconciliation';
}): Promise<boolean> {
  if (!input.eventId.trim() || input.eventId.length > 256) throw new Error('communication_provider_refund_event_id_invalid');
  if (!input.providerMessageId.trim() || input.providerMessageId.length > 255) throw new Error('communication_provider_refund_message_id_invalid');
  const responseAt = new Date(input.responseAt);
  if (Number.isNaN(responseAt.getTime())) throw new Error('communication_provider_refund_time_invalid');

  const { withTenant } = await import('./db');
  const tenantResult = await withTenant(input.tenantId, async (db) => {
    const row = (await db.query(
      `SELECT id, status, channel, created_at, provider_name, provider_message_id,
              provider_status, provider_quota_period_start, provider_billed_units,
              provider_refunded_units, provider_quota_units_consumed
         FROM public.communication_outbox
        WHERE id = $1
        FOR UPDATE`,
      [input.communicationId],
    )).rows[0] as {
      id: string; status: string; channel: CommunicationChannel; created_at: Date;
      provider_name: string | null; provider_message_id: string | null;
      provider_status: CommunicationProviderStatus | null; provider_quota_period_start: Date | null;
      provider_billed_units: number; provider_refunded_units: number; provider_quota_units_consumed: number;
    } | undefined;
    if (!row || row.status !== 'ready_for_provider' || row.provider_name !== 'vibrate' ||
        row.provider_message_id !== input.providerMessageId || row.provider_status !== 'failed' ||
        Number(row.provider_quota_units_consumed) > 0) return null;

    const refundEventId = 'refund:' + createHash('sha256').update(input.eventId).digest('hex');
    const existing = await db.query(
      `SELECT communication_id, provider_refunded_units
         FROM public.communication_provider_event_ledger
        WHERE tenant_id = app.current_tenant_id()
          AND provider_name = 'vibrate' AND provider_event_id = $1`,
      [refundEventId],
    );
    let refundUnits = 0;
    if (existing.rowCount) {
      if (String(existing.rows[0].communication_id) !== input.communicationId) {
        throw new Error('communication_provider_refund_event_conflict');
      }
      refundUnits = Number(existing.rows[0].provider_refunded_units);
    } else {
      refundUnits = Math.max(0, Number(row.provider_billed_units) - Number(row.provider_refunded_units));
      if (refundUnits <= 0) return null;
      await db.query(
        `INSERT INTO public.communication_provider_event_ledger
           (tenant_id, provider_name, provider_event_id, communication_id, channel,
            period_start, provider_status, response_at, provider_billed_units,
            provider_billing_confirmed, provider_refunded_units)
         VALUES (app.current_tenant_id(), 'vibrate', $1, $2, $3, $4::date,
                 'failed', $5, 0, true, $6)
         ON CONFLICT (tenant_id, provider_name, provider_event_id) DO NOTHING`,
        [refundEventId, input.communicationId, row.channel,
          responseAt.toISOString().slice(0, 7) + '-01',
          responseAt, refundUnits],
      );
      const confirmed = await db.query(
        `SELECT communication_id, provider_refunded_units
           FROM public.communication_provider_event_ledger
          WHERE tenant_id = app.current_tenant_id()
            AND provider_name = 'vibrate' AND provider_event_id = $1`,
        [refundEventId],
      );
      if (!confirmed.rowCount || String(confirmed.rows[0].communication_id) !== input.communicationId) {
        throw new Error('communication_provider_refund_event_missing');
      }
      refundUnits = Number(confirmed.rows[0].provider_refunded_units);
      if (refundUnits <= 0) return null;

      await db.query(
        `UPDATE public.communication_outbox
            SET provider_refunded_units = provider_refunded_units + $2,
                updated_at = now()
          WHERE id = $1`,
        [input.communicationId, refundUnits],
      );
      const quotaPeriodStart = row.provider_quota_period_start
        ? new Date(row.provider_quota_period_start).toISOString().slice(0, 10)
        : new Date(row.created_at).toISOString().slice(0, 7) + '-01';
      const quotaUpdate = await db.query(
        `UPDATE public.communication_quota_counters
            SET provider_units_refunded = provider_units_refunded + $3,
                updated_at = now()
          WHERE tenant_id = app.current_tenant_id()
            AND channel = $1 AND period_start = $2::date`,
        [row.channel, quotaPeriodStart, refundUnits],
      );
      if (quotaUpdate.rowCount !== 1) throw new Error('communication_provider_refund_quota_counter_missing');
    }

    return {
      refundUnits,
      periodStart: responseAt.toISOString().slice(0, 7) + '-01',
      channel: row.channel,
    };
  });
  if (!tenantResult || tenantResult.refundUnits <= 0) return false;

  const { queryRegistryWithRetry } = await import('./db');
  const registry = await queryRegistryWithRetry(
    `SELECT provider_account_id,
            date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS communication_period_start
       FROM public.platform_communication_dispatch_queue
      WHERE tenant_id = $1 AND communication_id = $2 AND provider_name = 'vibrate'
      LIMIT 1`,
    [input.tenantId, input.communicationId],
  );
  if (registry.rowCount !== 1 || !registry.rows[0].provider_account_id) {
    throw new Error('communication_provider_refund_inventory_account_missing');
  }

  const refundKey = createHash('sha256').update(input.eventId).digest('hex');
  const { recordProviderInventoryMovement } = await import('./communicationInventory');
  await recordProviderInventoryMovement({
    accountId: String(registry.rows[0].provider_account_id),
    eventType: 'refund',
    idempotencyKey: 'vibrate-refund:' + refundKey,
    units: tenantResult.refundUnits,
    tenantId: input.tenantId,
    communicationId: input.communicationId,
    communicationPeriodStart: registry.rows[0].communication_period_start,
    externalReference: input.providerMessageId,
    reason: 'Vibrate refunded an SMS that failed before leaving the provider',
    metadata: {
      actor_email: 'system:vibrate-webhook',
      provider_message_id: input.providerMessageId,
    },
  });

  const queue = await import('./communicationQueue');
  await queue.recordPlatformCommunicationSummaryEvent({
    tenantId: input.tenantId,
    eventKey: 'communication:' + input.communicationId + ':provider-refunded:' + refundKey.slice(0, 24),
    periodStart: tenantResult.periodStart,
    channel: tenantResult.channel,
    eventType: 'provider_refunded',
    units: tenantResult.refundUnits,
  });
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
  if (input.channel !== 'sms') return false;
  const savepoint = 'btime_communication_outbox';
  try {
    await db.query('SAVEPOINT ' + savepoint);
  } catch (error) {
    console.warn('Optional communication Outbox savepoint could not be created; the business operation was preserved.', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
  try {
    // Reject past-date appointments before the Registry entitlement lookup so a
    // historical calendar action does not cause an unnecessary platform wakeup.
    if (!(await isAppointmentCommunicationDateEligible(db, input.appointmentId, input.eventType))) {
      await db.query('RELEASE SAVEPOINT ' + savepoint);
      return false;
    }
    const entitled = await hasCommunicationEntitlement(tenantId, input.channel);
    if (!entitled) {
      await db.query('RELEASE SAVEPOINT ' + savepoint);
      return false;
    }
    const saved = await writeCommunicationOutbox(db, tenantId, input, true);
    await db.query('RELEASE SAVEPOINT ' + savepoint);
    return saved;
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT ' + savepoint).catch(() => {});
    await db.query('RELEASE SAVEPOINT ' + savepoint).catch(() => {});
    console.warn('Optional communication Outbox row could not be persisted; the business operation was preserved.', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}



/**
 * Cancels appointment notifications that have not started provider dispatch.
 * This includes rows whose internal processing succeeded but are still waiting
 * for a provider response. Quota release is transactional and idempotent.
 */
export async function supersedePendingAppointmentCommunicationsBestEffort(
  db: DbClient,
  appointmentId: string,
  options: { preserveReminderForSameStart?: boolean } = {},
): Promise<string[]> {
  const savepoint = 'btime_supersede_appointment_messages';
  try {
    await db.query('SAVEPOINT ' + savepoint);
    // Provider dispatch holds the matching transaction-scoped appointment lock
    // from its final Outbox check through the supplier response. If a send is
    // already in flight, do not cancel/release its reservations underneath it;
    // the appointment action itself remains non-blocking.
    const dispatchLock = await db.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1::text, 724112)) AS locked',
      [appointmentId],
    );
    if (dispatchLock.rows[0]?.locked !== true) {
      await db.query('RELEASE SAVEPOINT ' + savepoint);
      return [];
    }
    const cancelled = await db.query(
      `WITH pending AS (
         SELECT id, channel, COALESCE(provider_quota_period_start, date_trunc('month', created_at AT TIME ZONE 'UTC')::date) AS period_start, provider_quota_units_reserved, provider_units_reserved
           FROM communication_outbox
          WHERE appointment_id = $1
            AND (event_type <> 'appointment_reminder' OR NOT $2::boolean)
            AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity', 'ready_for_provider')
            AND provider_status IS NULL
            AND event_type IN (
              'appointment_confirmation', 'appointment_reminder',
              'appointment_updated', 'appointment_updated_by_business', 'appointment_cancelled'
            )
          FOR UPDATE
       ), cancelled AS (
         UPDATE communication_outbox o
            SET status = 'cancelled',
                last_error_code = 'superseded_by_newer_appointment_event',
                provider_quota_units_reserved = 0,
                provider_quota_units_last_released = p.provider_quota_units_reserved,
                provider_units_reserved = 0,
                updated_at = now()
           FROM pending p
          WHERE o.id = p.id
            AND o.status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity', 'ready_for_provider')
            AND o.provider_status IS NULL
          RETURNING o.id, p.channel, p.period_start,
                    p.provider_quota_units_reserved, p.provider_units_reserved
       ), totals AS (
         SELECT channel, period_start, sum(provider_quota_units_reserved)::int AS provider_quota_units,
                sum(provider_units_reserved)::int AS provider_units,
                count(*)::int AS cancelled_count
           FROM cancelled
          GROUP BY channel, period_start
       ), adjusted AS (
         UPDATE communication_quota_counters c
            SET provider_quota_units_reserved = GREATEST(0, c.provider_quota_units_reserved - totals.provider_quota_units),
                provider_units_reserved = GREATEST(0, c.provider_units_reserved - totals.provider_units),
                updated_at = now()
           FROM totals
          WHERE c.tenant_id = app.current_tenant_id()
            AND c.channel = totals.channel
            AND c.period_start = totals.period_start
          RETURNING c.channel
       )
       SELECT cancelled.id FROM cancelled`,
      [appointmentId, options.preserveReminderForSameStart === true],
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
