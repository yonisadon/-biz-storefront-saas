import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { decryptCommunicationPii } from './customerPiiCrypto';
import { getVibrateSmsBalance, getVibrateSmsFailureCode, getVibrateSmsMessages, getVibrateSmsRunStatus, isRefundableVibrateSmsFailureCode, sendVibrateSms, VibrateApiError } from './vibrateSms';

const RELAY_LOCK_NAMESPACE = 74123;
const RELAY_LOCK_KEY = 93004;
const TENANTS_PER_TICK = 50;
const RELAY_SWEEP_TENANT_CONCURRENCY = 10;
const MESSAGES_PER_TENANT_PER_TICK = 25;
const RELAY_WAKEUP_BATCH_SIZE = 50;
const RELAY_WAKEUP_CONCURRENCY = 10;
const RELAY_WAKEUP_LEASE_SECONDS = 180;
const RELAY_WAKEUP_WORKER_ID = 'btime-relay-wakeup-' + process.pid + '-' + randomUUID();

type PendingCommunication = {
  id: string;
  channel: 'sms' | 'whatsapp';
  event_type: string;
  quota_units: number;
  provider_quota_units_reserved: number;
  provider_quota_period_start?: Date | null;
  message_text: string;
  reservation_version: string;
  created_at: Date;
  dispatch_not_before: Date | null;
};

type RelayInsert = (tenantId: string, message: PendingCommunication) => Promise<{ blockedReason: string } | null>;
type RelayBatchResult = { relayed: number; blocked: Array<PendingCommunication & { blockedReason: string }> };

/**
 * Relays tenant-local outbox references into the central registry queue.
 *
 * Ordering is intentional: insert the central reference first, then mark the
 * tenant row as relayed. If the process fails between those operations, the
 * next scan repeats the central insert, which is idempotent by tenant/message,
 * and can safely complete the tenant marker.
 */
export async function relayPendingCommunicationRows(
  db: pg.PoolClient,
  tenantId: string,
  insertCentral: RelayInsert,
  limit = MESSAGES_PER_TENANT_PER_TICK,
): Promise<RelayBatchResult> {
  const pending = await db.query(
    `SELECT id, channel, event_type, quota_units, provider_quota_units_reserved, provider_quota_period_start, message_text,
            to_char(updated_at, 'YYYYMMDDHH24MISSUS') AS reservation_version, created_at, dispatch_not_before
       FROM public.communication_outbox
      WHERE status = 'pending_dispatch'
        AND dispatch_enqueued_at IS NULL
      ORDER BY created_at, id
      FOR UPDATE SKIP LOCKED
      LIMIT $1`,
    [Math.max(1, Math.min(100, limit))],
  );
  const rows = pending.rows as PendingCommunication[];
  if (!rows.length) return { relayed: 0, blocked: [] };

  const relayedIds: string[] = [];
  const blockedRows: Array<PendingCommunication & { blockedReason: string }> = [];
  for (const message of rows) {
    const insertResult = message.channel === 'sms'
      ? await insertCentral(tenantId, message)
      : { blockedReason: 'provider_channel_not_supported' };
    if (insertResult?.blockedReason) {
      const blocked = await db.query(
        `UPDATE public.communication_outbox
            SET status = 'blocked', last_error_code = $2,
                provider_quota_units_reserved = 0, updated_at = now()
          WHERE id = $1 AND status = 'pending_dispatch' AND dispatch_enqueued_at IS NULL
          RETURNING channel,
                    COALESCE(provider_quota_period_start, date_trunc('month', created_at AT TIME ZONE 'UTC')::date) AS quota_period_start,
                    created_at`,
        [message.id, insertResult.blockedReason.slice(0, 128)],
      );
      if (blocked.rowCount) {
        const blockedRow = blocked.rows[0] as { channel: 'sms' | 'whatsapp'; quota_period_start: Date; created_at: Date };
        const releasedUnits = Math.max(0, Number(message.provider_quota_units_reserved) || 0);
        if (releasedUnits > 0) {
          await db.query(
            `UPDATE public.communication_quota_counters
                SET provider_quota_units_reserved = GREATEST(0, provider_quota_units_reserved - $3),
                    updated_at = now()
              WHERE tenant_id = app.current_tenant_id()
                AND channel = $1
                AND period_start = $2::date`,
            [blockedRow.channel, blockedRow.quota_period_start, releasedUnits],
          );
        }
        blockedRows.push({ ...message, blockedReason: insertResult.blockedReason });
      }
      continue;
    }
    relayedIds.push(message.id);
  }

  if (!relayedIds.length) return { relayed: 0, blocked: blockedRows };
  const updated = await db.query(
    `UPDATE public.communication_outbox
        SET status = 'queued', dispatch_enqueued_at = now(), updated_at = now()
      WHERE id = ANY($1::uuid[])
        AND status = 'pending_dispatch'
        AND dispatch_enqueued_at IS NULL
      RETURNING id`,
    [relayedIds],
  );
  return { relayed: updated.rowCount ?? 0, blocked: blockedRows };
}

export async function relayTenantCommunicationOutbox(
  tenantId: string,
  limit = MESSAGES_PER_TENANT_PER_TICK,
): Promise<number> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  const relayResult = await withTenant(tenantId, async (db) => relayPendingCommunicationRows(
    db,
    tenantId,
    async (businessId, message) => {
      // Relay only creates the central reference. Capacity is checked and both
      // quota reservations are made by the central worker before provider dispatch.
      const inserted = await queryRegistryWithRetry(
        `INSERT INTO public.platform_communication_dispatch_queue
           (tenant_id, communication_id, channel, event_type, priority, quota_units, available_at)
         VALUES ($1, $2, $3, $4, $5, $6, GREATEST(now(), COALESCE($7::timestamptz, now())) + CASE WHEN $7 IS NULL OR $7 <= now() THEN interval '0 seconds' ELSE interval '1 minute' END)
         ON CONFLICT (tenant_id, communication_id) DO NOTHING
         RETURNING id, updated_at, status`,
        [
          businessId, message.id, message.channel, message.event_type,
          message.event_type === 'appointment_cancelled' ? 20
            : message.event_type === 'appointment_updated' || message.event_type === 'appointment_updated_by_business' ? 10
              : message.event_type === 'appointment_confirmation' ? 5 : 1,
          message.quota_units,
          message.dispatch_not_before,
        ],
      );
      const existing = inserted.rows[0] ?? (await queryRegistryWithRetry(
        `SELECT id, updated_at, status FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1 AND communication_id = $2`,
        [businessId, message.id],
      )).rows[0];
      if (!existing) throw new Error('communication_central_queue_row_missing_after_relay');
      if (!['pending', 'processing', 'waiting_for_capacity'].includes(existing.status)) {
        throw new Error('communication_central_queue_terminal_before_relay');
      }
      const periodStart = new Date(message.created_at).toISOString().slice(0, 7) + '-01';
      await recordPlatformCommunicationSummaryEvent({
        tenantId: businessId, eventKey: 'communication:' + message.id + ':created',
        periodStart, channel: message.channel, eventType: 'created',
      });
      if (existing.status === 'pending') {
        await recordPlatformCommunicationSummaryEvent({
          tenantId: businessId,
          eventKey: 'dispatch:' + existing.id + ':pending:' + new Date(existing.updated_at).getTime(),
          communicationId: message.id,
          periodStart, channel: message.channel, eventType: 'queue_pending',
        });
      }
      return null;
    },
    limit,
  ));
  // The tenant transaction has committed before the central admin projection
  // records blocked outcomes; a rolled-back Outbox change cannot create a false
  // admin blocked count.
  for (const message of relayResult.blocked) {
    const periodStart = new Date(message.created_at).toISOString().slice(0, 7) + '-01';
    try {
      await recordPlatformCommunicationSummaryEvent({
        tenantId,
        eventKey: 'communication:' + message.id + ':admin-inventory-blocked',
        periodStart,
        channel: message.channel,
        eventType: 'blocked',
        errorCode: message.blockedReason,
      });
      if (message.provider_quota_units_reserved > 0) {
        await recordPlatformCommunicationSummaryEvent({
          tenantId,
          eventKey: 'communication:' + message.id + ':admin-inventory-quota-released',
          periodStart: message.provider_quota_period_start
            ? new Date(message.provider_quota_period_start).toISOString().slice(0, 10)
            : periodStart,
          channel: message.channel,
          eventType: 'quota_released',
          units: message.provider_quota_units_reserved,
          errorCode: message.blockedReason,
        });
      }
    } catch (error) {
      console.warn('Admin communication inventory block summary deferred; Tenant Outbox state remains authoritative.', {
        tenantId, communicationId: message.id,
        error: error instanceof Error ? error.message : 'unknown error',
      });
    }
  }
  return relayResult.relayed;
}

/**
 * A central wakeup is written only when the normal post-commit tenant relay
 * fails. It stores tenant routing metadata only; message data remains tenant-local.
 * Generation prevents a concurrent new wakeup from being deleted by an older
 * relay attempt that is finishing at the same time.
 */
export async function enqueueCommunicationRelayWakeup(tenantId: string): Promise<void> {
  const { queryRegistryWithRetry } = await import('./db');
  await queryRegistryWithRetry(
    `INSERT INTO public.platform_communication_relay_wakeups
       (tenant_id, generation, available_at)
     VALUES ($1, 1, now())
     ON CONFLICT (tenant_id) DO UPDATE
       SET generation = public.platform_communication_relay_wakeups.generation + 1,
           available_at = LEAST(public.platform_communication_relay_wakeups.available_at, now()),
           updated_at = now(),
           last_error_code = NULL`,
    [tenantId],
  );
}

type CommunicationRelayWakeup = {
  tenant_id: string;
  generation: string | number;
  attempt_count: number;
};

async function claimCommunicationRelayWakeups(): Promise<CommunicationRelayWakeup[]> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `WITH picked AS (
       SELECT tenant_id
         FROM public.platform_communication_relay_wakeups
        WHERE available_at <= now()
          AND (locked_until IS NULL OR locked_until <= now())
        ORDER BY available_at, created_at, tenant_id
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE public.platform_communication_relay_wakeups w
        SET locked_until = now() + make_interval(secs => $2::int),
            locked_by = $3,
            attempt_count = w.attempt_count + 1,
            updated_at = now()
       FROM picked
      WHERE w.tenant_id = picked.tenant_id
      RETURNING w.tenant_id, w.generation, w.attempt_count`,
    [RELAY_WAKEUP_BATCH_SIZE, RELAY_WAKEUP_LEASE_SECONDS, RELAY_WAKEUP_WORKER_ID],
  );
  return result.rows as CommunicationRelayWakeup[];
}

export type CommunicationRelayWakeupResult = {
  claimed: number;
  tenantsRelayed: number;
  messagesRelayed: number;
  failures: number;
  skipped: boolean;
};

let communicationRelayWakeupsInFlight = false;
let communicationRelayWakeupsPromise: Promise<CommunicationRelayWakeupResult> | null = null;

export function runCommunicationRelayWakeups(
  options: { skipProviderDispatch?: boolean } = {},
): Promise<CommunicationRelayWakeupResult> {
  if (communicationRelayWakeupsPromise) return communicationRelayWakeupsPromise;
  const currentRun = performCommunicationRelayWakeups(options);
  communicationRelayWakeupsPromise = currentRun;
  void currentRun.then(
    () => { if (communicationRelayWakeupsPromise === currentRun) communicationRelayWakeupsPromise = null; },
    () => { if (communicationRelayWakeupsPromise === currentRun) communicationRelayWakeupsPromise = null; },
  );
  return currentRun;
}

export function resolveProviderInventoryReconciliation(input: {
  providerStatus: string;
  providerBilledUnits: number | null;
  providerBillingConfirmed: boolean;
  providerSentEver: boolean;
  outboxFound: boolean;
}): 'consume' | 'release' | 'retain' {
  if (input.providerSentEver || ['sent', 'delivered'].includes(input.providerStatus) ||
      (input.providerBilledUnits !== null && input.providerBilledUnits > 0)) {
    return 'consume';
  }
  // A failure is releasable only when the authoritative Tenant Outbox row
  // carries explicit supplier confirmation that zero units were billed.
  if (['failed', 'rejected'].includes(input.providerStatus) &&
      input.outboxFound && input.providerBillingConfirmed && input.providerBilledUnits === 0) {
    return 'release';
  }
  // Accepted, missing billing evidence, and missing Tenant rows remain reserved.
  return 'retain';
}

async function reconcileTenantCommunicationInventoryReservations(
  tenantId: string,
  since: Date,
): Promise<number> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  const result = await queryRegistryWithRetry(
    `SELECT tenant_id, communication_id, channel, created_at,
            provider_account_id, provider_inventory_reserved_units, provider_inventory_reservation_key, provider_status
       FROM public.platform_communication_dispatch_queue
      WHERE tenant_id = $1
        AND provider_inventory_reserved_units > 0
        AND provider_account_id IS NOT NULL
        AND provider_status IN ('accepted', 'sent', 'delivered', 'failed', 'rejected')
        AND provider_inventory_settlement_state IN ('reserved', 'settlement_pending')
        -- A sent/delivered reservation is conclusively consumable even if its
        -- original settlement failed and the row is older than the normal
        -- 24-hour recovery window. Keep the broader recovery bounded and
        -- prioritize these definitive outcomes; ambiguous states stay retained.
        AND (provider_inventory_settlement_state = 'settlement_pending'
             OR updated_at >= $2 OR provider_status IN ('sent', 'delivered', 'failed', 'rejected'))
      ORDER BY CASE WHEN provider_status IN ('sent', 'delivered') THEN 0 ELSE 1 END,
               updated_at, communication_id
      LIMIT 100`,
    [tenantId, since],
  );
  if (!result.rowCount) return 0;

  // Provider status is mirrored to Registry, but billing evidence lives only
  // in the authoritative Tenant Outbox. Read only the candidate IDs.
  const outboxRows = await withTenant(tenantId, async (db) => db.query(
    `SELECT id, provider_billed_units, provider_billing_confirmed, provider_quota_units_consumed
       FROM public.communication_outbox
      WHERE id = ANY($1::uuid[])`,
    [(result.rows as Array<{ communication_id: string }>).map((row) => row.communication_id)],
  ));
  const billingEvidenceByCommunication = new Map(
    outboxRows.rows.map((row: {
      id: string; provider_billed_units: number; provider_billing_confirmed: boolean;
      provider_quota_units_consumed: number;
    }) => [row.id, {
      units: Number(row.provider_billed_units),
      confirmed: Boolean(row.provider_billing_confirmed),
      sentEver: Number(row.provider_quota_units_consumed) > 0,
    }] as const),
  );

  let settled = 0;
  for (const row of result.rows as Array<Pick<CommunicationDispatchJob,
    'tenant_id' | 'communication_id' | 'channel' | 'created_at' |
    'provider_account_id' | 'provider_inventory_reserved_units' | 'provider_inventory_reservation_key'> & { provider_status: string }>) {
    const evidence = billingEvidenceByCommunication.get(row.communication_id);
    const outcome = resolveProviderInventoryReconciliation({
      providerStatus: row.provider_status,
      providerBilledUnits: evidence?.units ?? null,
      providerBillingConfirmed: evidence?.confirmed ?? false,
      providerSentEver: evidence?.sentEver ?? false,
      outboxFound: Boolean(evidence),
    });
    if (outcome === 'retain') {
      if (['failed', 'rejected'].includes(row.provider_status)) {
        // Supplier failure without explicit zero-billing evidence is not safe
        // to release automatically. Keep the reservation, stop automatic
        // wakeups, and expose it through the existing provider manual-review lane.
        await queryRegistryWithRetry(
          `UPDATE public.platform_communication_dispatch_queue
              SET provider_inventory_settlement_state = 'manual_review',
                  provider_inventory_settlement_last_error_code = 'provider_billing_evidence_missing',
                  provider_reconcile_manual_review_at = COALESCE(provider_reconcile_manual_review_at, now()),
                  provider_reconcile_last_error_code = COALESCE(provider_reconcile_last_error_code, 'provider_billing_evidence_missing'),
                  updated_at = now()
            WHERE tenant_id = $1 AND communication_id = $2
              AND provider_inventory_reserved_units > 0`,
          [tenantId, row.communication_id],
        );
      }
      continue;
    }

    await settleCommunicationAdminInventory(
      row,
      outcome,
      outcome === 'consume'
        ? (evidence && evidence.units > 0 ? 'provider_billed_evidence' : 'provider_sent')
        : 'provider_rejected_confirmed_not_billed',
    );
    settled++;
  }
  return settled;
}

/**
 * Global bounded recovery for provider inventory settlements. The Runner's
 * indexed preflight wakes the Worker only while definitive unsettled outcomes
 * exist. No tenant-wide sweep is required.
 */
async function reconcilePendingCommunicationInventorySettlements(): Promise<number> {
  const { queryRegistryWithRetry } = await import('./db');
  const tenants = await queryRegistryWithRetry(
    `SELECT DISTINCT tenant_id
       FROM public.platform_communication_dispatch_queue
      WHERE provider_inventory_reserved_units > 0
        AND provider_account_id IS NOT NULL
        AND provider_inventory_settlement_state IN ('reserved', 'settlement_pending')
        AND provider_status IN ('sent', 'delivered', 'failed', 'rejected')
      ORDER BY tenant_id
      LIMIT 50`,
  );
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  let settled = 0;
  for (const row of tenants.rows as Array<{ tenant_id: string }>) {
    settled += await reconcileTenantCommunicationInventoryReservations(row.tenant_id, since);
  }
  return settled;
}

async function recoverSupersededCommunicationDispatchJobs(tenantId: string): Promise<void> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  const centralCandidates = await queryRegistryWithRetry(
    `SELECT communication_id
       FROM public.platform_communication_dispatch_queue
      WHERE tenant_id = $1 AND provider_status IS NULL
        AND (status <> 'cancelled' OR provider_inventory_reserved_units > 0)
      ORDER BY updated_at, communication_id
      LIMIT 100`,
    [tenantId],
  );
  if (!centralCandidates.rowCount) return;
  const communicationIds = centralCandidates.rows.map((row: { communication_id: string }) => String(row.communication_id));
  const pending = await withTenant(tenantId, async (db) => db.query(
    `SELECT id
       FROM public.communication_outbox
      WHERE id = ANY($1::uuid[])
        AND status = 'cancelled'
        AND last_error_code = 'superseded_by_newer_appointment_event'
        AND provider_status IS NULL
      ORDER BY updated_at, id`,
    [communicationIds],
  ));
  if (pending.rowCount) {
    await cancelCommunicationDispatchJobsBestEffort(
      tenantId,
      pending.rows.map((row: { id: string }) => String(row.id)),
    );
  }
  if (centralCandidates.rowCount >= 100) await enqueueCommunicationRelayWakeup(tenantId);
}

async function performCommunicationRelayWakeups(
  options: { skipProviderDispatch?: boolean } = {},
): Promise<CommunicationRelayWakeupResult> {
  if (communicationRelayWakeupsInFlight) {
    return { claimed: 0, tenantsRelayed: 0, messagesRelayed: 0, failures: 0, skipped: true };
  }
  communicationRelayWakeupsInFlight = true;
  try {
    const { queryRegistryWithRetry } = await import('./db');
    const schema = await queryRegistryWithRetry(
      `SELECT to_regclass('public.platform_communication_relay_wakeups') AS wakeup_table`,
    );
    if (!schema.rows[0]?.wakeup_table) {
      return { claimed: 0, tenantsRelayed: 0, messagesRelayed: 0, failures: 0, skipped: true };
    }

    const wakeups = await claimCommunicationRelayWakeups();
    const result: CommunicationRelayWakeupResult = {
      claimed: wakeups.length, tenantsRelayed: 0, messagesRelayed: 0, failures: 0, skipped: false,
    };

    const processWakeup = async (wakeup: CommunicationRelayWakeup) => {
      const tenantId = String(wakeup.tenant_id);
      const generation = String(wakeup.generation);
      try {
        // Recover cancelled/superseded Outbox rows first. If the immediate
        // best-effort cancellation nudge failed, this targeted wakeup safely
        // releases only rows whose provider dispatch was fenced before send.
        const reconciliationSince = new Date(Date.now() - 24 * 60 * 60 * 1000);
        await recoverSupersededCommunicationDispatchJobs(tenantId);
        // Repair recent terminal Outbox/queue mismatches before Relay. This
        // prevents a stale failed central row from being reset by ordinary Relay.
        await reconcileTenantOutboxFromRegistryQueue(tenantId, reconciliationSince);
        await reconcileRegistryQueueFromTenantOutbox(tenantId, reconciliationSince);
        const inventorySettled = await reconcileTenantCommunicationInventoryReservations(tenantId, reconciliationSince);
        if (inventorySettled >= 100) await enqueueCommunicationRelayWakeup(tenantId);
        // A targeted wakeup is also a bounded opportunity to repair monthly
        // projections from the tenant summary and the central inventory ledger.
        await syncTenantCommunicationMonthlySummariesBestEffort(tenantId);
        const relayed = await relayTenantCommunicationOutbox(tenantId, 100);
        result.tenantsRelayed++;
        result.messagesRelayed += relayed;
        if (relayed > 0) {
          // Await the shared Worker promise so an HTTP-triggered Relay request
          // does not finish while its follow-up work is still running.
          await runCommunicationWorker({ skipProviderDispatch: options.skipProviderDispatch });
        }

        if (relayed >= 100) {
          // More than one bounded batch may be waiting for this tenant.
          await queryRegistryWithRetry(
            `UPDATE public.platform_communication_relay_wakeups
                SET available_at = now(), locked_until = NULL, locked_by = NULL,
                    last_error_code = NULL, updated_at = now()
              WHERE tenant_id = $1 AND locked_by = $2`,
            [tenantId, RELAY_WAKEUP_WORKER_ID],
          );
        } else {
          // Delete only the generation we claimed. A concurrent enqueue bumps
          // generation, making this delete a no-op and preserving the new wakeup.
          const deleted = await queryRegistryWithRetry(
            `DELETE FROM public.platform_communication_relay_wakeups
              WHERE tenant_id = $1 AND locked_by = $2 AND generation = $3::bigint
              RETURNING tenant_id`,
            [tenantId, RELAY_WAKEUP_WORKER_ID, generation],
          );
          if (deleted.rowCount === 0) {
            // A newer event arrived while this generation was being relayed.
            // Release our lease so the new generation can be processed promptly.
            await queryRegistryWithRetry(
              `UPDATE public.platform_communication_relay_wakeups
                  SET available_at = now(), locked_until = NULL, locked_by = NULL,
                      updated_at = now()
                WHERE tenant_id = $1 AND locked_by = $2`,
              [tenantId, RELAY_WAKEUP_WORKER_ID],
            );
          }
        }
      } catch (error) {
        result.failures++;
        const delaySeconds = Math.min(1800, 60 * (2 ** Math.min(5, Math.max(0, Number(wakeup.attempt_count) - 1))));
        await queryRegistryWithRetry(
          `UPDATE public.platform_communication_relay_wakeups
              SET available_at = now() + make_interval(secs => $4::int),
                  locked_until = NULL, locked_by = NULL,
                  last_error_code = $3, updated_at = now()
            WHERE tenant_id = $1 AND locked_by = $2`,
          [tenantId, RELAY_WAKEUP_WORKER_ID,
            String((error as { code?: string })?.code ?? 'tenant_relay_failed').slice(0, 128),
            delaySeconds],
        ).catch((registryError) => {
          console.warn('Could not reschedule communication wakeup; manual recovery may be required.', registryError instanceof Error ? registryError.message : 'unknown error');
        });
        console.warn('Targeted communication relay failed for tenant ' + tenantId + ':', error instanceof Error ? error.message : 'unknown error');
      }
    };
    // Bound simultaneous tenant DB wakeups; the pool cache allows up to two
    // connections per tenant, so processing all 50 at once could spike to 50 DBs.
    for (let offset = 0; offset < wakeups.length; offset += RELAY_WAKEUP_CONCURRENCY) {
      const batch = wakeups.slice(offset, offset + RELAY_WAKEUP_CONCURRENCY);
      await Promise.all(batch.map(processWakeup));
    }

    if (wakeups.length) {
      console.info('Communication targeted relay claimed ' + result.claimed +
        ' tenant wakeup(s), relayed ' + result.messagesRelayed +
        ' message reference(s), failures: ' + result.failures + '.');
    }
    return result;
  } finally {
    communicationRelayWakeupsInFlight = false;
  }
}

export type CommunicationDispatchJob = {
  id: string;
  tenant_id: string;
  communication_id: string;
  channel: 'sms' | 'whatsapp';
  event_type: string;
  priority: number;
  attempt_count: number;
  created_at: Date;
  updated_at: Date;
  previous_status: 'pending' | 'processing' | 'waiting_for_capacity';
  capacity_attempt_count: number;
  provider_account_id?: string | null;
  provider_inventory_reserved_units?: number;
  provider_inventory_reservation_key?: string | null;
  released_provider_quota_units?: number;
  released_provider_units?: number;
};

/**
 * Claim at most one due job per tenant and refuse another claim while that tenant
 * already owns an unexpired lease. A locked cursor row serializes only the short
 * claim transaction; actual delivery work can run in parallel across tenants.
 * Expired leases are reclaimable after crashes.
 */
export async function claimCommunicationDispatchJobsWithClient(
  client: pg.PoolClient,
  limit: number,
  workerId: string,
  leaseSeconds = 30,
): Promise<CommunicationDispatchJob[]> {
  await client.query('BEGIN');
  try {
    const cursor = await client.query(
      'SELECT last_dispatched_tenant_id FROM public.platform_communication_relay_state WHERE id = 1 FOR UPDATE',
    );
    if (!cursor.rows[0]) throw new Error('communication_dispatch_state_missing');
    const lastTenantId = cursor.rows[0].last_dispatched_tenant_id ?? null;
    const result = await client.query(
      `WITH tenant_head AS (
         -- Keep FIFO within a business, including a capacity-waiting head row
         -- whose next available_at is still in the future. A newer message
         -- must not consume stock ahead of that older waiting message.
         SELECT DISTINCT ON (q.tenant_id)
                q.id, q.tenant_id, q.status, q.available_at, q.locked_until,
                q.created_at, q.priority
           FROM public.platform_communication_dispatch_queue q
          WHERE q.status IN ('pending', 'waiting_for_capacity', 'processing')
            -- Future reminders are scheduled work, not FIFO blockers; they join
            -- the tenant's normal order when their available_at time arrives.
            AND NOT (q.event_type = 'appointment_reminder' AND q.status = 'pending' AND q.available_at > now())
          ORDER BY q.tenant_id, q.created_at, q.priority DESC, q.id
       ),
       ranked AS (
         SELECT h.id, h.tenant_id, 1 AS tenant_rank
           FROM tenant_head h
          WHERE (
                  (h.status IN ('pending', 'waiting_for_capacity') AND h.available_at <= now())
               OR (h.status = 'processing' AND (h.locked_until IS NULL OR h.locked_until <= now()))
                )
            AND NOT EXISTS (
              SELECT 1
                FROM public.platform_communication_dispatch_queue active
               WHERE active.tenant_id = h.tenant_id
                 AND active.status = 'processing'
                 AND active.locked_until > now()
            )
       ),
       picked AS (
         SELECT q.id, q.tenant_id, q.status AS previous_status,
                CASE WHEN $2::uuid IS NULL OR q.tenant_id > $2::uuid THEN 0 ELSE 1 END AS wrap_order
           FROM public.platform_communication_dispatch_queue q
           JOIN ranked r ON r.id = q.id
          WHERE r.tenant_rank = 1
          ORDER BY wrap_order, q.tenant_id
          LIMIT $1
          FOR UPDATE OF q SKIP LOCKED
       ),
       claimed AS (
         UPDATE public.platform_communication_dispatch_queue q
            SET status = 'processing',
                attempt_count = q.attempt_count + CASE WHEN p.previous_status = 'waiting_for_capacity' THEN 0 ELSE 1 END,
                locked_until = now() + make_interval(secs => $3::int),
                locked_by = $4,
                updated_at = now()
           FROM picked p
          WHERE q.id = p.id
          RETURNING q.id, q.tenant_id, q.communication_id, q.channel,
                    q.event_type, q.priority, q.attempt_count, q.created_at, q.updated_at,
                    q.provider_account_id, q.provider_inventory_reserved_units,
                    q.provider_inventory_reservation_key, q.capacity_attempt_count, p.previous_status
       ),
       cursor_update AS (
         UPDATE public.platform_communication_relay_state
            SET last_dispatched_tenant_id = (
              SELECT tenant_id FROM picked
               ORDER BY wrap_order DESC, tenant_id DESC
               LIMIT 1
            ),
                updated_at = now()
          WHERE id = 1 AND EXISTS (SELECT 1 FROM picked)
          RETURNING id
       )
       SELECT claimed.*
         FROM claimed
         CROSS JOIN cursor_update
        ORDER BY CASE WHEN $2::uuid IS NULL OR claimed.tenant_id > $2::uuid THEN 0 ELSE 1 END,
                 claimed.tenant_id`,
      [Math.max(1, Math.min(100, limit)), lastTenantId, Math.max(5, Math.min(300, leaseSeconds)), workerId],
    );
    await client.query('COMMIT');
    return result.rows as CommunicationDispatchJob[];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function claimCommunicationDispatchJobs(
  limit: number,
  workerId: string,
  leaseSeconds = 30,
): Promise<CommunicationDispatchJob[]> {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try {
    return await claimCommunicationDispatchJobsWithClient(client, limit, workerId, leaseSeconds);
  } finally {
    client.release();
  }
}

export async function cancelClaimedCommunicationDispatchJob(
  jobId: string,
  workerId: string,
): Promise<boolean> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET status = 'cancelled', locked_until = NULL, locked_by = NULL,
            last_error_code = 'tenant_outbox_message_cancelled', updated_at = now()
      WHERE id = $1 AND status = 'processing' AND locked_by = $2
      RETURNING id`,
    [jobId, workerId],
  );
  return result.rowCount === 1;
}

export async function blockCommunicationDispatchJob(
  jobId: string,
  workerId: string,
  errorCode: string,
): Promise<boolean> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET status = 'blocked', locked_until = NULL, locked_by = NULL,
            last_error_code = $3, updated_at = now()
      WHERE id = $1 AND status = 'processing' AND locked_by = $2
      RETURNING id`,
    [jobId, workerId, errorCode.slice(0, 128)],
  );
  return result.rowCount === 1;
}

export async function completeCommunicationDispatchJob(
  jobId: string,
  workerId: string,
): Promise<boolean> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET status = 'completed', completed_at = now(), updated_at = now(),
            locked_until = NULL, locked_by = NULL, last_error_code = NULL
      WHERE id = $1 AND status = 'processing' AND locked_by = $2
      RETURNING id`,
    [jobId, workerId],
  );
  return result.rowCount === 1;
}


export function shouldSuppressUnknownProviderReplay(providerRunId: string | null, appointmentEligible: boolean | null): boolean {
  return !providerRunId?.trim() && appointmentEligible !== true;
}

export function shouldReplayUnknownProviderRequest(providerStatus: 'unknown' | 'accepted' | 'sent', providerRunId: string | null): boolean {
  return providerStatus === 'unknown' && !providerRunId?.trim();
}

export function providerStatusReconciliationDelaySeconds(providerStatus: 'unknown' | 'accepted' | 'sent', attemptCount: number): number | null {
  if (providerStatus === 'unknown') return attemptCount === 1 ? 600 : null;
  if (attemptCount === 1) return 30 * 60;
  if (attemptCount === 2) return 24 * 60 * 60;
  return null;
}

export function canReconcileProviderStatus(input: {
  providerCode: string;
  hasCredential: boolean;
  hasRunId: boolean;
  providerEnabled: boolean;
  accountEnabled: boolean;
}): boolean {
  if (input.providerCode !== 'vibrate' || !input.hasCredential) return false;
  // A known runId is read-only status lookup; disabling the route must not stop settlement.
  return input.hasRunId || (input.providerEnabled && input.accountEnabled);
}

export type VibrateRunStatusReport = {
  allDelivered: boolean;
  deliveryTimes?: Array<{ messageId?: string; status?: string }>;
  nonDeliveredMessages?: Array<{ messageId?: string; status?: string }>;
};

/** Map Vibrate's run-level report into the provider lifecycle used by BTime. */
export function mapVibrateRunStatus(report: VibrateRunStatusReport): 'accepted' | 'sent' | 'delivered' | 'failed' | null {
  if (report.allDelivered) return 'delivered';
  const rawStatus = report.nonDeliveredMessages?.[0]?.status ?? report.deliveryTimes?.[0]?.status ?? '';
  if (rawStatus === 'queued' || rawStatus === 'in_progress') return 'accepted';
  if (rawStatus === 'sent' || rawStatus === 'delivered' || rawStatus === 'failed') return rawStatus;
  return null;
}

export type CentralQueueReconciledStatus = 'completed' | 'failed' | 'blocked' | 'cancelled';

export type TenantOutboxReconciledStatus = 'ready_for_provider' | 'failed' | 'blocked' | 'cancelled' | 'expired';

/** Map a terminal central state back without losing the Outbox expiry distinction. */
export function mapCentralQueueStatusToTenantOutbox(
  status: string,
  lastErrorCode: string | null,
): TenantOutboxReconciledStatus | null {
  if (status === 'completed') return 'ready_for_provider';
  if (status === 'failed' && ['waiting_for_capacity_expired', 'appointment_date_passed_before_dispatch', 'appointment_reference_missing_before_dispatch', 'appointment_reminder_window_expired', 'appointment_reminder_schedule_invalid', 'appointment_reminder_not_due'].includes(lastErrorCode ?? '')) {
    return 'expired';
  }
  if (status === 'cancelled' && ['provider_ready_expired', 'appointment_date_passed_before_provider_dispatch', 'appointment_reference_missing_before_provider_dispatch', 'appointment_no_longer_active_before_provider_dispatch'].includes(lastErrorCode ?? '')) return 'expired';
  if (status === 'failed' || status === 'blocked' || status === 'cancelled') return status;
  return null;
}

/** Tenant Outbox is authoritative. Expiry has two central meanings depending on where it expired. */
export function mapTenantOutboxStatusToCentralQueue(
  status: string,
  lastErrorCode: string | null,
): CentralQueueReconciledStatus | null {
  if (status === 'ready_for_provider') return 'completed';
  if (status === 'expired') return ['provider_ready_expired', 'appointment_date_passed_before_provider_dispatch', 'appointment_reference_missing_before_provider_dispatch', 'appointment_no_longer_active_before_provider_dispatch'].includes(lastErrorCode ?? '') ? 'cancelled' : 'failed';
  if (status === 'failed' || status === 'blocked' || status === 'cancelled') return status;
  return null;
}

export type CommunicationProviderMirrorInput = {
  tenantId: string; communicationId: string; providerName: string | null;
  providerMessageId: string | null;
  providerRunId?: string | null;
  providerStatus: 'submitted' | 'accepted' | 'sent' | 'delivered' | 'failed' | 'rejected' | 'unknown';
  providerResponseCode: string | null; providerResponseAt: Date;
  providerStatusSource: 'api_response' | 'webhook' | 'reconciliation';
};

/** Mirror the authoritative Tenant Outbox provider state without changing queue.status. */
export async function syncCommunicationProviderStateToRegistryWithClient(
  client: pg.PoolClient, input: CommunicationProviderMirrorInput,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE public.platform_communication_dispatch_queue
        SET provider_name = COALESCE($3, provider_name),
            provider_message_id = COALESCE($4, provider_message_id),
            provider_run_id = COALESCE($9, provider_run_id),
            provider_status = CASE WHEN
              provider_status IS NULL OR (
                provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE $5::text
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE $5::text
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (provider_response_at IS NULL OR provider_response_at <= $7::timestamptz)
                  )
                )
              )
            THEN $5 ELSE provider_status END,
            provider_response_code = CASE WHEN
              provider_status IS NULL OR (
                provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE $5::text
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE $5::text
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (provider_response_at IS NULL OR provider_response_at <= $7::timestamptz)
                  )
                )
              )
            THEN $6 ELSE provider_response_code END,
            provider_response_at = CASE WHEN
              provider_status IS NULL OR (
                provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE $5::text
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE $5::text
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (provider_response_at IS NULL OR provider_response_at <= $7::timestamptz)
                  )
                )
              )
            THEN GREATEST(COALESCE(provider_response_at, $7::timestamptz), $7::timestamptz)
            ELSE provider_response_at END,
            provider_status_source = CASE WHEN
              provider_status IS NULL OR (
                provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE $5::text
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE $5::text
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (provider_response_at IS NULL OR provider_response_at <= $7::timestamptz)
                  )
                )
              )
            THEN $8 ELSE provider_status_source END,
            provider_reconcile_attempt_count = CASE WHEN $5 = 'sent' THEN 0 ELSE provider_reconcile_attempt_count END,
            provider_reconcile_after_at = CASE
              WHEN $5 = 'sent' AND provider_status NOT IN ('delivered', 'failed', 'rejected') THEN now() + interval '30 minutes'
              WHEN $5 IN ('delivered', 'failed', 'rejected') THEN NULL
              ELSE provider_reconcile_after_at END,
            provider_reconcile_last_error_code = CASE WHEN $5 IN ('sent', 'delivered', 'failed', 'rejected') THEN NULL ELSE provider_reconcile_last_error_code END,
            provider_reconcile_manual_review_at = CASE WHEN $5 IN ('sent', 'delivered', 'failed', 'rejected') THEN NULL ELSE provider_reconcile_manual_review_at END,
            updated_at = now()
      WHERE tenant_id = $1 AND communication_id = $2
      RETURNING id`,
    [input.tenantId, input.communicationId, input.providerName, input.providerMessageId,
      input.providerStatus, input.providerResponseCode, input.providerResponseAt, input.providerStatusSource, input.providerRunId ?? null],
  );
  return result.rowCount === 1;
}

export async function syncCommunicationProviderStateToRegistry(
  input: CommunicationProviderMirrorInput,
): Promise<boolean> {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try { return await syncCommunicationProviderStateToRegistryWithClient(client, input); }
  finally { client.release(); }
}

export async function retryCommunicationDispatchJob(
  jobId: string,
  workerId: string,
  delaySeconds: number,
  errorCode: string,
): Promise<boolean> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET status = 'pending',
            available_at = now() + make_interval(secs => $3::int),
            locked_until = NULL, locked_by = NULL,
            last_error_code = $4, updated_at = now()
      WHERE id = $1 AND status = 'processing' AND locked_by = $2
      RETURNING id`,
    [jobId, workerId, Math.max(1, Math.min(86_400, delaySeconds)), errorCode.slice(0, 128)],
  );
  return result.rowCount === 1;
}


export async function deferCommunicationDispatchForCapacity(
  jobId: string,
  workerId: string,
  errorCode: string,
  delaySeconds = 600,
): Promise<boolean> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET status = 'waiting_for_capacity',
            capacity_attempt_count = capacity_attempt_count + 1,
            available_at = now() + make_interval(secs => $3::int),
            locked_until = NULL, locked_by = NULL,
            last_error_code = $4, updated_at = now()
      WHERE id = $1 AND status = 'processing' AND locked_by = $2
      RETURNING id`,
    [jobId, workerId, Math.max(60, Math.min(86_400, delaySeconds)), errorCode.slice(0, 128)],
  );
  return result.rowCount === 1;
}

export async function failCommunicationDispatchJob(
  jobId: string,
  workerId: string,
  errorCode: string,
): Promise<boolean> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET status = 'failed', locked_until = NULL, locked_by = NULL,
            last_error_code = $3, updated_at = now()
      WHERE id = $1 AND status = 'processing' AND locked_by = $2
      RETURNING id`,
    [jobId, workerId, errorCode.slice(0, 128)],
  );
  return result.rowCount === 1;
}

export type PlatformCommunicationSummaryEventType =
  | 'created' | 'provider_accepted' | 'delivered'
  | 'failed' | 'provider_failed' | 'provider_unknown' | 'provider_unknown_resolved' | 'blocked' | 'cancelled' | 'retry'
  | 'quota_reserved' | 'quota_consumed' | 'quota_released'
  | 'provider_reserved' | 'provider_released' | 'provider_consumed' | 'provider_billed' | 'provider_refunded'
  | 'queue_pending' | 'queue_processing' | 'queue_completed'
  | 'queue_failed' | 'queue_blocked' | 'queue_cancelled' | 'queue_cancelled_pending' | 'queue_cancelled_completed' | 'queue_cancelled_failed' | 'queue_cancelled_blocked' | 'queue_requeued' | 'queue_retry_pending'


export type PlatformCommunicationSummaryEventInput = {
  tenantId: string;
  eventKey: string;
  communicationId?: string | null;
  periodStart: string;
  channel: 'sms' | 'whatsapp';
  eventType: PlatformCommunicationSummaryEventType;
  units?: number;
  attemptCount?: number;
  errorCode?: string | null;
};

export async function recordPlatformCommunicationSummaryEventWithClient(
  client: pg.PoolClient,
  input: PlatformCommunicationSummaryEventInput,
): Promise<boolean> {
  if (!input.eventKey.trim() || input.eventKey.length > 256) throw new Error('communication_summary_event_key_invalid');
  const countEvents = new Set<PlatformCommunicationSummaryEventType>([
    'created', 'provider_accepted', 'delivered', 'failed', 'provider_failed', 'provider_unknown', 'provider_unknown_resolved', 'blocked', 'cancelled',
    'retry', 'queue_pending', 'queue_processing', 'queue_completed', 'queue_failed',
    'queue_blocked', 'queue_cancelled', 'queue_cancelled_pending', 'queue_cancelled_completed', 'queue_cancelled_failed', 'queue_cancelled_blocked', 'queue_requeued', 'queue_retry_pending',
  ]);
  const units = input.units ?? (countEvents.has(input.eventType) ? 1 : 0);
  if (!Number.isInteger(units) || units < 0) throw new Error('communication_summary_event_units_invalid');

  const communicationId = input.communicationId ??
    (/^communication:([0-9a-f-]{36}):/i.exec(input.eventKey)?.[1] ?? null);

  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO public.platform_communication_summary_events
         (tenant_id, event_key, communication_id, period_start, channel, event_type, units, attempt_count, error_code)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9)
       ON CONFLICT (tenant_id, event_key) DO NOTHING
       RETURNING event_key`,
      [input.tenantId, input.eventKey, communicationId, input.periodStart, input.channel, input.eventType, units,
        Math.max(0, Math.trunc(input.attemptCount ?? 0)), input.errorCode?.slice(0, 128) ?? null],
    );
    if (!inserted.rowCount) {
      await client.query('COMMIT');
      return false;
    }

    await client.query(
      `INSERT INTO public.platform_communication_monthly_summaries
         (tenant_id, period_start, channel)
       VALUES ($1, $2::date, $3)
       ON CONFLICT (tenant_id, period_start, channel) DO NOTHING`,
      [input.tenantId, input.periodStart, input.channel],
    );

    const deltas: Record<PlatformCommunicationSummaryEventType, {
      counter: string;
      direction?: 1 | -1;
      secondaryCounter?: string;
      secondaryDirection?: 1 | -1;
    }> = {
      created: { counter: 'created_count' },
      provider_accepted: { counter: 'provider_accepted_count' },
      delivered: { counter: 'delivered_count' },
      failed: { counter: 'failed_count' },
      provider_failed: { counter: 'provider_failed_count' },
      provider_unknown: { counter: 'unknown_count' },
      provider_unknown_resolved: { counter: 'unknown_count', direction: -1 },
      blocked: { counter: 'blocked_count' },
      cancelled: { counter: 'cancelled_count' },
      retry: { counter: 'retry_attempt_count' },
      quota_reserved: { counter: 'provider_quota_units_reserved' },
      quota_consumed: {
        counter: 'provider_quota_units_consumed',
        secondaryCounter: 'provider_quota_units_reserved',
        secondaryDirection: -1,
      },
      quota_released: { counter: 'provider_quota_units_reserved', direction: -1 },
      provider_reserved: { counter: 'provider_units_reserved' },
      provider_released: { counter: 'provider_units_reserved', direction: -1 },
      provider_consumed: { counter: 'provider_units_consumed' },
      provider_billed: { counter: 'provider_units_billed' },
      provider_refunded: { counter: 'provider_units_refunded' },
      queue_pending: { counter: 'queue_pending_count' },
      queue_processing: { counter: 'queue_processing_count', secondaryCounter: 'queue_pending_count', secondaryDirection: -1 },
      queue_completed: { counter: 'queue_completed_count', secondaryCounter: 'queue_processing_count', secondaryDirection: -1 },
      queue_failed: { counter: 'queue_failed_count', secondaryCounter: 'queue_processing_count', secondaryDirection: -1 },
      queue_blocked: { counter: 'queue_blocked_count', secondaryCounter: 'queue_processing_count', secondaryDirection: -1 },
      queue_cancelled: { counter: 'queue_cancelled_count', secondaryCounter: 'queue_processing_count', secondaryDirection: -1 },
      queue_cancelled_pending: { counter: 'queue_cancelled_count', secondaryCounter: 'queue_pending_count', secondaryDirection: -1 },
      queue_cancelled_completed: { counter: 'queue_cancelled_count', secondaryCounter: 'queue_completed_count', secondaryDirection: -1 },
      queue_cancelled_failed: { counter: 'queue_cancelled_count', secondaryCounter: 'queue_failed_count', secondaryDirection: -1 },
      queue_cancelled_blocked: { counter: 'queue_cancelled_count', secondaryCounter: 'queue_blocked_count', secondaryDirection: -1 },
      queue_requeued: { counter: 'queue_failed_count', direction: -1, secondaryCounter: 'queue_pending_count', secondaryDirection: 1 },
      queue_retry_pending: { counter: 'queue_pending_count', secondaryCounter: 'queue_processing_count', secondaryDirection: -1 },
    };
    const delta = deltas[input.eventType];
    const direction = delta.direction ?? 1;
    const counterDelta = units;
    await client.query(
      `UPDATE public.platform_communication_monthly_summaries
          SET ${delta.counter} = GREATEST(0, ${delta.counter} + $4),
              updated_at = now()
        WHERE tenant_id = $1 AND period_start = $2::date AND channel = $3`,
      [input.tenantId, input.periodStart, input.channel, direction * counterDelta],
    );
    if (delta.secondaryCounter) {
      await client.query(
        `UPDATE public.platform_communication_monthly_summaries
            SET ${delta.secondaryCounter} = GREATEST(0, ${delta.secondaryCounter} + $4),
                updated_at = now()
          WHERE tenant_id = $1 AND period_start = $2::date AND channel = $3`,
        [input.tenantId, input.periodStart, input.channel, (delta.secondaryDirection ?? 1) * units],
      );
    }
    if (input.eventType === 'queue_failed' || input.eventType === 'provider_failed') {
      await client.query(
        `UPDATE public.platform_communication_monthly_summaries
            SET max_failed_attempts = GREATEST(max_failed_attempts, $4),
                failed_error_codes = CASE
                  WHEN $5::text IS NULL OR $5 = ANY(failed_error_codes) THEN failed_error_codes
                  ELSE array_append(failed_error_codes, $5::text)
                END,
                updated_at = now()
          WHERE tenant_id = $1 AND period_start = $2::date AND channel = $3`,
        [input.tenantId, input.periodStart, input.channel,
          Math.max(0, Math.trunc(input.attemptCount ?? 0)), input.errorCode?.slice(0, 128) ?? null],
      );
    }
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function recordPlatformCommunicationSummaryEvent(
  input: PlatformCommunicationSummaryEventInput,
): Promise<boolean> {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try {
    return await recordPlatformCommunicationSummaryEventWithClient(client, input);
  } finally {
    client.release();
  }
}

async function recordCommunicationJobSummaryBestEffort(
  job: CommunicationDispatchJob,
  eventType: PlatformCommunicationSummaryEventType,
  eventSuffix: string,
  units = 1,
  failureDetails?: { attemptCount?: number; errorCode?: string },
): Promise<void> {
  try {
    const { withTenant } = await import('./db');
    const periodStart = await withTenant(job.tenant_id, async (db) => {
      const row = (await db.query(
        `SELECT date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS message_period_start,
                 COALESCE(provider_quota_period_start, date_trunc('month', created_at AT TIME ZONE 'UTC')::date) AS quota_period_start
            FROM public.communication_outbox WHERE id = $1`,
        [job.communication_id],
      )).rows[0] as { message_period_start: Date; quota_period_start: Date } | undefined;
      const period = eventType === 'quota_reserved' || eventType === 'quota_consumed' || eventType === 'quota_released'
        ? row?.quota_period_start : row?.message_period_start;
      return period ? new Date(period).toISOString().slice(0, 10) : null;
    }) ?? (job.created_at ? new Date(job.created_at).toISOString().slice(0, 7) + '-01' : null);
    if (!periodStart) return;
    await recordPlatformCommunicationSummaryEvent({
      tenantId: job.tenant_id,
      eventKey: 'dispatch:' + job.id + ':attempt:' + job.attempt_count + ':lease:' + new Date(job.updated_at).getTime() + ':' + eventSuffix,
      communicationId: job.communication_id,
      periodStart,
      channel: job.channel,
      eventType,
      units,
      attemptCount: failureDetails?.attemptCount,
      errorCode: failureDetails?.errorCode,
    });
  } catch (error) {
    console.warn('Communication monthly summary update failed; lifecycle processing remains authoritative.', {
      communicationId: job.communication_id,
      eventType,
      error: error instanceof Error ? error.message : 'unknown error',
    });
  }
}

/**
 * Settles the platform-owned inventory reservation independently from the
 * business monthly quota. Missing account metadata is expected for legacy
 * queue rows created before inventory enforcement.
 */
async function settleCommunicationAdminInventory(
  job: Pick<CommunicationDispatchJob, 'tenant_id' | 'communication_id' | 'channel' | 'created_at' | 'provider_account_id' | 'provider_inventory_reserved_units' | 'provider_inventory_reservation_key'>,
  outcome: 'consume' | 'release',
  reason: string,
): Promise<void> {
  const accountId = job.provider_account_id;
  const units = Math.max(0, Number(job.provider_inventory_reserved_units) || 0);
  if (!accountId || units < 1) return;
  const { queryRegistryWithRetry } = await import('./db');
  // Persist intent before touching the append-only ledger. If the ledger commit
  // succeeds but the following Registry update fails, the same idempotency key
  // makes the next recovery attempt safe.
  await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET provider_inventory_settlement_state = 'settlement_pending',
            provider_inventory_settlement_last_attempt_at = now(),
            provider_inventory_settlement_last_error_code = NULL,
            updated_at = now()
      WHERE tenant_id = $1 AND communication_id = $2
        AND provider_account_id = $3 AND provider_inventory_reserved_units = $4
        AND provider_inventory_settlement_state NOT IN ('settled_consumed', 'settled_released')`,
    [job.tenant_id, job.communication_id, accountId, units],
  );
  const { settleProviderInventoryReservation } = await import('./communicationInventory');
  try {
    await settleProviderInventoryReservation({
      accountId,
      tenantId: job.tenant_id,
      communicationId: job.communication_id,
      idempotencyKey: (job.provider_inventory_reservation_key ?? ('communication:' + job.communication_id + ':provider-inventory:reserve:legacy')) + ':settle:' + outcome,
      units,
      outcome,
    });
    await queryRegistryWithRetry(
      `UPDATE public.platform_communication_dispatch_queue
          SET provider_inventory_reserved_units = 0,
              provider_inventory_settlement_state = $5,
              provider_inventory_settlement_last_error_code = NULL,
              updated_at = now()
        WHERE tenant_id = $1 AND communication_id = $2 AND provider_account_id = $3
          AND provider_inventory_reserved_units = $4`,
      [job.tenant_id, job.communication_id, accountId, units,
        outcome === 'consume' ? 'settled_consumed' : 'settled_released'],
    );
  } catch (error) {
    const errorCode = String((error as { code?: string })?.code ?? 'provider_inventory_settlement_failed').slice(0, 128);
    await queryRegistryWithRetry(
      `UPDATE public.platform_communication_dispatch_queue
          SET provider_inventory_settlement_last_error_code = $5, updated_at = now()
        WHERE tenant_id = $1 AND communication_id = $2
          AND provider_account_id = $3 AND provider_inventory_reserved_units = $4
          AND provider_inventory_settlement_state = 'settlement_pending'`,
      [job.tenant_id, job.communication_id, accountId, units, errorCode],
    ).catch(() => {});
    throw error;
  }
  const periodStart = new Date(job.created_at).toISOString().slice(0, 7) + '-01';
  await recordPlatformCommunicationSummaryEvent({
    tenantId: job.tenant_id,
    eventKey: 'communication:' + job.communication_id + ':provider-inventory:' + (job.provider_inventory_reservation_key ?? 'legacy') + ':' + outcome,
    periodStart,
    channel: job.channel,
    eventType: outcome === 'consume' ? 'provider_consumed' : 'provider_released',
    units,
    errorCode: outcome === 'release' ? reason : null,
  });
}

export async function settleCommunicationAdminInventoryForCommunication(
  tenantId: string,
  communicationId: string,
  outcome: 'consume' | 'release',
  reason: string,
): Promise<boolean> {
  const { queryRegistryWithRetry } = await import('./db');
  const result = await queryRegistryWithRetry(
    `SELECT tenant_id, communication_id, channel, created_at,
            provider_account_id, provider_inventory_reserved_units, provider_inventory_reservation_key
       FROM public.platform_communication_dispatch_queue
      WHERE tenant_id = $1 AND communication_id = $2`,
    [tenantId, communicationId],
  );
  const row = result.rows[0] as Pick<CommunicationDispatchJob,
    'tenant_id' | 'communication_id' | 'channel' | 'created_at' |
    'provider_account_id' | 'provider_inventory_reserved_units' | 'provider_inventory_reservation_key'> | undefined;
  if (!row || !row.provider_account_id || Number(row.provider_inventory_reserved_units) < 1) return false;
  await settleCommunicationAdminInventory(row, outcome, reason);
  return true;
}

export type CommunicationRelayResult = {
  tenantsChecked: number;
  messagesRelayed: number;
  failures: number;
  skipped: boolean;
  hasMore: boolean;
  sweepComplete?: boolean;
};

async function reconcileTenantOutboxFromRegistryQueue(
  tenantId: string,
  since: Date | null,
): Promise<number> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  const terminalQueueRows = await queryRegistryWithRetry(
    `SELECT communication_id, status, last_error_code
       FROM public.platform_communication_dispatch_queue
      WHERE tenant_id = $1
        AND status IN ('completed', 'failed', 'blocked', 'cancelled')
        AND ($2::timestamptz IS NULL OR updated_at >= $2::timestamptz)
      ORDER BY updated_at, communication_id`,
    [tenantId, since],
  );
  if (!terminalQueueRows.rowCount) return 0;

  const rows = terminalQueueRows.rows as Array<{
    communication_id: string;
    status: 'completed' | 'failed' | 'blocked' | 'cancelled';
    last_error_code: string | null;
  }>;
  const desiredOutboxStatuses = rows.map((row) => mapCentralQueueStatusToTenantOutbox(row.status, row.last_error_code));

  return withTenant(tenantId, async (db) => {
    const result = await db.query(
      `WITH queue_state AS (
         SELECT *
           FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[])
             AS q(communication_id, queue_status, last_error_code, desired_outbox_status)
       ), pending AS (
         SELECT o.id, o.channel, o.created_at,
                COALESCE(o.provider_quota_period_start, date_trunc('month', o.created_at AT TIME ZONE 'UTC')::date) AS quota_period_start,
                o.provider_quota_units_reserved, o.provider_units_reserved,
                q.queue_status, q.last_error_code, q.desired_outbox_status
           FROM public.communication_outbox o
           JOIN queue_state q ON q.communication_id = o.id
          WHERE o.status IN ('pending_dispatch', 'queued', 'processing')
             OR (o.status = 'waiting_for_capacity' AND q.queue_status IN ('failed', 'blocked', 'cancelled'))
          FOR UPDATE OF o
       ), changed AS (
         UPDATE public.communication_outbox o
            SET status = p.desired_outbox_status,
                provider_quota_units_reserved = CASE
                  WHEN p.queue_status IN ('failed', 'blocked', 'cancelled') THEN 0
                  ELSE o.provider_quota_units_reserved END,
                provider_units_reserved = CASE
                  WHEN p.queue_status IN ('failed', 'blocked', 'cancelled') THEN 0
                  ELSE o.provider_units_reserved END,
                last_error_code = COALESCE(o.last_error_code, p.last_error_code),
                updated_at = now()
           FROM pending p
          WHERE o.id = p.id
          RETURNING p.channel, p.quota_period_start, p.queue_status,
                    p.provider_quota_units_reserved,
                    p.provider_units_reserved
       ), released AS (
         SELECT channel,
                quota_period_start AS period_start,
                COALESCE(sum(provider_quota_units_reserved) FILTER (
                  WHERE queue_status IN ('failed', 'blocked', 'cancelled')
                ), 0)::int AS provider_quota_units,
                COALESCE(sum(provider_units_reserved) FILTER (
                  WHERE queue_status IN ('failed', 'blocked', 'cancelled')
                ), 0)::int AS provider_units
           FROM changed
          GROUP BY channel, quota_period_start
       ), quota_updated AS (
         UPDATE public.communication_quota_counters c
            SET provider_quota_units_reserved = GREATEST(0, c.provider_quota_units_reserved - r.provider_quota_units),
                provider_units_reserved = GREATEST(0, c.provider_units_reserved - r.provider_units),
                updated_at = now()
           FROM released r
          WHERE c.tenant_id = app.current_tenant_id()
            AND c.channel = r.channel
            AND c.period_start = r.period_start
          RETURNING c.channel
       )
       SELECT count(*)::int AS reconciled_count FROM changed`,
      [
        rows.map((row) => row.communication_id),
        rows.map((row) => row.status),
        rows.map((row) => row.last_error_code),
        desiredOutboxStatuses,
      ],
    );
    return Number(result.rows[0]?.reconciled_count ?? 0);
  });
}

async function reconcileRegistryQueueFromTenantOutbox(
  tenantId: string,
  since: Date | null,
): Promise<number> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  // Tenant Outbox is authoritative. Mirror its internal lifecycle and provider snapshot separately.
  const terminalOutbox = await withTenant(tenantId, async (db) => db.query(
    `SELECT id, status, last_error_code, provider_name, provider_message_id, provider_run_id,
            provider_status, provider_response_code, provider_response_at, provider_status_source
       FROM public.communication_outbox
      WHERE status IN ('ready_for_provider', 'failed', 'blocked', 'cancelled', 'expired')
        AND updated_at >= COALESCE($1::timestamptz, now() - INTERVAL '20 hours')
      ORDER BY updated_at, id`,
    [since],
  ));
  if (!terminalOutbox.rowCount) return 0;

  const rows = terminalOutbox.rows as Array<{
    id: string; status: string; last_error_code: string | null;
    provider_name: string | null; provider_message_id: string | null; provider_run_id: string | null;
    provider_status: 'submitted' | 'accepted' | 'sent' | 'delivered' | 'failed' | 'rejected' | 'unknown' | null;
    provider_response_code: string | null; provider_response_at: Date | null;
    provider_status_source: 'api_response' | 'webhook' | 'reconciliation' | null;
  }>;
  const queueRows = await queryRegistryWithRetry(
    `SELECT communication_id, status, provider_name, provider_message_id, provider_run_id, provider_status,
            provider_response_code, provider_response_at, provider_status_source
       FROM public.platform_communication_dispatch_queue
      WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])`,
    [tenantId, rows.map((row) => row.id)],
  );
  const queueById = new Map((queueRows.rows as Array<{
    communication_id: string; status: string; provider_name: string | null;
    provider_message_id: string | null; provider_run_id: string | null; provider_status: string | null;
    provider_response_code: string | null; provider_response_at: Date | null;
    provider_status_source: string | null;
  }>).map((row) => [row.communication_id, row]));
  const mismatches = rows.map((row) => ({
    ...row, desiredStatus: mapTenantOutboxStatusToCentralQueue(row.status, row.last_error_code), current: queueById.get(row.id),
  })).filter((row) => {
    if (!row.current) return false;
    const currentAt = row.current.provider_response_at ? new Date(row.current.provider_response_at).getTime() : null;
    const desiredAt = row.provider_response_at ? new Date(row.provider_response_at).getTime() : null;
    return row.current.status !== row.desiredStatus
      || row.current.provider_name !== row.provider_name
      || row.current.provider_message_id !== row.provider_message_id
      || row.current.provider_run_id !== row.provider_run_id
      || row.current.provider_status !== row.provider_status
      || row.current.provider_response_code !== row.provider_response_code
      || currentAt !== desiredAt
      || row.current.provider_status_source !== row.provider_status_source;
  });
  if (!mismatches.length) return 0;

  const updated = await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue q
        SET status = s.desired_status,
            last_error_code = CASE
              WHEN s.desired_status = 'completed' THEN NULL
               WHEN s.desired_status = 'cancelled' AND s.last_error_code IS NULL THEN NULL
              ELSE COALESCE(s.last_error_code, q.last_error_code)
            END,
            completed_at = CASE WHEN s.desired_status = 'completed' THEN COALESCE(q.completed_at, now()) ELSE q.completed_at END,
            locked_until = NULL, locked_by = NULL,
            provider_name = COALESCE(s.provider_name, q.provider_name),
            provider_message_id = COALESCE(s.provider_message_id, q.provider_message_id),
            provider_run_id = COALESCE(s.provider_run_id, q.provider_run_id),
            provider_status = CASE WHEN s.provider_status IS NOT NULL AND (
              q.provider_status IS NULL OR (
                q.provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE s.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE q.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE s.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE q.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (q.provider_response_at IS NULL OR q.provider_response_at <= s.provider_response_at)
                  )
                )
              )
            ) THEN s.provider_status ELSE q.provider_status END,
            provider_response_code = CASE WHEN s.provider_status IS NOT NULL AND (
              q.provider_status IS NULL OR (
                q.provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE s.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE q.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE s.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE q.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (q.provider_response_at IS NULL OR q.provider_response_at <= s.provider_response_at)
                  )
                )
              )
            ) THEN s.provider_response_code ELSE q.provider_response_code END,
            provider_response_at = CASE WHEN s.provider_status IS NOT NULL AND (
              q.provider_status IS NULL OR (
                q.provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE s.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE q.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE s.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE q.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (q.provider_response_at IS NULL OR q.provider_response_at <= s.provider_response_at)
                  )
                )
              )
            )
              THEN GREATEST(COALESCE(q.provider_response_at, s.provider_response_at), s.provider_response_at)
              ELSE q.provider_response_at END,
            provider_status_source = CASE WHEN s.provider_status IS NOT NULL AND (
              q.provider_status IS NULL OR (
                q.provider_status NOT IN ('delivered', 'failed', 'rejected')
                AND (
                  CASE s.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  >
                  CASE q.provider_status
                    WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                    WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                    WHEN 'delivered' THEN 6 ELSE 0 END
                  OR (
                    CASE s.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    =
                    CASE q.provider_status
                      WHEN 'submitted' THEN 1 WHEN 'unknown' THEN 2 WHEN 'accepted' THEN 3
                      WHEN 'sent' THEN 4 WHEN 'failed' THEN 5 WHEN 'rejected' THEN 5
                      WHEN 'delivered' THEN 6 ELSE 0 END
                    AND (q.provider_response_at IS NULL OR q.provider_response_at <= s.provider_response_at)
                  )
                )
              )
            ) THEN s.provider_status_source ELSE q.provider_status_source END,
            updated_at = now()
       FROM unnest(
         $2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[],
         $7::text[], $8::text[], $9::timestamptz[], $10::text[], $11::text[]
       ) AS s(communication_id, desired_status, last_error_code, provider_name,
              provider_message_id, provider_status, provider_response_code,
              provider_response_at, provider_status_source, provider_run_id)
      WHERE q.tenant_id = $1
        AND q.communication_id = s.communication_id
        AND q.status IN ('pending', 'processing', 'waiting_for_capacity', 'completed', 'failed', 'blocked', 'cancelled')
      RETURNING q.id`,
    [
      tenantId, mismatches.map((r) => r.id), mismatches.map((r) => r.desiredStatus),
      mismatches.map((r) => r.last_error_code), mismatches.map((r) => r.provider_name),
      mismatches.map((r) => r.provider_message_id), mismatches.map((r) => r.provider_status),
      mismatches.map((r) => r.provider_response_code), mismatches.map((r) => r.provider_response_at),
      mismatches.map((r) => r.provider_status_source), mismatches.map((r) => r.provider_run_id),
    ],
  );
  return updated.rowCount ?? 0;
}

async function syncTenantCommunicationMonthlySummariesBestEffort(tenantId: string): Promise<number> {
  const { withTenant, connectRegistryReadyWithRetry } = await import('./db');
  const summaries = await withTenant(tenantId, async (db) => {
    const result = await db.query(
      `SELECT period_start, channel, created_count, unknown_count, ready_for_provider_count,
              provider_accepted_count, delivered_count, failed_count, provider_failed_count,
              blocked_count, cancelled_count, provider_quota_units_reserved,
              provider_quota_units_consumed, provider_units_reserved, provider_units_billed
         FROM public.communication_monthly_summaries
        ORDER BY period_start, channel`,
    );
    return result.rows as Array<{
      period_start: Date; channel: 'sms' | 'whatsapp';
      created_count: number; unknown_count: number; ready_for_provider_count: number;
      provider_accepted_count: number; delivered_count: number; failed_count: number;
      provider_failed_count: number; blocked_count: number; cancelled_count: number;
      provider_quota_units_reserved: number; provider_quota_units_consumed: number;
      provider_units_reserved: number; provider_units_billed: number;
    }>;
  });
  const registry = await connectRegistryReadyWithRetry();
  try {
    await registry.query('BEGIN');
    await registry.query(
      `INSERT INTO public.platform_communication_monthly_summaries
         (tenant_id, period_start, channel, created_count, unknown_count, ready_for_provider_count,
          provider_accepted_count, delivered_count, failed_count, provider_failed_count,
          blocked_count, cancelled_count, provider_quota_units_reserved,
          provider_quota_units_consumed, provider_units_reserved, provider_units_billed)
       SELECT $1, s.period_start, s.channel, s.created_count, s.unknown_count, s.ready_for_provider_count,
              s.provider_accepted_count, s.delivered_count, s.failed_count, s.provider_failed_count,
              s.blocked_count, s.cancelled_count, s.provider_quota_units_reserved,
              s.provider_quota_units_consumed, s.provider_units_reserved, s.provider_units_billed
         FROM unnest(
           $2::date[], $3::text[], $4::integer[], $5::integer[], $6::integer[],
           $7::integer[], $8::integer[], $9::integer[], $10::integer[],
           $11::integer[], $12::integer[], $13::integer[], $14::integer[],
           $15::integer[], $16::integer[]
         ) AS s(period_start, channel, created_count, unknown_count, ready_for_provider_count,
                provider_accepted_count, delivered_count, failed_count, provider_failed_count,
                blocked_count, cancelled_count, provider_quota_units_reserved,
                provider_quota_units_consumed, provider_units_reserved, provider_units_billed)
       ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
         SET created_count = EXCLUDED.created_count,
             unknown_count = EXCLUDED.unknown_count,
             ready_for_provider_count = EXCLUDED.ready_for_provider_count,
             provider_accepted_count = EXCLUDED.provider_accepted_count,
             delivered_count = EXCLUDED.delivered_count,
             failed_count = EXCLUDED.failed_count,
             provider_failed_count = EXCLUDED.provider_failed_count,
             blocked_count = EXCLUDED.blocked_count,
             cancelled_count = EXCLUDED.cancelled_count,
             provider_quota_units_reserved = EXCLUDED.provider_quota_units_reserved,
             provider_quota_units_consumed = EXCLUDED.provider_quota_units_consumed,
             provider_units_reserved = EXCLUDED.provider_units_reserved,
             provider_units_billed = EXCLUDED.provider_units_billed,
             updated_at = now()`,
      [tenantId,
        summaries.map((summary) => summary.period_start),
        summaries.map((summary) => summary.channel),
        summaries.map((summary) => summary.created_count),
        summaries.map((summary) => summary.unknown_count),
        summaries.map((summary) => summary.ready_for_provider_count),
        summaries.map((summary) => summary.provider_accepted_count),
        summaries.map((summary) => summary.delivered_count),
        summaries.map((summary) => summary.failed_count),
        summaries.map((summary) => summary.provider_failed_count),
        summaries.map((summary) => summary.blocked_count),
        summaries.map((summary) => summary.cancelled_count),
        summaries.map((summary) => summary.provider_quota_units_reserved),
        summaries.map((summary) => summary.provider_quota_units_consumed),
        summaries.map((summary) => summary.provider_units_reserved),
        summaries.map((summary) => summary.provider_units_billed)],
    );
    await registry.query(
      `WITH affected_periods AS (
         SELECT DISTINCT e.tenant_id, e.communication_period_start, a.channel
           FROM public.platform_communication_provider_inventory_events e
           JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
          WHERE e.tenant_id = $1
            AND e.event_type IN ('reserve', 'consume', 'release', 'consumption_adjustment')
            AND e.communication_period_start IS NOT NULL
            AND e.created_at >= now() - interval '90 days'
       )
       INSERT INTO public.platform_communication_monthly_summaries (tenant_id, period_start, channel)
       SELECT tenant_id, communication_period_start, channel
         FROM affected_periods
       ON CONFLICT (tenant_id, period_start, channel) DO NOTHING`,
      [tenantId],
    );
    await registry.query(
      `WITH affected_periods AS (
         SELECT DISTINCT e.tenant_id, e.communication_period_start, a.channel
           FROM public.platform_communication_provider_inventory_events e
           JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
          WHERE e.tenant_id = $1
            AND e.event_type IN ('reserve', 'consume', 'release', 'consumption_adjustment')
            AND e.communication_period_start IS NOT NULL
            AND e.created_at >= now() - interval '90 days'
       )
       UPDATE public.platform_communication_monthly_summaries s
          SET provider_units_reserved = COALESCE((
                SELECT sum(e.reserved_delta)::int
                  FROM public.platform_communication_provider_inventory_events e
                  JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
                 WHERE e.tenant_id = s.tenant_id
                   AND e.communication_period_start = s.period_start
                   AND a.channel = s.channel
              ), 0),
              provider_units_consumed = COALESCE((
                SELECT sum(e.consumed_delta)::int
                  FROM public.platform_communication_provider_inventory_events e
                  JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
                 WHERE e.tenant_id = s.tenant_id
                   AND e.communication_period_start = s.period_start
                   AND a.channel = s.channel
              ), 0),
              updated_at = now()
         FROM affected_periods p
        WHERE s.tenant_id = p.tenant_id
          AND s.period_start = p.communication_period_start
          AND s.channel = p.channel`,
      [tenantId],
    );
    await registry.query(
      `UPDATE public.platform_communication_monthly_summaries s
          SET queue_pending_count = q.pending_count,
              queue_processing_count = q.processing_count,
              queue_failed_count = q.failed_count,
              queue_completed_count = q.completed_count,
              queue_blocked_count = q.blocked_count,
              queue_cancelled_count = q.cancelled_count,
              updated_at = now()
         FROM (
           SELECT s2.tenant_id, s2.period_start, s2.channel,
                  count(q.id) FILTER (WHERE q.status IN ('pending', 'waiting_for_capacity'))::int AS pending_count,
                  count(q.id) FILTER (WHERE q.status = 'processing')::int AS processing_count,
                  count(q.id) FILTER (WHERE q.status = 'failed')::int AS failed_count,
                  count(q.id) FILTER (WHERE q.status = 'completed')::int AS completed_count,
                  count(q.id) FILTER (WHERE q.status = 'blocked')::int AS blocked_count,
                  count(q.id) FILTER (WHERE q.status = 'cancelled')::int AS cancelled_count
             FROM public.platform_communication_monthly_summaries s2
             LEFT JOIN public.platform_communication_dispatch_queue q
               ON q.tenant_id = s2.tenant_id
              AND q.channel = s2.channel
              AND q.created_at >= (s2.period_start::timestamp AT TIME ZONE 'UTC')
              AND q.created_at < ((s2.period_start + INTERVAL '1 month')::timestamp AT TIME ZONE 'UTC')
            WHERE s2.tenant_id = $1
            GROUP BY s2.tenant_id, s2.period_start, s2.channel
         ) q
        WHERE s.tenant_id = q.tenant_id
          AND s.period_start = q.period_start
          AND s.channel = q.channel`,
      [tenantId],
    );
    // Repair fields that cannot be reconstructed from the Tenant summary alone.
    // This is a targeted per-tenant projection repair during an existing wakeup,
    // not a periodic global scan.
    await registry.query(
      `WITH queue_metrics AS (
         SELECT tenant_id,
                date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start,
                channel,
                COALESCE(sum(GREATEST(attempt_count - 1, 0)), 0)::int AS retry_attempt_count,
                COALESCE(max(attempt_count) FILTER (WHERE status = 'failed'), 0)::int AS max_failed_attempts,
                COALESCE(array_agg(DISTINCT last_error_code)
                  FILTER (WHERE status = 'failed' AND last_error_code IS NOT NULL), '{}'::text[]) AS failed_error_codes
           FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1
          GROUP BY tenant_id, date_trunc('month', created_at AT TIME ZONE 'UTC')::date, channel
       ), event_metrics AS (
         SELECT tenant_id, period_start, channel,
                count(*) FILTER (WHERE event_type = 'retry')::int AS retry_attempt_count,
                COALESCE(max(attempt_count) FILTER (WHERE event_type = 'queue_failed'), 0)::int AS max_failed_attempts,
                COALESCE(array_agg(DISTINCT error_code)
                  FILTER (WHERE event_type IN ('failed', 'queue_failed') AND error_code IS NOT NULL), '{}'::text[]) AS failed_error_codes
           FROM public.platform_communication_summary_events
          WHERE tenant_id = $1
          GROUP BY tenant_id, period_start, channel
       ), period_metrics AS (
         SELECT COALESCE(q.tenant_id, e.tenant_id) AS tenant_id,
                COALESCE(q.period_start, e.period_start) AS period_start,
                COALESCE(q.channel, e.channel) AS channel,
                GREATEST(COALESCE(q.retry_attempt_count, 0), COALESCE(e.retry_attempt_count, 0)) AS retry_attempt_count,
                GREATEST(COALESCE(q.max_failed_attempts, 0), COALESCE(e.max_failed_attempts, 0)) AS max_failed_attempts,
                COALESCE(q.failed_error_codes, '{}'::text[]) || COALESCE(e.failed_error_codes, '{}'::text[]) AS failed_error_codes
           FROM queue_metrics q
           FULL OUTER JOIN event_metrics e USING (tenant_id, period_start, channel)
       )
       UPDATE public.platform_communication_monthly_summaries s
          SET retry_attempt_count = GREATEST(s.retry_attempt_count, m.retry_attempt_count),
              max_failed_attempts = GREATEST(s.max_failed_attempts, m.max_failed_attempts),
              failed_error_codes = ARRAY(
                SELECT DISTINCT code
                  FROM unnest(COALESCE(s.failed_error_codes, '{}'::text[]) || m.failed_error_codes) AS codes(code)
              ),
              updated_at = now()
         FROM period_metrics m
        WHERE s.tenant_id = m.tenant_id
          AND s.period_start = m.period_start
          AND s.channel = m.channel`,
      [tenantId],
    );
    await registry.query('COMMIT');
    return summaries.length;
  } catch (error) {
    await registry.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    registry.release();
  }
}

export async function runCommunicationRelay(): Promise<CommunicationRelayResult> {
  const { connectRegistryReadyWithRetry, queryRegistryWithRetry } = await import('./db');
  const lockClient = await connectRegistryReadyWithRetry();
  let lockAcquired = false;
  let tenantsChecked = 0;
  let messagesRelayed = 0;
  let failures = 0;
  try {
    const schema = await lockClient.query(
      `SELECT to_regclass('public.platform_communication_dispatch_queue') AS queue_table,
              to_regclass('public.platform_communication_relay_state') AS relay_state`,
    );
    if (!schema.rows[0]?.queue_table || !schema.rows[0]?.relay_state) {
      return { tenantsChecked: 0, messagesRelayed: 0, failures: 0, skipped: true, hasMore: false };
    }

    const lock = await lockClient.query(
      'SELECT pg_try_advisory_lock($1, $2) AS locked',
      [RELAY_LOCK_NAMESPACE, RELAY_LOCK_KEY],
    );
    if (!lock.rows[0]?.locked) {
      return { tenantsChecked: 0, messagesRelayed: 0, failures: 0, skipped: true, hasMore: false };
    }
    lockAcquired = true;
    console.info('Communication safety sweep batch started; scanning the next bounded tenant batch.');

    const cursor = await lockClient.query(
      'SELECT last_tenant_id, last_full_sweep_at, sweep_has_failures FROM public.platform_communication_relay_state WHERE id = 1',
    );
    const lastTenantId = cursor.rows[0]?.last_tenant_id ?? null;
    const sweepSince = cursor.rows[0]?.last_full_sweep_at ? new Date(cursor.rows[0].last_full_sweep_at) : null;
    let tenants = await queryRegistryWithRetry(
      `SELECT b.id AS tenant_id
         FROM public.businesses b
        WHERE b.status = 'active'
          AND (EXISTS (SELECT 1 FROM app.tenant_storage_assignments a WHERE a.tenant_id = b.id)
            OR EXISTS (SELECT 1 FROM app.tenant_databases td WHERE td.tenant_id = b.id))
          AND ($1::uuid IS NULL OR b.id > $1::uuid)
        ORDER BY b.id
        LIMIT $2`,
      [lastTenantId, TENANTS_PER_TICK],
    );

    // Wrap to the beginning when the cursor reaches the end of the tenant list.
    if (!tenants.rows.length && lastTenantId) {
      tenants = await queryRegistryWithRetry(
        `SELECT b.id AS tenant_id
           FROM public.businesses b
          WHERE b.status = 'active'
            AND (EXISTS (SELECT 1 FROM app.tenant_storage_assignments a WHERE a.tenant_id = b.id)
              OR EXISTS (SELECT 1 FROM app.tenant_databases td WHERE td.tenant_id = b.id))
          ORDER BY b.id
          LIMIT $1`,
        [TENANTS_PER_TICK],
      );
    }

    for (let offset = 0; offset < tenants.rows.length; offset += RELAY_SWEEP_TENANT_CONCURRENCY) {
      const failuresBeforeBatch = failures;
      const batch = tenants.rows.slice(offset, offset + RELAY_SWEEP_TENANT_CONCURRENCY);
      await Promise.all(batch.map(async (row) => {
        const tenantId = String(row.tenant_id);
        tenantsChecked++;
        try {
          const reconciledOutbox = await reconcileTenantOutboxFromRegistryQueue(tenantId, sweepSince);
          const reconciledQueue = await reconcileRegistryQueueFromTenantOutbox(tenantId, sweepSince);
          if (reconciledOutbox > 0 || reconciledQueue > 0) {
            console.info(
              'Communication status reconciliation for tenant ' + tenantId +
              ': Outbox=' + reconciledOutbox + ', Registry queue=' + reconciledQueue + '.',
            );
          }
        } catch (error) {
          failures++;
          console.error(
            'Communication Outbox status reconciliation failed for tenant ' + tenantId + ':',
            error instanceof Error ? error.message : 'unknown error',
          );
        }
        try {
          const relayed = await relayTenantCommunicationOutbox(tenantId, 100);
          messagesRelayed += relayed;
          if (relayed >= 100) {
            await enqueueCommunicationRelayWakeup(tenantId);
          }
        } catch (error) {
          failures++;
          console.error(
            'Communication outbox relay failed for tenant ' + tenantId + ':',
            error instanceof Error ? error.message : 'unknown error',
          );
        }
        try {
          await syncTenantCommunicationMonthlySummariesBestEffort(tenantId);
        } catch (error) {
          failures++;
          console.error(
            'Communication monthly summary reconciliation failed for tenant ' + tenantId + ':',
            error instanceof Error ? error.message : 'unknown error',
          );
        }
      }));

      // Save the cursor only after the whole chunk was attempted. If the
      // process stops mid-chunk, the previous cursor causes a safe idempotent
      // re-scan of this chunk on the next run.
      const lastTenantIdInBatch = String(batch[batch.length - 1].tenant_id);
      await lockClient.query(
        `UPDATE public.platform_communication_relay_state
            SET last_tenant_id = $1,
                sweep_has_failures = sweep_has_failures OR $2,
                updated_at = now()
          WHERE id = 1`,
        [lastTenantIdInBatch, failures > failuresBeforeBatch],
      );
      console.info(
        'Communication safety sweep processed tenant batch of ' + batch.length +
        '; checked=' + tenantsChecked + '; relayed=' + messagesRelayed +
        '; failures=' + failures + '.',
      );
    }

    if (messagesRelayed > 0) {
      void runCommunicationWorker().catch((error) => {
        console.warn('Communication worker nudge after recovery relay failed; scheduled worker will recover.', error instanceof Error ? error.message : 'unknown error');
      });
    }

    const lastProcessedTenantId = tenants.rows.length
      ? String(tenants.rows[tenants.rows.length - 1].tenant_id)
      : lastTenantId;
    const remaining = await queryRegistryWithRetry(
      `SELECT EXISTS (
         SELECT 1 FROM public.businesses b
          WHERE b.status = 'active'
            AND (EXISTS (SELECT 1 FROM app.tenant_storage_assignments a WHERE a.tenant_id = b.id)
              OR EXISTS (SELECT 1 FROM app.tenant_databases td WHERE td.tenant_id = b.id))
            AND ($1::uuid IS NULL OR b.id > $1::uuid)
       ) AS has_more`,
      [lastProcessedTenantId],
    );
    const hasMore = remaining.rows[0]?.has_more === true;
    const sweepState = await lockClient.query(
      'SELECT sweep_has_failures FROM public.platform_communication_relay_state WHERE id = 1',
    );
    const cycleHadFailures = sweepState.rows[0]?.sweep_has_failures === true;
    let sweepComplete = false;
    if (!hasMore) {
      if (failures === 0 && !cycleHadFailures) {
        await lockClient.query(
          `UPDATE public.platform_communication_relay_state
              SET last_full_sweep_at = now(), last_tenant_id = NULL,
                  sweep_has_failures = false, updated_at = now()
            WHERE id = 1`,
        );
        sweepComplete = true;
      } else {
        // The next scheduled cycle must restart at the beginning and retry
        // tenants that failed in any earlier batch, including a prior run.
        await lockClient.query(
          `UPDATE public.platform_communication_relay_state
              SET last_tenant_id = NULL, sweep_has_failures = false, updated_at = now()
            WHERE id = 1`,
        );
      }
    }

    console.info(
      'Communication safety sweep attempt finished: checked ' + tenantsChecked +
      ' tenant(s), relayed ' + messagesRelayed + ' message reference(s), failures: ' +
      failures + ', prior-cycle failures: ' + cycleHadFailures + ', more batches: ' +
      hasMore + ', full sweep complete: ' + sweepComplete + '.');
    return { tenantsChecked, messagesRelayed, failures, skipped: false, hasMore, sweepComplete };
  } finally {
    if (lockAcquired) {
      await lockClient.query(
        'SELECT pg_advisory_unlock($1, $2)',
        [RELAY_LOCK_NAMESPACE, RELAY_LOCK_KEY],
      ).catch(() => {});
    }
    lockClient.release();
  }
}

/**
 * Best-effort cancellation of central dispatch references whose tenant Outbox
 * rows were superseded in the same business transaction. The Worker also checks
 * the tenant row before provider readiness, so this is an optimization plus queue hygiene.
 */
export async function cancelCommunicationDispatchJobsBestEffort(
  tenantId: string,
  communicationIds: string[],
): Promise<void> {
  if (!communicationIds.length) return;
  try {
    const { queryRegistryWithRetry, withTenant } = await import('./db');
    const messages = await withTenant(tenantId, async (db) => {
      const result = await db.query(
        `SELECT id, channel, quota_units,
                provider_quota_units_last_released, updated_at,
                date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS message_period_start,
                COALESCE(provider_quota_period_start, date_trunc('month', created_at AT TIME ZONE 'UTC')::date) AS quota_period_start
           FROM public.communication_outbox
          WHERE id = ANY($1::uuid[]) AND status = 'cancelled'`,
        [communicationIds],
      );
      return result.rows as Array<{
        id: string; channel: 'sms' | 'whatsapp';
        quota_units: number; provider_quota_units_last_released: number;
        updated_at: Date; message_period_start: Date; quota_period_start: Date;
      }>;
    });
    const inventoryCandidates = await queryRegistryWithRetry(
      `SELECT tenant_id, communication_id, channel, created_at,
              provider_account_id, provider_inventory_reserved_units, provider_inventory_reservation_key
         FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])
          AND provider_status IS NULL
          AND status IN ('pending', 'processing', 'waiting_for_capacity', 'completed', 'failed', 'blocked', 'cancelled')
          AND provider_account_id IS NOT NULL
          AND provider_inventory_reserved_units > 0`,
      [tenantId, communicationIds],
    );
    for (const candidate of inventoryCandidates.rows) {
      await settleCommunicationAdminInventory(candidate as Pick<CommunicationDispatchJob,
        'tenant_id' | 'communication_id' | 'channel' | 'created_at' |
        'provider_account_id' | 'provider_inventory_reserved_units' | 'provider_inventory_reservation_key'>,
        'release', 'superseded_by_newer_appointment_event');
    }

    const cancelled = await queryRegistryWithRetry(
      `WITH picked AS (
         SELECT id, communication_id, channel, status, created_at
           FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1
            AND communication_id = ANY($2::uuid[])
            AND provider_status IS NULL
            AND status IN ('pending', 'processing', 'waiting_for_capacity', 'completed', 'failed', 'blocked', 'cancelled')
          FOR UPDATE
       )
       UPDATE public.platform_communication_dispatch_queue q
          SET status = 'cancelled', locked_until = NULL, locked_by = NULL,
              last_error_code = 'superseded_by_newer_appointment_event', updated_at = now()
         FROM picked p
        WHERE q.id = p.id
        RETURNING q.id, p.communication_id, p.channel, p.status AS previous_status, p.created_at`,
      [tenantId, communicationIds],
    );

    // Count Outbox creation/cancellation even when the immediate Relay had not
    // yet created a central queue row. Relay uses the same idempotency key.
    for (const message of messages) {
      const periodStart = new Date(message.message_period_start).toISOString().slice(0, 10);
      const quotaPeriodStart = new Date(message.quota_period_start).toISOString().slice(0, 10);
      await recordPlatformCommunicationSummaryEvent({
        tenantId,
        eventKey: 'communication:' + message.id + ':created',
        periodStart,
        channel: message.channel,
        eventType: 'created',
      });
      await recordPlatformCommunicationSummaryEvent({
        tenantId,
        eventKey: 'communication:' + message.id + ':cancelled',
        periodStart,
        channel: message.channel,
        eventType: 'cancelled',
      });
      if (Number(message.provider_quota_units_last_released) > 0) {
        await recordPlatformCommunicationSummaryEvent({
          tenantId,
          eventKey: 'communication:' + message.id + ':provider-quota-released:' + new Date(message.updated_at).getTime(),
          periodStart: quotaPeriodStart,
          channel: message.channel,
          eventType: 'quota_released',
          units: Number(message.provider_quota_units_last_released),
        });
      }
      // Supplier inventory release is recorded from the central reservation ledger
      // by settleCommunicationAdminInventory above. Do not release the Outbox
      // cumulative total again here; it can include earlier attempts.
    }
    for (const job of cancelled.rows as Array<{
      id: string; communication_id: string; channel: 'sms' | 'whatsapp';
      previous_status: 'pending' | 'processing' | 'waiting_for_capacity' | 'completed' | 'failed' | 'blocked'; created_at: Date;
    }>) {
      const periodStart = new Date(job.created_at).toISOString().slice(0, 7) + '-01';
      await recordPlatformCommunicationSummaryEvent({
        tenantId,
        eventKey: 'dispatch:' + job.id + ':superseded',
        communicationId: job.communication_id,
        periodStart,
        channel: job.channel,
        eventType: job.previous_status === 'pending' ? 'queue_cancelled_pending'
          : job.previous_status === 'completed' ? 'queue_cancelled_completed'
            : job.previous_status === 'failed' ? 'queue_cancelled_failed'
              : job.previous_status === 'blocked' ? 'queue_cancelled_blocked' : 'queue_cancelled',
      });
    }
  } catch (error) {
    // Tenant Outbox state is authoritative; a later Worker pass will still skip
    // the cancelled tenant rows if the central reference could not be updated.
    console.warn('Central communication job cancellation failed; tenant Outbox state remains authoritative.', error instanceof Error ? error.message : 'unknown error');
    // Superseded Outbox rows remain terminal and safe. Register targeted recovery
    // so the central reservation ledger and queue mirror are repaired on retry.
    await enqueueCommunicationRelayWakeup(tenantId).catch((wakeupError) => {
      console.warn('Could not register superseded communication recovery wakeup.', wakeupError instanceof Error ? wakeupError.message : 'unknown error');
    });
  }
}

/**
 * Nudge the relay immediately after a business transaction commits. The
 * targeted wakeup queue remains the recovery path if this best-effort nudge fails.
 */
export async function dispatchCommunicationOutboxAfterCommit(tenantId: string): Promise<void> {
  try {
    const relayed = await relayTenantCommunicationOutbox(tenantId, 25);
    if (relayed > 0) {
      void runCommunicationWorker().catch((error) => {
        console.warn('Immediate communication worker nudge failed; scheduled worker will recover.', error instanceof Error ? error.message : 'unknown error');
      });
    }
    if (relayed >= 25) {
      // A bounded immediate relay may have left additional rows in this tenant.
      await enqueueCommunicationRelayWakeup(tenantId);
      void runCommunicationRelayWakeups().catch((error) => {
        console.warn('Immediate follow-up relay for a busy tenant failed; wakeup scheduler will recover.', error instanceof Error ? error.message : 'unknown error');
      });
    }
  } catch (error) {
    console.warn('Immediate communication relay nudge failed; registering tenant for targeted recovery.', error instanceof Error ? error.message : 'unknown error');
    try {
      await enqueueCommunicationRelayWakeup(tenantId);
      void runCommunicationRelayWakeups().catch((wakeupError) => {
        console.warn('Immediate targeted communication recovery failed; wakeup scheduler will recover.', wakeupError instanceof Error ? wakeupError.message : 'unknown error');
      });
    } catch (wakeupError) {
      console.warn('Could not register communication recovery wakeup; pending outbox rows may require manual recovery.', wakeupError instanceof Error ? wakeupError.message : 'unknown error');
    }
  }
}

const COMMUNICATION_WORKER_BATCH_SIZE = 10;
// Tenant DB cold-start readiness can consume several bounded connection retries;
// keep the queue lease comfortably above that window to prevent duplicate claims.
export const COMMUNICATION_WORKER_LEASE_SECONDS = 120;
const COMMUNICATION_WORKER_ID = 'btime-communication-' + process.pid + '-' + randomUUID();

export function isRetryableCommunicationInfrastructureError(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return new Set([
    'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
    '57P01', '57P02', '57P03', '08000', '08001', '08003', '08006',
    'tenant_database_unavailable', '40001', '40P01', '55P03',
  ]).has(String(code ?? ''));
}

export function communicationRetryDelaySeconds(attemptCount: number): number {
  return Math.min(300 * (2 ** Math.max(0, attemptCount - 1)), 900);
}

async function blockPendingCommunicationMessage(
  db: pg.PoolClient,
  communicationId: string,
  errorCode: string,
): Promise<{ providerQuotaUnits: number; providerUnits: number }> {
  const blocked = await db.query(
    `WITH pending AS (
       SELECT id, channel, COALESCE(provider_quota_period_start, date_trunc('month', created_at AT TIME ZONE 'UTC')::date) AS quota_period_start, provider_quota_units_reserved, provider_units_reserved
         FROM public.communication_outbox
        WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')
        FOR UPDATE
     ), updated AS (
       UPDATE public.communication_outbox o
          SET status = 'blocked', last_error_code = $2,
              provider_quota_units_reserved = 0, provider_units_reserved = 0,
              updated_at = now()
         FROM pending p
        WHERE o.id = p.id
        RETURNING p.channel, p.quota_period_start,
                  p.provider_quota_units_reserved AS released_provider_quota_units,
                  p.provider_units_reserved AS released_provider_units
     )
     SELECT channel, quota_period_start, released_provider_quota_units, released_provider_units
       FROM updated`,
    [communicationId, errorCode],
  );
  const row = blocked.rows[0] as {
    channel: 'sms' | 'whatsapp'; quota_period_start: Date;
    released_provider_quota_units: number; released_provider_units: number;
  } | undefined;
  if (!row) return { providerQuotaUnits: 0, providerUnits: 0 };
  const providerQuotaUnits = Math.max(0, Number(row.released_provider_quota_units ?? 0));
  const providerUnits = Math.max(0, Number(row.released_provider_units ?? 0));
  if (providerQuotaUnits > 0 || providerUnits > 0) {
    await db.query(
      `UPDATE public.communication_quota_counters
          SET provider_quota_units_reserved = GREATEST(0, provider_quota_units_reserved - $3),
              provider_units_reserved = GREATEST(0, provider_units_reserved - $4),
              updated_at = now()
        WHERE tenant_id = app.current_tenant_id()
          AND channel = $1
          AND period_start = $2::date`,
      [row.channel, row.quota_period_start, providerQuotaUnits, providerUnits],
    );
  }
  return { providerQuotaUnits, providerUnits };
}

async function markTenantCommunicationFailedBestEffort(
  tenantId: string,
  communicationId: string,
  errorCode: string,
): Promise<{ updated: boolean; providerQuotaUnits: number; providerUnits: number }> {
  const { withTenant } = await import('./db');
  try {
    return await withTenant(tenantId, async (db) => {
      const result = await db.query(
        `WITH pending AS (
           SELECT id, channel, COALESCE(provider_quota_period_start, date_trunc('month', created_at AT TIME ZONE 'UTC')::date) AS quota_period_start, provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox
            WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')
            FOR UPDATE
         ), failed AS (
           UPDATE public.communication_outbox o
              SET status = 'failed', failed_at = COALESCE(o.failed_at, now()),
                  last_error_code = $2,
                  provider_quota_units_reserved = 0, provider_units_reserved = 0,
                  updated_at = now()
             FROM pending p
            WHERE o.id = p.id
            RETURNING p.channel, p.quota_period_start,
                      p.provider_quota_units_reserved AS released_provider_quota_units,
                      p.provider_units_reserved AS released_provider_units
         ), quota_updated AS (
           UPDATE public.communication_quota_counters c
              SET provider_quota_units_reserved = GREATEST(0, c.provider_quota_units_reserved - failed.released_provider_quota_units),
                  provider_units_reserved = GREATEST(0, c.provider_units_reserved - failed.released_provider_units),
                  updated_at = now()
             FROM failed
            WHERE c.tenant_id = app.current_tenant_id()
              AND c.channel = failed.channel
              AND c.period_start = failed.quota_period_start
              AND (failed.released_provider_quota_units > 0 OR failed.released_provider_units > 0)
            RETURNING c.channel
         )
         SELECT count(*)::int AS updated_count,
                COALESCE(sum(released_provider_quota_units), 0)::int AS provider_quota_units,
                COALESCE(sum(released_provider_units), 0)::int AS provider_units
           FROM failed`,
        [communicationId, errorCode.slice(0, 128)],
      );
      const updated = Number(result.rows[0]?.updated_count ?? 0) === 1;
      if (updated) {
        return {
          updated: true,
          providerQuotaUnits: Number(result.rows[0]?.provider_quota_units ?? 0),
          providerUnits: Number(result.rows[0]?.provider_units ?? 0),
        };
      }
      // A previous attempt may already have made the Outbox terminal, or
      // retention may have removed it. Both are known states, not a DB failure.
      const current = await db.query(
        'SELECT status FROM public.communication_outbox WHERE id = $1',
        [communicationId],
      );
      const status = current.rows[0]?.status as string | undefined;
      return {
        updated: status === undefined || status === 'failed' || status === 'expired',
        providerQuotaUnits: 0,
        providerUnits: 0,
      };
    });
  } catch (error) {
    console.error('Could not persist terminal communication failure in tenant Outbox.', {
      tenantId, communicationId,
      error: error instanceof Error ? error.message : 'unknown error',
    });
    return { updated: false, providerQuotaUnits: 0, providerUnits: 0 };
  }
}

/**
 * attempt_count is persisted when a lease is claimed. Four attempts are allowed
 * for technical failures; after that the tenant Outbox must be durably finalized
 * before the central queue can become terminal.
 */
export function shouldFinalizeCommunicationDispatchAttempt(
  attemptCount: number,
  outboxStatus: string,
): boolean {
  // Four total technical attempts: initial + three retries.
  return attemptCount > 4 &&
    ['pending_dispatch', 'queued', 'processing'].includes(outboxStatus);
}

async function prepareCommunicationDispatch(
  job: CommunicationDispatchJob,
): Promise<'completed' | 'blocked' | 'failed' | 'missing' | 'cancelled' | 'waiting_for_capacity'> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  return withTenant<'completed' | 'blocked' | 'failed' | 'missing' | 'cancelled' | 'waiting_for_capacity'>(job.tenant_id, async (db) => {
    const message = (await db.query(
      `SELECT id, appointment_id, appointment_start_at_snapshot, appointment_updated_at_snapshot, dispatch_not_before, status, channel, event_type, quota_units, message_text, created_at,
              provider_status, provider_quota_units_reserved, provider_units_reserved
         FROM public.communication_outbox WHERE id = $1 FOR UPDATE`,
      [job.communication_id],
    )).rows[0] as {
      id: string; appointment_id: string | null; appointment_start_at_snapshot: Date | null;
      appointment_updated_at_snapshot: Date | null; dispatch_not_before: Date | null; status: string; channel: string;
      event_type: string; quota_units: number; message_text: string; created_at: Date;
      provider_status: string | null; provider_quota_units_reserved: number;
      provider_units_reserved: number;
    } | undefined;
    if (!message) return 'missing';
    if (message.status === 'ready_for_provider') return 'completed';
    if (message.status === 'cancelled') return 'cancelled';
    if (message.status === 'failed' || message.status === 'expired') return 'failed';
    if (message.status === 'blocked') return 'blocked';
    if (!['pending_dispatch', 'queued', 'processing', 'waiting_for_capacity'].includes(message.status) ||
        message.channel !== job.channel || message.event_type !== job.event_type) {
      const released = await blockPendingCommunicationMessage(db, job.communication_id, 'unsupported_dispatch_state');
      job.released_provider_quota_units = released.providerQuotaUnits;
      job.released_provider_units = released.providerUnits;
      return 'blocked';
    }

    if (message.event_type !== 'appointment_reminder' && new Date(message.created_at).getTime() <= Date.now() - 24 * 60 * 60 * 1000) {
      await db.query(
        `UPDATE public.communication_outbox
            SET status = 'expired', last_error_code = 'waiting_for_capacity_expired', updated_at = now()
          WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')`,
        [job.communication_id],
      );
      return 'failed';
    }

    // A message can wait for capacity for hours. Re-check its event-specific appointment
    // validity immediately before reservation so a stale notification is never sent.
    if (!message.appointment_id && message.event_type !== 'waitlist_rejected' && !message.appointment_start_at_snapshot) {
      await db.query(
        `UPDATE public.communication_outbox
            SET status = 'expired', last_error_code = 'appointment_reference_missing_before_dispatch', updated_at = now()
          WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')`,
        [job.communication_id],
      );
      return 'failed';
    }

    if (message.event_type !== 'waitlist_rejected') {
      const dateCheck = await db.query(
        `SELECT CASE
                  WHEN o.event_type = 'appointment_cancelled' THEN
                    CASE
                      WHEN a.id IS NULL AND o.appointment_start_at_snapshot IS NULL THEN 'appointment_reference_missing_before_dispatch'
                      WHEN a.id IS NULL AND o.appointment_start_at_snapshot <= now() THEN 'appointment_date_passed_before_dispatch'
                      WHEN a.id IS NOT NULL AND a.status <> 'cancelled' THEN 'appointment_no_longer_active_before_dispatch'
                      WHEN a.id IS NOT NULL AND a.start_at <= now() THEN 'appointment_date_passed_before_dispatch'
                      WHEN a.id IS NOT NULL AND o.appointment_updated_at_snapshot IS NOT NULL
                        AND o.appointment_updated_at_snapshot IS DISTINCT FROM a.updated_at THEN 'appointment_updated_since_message_created'
                      ELSE NULL
                    END
                  WHEN o.event_type = 'appointment_reminder' THEN
                    CASE
                      WHEN a.id IS NULL THEN 'appointment_reference_missing_before_dispatch'
                      WHEN a.status <> 'reserved' THEN 'appointment_no_longer_active_before_dispatch'
                      WHEN a.start_at <= now() THEN 'appointment_date_passed_before_dispatch'
                      WHEN o.appointment_start_at_snapshot IS DISTINCT FROM a.start_at THEN 'appointment_time_changed_since_message_created'
                      WHEN o.dispatch_not_before IS NULL OR o.dispatch_not_before >= a.start_at THEN 'appointment_reminder_schedule_invalid'
                      WHEN now() < o.dispatch_not_before THEN 'appointment_reminder_not_due'
                      WHEN now() > o.dispatch_not_before + ((a.start_at - o.dispatch_not_before) * 0.5) THEN 'appointment_reminder_window_expired'
                      ELSE NULL
                    END
                  ELSE
                    CASE
                      WHEN a.id IS NULL THEN 'appointment_reference_missing_before_dispatch'
                      WHEN a.status <> 'reserved' THEN 'appointment_no_longer_active_before_dispatch'
                      WHEN a.start_at <= now() THEN 'appointment_date_passed_before_dispatch'
                      WHEN o.appointment_start_at_snapshot IS NOT NULL
                        AND o.appointment_start_at_snapshot IS DISTINCT FROM a.start_at THEN 'appointment_time_changed_since_message_created'
                      WHEN o.appointment_updated_at_snapshot IS NOT NULL
                        AND o.appointment_updated_at_snapshot IS DISTINCT FROM a.updated_at THEN 'appointment_updated_since_message_created'
                      ELSE NULL
                    END
                END AS failure_code
           FROM public.communication_outbox o
           LEFT JOIN public.appointments a
             ON a.id = o.appointment_id AND a.tenant_id = app.current_tenant_id()
          WHERE o.id = $1`,
        [job.communication_id],
      );
      const appointmentFailureCode = String(dateCheck.rows[0]?.failure_code ?? '');
      if (appointmentFailureCode) {
        await db.query(
          `UPDATE public.communication_outbox
              SET status = 'expired', last_error_code = $2, updated_at = now()
            WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')`,
          [job.communication_id, appointmentFailureCode],
        );
        return 'failed';
      }
    }

    const eligibility = await queryRegistryWithRetry(
      `SELECT COALESCE(e.enabled, false) AS entitled,
              app.is_tenant_subscription_accessible(b.id) AS subscription_accessible,
              (COALESCE((SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END
                           FROM public.platform_communication_plan_limits l
                          WHERE l.plan_code = COALESCE(s.plan_code, 'standard') AND l.channel = $2), 0)
               + COALESCE((SELECT sum(a.quantity_delta)
                             FROM public.platform_business_communication_allowances a
                            WHERE a.tenant_id = b.id AND a.channel = $2
                              AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date), 0)
              ) AS effective_limit
         FROM public.businesses b
         LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
         LEFT JOIN public.platform_channel_entitlements e ON e.tenant_id = b.id AND e.channel = $2
        WHERE b.id = $1`,
      [job.tenant_id, job.channel],
    );
    if (eligibility.rows[0]?.entitled !== true || eligibility.rows[0]?.subscription_accessible !== true) {
      const released = await blockPendingCommunicationMessage(db, job.communication_id, 'channel_not_entitled');
      job.released_provider_quota_units = released.providerQuotaUnits;
      job.released_provider_units = released.providerUnits;
      return 'blocked';
    }

    const preferenceEventType = message.event_type === 'appointment_updated_by_business'
      ? 'appointment_updated' : message.event_type;
    const preference = await db.query(
      `SELECT channel, enabled FROM public.customer_communication_preferences
        WHERE tenant_id = app.current_tenant_id() AND event_type = $1`,
      [preferenceEventType],
    );
    const selected = preference.rows[0];
    if (!selected || selected.enabled !== true || selected.channel !== message.channel) {
      const released = await blockPendingCommunicationMessage(db, job.communication_id, 'seller_channel_preference_changed');
      job.released_provider_quota_units = released.providerQuotaUnits;
      job.released_provider_units = released.providerUnits;
      return 'blocked';
    }

    const quotaUnits = Math.max(1, Number(message.quota_units) || 1);
    const monthlyQuota = Math.max(0, Number(eligibility.rows[0].effective_limit) || 0);
    const messageText = decryptCommunicationPii(job.tenant_id, 'message_text', message.message_text);
    if (!messageText?.trim()) {
      const released = await blockPendingCommunicationMessage(db, job.communication_id, 'communication_message_content_unavailable');
      job.released_provider_quota_units = released.providerQuotaUnits;
      job.released_provider_units = released.providerUnits;
      return 'blocked';
    }

    const attemptVersion = Math.max(0, Number(job.capacity_attempt_count) || 0);
    const reservationKey = 'communication:' + message.id + ':provider-inventory:reserve:' + attemptVersion;
    const { reserveProviderInventory, settleProviderInventoryReservation } = await import('./communicationInventory');
    const inventory = await reserveProviderInventory({
      channel: job.channel, tenantId: job.tenant_id, communicationId: message.id,
      idempotencyKey: reservationKey, btimeQuotaUnits: quotaUnits,
      messageLength: Array.from(messageText.trim()).length,
    });
    if (!inventory.reserved) {
      if (inventory.reason === 'insufficient_inventory') {
        await db.query(
          `UPDATE public.communication_outbox
              SET status = 'waiting_for_capacity', last_error_code = 'admin_inventory_unavailable', updated_at = now()
            WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')`,
          [job.communication_id],
        );
        return 'waiting_for_capacity';
      }
      const released = await blockPendingCommunicationMessage(db, job.communication_id, inventory.reason);
      job.released_provider_quota_units = released.providerQuotaUnits;
      job.released_provider_units = released.providerUnits;
      return 'blocked';
    }

    // Persist the central reservation reference immediately after the inventory
    // reserve. If the Tenant transaction later rolls back, the retry can reuse
    // this idempotent reservation, and terminal failure can still release it.
    job.provider_account_id = inventory.accountId;
    job.provider_inventory_reserved_units = inventory.units;
    job.provider_inventory_reservation_key = reservationKey;
    const centralReservation = await queryRegistryWithRetry(
      `UPDATE public.platform_communication_dispatch_queue
          SET provider_account_id = $3, provider_inventory_reserved_units = $4,
              provider_inventory_reservation_key = $5, provider_inventory_settlement_state = 'reserved',
              provider_inventory_settlement_last_error_code = NULL, last_error_code = NULL, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND status = 'processing'
          AND locked_by = $6
        RETURNING id`,
      [job.id, job.tenant_id, inventory.accountId, inventory.units, reservationKey, COMMUNICATION_WORKER_ID],
    );
    if (!centralReservation.rowCount) throw new Error('communication_central_queue_inventory_attach_failed');

    const periodStart = new Date(message.created_at).toISOString().slice(0, 7) + '-01';
    await recordPlatformCommunicationSummaryEvent({
      tenantId: job.tenant_id,
      eventKey: 'communication:' + message.id + ':provider-inventory-reserved:' + attemptVersion,
      periodStart, channel: job.channel, eventType: 'provider_reserved', units: inventory.units,
    });

    const quotaReservation = await db.query(
      `INSERT INTO public.communication_quota_counters
         (tenant_id, channel, period_start, provider_quota_units_reserved)
       SELECT app.current_tenant_id(), $1::text,
              date_trunc('month', now() AT TIME ZONE 'UTC')::date, $2::integer
        WHERE $3::integer >= $2::integer
       ON CONFLICT (tenant_id, channel, period_start) DO UPDATE
         SET provider_quota_units_reserved = communication_quota_counters.provider_quota_units_reserved + EXCLUDED.provider_quota_units_reserved,
             updated_at = now()
       WHERE communication_quota_counters.provider_quota_units_reserved
           + communication_quota_counters.provider_quota_units_used
           + EXCLUDED.provider_quota_units_reserved <= $3::integer
       RETURNING period_start`,
      [job.channel, quotaUnits, monthlyQuota],
    );
    if (!quotaReservation.rowCount) {
      await settleCommunicationAdminInventory(job, 'release', 'business_quota_unavailable');
      await db.query(
        `UPDATE public.communication_outbox
            SET status = 'waiting_for_capacity', last_error_code = 'business_quota_unavailable', updated_at = now()
          WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')`,
        [job.communication_id],
      );
      return 'waiting_for_capacity';
    }

    const quotaPeriodStart = new Date(quotaReservation.rows[0].period_start).toISOString().slice(0, 10);
    await db.query(
      `UPDATE public.communication_outbox
          SET status = 'ready_for_provider', provider_quota_units_reserved = $2,
              provider_quota_units_last_released = 0,
              provider_quota_units_reserved_total = provider_quota_units_reserved_total + $2,
              provider_quota_period_start = $4::date,
              provider_units_reserved = $3,
              provider_units_reserved_total = provider_units_reserved_total + $3,
              last_error_code = NULL, updated_at = now()
        WHERE id = $1 AND status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity')`,
      [job.communication_id, quotaUnits, inventory.units, quotaPeriodStart],
    );
    await recordPlatformCommunicationSummaryEvent({
      tenantId: job.tenant_id, eventKey: 'communication:' + message.id + ':quota-reserved:' + attemptVersion,
      periodStart: quotaPeriodStart, channel: job.channel, eventType: 'quota_reserved', units: quotaUnits,
    });
    return 'completed';
  });
}

export async function expireStaleProviderReadyMessages(
  limit = 100,
  forceQueueIds: string[] = [],
  expiryReason: 'provider_ready_expired' | 'appointment_date_passed_before_provider_dispatch' | 'appointment_reference_missing_before_provider_dispatch' | 'appointment_no_longer_active_before_provider_dispatch' = 'provider_ready_expired',
): Promise<number> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  const due = await queryRegistryWithRetry(
    `SELECT id, tenant_id, communication_id, channel, created_at, updated_at, attempt_count,
            provider_account_id, provider_inventory_reserved_units, provider_inventory_reservation_key
       FROM public.platform_communication_dispatch_queue
      WHERE status = 'completed' AND provider_status IS NULL
        AND (COALESCE(completed_at, created_at) <= now() - interval '24 hours' OR id = ANY($2::uuid[]))
        AND ((id = ANY($2::uuid[]) AND locked_by = $3) OR locked_until IS NULL OR locked_until <= now())
      ORDER BY CASE WHEN id = ANY($2::uuid[]) THEN 0 ELSE 1 END, updated_at, id LIMIT $1`,
    [Math.max(1, Math.min(500, limit)), forceQueueIds, PROVIDER_DISPATCH_WORKER_ID],
  );
  let expiredCount = 0;
  for (const candidate of due.rows as Array<{
    id: string; tenant_id: string; communication_id: string;
    channel: 'sms' | 'whatsapp'; created_at: Date; updated_at: Date; attempt_count: number;
    provider_account_id: string | null; provider_inventory_reserved_units: number;
    provider_inventory_reservation_key: string | null;
  }>) {
    let released: { providerQuotaUnits: number; providerUnits: number; quotaPeriodStart: string } | null = null;
    let resolvedExpiryReason: string = expiryReason;
    try {
      released = await withTenant(candidate.tenant_id, async (db) => {
        const selected = await db.query(
          `SELECT status, last_error_code, channel, created_at, provider_status, appointment_id, appointment_start_at_snapshot, appointment_updated_at_snapshot, event_type,
                  COALESCE(provider_quota_period_start, date_trunc('month', created_at AT TIME ZONE 'UTC')::date) AS provider_quota_period_start,
                  provider_quota_units_reserved, provider_units_reserved
             FROM public.communication_outbox WHERE id = $1 FOR UPDATE`,
          [candidate.communication_id],
        );
        const row = selected.rows[0] as {
          status: string; last_error_code: string | null; channel: 'sms' | 'whatsapp';
          created_at: Date; provider_status: string | null; appointment_id: string | null;
          appointment_start_at_snapshot: Date | null; appointment_updated_at_snapshot: Date | null; event_type: string;
          provider_quota_period_start: Date;
          provider_quota_units_reserved: number; provider_units_reserved: number;
        } | undefined;
        if (!row) return null;
        if (row.status === 'expired' && row.last_error_code === expiryReason) {
          return { providerQuotaUnits: 0, providerUnits: 0,
            quotaPeriodStart: new Date(row.provider_quota_period_start).toISOString().slice(0, 10) };
        }
        if (row.status !== 'ready_for_provider' || row.provider_status !== null) return null;
        if (expiryReason === 'appointment_reference_missing_before_provider_dispatch') {
          if (row.appointment_id || row.appointment_start_at_snapshot || row.event_type === 'waitlist_rejected') return null;
        }
        if (expiryReason === 'appointment_date_passed_before_provider_dispatch') {
          if (row.event_type === 'waitlist_rejected') return null;
          const dateCheck = await db.query(
            `SELECT COALESCE(a.start_at, o.appointment_start_at_snapshot) > now() AS eligible
               FROM public.communication_outbox o
               LEFT JOIN public.appointments a
                 ON a.id = o.appointment_id AND a.tenant_id = app.current_tenant_id()
              WHERE o.id = $1`,
            [candidate.communication_id],
          );
          if (dateCheck.rows[0]?.eligible === true) return null;
        }
        if (expiryReason === 'appointment_no_longer_active_before_provider_dispatch') {
          if (row.event_type === 'waitlist_rejected') return null;
          const appointmentCheck = await db.query(
            `SELECT CASE
               WHEN o.event_type = 'appointment_cancelled' THEN
                 CASE
                   WHEN a.id IS NULL AND o.appointment_start_at_snapshot IS NULL THEN 'appointment_reference_missing_before_dispatch'
                   WHEN a.id IS NULL AND o.appointment_start_at_snapshot <= now() THEN 'appointment_date_passed_before_dispatch'
                   WHEN a.id IS NOT NULL AND a.status <> 'cancelled' THEN 'appointment_no_longer_active_before_dispatch'
                   WHEN a.id IS NOT NULL AND a.start_at <= now() THEN 'appointment_date_passed_before_dispatch'
                   WHEN a.id IS NOT NULL AND o.appointment_updated_at_snapshot IS NOT NULL
                     AND o.appointment_updated_at_snapshot IS DISTINCT FROM a.updated_at THEN 'appointment_updated_since_message_created'
                   ELSE NULL
                 END
               ELSE
                 CASE
                   WHEN a.id IS NULL THEN 'appointment_reference_missing_before_dispatch'
                   WHEN a.status <> 'reserved' THEN 'appointment_no_longer_active_before_dispatch'
                   WHEN a.start_at <= now() THEN 'appointment_date_passed_before_dispatch'
                   WHEN o.appointment_start_at_snapshot IS NOT NULL
                     AND o.appointment_start_at_snapshot IS DISTINCT FROM a.start_at THEN 'appointment_time_changed_since_message_created'
                   WHEN o.appointment_updated_at_snapshot IS NOT NULL
                     AND o.appointment_updated_at_snapshot IS DISTINCT FROM a.updated_at THEN 'appointment_updated_since_message_created'
                   ELSE NULL
                 END
             END AS failure_code
               FROM public.communication_outbox o
               LEFT JOIN public.appointments a
                 ON a.id = o.appointment_id AND a.tenant_id = app.current_tenant_id()
              WHERE o.id = $1`,
            [candidate.communication_id],
          );
          const appointmentFailureCode = String(appointmentCheck.rows[0]?.failure_code ?? '');
          if (!appointmentFailureCode) return null;
          resolvedExpiryReason = appointmentFailureCode;
        }
        const marked = await db.query(
          `UPDATE public.communication_outbox
              SET status = 'expired', last_error_code = $2,
                  provider_quota_units_reserved = 0, provider_units_reserved = 0, updated_at = now()
            WHERE id = $1 AND status = 'ready_for_provider' AND provider_status IS NULL
              
            RETURNING id`,
          [candidate.communication_id, resolvedExpiryReason],
        );
        if (!marked.rowCount) return null;
        const providerQuotaUnits = Math.max(0, Number(row.provider_quota_units_reserved ?? 0));
        const providerUnits = Math.max(0, Number(row.provider_units_reserved ?? 0));
        if (providerQuotaUnits > 0 || providerUnits > 0) {
          await db.query(
            `UPDATE public.communication_quota_counters
                SET provider_quota_units_reserved = GREATEST(0, provider_quota_units_reserved - $3),
                    provider_units_reserved = GREATEST(0, provider_units_reserved - $4),
                    updated_at = now()
              WHERE tenant_id = app.current_tenant_id()
                AND channel = $1
                AND period_start = $2::date`,
            [row.channel, row.provider_quota_period_start, providerQuotaUnits, providerUnits],
          );
        }
        return { providerQuotaUnits, providerUnits,
           quotaPeriodStart: new Date(row.provider_quota_period_start).toISOString().slice(0, 10) };
      });
    } catch (error) {
      console.warn('Provider-ready message expiry deferred because its tenant Outbox could not be updated.', {
          communicationId: candidate.communication_id,
        error: error instanceof Error ? error.message : 'unknown error',
      });
      continue;
    }
    if (!released) continue;
    await settleCommunicationAdminInventory(candidate, 'release', resolvedExpiryReason);
    const cancelled = await queryRegistryWithRetry(
      `UPDATE public.platform_communication_dispatch_queue
          SET status = 'cancelled', last_error_code = $2,
              locked_until = NULL, locked_by = NULL, updated_at = now()
        WHERE id = $1 AND status = 'completed' AND provider_status IS NULL
          AND ((id = ANY($3::uuid[]) AND locked_by = $4) OR locked_until IS NULL OR locked_until <= now())
        RETURNING id`,
      [candidate.id, resolvedExpiryReason, forceQueueIds, PROVIDER_DISPATCH_WORKER_ID],
    );
    if (!cancelled.rowCount) continue;
    expiredCount++;
    const periodStart = new Date(candidate.created_at).toISOString().slice(0, 7) + '-01';
    await recordPlatformCommunicationSummaryEvent({
      tenantId: candidate.tenant_id,
      eventKey: 'provider-ready-expired:' + candidate.id + ':' + resolvedExpiryReason,
        communicationId: candidate.communication_id,
      periodStart,
      channel: candidate.channel,
      eventType: 'queue_cancelled_completed',
      units: 1,
      attemptCount: candidate.attempt_count,
      errorCode: resolvedExpiryReason,
    }).catch(() => false);
    if (released.providerQuotaUnits > 0) {
      await recordPlatformCommunicationSummaryEvent({
        tenantId: candidate.tenant_id,
        eventKey: 'provider-ready-expired-quota:' + candidate.id + ':' + resolvedExpiryReason,
        communicationId: candidate.communication_id,
        periodStart: released.quotaPeriodStart,
        channel: candidate.channel,
        eventType: 'quota_released',
        units: released.providerQuotaUnits,
        errorCode: resolvedExpiryReason,
      }).catch(() => false);
    }
    if (released.providerUnits > 0) {
      await recordPlatformCommunicationSummaryEvent({
        tenantId: candidate.tenant_id,
        eventKey: 'provider-ready-expired-provider-units:' + candidate.id + ':' + resolvedExpiryReason,
        communicationId: candidate.communication_id,
        periodStart,
        channel: candidate.channel,
        eventType: 'provider_released',
        units: released.providerUnits,
        errorCode: resolvedExpiryReason,
      }).catch(() => false);
    }
  }
  return expiredCount;
}

export type CommunicationWorkerResult = {
  claimed: number;
  readyForProvider: number;
  blocked: number;
  retried: number;
  failed: number;
  skipped: boolean;
};

type ProviderReadyCommunication = {
  id: string;
  tenant_id: string;
  communication_id: string;
  provider_account_id: string;
  provider_code: string;
  provider_enabled: boolean;
  account_enabled: boolean;
  credential_reference: string | null;
  sender_identity: string | null;
  provider_inventory_reserved_units: number;
};

const PROVIDER_DISPATCH_BATCH_SIZE = 10;
const PROVIDER_DISPATCH_LEASE_SECONDS = 120;
const PROVIDER_DISPATCH_WORKER_ID = 'btime-provider-dispatch-' + process.pid + '-' + randomUUID();

async function claimVibrateSmsDispatchJobs(limit = PROVIDER_DISPATCH_BATCH_SIZE): Promise<ProviderReadyCommunication[]> {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      `WITH picked AS (
         SELECT q.id
           FROM public.platform_communication_dispatch_queue q
          WHERE q.status = 'completed'
            AND q.provider_status IS NULL
            AND q.channel = 'sms'
            AND q.provider_account_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM public.platform_communication_provider_accounts routed
               WHERE routed.id = q.provider_account_id AND routed.provider_code = 'vibrate'
            )
            AND (q.locked_until IS NULL OR q.locked_until <= now())
            AND COALESCE(q.completed_at, q.created_at) > now() - interval '24 hours'
             AND q.available_at <= now()
          ORDER BY q.completed_at NULLS FIRST, q.created_at, q.id
          LIMIT $1
          FOR UPDATE OF q SKIP LOCKED
       )
       UPDATE public.platform_communication_dispatch_queue q
          SET locked_until = now() + make_interval(secs => $2::int),
              locked_by = $3,
              updated_at = now()
         FROM picked p,
              public.platform_communication_provider_accounts a
         LEFT JOIN public.platform_communication_providers provider
           ON provider.provider_code = a.provider_code
        WHERE q.id = p.id AND a.id = q.provider_account_id
       RETURNING q.id, q.tenant_id, q.communication_id, q.provider_account_id,
                 a.provider_code, a.enabled AS account_enabled,
                 COALESCE(provider.enabled, false) AS provider_enabled,
                 a.credential_reference, a.sender_identity, q.provider_inventory_reserved_units`,
      [Math.max(1, Math.min(50, limit)), PROVIDER_DISPATCH_LEASE_SECONDS, PROVIDER_DISPATCH_WORKER_ID],
    );
    await client.query('COMMIT');
    return claimed.rows as ProviderReadyCommunication[];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function releaseProviderDispatchLease(jobId: string): Promise<void> {
  const { queryRegistryWithRetry } = await import('./db');
  await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET locked_until = NULL, locked_by = NULL, updated_at = now()
      WHERE id = $1 AND locked_by = $2`,
    [jobId, PROVIDER_DISPATCH_WORKER_ID],
  );
}

async function recordVibrateDispatchOutcome(
  job: ProviderReadyCommunication,
  input: {
    status: 'accepted' | 'rejected' | 'unknown';
    eventId: string;
    responseCode: string;
    runId?: string | null;
    billedUnits?: number;
  },
): Promise<void> {
  const { recordCommunicationProviderResponse } = await import('./communicationOutbox');
  const saved = await recordCommunicationProviderResponse({
    tenantId: job.tenant_id,
    communicationId: job.communication_id,
    providerName: job.provider_code,
    providerRunId: input.runId ?? null,
    providerStatus: input.status,
    responseCode: input.responseCode,
    responseAt: new Date(),
    source: 'api_response',
    eventId: input.eventId,
    ...(input.billedUnits === undefined ? {} : { providerBilledUnits: input.billedUnits }),
  });
  if (!saved) throw new Error('communication_provider_response_not_persisted');
  const { queryRegistryWithRetry } = await import('./db');
  await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET provider_reconcile_attempt_count = CASE
              WHEN $3 IN ('unknown', 'accepted') AND (provider_status IS NULL OR provider_status IN ('unknown', 'accepted')) THEN 0
              ELSE provider_reconcile_attempt_count END,
            provider_reconcile_after_at = CASE
              WHEN provider_status IN ('delivered', 'failed', 'rejected') THEN NULL
              WHEN provider_status = 'sent' THEN now() + interval '30 minutes'
              WHEN $3 = 'unknown' THEN now() + interval '2 minutes'
              WHEN $3 = 'accepted' THEN now() + interval '10 minutes'
              ELSE NULL END,
            provider_reconcile_last_error_code = CASE WHEN $3 = 'unknown' AND (provider_status IS NULL OR provider_status = 'unknown') THEN $4 ELSE NULL END,
            provider_reconcile_manual_review_at = NULL,
            updated_at = now()
      WHERE tenant_id = $1 AND communication_id = $2`,
    [job.tenant_id, job.communication_id, input.status, input.responseCode.slice(0, 128)],
  );
}

type TenantProviderMirrorRow = {
  provider_status: CommunicationProviderMirrorInput['providerStatus'] | null;
  provider_name: string | null;
  provider_message_id: string | null;
  provider_run_id: string | null;
  provider_response_code: string | null;
  provider_response_at: Date | null;
  provider_status_source: CommunicationProviderMirrorInput['providerStatusSource'] | null;
};

async function mirrorExistingTenantProviderStatus(
  job: ProviderReadyCommunication,
  row: TenantProviderMirrorRow,
): Promise<boolean> {
  if (!row.provider_status) return false;
  if (!row.provider_response_at) {
    throw new Error('tenant_provider_status_missing_response_timestamp');
  }
  const mirrored = await syncCommunicationProviderStateToRegistry({
    tenantId: job.tenant_id,
    communicationId: job.communication_id,
    providerName: row.provider_name,
    providerMessageId: row.provider_message_id,
    providerRunId: row.provider_run_id,
    providerStatus: row.provider_status,
    providerResponseCode: row.provider_response_code,
    providerResponseAt: new Date(row.provider_response_at),
    providerStatusSource: row.provider_status_source ?? 'reconciliation',
  });
  if (!mirrored) throw new Error('communication_central_queue_provider_mirror_missing');
  return true;
}

async function isProviderReadyAppointmentEligible(job: ProviderReadyCommunication): Promise<boolean> {
  const { withTenant } = await import('./db');
  const selected = await withTenant(job.tenant_id, async (db) => db.query(
    `SELECT o.status, o.channel, o.provider_status, o.provider_name, o.provider_message_id,
            o.provider_run_id, o.provider_response_code, o.provider_response_at, o.provider_status_source,
            CASE
               WHEN o.event_type = 'waitlist_rejected' THEN true
               WHEN o.event_type = 'appointment_cancelled' THEN
                 CASE WHEN a.id IS NULL THEN o.appointment_start_at_snapshot > now()
                      ELSE a.status = 'cancelled' AND a.start_at > now()
                        AND (o.appointment_updated_at_snapshot IS NULL OR o.appointment_updated_at_snapshot = a.updated_at) END
               WHEN o.event_type = 'appointment_reminder' THEN
                 a.id IS NOT NULL AND a.status = 'reserved' AND a.start_at > now()
                 AND o.appointment_start_at_snapshot = a.start_at
                 AND o.dispatch_not_before IS NOT NULL AND o.dispatch_not_before < a.start_at
                 AND now() >= o.dispatch_not_before
                 AND now() <= o.dispatch_not_before + ((a.start_at - o.dispatch_not_before) * 0.5)
                 AND EXISTS (
                   SELECT 1 FROM public.customer_communication_preferences p
                    WHERE p.tenant_id = app.current_tenant_id()
                      AND p.event_type = 'appointment_reminder' AND p.enabled = true
                      AND p.channel = o.channel
                 )
               ELSE a.id IS NOT NULL AND a.status = 'reserved' AND a.start_at > now()
                 AND (o.appointment_start_at_snapshot IS NULL OR o.appointment_start_at_snapshot = a.start_at)
                 AND (o.appointment_updated_at_snapshot IS NULL OR o.appointment_updated_at_snapshot = a.updated_at)
             END AS appointment_eligible
       FROM public.communication_outbox o
       LEFT JOIN public.appointments a
         ON a.id = o.appointment_id AND a.tenant_id = app.current_tenant_id()
       LEFT JOIN public.businesses b ON b.id = app.current_tenant_id()
      WHERE o.id = $1`,
    [job.communication_id],
  ));
  const row = selected.rows[0] as ({
    status: string; channel: string; appointment_eligible: boolean | null;
  } & TenantProviderMirrorRow) | undefined;
  if (row?.provider_status) {
    await mirrorExistingTenantProviderStatus(job, row);
    return false;
  }
  return Boolean(row && row.status === 'ready_for_provider' && row.channel === 'sms'
    && row.provider_status === null && row.appointment_eligible === true);
}

async function dispatchOneVibrateSms(job: ProviderReadyCommunication): Promise<'accepted' | 'rejected' | 'unknown' | 'skipped'> {
  const { withTenant } = await import('./db');
  const appointmentId = await withTenant(job.tenant_id, async (db) => {
    const result = await db.query(
      'SELECT appointment_id FROM public.communication_outbox WHERE id = $1',
      [job.communication_id],
    );
    return (result.rows[0]?.appointment_id as string | null | undefined) ?? null;
  });
  if (!appointmentId) return dispatchOneVibrateSmsUnlocked(job);

  // Keep the appointment lock through the final Outbox re-check, provider
  // request, and response persistence. Seller/customer changes use try-lock on
  // the same key, so they never block booking operations or release an
  // in-flight provider reservation.
  return withTenant(job.tenant_id, async (db) => {
    await db.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1::text, 724112))',
      [appointmentId],
    );
    return dispatchOneVibrateSmsUnlocked(job);
  });
}

async function dispatchOneVibrateSmsUnlocked(job: ProviderReadyCommunication): Promise<'accepted' | 'rejected' | 'unknown' | 'skipped'> {
  const { withTenant } = await import('./db');
  const selected = await withTenant(job.tenant_id, async (db) => db.query(
    `SELECT o.status, o.channel, o.recipient_phone_encrypted, o.message_text, o.provider_status, o.appointment_id, o.event_type,
            o.provider_name, o.provider_message_id, o.provider_run_id, o.provider_response_code,
            o.provider_response_at, o.provider_status_source,
            CASE
               WHEN o.event_type = 'waitlist_rejected' THEN true
               WHEN o.event_type = 'appointment_cancelled' THEN
                 CASE WHEN a.id IS NULL THEN o.appointment_start_at_snapshot > now()
                      ELSE a.status = 'cancelled' AND a.start_at > now()
                        AND (o.appointment_updated_at_snapshot IS NULL OR o.appointment_updated_at_snapshot = a.updated_at) END
               WHEN o.event_type = 'appointment_reminder' THEN
                 a.id IS NOT NULL AND a.status = 'reserved' AND a.start_at > now()
                 AND o.appointment_start_at_snapshot = a.start_at
                 AND o.dispatch_not_before IS NOT NULL AND o.dispatch_not_before < a.start_at
                 AND now() >= o.dispatch_not_before
                 AND now() <= o.dispatch_not_before + ((a.start_at - o.dispatch_not_before) * 0.5)
                 AND EXISTS (
                   SELECT 1 FROM public.customer_communication_preferences p
                    WHERE p.tenant_id = app.current_tenant_id()
                      AND p.event_type = 'appointment_reminder' AND p.enabled = true
                      AND p.channel = o.channel
                 )
               ELSE a.id IS NOT NULL AND a.status = 'reserved' AND a.start_at > now()
                 AND (o.appointment_start_at_snapshot IS NULL OR o.appointment_start_at_snapshot = a.start_at)
                 AND (o.appointment_updated_at_snapshot IS NULL OR o.appointment_updated_at_snapshot = a.updated_at)
             END AS appointment_eligible
       FROM public.communication_outbox o
       LEFT JOIN public.appointments a ON a.id = o.appointment_id AND a.tenant_id = app.current_tenant_id()
       LEFT JOIN public.businesses b ON b.id = app.current_tenant_id()
      WHERE o.id = $1`,
    [job.communication_id],
  ));
  const message = selected.rows[0] as ({
    status: string; channel: string; recipient_phone_encrypted: string;
    message_text: string; appointment_id: string | null; event_type: string; appointment_eligible: boolean | null;
  } & TenantProviderMirrorRow) | undefined;
  if (message?.provider_status) {
    await mirrorExistingTenantProviderStatus(job, message);
    return 'skipped';
  }
  if (!message || message.status !== 'ready_for_provider' || message.channel !== 'sms') {
    return 'skipped';
  }
  if (message.appointment_eligible !== true) {
    await expireStaleProviderReadyMessages(1, [job.id], 'appointment_no_longer_active_before_provider_dispatch');
    return 'skipped';
  }

  // Re-read the exact account already bound to this communication immediately
  // before the provider request. The claim-time snapshot may be stale if an
  // administrator disabled the provider/account while the message was queued.
  // Never resolve a new route here: a disabled bound account must not fall back.
  const { queryRegistryWithRetry } = await import('./db');
  const currentAccountResult = await queryRegistryWithRetry(
    `SELECT a.provider_code, a.enabled AS account_enabled,
            a.credential_reference, a.sender_identity,
            COALESCE(p.enabled, false) AS provider_enabled,
            COALESCE(p.supported_channels @> ARRAY['sms']::text[], false) AS supports_sms
       FROM public.platform_communication_provider_accounts a
       LEFT JOIN public.platform_communication_providers p
         ON p.provider_code = a.provider_code
      WHERE a.id = $1`,
    [job.provider_account_id],
  );
  const currentAccount = currentAccountResult.rows[0] as {
    provider_code: string; account_enabled: boolean; provider_enabled: boolean;
    supports_sms: boolean; credential_reference: string | null; sender_identity: string | null;
  } | undefined;
  const providerName = currentAccount?.provider_code ?? '';
  const accountEnabled = currentAccount?.account_enabled === true;
  const providerEnabled = currentAccount?.provider_enabled === true;
  const supportsSms = currentAccount?.supports_sms === true;
  const tokenReference = currentAccount?.credential_reference?.trim() ?? '';
  const validReference = /^[A-Z][A-Z0-9_]{1,127}$/.test(tokenReference);
  const token = validReference ? process.env[tokenReference] : undefined;
  const sender = currentAccount?.sender_identity?.trim() ?? '';
  if (!currentAccount || providerName !== 'vibrate' || !accountEnabled || !providerEnabled ||
      !supportsSms || !validReference || !token?.trim() || !sender) {
    const responseCode = !currentAccount ? 'provider_account_missing'
      : providerName !== 'vibrate' ? 'provider_adapter_not_supported'
        : !accountEnabled || !providerEnabled ? 'provider_account_disabled'
          : !supportsSms ? 'provider_channel_not_supported'
            : !validReference || !token?.trim() ? 'provider_credential_not_configured'
              : 'provider_sender_not_configured';
    await recordVibrateDispatchOutcome(job, {
      status: 'rejected',
      eventId: 'configuration:' + job.communication_id + ':' + responseCode,
      responseCode,
      billedUnits: 0,
    });
    return 'rejected';
  }

  const recipient = decryptCommunicationPii(job.tenant_id, 'recipient_phone', message.recipient_phone_encrypted);
  const messageText = decryptCommunicationPii(job.tenant_id, 'message_text', message.message_text);
  if (!recipient?.trim() || !messageText?.trim()) {
    await recordVibrateDispatchOutcome(job, {
      status: 'rejected',
      eventId: 'invalid-outbox:' + job.communication_id,
      responseCode: 'communication_content_unavailable',
      billedUnits: 0,
    });
    return 'rejected';
  }

  const idempotencyKey = job.communication_id;
  try {
    const accepted = await sendVibrateSms({
      token,
      sender,
      recipient,
      message: messageText,
      idempotencyKey,
    });
    await recordVibrateDispatchOutcome(job, {
      status: 'accepted',
      eventId: accepted.runId,
      responseCode: String(accepted.httpStatus),
      runId: accepted.runId,
      billedUnits: accepted.providerBilledUnits,
    });
    return 'accepted';
  } catch (error) {
    if (error instanceof VibrateApiError && error.certainty === 'not_accepted') {
      await recordVibrateDispatchOutcome(job, {
        status: 'rejected',
        eventId: 'rejected:' + job.communication_id,
        responseCode: error.code,
        billedUnits: 0,
      });
      console.warn('Vibrate explicitly rejected a communication before billing.', {
        communicationId: job.communication_id, code: error.code, httpStatus: error.httpStatus,
      });
      return 'rejected';
    }
    const errorCode = error instanceof VibrateApiError ? error.code : 'VIBRATE_OUTCOME_UNKNOWN';
    await recordVibrateDispatchOutcome(job, {
      status: 'unknown',
      eventId: 'unknown:' + job.communication_id,
      responseCode: errorCode,
    });
    console.warn('Vibrate send outcome is unknown; provider inventory and BTime reservations remain held.', {
      communicationId: job.communication_id, code: errorCode,
    });
    return 'unknown';
  }
}


async function deferProviderReadyJob(jobId: string, errorCode: string): Promise<void> {
  const { queryRegistryWithRetry } = await import('./db');
  await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET available_at = now() + interval '10 minutes',
            last_error_code = $2,
            updated_at = now()
      WHERE id = $1 AND status = 'completed' AND provider_status IS NULL`,
    [jobId, errorCode.slice(0, 128)],
  );
}

async function releaseClaimedProviderJobs(jobs: ProviderReadyCommunication[]): Promise<void> {
  await Promise.all(jobs.map((job) =>
    releaseProviderDispatchLease(job.id).catch((error) => {
      console.error('Could not release provider dispatch lease.', error instanceof Error ? error.message : 'unknown error');
    }),
  ));
}

async function processVibrateAccountBatch(
  jobs: ProviderReadyCommunication[],
): Promise<{ accepted: number; rejected: number; unknown: number; skipped: number }> {
  const result = { accepted: 0, rejected: 0, unknown: 0, skipped: 0 };
  if (!jobs.length) return result;
  const accountId = jobs[0].provider_account_id;
  const { connectRegistryReadyWithRetry } = await import('./db');
  const registry = await connectRegistryReadyWithRetry();
  let lockHeld = false;
  try {
    const lock = await registry.query(
      'SELECT pg_try_advisory_lock(hashtextextended($1::text, 0)) AS locked',
      [accountId],
    );
    lockHeld = lock.rows[0]?.locked === true;
    if (!lockHeld) {
      await releaseClaimedProviderJobs(jobs);
      result.skipped += jobs.length;
      return result;
    }

    const activeJobs: ProviderReadyCommunication[] = [];
    for (const job of jobs) {
      try {
        if (await isProviderReadyAppointmentEligible(job)) {
          activeJobs.push(job);
        } else {
          await expireStaleProviderReadyMessages(1, [job.id], 'appointment_no_longer_active_before_provider_dispatch');
          result.skipped++;
        }
      } catch (error) {
        await deferProviderReadyJob(job.id, 'appointment_eligibility_check_failed').catch(() => {});
        result.skipped++;
        console.warn('Provider-ready appointment eligibility could not be verified; message was deferred without sending.', {
          communicationId: job.communication_id,
          error: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }
    if (!activeJobs.length) return result;

    const first = activeJobs[0];
    const tokenReference = first.credential_reference?.trim() ?? '';
    const validReference = /^[A-Z][A-Z0-9_]{1,127}$/.test(tokenReference);
    const token = validReference ? process.env[tokenReference] : undefined;
    if (!first.provider_enabled || !first.account_enabled || !validReference || !token?.trim() ||
        !first.sender_identity?.trim() || first.provider_code !== 'vibrate') {
      for (const job of activeJobs) {
        const outcome = await dispatchOneVibrateSms(job);
        if (outcome === 'accepted') result.accepted++;
        else if (outcome === 'rejected') result.rejected++;
        else if (outcome === 'unknown') result.unknown++;
        else result.skipped++;
      }
      return result;
    }

    let remainingBalance: number;
    try {
      const balance = await getVibrateSmsBalance(token);
      remainingBalance = balance.smsAmount;
      await registry.query(
        `UPDATE public.platform_communication_provider_accounts
            SET provider_reported_balance_units = $2,
                provider_balance_checked_at = now(),
                provider_balance_error_code = CASE
                  WHEN $2::bigint <> available_units + reserved_units THEN 'provider_balance_mismatch'
                  ELSE NULL
                END,
                provider_balance_source = 'provider_api',
                updated_at = now()
          WHERE id = $1`,
        [accountId, remainingBalance],
      );
    } catch (error) {
      const errorCode = error instanceof VibrateApiError ? error.code : 'provider_balance_query_failed';
      await registry.query(
        `UPDATE public.platform_communication_provider_accounts
            SET provider_balance_checked_at = now(),
                provider_balance_error_code = $2,
                provider_balance_source = 'provider_api',
                updated_at = now()
          WHERE id = $1`,
        [accountId, errorCode.slice(0, 128)],
      );
      await Promise.all(activeJobs.map((job) => deferProviderReadyJob(job.id, 'provider_balance_query_failed')));
      console.warn('Vibrate balance preflight failed; this account batch remains queued without sending.', {
        accountId, errorCode,
      });
      result.skipped += activeJobs.length;
      return result;
    }

    // The provider's balance is authoritative for what can be sent now.
    // A mismatch with our ledger is visible for reconciliation, but does not
    // block a send if the provider still has enough units for that message.
    for (const job of activeJobs) {
      const units = Number(job.provider_inventory_reserved_units);
      if (!Number.isSafeInteger(units) || units < 1 || remainingBalance < units) {
        await deferProviderReadyJob(job.id, 'provider_reported_balance_insufficient');
        result.skipped++;
        continue;
      }
      try {
        const outcome = await dispatchOneVibrateSms(job);
        if (outcome === 'accepted') {
          result.accepted++;
          remainingBalance -= units;
        } else if (outcome === 'unknown') {
          // Unknown may already have been accepted and billed. Reserve the
          // remaining preflight balance conservatively until reconciliation.
          result.unknown++;
          remainingBalance -= units;
        } else if (outcome === 'rejected') {
          result.rejected++;
        } else {
          result.skipped++;
        }
      } catch (error) {
        // A transport/database error after the provider request may be
        // ambiguous; do not let another message spend the same balance snapshot.
        result.skipped++;
        remainingBalance -= units;
        console.error('Vibrate account batch item failed; remaining balance was held conservatively.', {
          communicationId: job.communication_id,
          error: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }
    return result;
  } finally {
    if (lockHeld) {
      await registry.query(
        'SELECT pg_advisory_unlock(hashtextextended($1::text, 0))',
        [accountId],
      ).catch(() => {});
    }
    registry.release();
    await releaseClaimedProviderJobs(jobs);
  }
}

async function dispatchReadyVibrateSms(): Promise<{ claimed: number; accepted: number; rejected: number; unknown: number; skipped: number }> {
  const jobs = await claimVibrateSmsDispatchJobs();
  const result = { claimed: jobs.length, accepted: 0, rejected: 0, unknown: 0, skipped: 0 };
  const byAccount = new Map<string, ProviderReadyCommunication[]>();
  for (const job of jobs) {
    const group = byAccount.get(job.provider_account_id) ?? [];
    group.push(job);
    byAccount.set(job.provider_account_id, group);
  }
  await Promise.all([...byAccount.values()].map(async (accountJobs) => {
    try {
      const outcome = await processVibrateAccountBatch(accountJobs);
      result.accepted += outcome.accepted;
      result.rejected += outcome.rejected;
      result.unknown += outcome.unknown;
      result.skipped += outcome.skipped;
    } catch (error) {
      result.skipped += accountJobs.length;
      console.error('Vibrate provider-account batch failed; leases will be released for a later attempt.', {
        accountId: accountJobs[0]?.provider_account_id,
        error: error instanceof Error ? error.message : 'unknown error',
      });
      await releaseClaimedProviderJobs(accountJobs);
    }
  }));
  if (jobs.length) {
    console.info('Vibrate SMS dispatch claimed ' + result.claimed + ', accepted ' + result.accepted +
      ', rejected ' + result.rejected + ', unknown ' + result.unknown + ', skipped ' + result.skipped + '.');
  }
  return result;
}

type UnknownVibrateCommunication = ProviderReadyCommunication & {
  provider_status: 'unknown' | 'accepted' | 'sent';
  provider_run_id: string | null;
  provider_reconcile_attempt_count: number;
  provider_response_at: Date | null;
};

async function claimUnknownVibrateCommunications(limit = 10): Promise<UnknownVibrateCommunication[]> {
  const { connectRegistryReadyWithRetry } = await import('./db');
  const client = await connectRegistryReadyWithRetry();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      `WITH picked AS (
         SELECT q.id, q.provider_reconcile_attempt_count
           FROM public.platform_communication_dispatch_queue q
          WHERE q.status = 'completed'
            AND q.provider_status IN ('unknown', 'accepted', 'sent')
            AND q.provider_account_id IS NOT NULL
            AND (q.provider_reconcile_after_at IS NULL OR q.provider_reconcile_after_at <= now())
            AND q.provider_reconcile_manual_review_at IS NULL
            AND ((q.provider_status = 'unknown' AND q.provider_reconcile_attempt_count < 2)
              OR (q.provider_status IN ('accepted', 'sent') AND q.provider_reconcile_attempt_count < 3))
            AND (q.locked_until IS NULL OR q.locked_until <= now())
          ORDER BY q.provider_reconcile_after_at, q.created_at, q.id
          LIMIT $1
          FOR UPDATE OF q SKIP LOCKED
       )
       UPDATE public.platform_communication_dispatch_queue q
          SET locked_until = now() + make_interval(secs => $2::int),
              locked_by = $3,
              provider_reconcile_attempt_count = p.provider_reconcile_attempt_count + 1,
              provider_reconcile_after_at = NULL,
              provider_reconcile_manual_review_at = CASE
                WHEN q.provider_status = 'unknown' AND p.provider_reconcile_attempt_count + 1 >= 2 THEN now()
                WHEN q.provider_status IN ('accepted', 'sent') AND p.provider_reconcile_attempt_count + 1 >= 3 THEN now()
                ELSE NULL
              END,
              updated_at = now()
         FROM picked p,
              public.platform_communication_provider_accounts a
         LEFT JOIN public.platform_communication_providers provider
           ON provider.provider_code = a.provider_code
        WHERE q.id = p.id AND a.id = q.provider_account_id
       RETURNING q.id, q.tenant_id, q.communication_id, q.provider_account_id,
                 a.provider_code, a.enabled AS account_enabled,
                 COALESCE(provider.enabled, false) AS provider_enabled,
                 a.credential_reference, a.sender_identity,
                 q.provider_inventory_reserved_units, q.provider_status, q.provider_run_id,
                 q.provider_reconcile_attempt_count, q.provider_response_at`,
      [Math.max(1, Math.min(30, limit)), PROVIDER_DISPATCH_LEASE_SECONDS, PROVIDER_DISPATCH_WORKER_ID],
    );
    await client.query('COMMIT');
    return claimed.rows as UnknownVibrateCommunication[];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function markUnknownVibrateReconciliationError(
  job: UnknownVibrateCommunication,
  errorCode: string,
): Promise<void> {
  const { queryRegistryWithRetry } = await import('./db');
  await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET provider_reconcile_last_error_code = $3,
            provider_reconcile_manual_review_at = CASE
              WHEN provider_status = 'unknown' AND provider_reconcile_attempt_count >= 2 THEN now()
              WHEN provider_status IN ('accepted', 'sent') AND provider_reconcile_attempt_count >= 3 THEN now()
              ELSE NULL END,
            provider_reconcile_after_at = CASE
              WHEN provider_status = 'unknown' AND provider_reconcile_attempt_count >= 2 THEN NULL
              WHEN provider_status = 'unknown' AND provider_reconcile_attempt_count = 1 THEN now() + interval '10 minutes'
              WHEN provider_status IN ('accepted', 'sent') AND provider_reconcile_attempt_count >= 3 THEN NULL
              WHEN provider_status IN ('accepted', 'sent') AND provider_reconcile_attempt_count = 1 THEN now() + interval '30 minutes'
              WHEN provider_status IN ('accepted', 'sent') AND provider_reconcile_attempt_count = 2 THEN now() + interval '24 hours'
              ELSE now() + interval '2 minutes' END,
            locked_until = NULL, locked_by = NULL, updated_at = now()
      WHERE id = $1 AND tenant_id = $2 AND locked_by = $4
        AND provider_status IN ('unknown', 'accepted', 'sent')`,
    [job.id, job.tenant_id, errorCode.slice(0, 128), PROVIDER_DISPATCH_WORKER_ID],
  );
}

async function markUnknownVibrateManualReview(job: UnknownVibrateCommunication, errorCode: string): Promise<void> {
  const { queryRegistryWithRetry } = await import('./db');
  await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET provider_reconcile_last_error_code = $3,
            provider_reconcile_manual_review_at = now(),
            provider_reconcile_after_at = NULL,
            locked_until = NULL, locked_by = NULL, updated_at = now()
      WHERE id = $1 AND tenant_id = $2 AND locked_by = $4 AND provider_status IN ('unknown', 'accepted', 'sent')`,
    [job.id, job.tenant_id, errorCode.slice(0, 128), PROVIDER_DISPATCH_WORKER_ID],
  );
}

async function markProviderFailureBillingReview(
  job: UnknownVibrateCommunication,
  errorCode: string,
): Promise<void> {
  const { queryRegistryWithRetry } = await import('./db');
  await queryRegistryWithRetry(
    `UPDATE public.platform_communication_dispatch_queue
        SET provider_reconcile_last_error_code = $3,
            provider_reconcile_manual_review_at = now(),
            provider_reconcile_after_at = NULL,
            locked_until = NULL, locked_by = NULL, updated_at = now()
      WHERE id = $1 AND tenant_id = $2 AND locked_by = $4
        AND provider_status = 'failed'`,
    [job.id, job.tenant_id, errorCode.slice(0, 128), PROVIDER_DISPATCH_WORKER_ID],
  );
}

async function reconcileOneUnknownVibrateCommunication(job: UnknownVibrateCommunication): Promise<boolean> {
  const tokenReference = job.credential_reference?.trim() ?? '';
  const validReference = /^[A-Z][A-Z0-9_]{1,127}$/.test(tokenReference);
  const token = String(validReference ? process.env[tokenReference] ?? '' : '').trim();
  if (!canReconcileProviderStatus({
    providerCode: job.provider_code,
    hasCredential: Boolean(token),
    hasRunId: Boolean(job.provider_run_id?.trim()),
    providerEnabled: job.provider_enabled,
    accountEnabled: job.account_enabled,
  })) {
    await markUnknownVibrateReconciliationError(job, 'provider_credential_or_account_unavailable');
    return false;
  }

  const { withTenant } = await import('./db');
  const selected = await withTenant(job.tenant_id, async (db) => db.query(
    `SELECT o.status, o.channel, o.recipient_phone_encrypted, o.message_text,
            CASE
              WHEN o.event_type = 'waitlist_rejected' THEN true
              WHEN o.event_type = 'appointment_cancelled' THEN
                CASE WHEN a.id IS NULL THEN o.appointment_start_at_snapshot > now()
                     ELSE a.status = 'cancelled' AND a.start_at > now()
                       AND (o.appointment_updated_at_snapshot IS NULL OR o.appointment_updated_at_snapshot = a.updated_at) END
              WHEN o.event_type = 'appointment_reminder' THEN
                a.id IS NOT NULL AND a.status = 'reserved' AND a.start_at > now()
                AND o.appointment_start_at_snapshot = a.start_at
                AND o.dispatch_not_before IS NOT NULL AND o.dispatch_not_before < a.start_at
                AND now() >= o.dispatch_not_before
                AND now() <= o.dispatch_not_before + ((a.start_at - o.dispatch_not_before) * 0.5)
                AND EXISTS (
                 SELECT 1 FROM public.customer_communication_preferences p
                  WHERE p.tenant_id = app.current_tenant_id()
                    AND p.event_type = 'appointment_reminder' AND p.enabled = true
                    AND p.channel = o.channel
                )
              ELSE a.id IS NOT NULL AND a.status = 'reserved' AND a.start_at > now()
                AND (o.appointment_start_at_snapshot IS NULL OR o.appointment_start_at_snapshot = a.start_at)
                AND (o.appointment_updated_at_snapshot IS NULL OR o.appointment_updated_at_snapshot = a.updated_at)
            END AS appointment_eligible
       FROM public.communication_outbox o
       LEFT JOIN public.appointments a ON a.id = o.appointment_id AND a.tenant_id = app.current_tenant_id()
       LEFT JOIN public.businesses b ON b.id = app.current_tenant_id()
      WHERE o.id = $1`,
    [job.communication_id],
  ));
  const message = selected.rows[0] as {
    status: string; channel: string; recipient_phone_encrypted: string; message_text: string; appointment_eligible: boolean | null;
  } | undefined;
  if (!message || message.status !== 'ready_for_provider' || message.channel !== 'sms') {
    await markUnknownVibrateReconciliationError(job, 'unknown_outbox_message_unavailable');
    return false;
  }

  const wasUnknown = job.provider_status === 'unknown';
  const replayedUnknownWithoutRunId = wasUnknown && !job.provider_run_id?.trim();
  if (!job.provider_run_id?.trim() && !shouldReplayUnknownProviderRequest(job.provider_status, job.provider_run_id)) {
    await markUnknownVibrateManualReview(job, 'accepted_provider_run_id_missing');
    return false;
  }
  if (wasUnknown && shouldSuppressUnknownProviderReplay(job.provider_run_id, message.appointment_eligible)) {
    // Replaying without a runId can create a new send if the original request never reached Vibrate.
    // Once the appointment is no longer eligible, stop automatic replay and keep the case for review.
    await markUnknownVibrateManualReview(job, 'provider_idempotency_replay_suppressed_expired_appointment');
    return false;
  }

  let status: 'accepted' | 'sent' | 'delivered' | 'failed' | null = null;
  let messageId: string | null = null;
  let billedUnits: number | undefined;
  let failureCode: string | null = null;
  let runId = job.provider_run_id?.trim() || null;
  try {
    if (!runId) {
      // Only an unknown outcome without a runId may replay the original idempotent
      // request. An already accepted run is never sent again.
      if (!wasUnknown) {
        await markUnknownVibrateManualReview(job, 'accepted_provider_run_id_missing');
        return false;
      }
      const unknownSince = job.provider_response_at ? new Date(job.provider_response_at).getTime() : 0;
      if (!unknownSince || Date.now() - unknownSince >= 20 * 60 * 60 * 1000) {
        throw new Error('provider_idempotency_replay_window_expired');
      }
      const recipient = String(decryptCommunicationPii(job.tenant_id, 'recipient_phone', message.recipient_phone_encrypted) ?? '').trim();
      const messageText = String(decryptCommunicationPii(job.tenant_id, 'message_text', message.message_text) ?? '').trim();
      const sender = String(job.sender_identity ?? '').trim();
      if (!recipient || !messageText || !sender) {
        throw new Error('unknown_message_payload_unavailable');
      }
      const replay = await sendVibrateSms({
        token, sender, recipient, message: messageText,
        idempotencyKey: job.communication_id,
      });
      runId = replay.runId;
      billedUnits = replay.providerBilledUnits;
      status = 'accepted';
    } else {
      const knownRunId = String(runId ?? '').trim();
      if (!knownRunId) throw new Error('provider_run_id_missing');
      const report = await getVibrateSmsRunStatus(token, knownRunId);
      const delivery = report.deliveryTimes?.[0];
      const pending = report.nonDeliveredMessages?.[0];
      messageId = delivery?.messageId ?? pending?.messageId ?? null;
      status = mapVibrateRunStatus(report);
      if (status === 'failed') {
        const messages = await getVibrateSmsMessages(token, knownRunId);
        const detail = messages.find((item) => item.runId === knownRunId) ?? messages[0];
        messageId = detail?.id ?? messageId;
        failureCode = getVibrateSmsFailureCode(detail);
      }
      // A run found for an unknown response proves acceptance and billing. For an
      // already accepted run, the original 202 already recorded billing evidence.
      if (status && wasUnknown) billedUnits = Number(job.provider_inventory_reserved_units);
    }
    if (!status || !runId) {
      await markUnknownVibrateReconciliationError(job, 'provider_run_status_still_unknown');
      return false;
    }
    const statusAlreadyKnown = (status === 'accepted' && job.provider_status === 'accepted') ||
      (status === 'sent' && job.provider_status === 'sent') ||
      (status === 'accepted' && job.provider_status === 'sent');
    if (statusAlreadyKnown) {
      const delaySeconds = providerStatusReconciliationDelaySeconds(job.provider_status, job.provider_reconcile_attempt_count);
      if (delaySeconds === null) {
        await markUnknownVibrateManualReview(job, 'provider_run_not_final_after_validity_window');
        return false;
      }
      const { queryRegistryWithRetry } = await import('./db');
      await queryRegistryWithRetry(
        `UPDATE public.platform_communication_dispatch_queue
            SET provider_reconcile_after_at = CASE WHEN provider_status IN ('delivered', 'failed', 'rejected') THEN NULL ELSE now() + make_interval(secs => $4::int) END,
                provider_reconcile_last_error_code = CASE WHEN provider_status IN ('delivered', 'failed', 'rejected') THEN NULL ELSE 'provider_run_still_pending' END,
                provider_reconcile_manual_review_at = NULL,
                locked_until = NULL, locked_by = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND locked_by = $3`,
        [job.id, job.tenant_id, PROVIDER_DISPATCH_WORKER_ID, delaySeconds, replayedUnknownWithoutRunId ? 0 : wasUnknown ? 1 : null],
      );
      return false;
    }
    const { recordCommunicationProviderResponse } = await import('./communicationOutbox');
    const saved = await recordCommunicationProviderResponse({
      tenantId: job.tenant_id,
      communicationId: job.communication_id,
      providerName: 'vibrate',
      providerMessageId: messageId,
      providerRunId: runId,
      providerStatus: status,
      responseCode: failureCode ?? (status === 'accepted' ? 'accepted_replay_reconciled' : status === 'failed' ? 'failed_status_reconciled' : 'reconciled'),
      responseAt: new Date(),
      source: 'reconciliation',
      eventId: 'vibrate-reconcile:' + job.communication_id + ':' + job.provider_reconcile_attempt_count + ':' + status,
      ...(billedUnits === undefined ? {} : { providerBilledUnits: billedUnits }),
      metadata: { provider_status: status },
    });
    if (!saved) throw new Error('communication_provider_reconciliation_not_persisted');
    if (status === 'failed') {
      if (!failureCode) {
        await markProviderFailureBillingReview(job, 'provider_failure_error_code_missing');
      } else if (isRefundableVibrateSmsFailureCode(failureCode)) {
        if (!messageId) {
          await markProviderFailureBillingReview(job, 'provider_refund_message_id_missing');
        } else {
          try {
            const { recordCommunicationProviderRefund } = await import('./communicationOutbox');
            await recordCommunicationProviderRefund({
              tenantId: job.tenant_id,
              communicationId: job.communication_id,
              providerMessageId: messageId,
              eventId: 'vibrate-api-reconcile:' + runId + ':' + messageId + ':' + failureCode,
              responseAt: new Date(),
              source: 'reconciliation',
            });
          } catch {
            await markProviderFailureBillingReview(job, 'provider_refund_reconciliation_failed');
          }
        }
      }
    }
    const { queryRegistryWithRetry } = await import('./db');
    if (status === 'accepted' || status === 'sent') {
      const delaySeconds = replayedUnknownWithoutRunId ? 600
        : wasUnknown ? 30 * 60
          : providerStatusReconciliationDelaySeconds(job.provider_status, job.provider_reconcile_attempt_count);
      if (delaySeconds === null) {
        await markUnknownVibrateManualReview(job, 'provider_run_not_final_after_validity_window');
        return false;
      }
      await queryRegistryWithRetry(
        `UPDATE public.platform_communication_dispatch_queue
            SET provider_reconcile_attempt_count = CASE WHEN $5::int IS NULL THEN provider_reconcile_attempt_count ELSE $5::int END,
                provider_reconcile_after_at = CASE WHEN provider_status IN ('delivered', 'failed', 'rejected') THEN NULL ELSE now() + make_interval(secs => $4::int) END,
                provider_reconcile_last_error_code = CASE WHEN provider_status IN ('delivered', 'failed', 'rejected') THEN NULL ELSE 'provider_run_still_pending' END,
                provider_reconcile_manual_review_at = NULL,
                locked_until = NULL, locked_by = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND locked_by = $3`,
        [job.id, job.tenant_id, PROVIDER_DISPATCH_WORKER_ID, delaySeconds, wasUnknown ? (replayedUnknownWithoutRunId ? 0 : 1) : status === 'sent' && job.provider_status === 'accepted' ? 1 : null],
      );
    } else {
      await queryRegistryWithRetry(
        `UPDATE public.platform_communication_dispatch_queue
            SET provider_reconcile_after_at = NULL,
                provider_reconcile_last_error_code = NULL,
                provider_reconcile_manual_review_at = NULL,
                locked_until = NULL, locked_by = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND locked_by = $3`,
        [job.id, job.tenant_id, PROVIDER_DISPATCH_WORKER_ID],
      );
    }
    return true;
  } catch (error) {
    const errorCode = error instanceof VibrateApiError ? error.code
      : String((error as { code?: string })?.code ?? 'provider_reconciliation_failed');
    await markUnknownVibrateReconciliationError(job, errorCode);
    return false;
  }
}

async function reconcileUnknownVibrateCommunications(): Promise<{ claimed: number; resolved: number; pending: number }> {
  const jobs = await claimUnknownVibrateCommunications();
  const result = { claimed: jobs.length, resolved: 0, pending: 0 };
  await Promise.all(jobs.map(async (job) => {
    try {
      if (await reconcileOneUnknownVibrateCommunication(job)) result.resolved++;
      else result.pending++;
    } catch (error) {
      result.pending++;
      await markUnknownVibrateReconciliationError(
        job, String((error as { code?: string })?.code ?? 'provider_reconciliation_failed'),
      ).catch(() => {});
    }
  }));
  return result;
}

let communicationWorkerRunInFlight = false;
let communicationWorkerRunPromise: Promise<CommunicationWorkerResult> | null = null;

export function runCommunicationWorker(options: { skipProviderDispatch?: boolean } = {}): Promise<CommunicationWorkerResult> {
  if (communicationWorkerRunPromise) return communicationWorkerRunPromise;
  const currentRun = performCommunicationWorker(options);
  communicationWorkerRunPromise = currentRun;
  void currentRun.then(
    () => { if (communicationWorkerRunPromise === currentRun) communicationWorkerRunPromise = null; },
    () => { if (communicationWorkerRunPromise === currentRun) communicationWorkerRunPromise = null; },
  );
  return currentRun;
}

async function performCommunicationWorker(options: { skipProviderDispatch?: boolean } = {}): Promise<CommunicationWorkerResult> {
  if (communicationWorkerRunInFlight) {
    return { claimed: 0, readyForProvider: 0, blocked: 0, retried: 0, failed: 0, skipped: true };
  }
  communicationWorkerRunInFlight = true;
  try {
  const { queryRegistryWithRetry } = await import('./db');
  const schema = await queryRegistryWithRetry(
    `SELECT to_regclass('public.platform_communication_dispatch_queue') AS queue_table,
            to_regclass('public.platform_communication_relay_state') AS dispatch_state`,
  );
  if (!schema.rows[0]?.queue_table || !schema.rows[0]?.dispatch_state) {
    return { claimed: 0, readyForProvider: 0, blocked: 0, retried: 0, failed: 0, skipped: true };
  }

  const expiredReadyMessages = await expireStaleProviderReadyMessages();
  if (expiredReadyMessages > 0) console.info('Expired ' + expiredReadyMessages + ' provider-ready communication(s) older than 24 hours and released their reservations.');

  const recoveredInventorySettlements = await reconcilePendingCommunicationInventorySettlements();
  if (recoveredInventorySettlements > 0) {
    console.info('Recovered ' + recoveredInventorySettlements + ' provider inventory settlement(s).');
  }

  const jobs = await claimCommunicationDispatchJobs(
    COMMUNICATION_WORKER_BATCH_SIZE,
    COMMUNICATION_WORKER_ID,
    COMMUNICATION_WORKER_LEASE_SECONDS,
  );
  const result: CommunicationWorkerResult = {
    claimed: jobs.length, readyForProvider: 0, blocked: 0, retried: 0, failed: 0, skipped: false,
  };

  await Promise.all(jobs.map(async (job) => {
    try {
      if (shouldFinalizeCommunicationDispatchAttempt(job.attempt_count, 'processing')) {
        const { withTenant } = await import('./db');
        const outboxStatus = await withTenant(job.tenant_id, async (db) => {
          const row = (await db.query(
            'SELECT status FROM public.communication_outbox WHERE id = $1',
            [job.communication_id],
          )).rows[0] as { status: string } | undefined;
          return row?.status ?? null;
        });
        if (outboxStatus === 'ready_for_provider') {
          const completed = await completeCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID);
          if (completed) await recordCommunicationJobSummaryBestEffort(job, 'queue_completed', 'completed');
          return;
        }
        if (outboxStatus === 'blocked') {
          await settleCommunicationAdminInventory(job, 'release', 'communication_blocked');
          await blockCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID, 'communication_blocked');
          await recordCommunicationJobSummaryBestEffort(job, 'queue_blocked', 'blocked');
          result.blocked++;
          return;
        }
        if (outboxStatus === 'cancelled') {
          await settleCommunicationAdminInventory(job, 'release', 'appointment_communication_cancelled');
          await cancelClaimedCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID);
          await recordCommunicationJobSummaryBestEffort(job, 'queue_cancelled', 'cancelled');
          return;
        }
        const errorCode = 'communication_worker_attempt_limit_reached';
        const finalized = await markTenantCommunicationFailedBestEffort(job.tenant_id, job.communication_id, errorCode);
        if (!finalized.updated) {
          const rescheduled = await retryCommunicationDispatchJob(
            job.id, COMMUNICATION_WORKER_ID, 600, 'tenant_outbox_terminal_update_pending',
          );
          if (rescheduled) result.retried++;
          return;
        }
        await settleCommunicationAdminInventory(job, 'release', errorCode);
        await failCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID, errorCode);
        await recordCommunicationJobSummaryBestEffort(job, 'failed', 'failed');
        await recordCommunicationJobSummaryBestEffort(job, 'queue_failed', 'queue-failed', 1, {
          attemptCount: job.attempt_count, errorCode,
        });
        result.failed++;
        return;
      }
      if (job.previous_status === 'pending' || job.previous_status === 'waiting_for_capacity') {
        await recordCommunicationJobSummaryBestEffort(job, 'queue_processing', 'processing');
      }
      const outcome = await prepareCommunicationDispatch(job);
      if (outcome === 'completed') {
        const completed = await completeCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID);
        if (completed) {
          result.readyForProvider++;
          await recordCommunicationJobSummaryBestEffort(job, 'queue_completed', 'completed');
        }
      } else if (outcome === 'waiting_for_capacity') {
        const deferred = await deferCommunicationDispatchForCapacity(
          job.id,
          COMMUNICATION_WORKER_ID,
          'capacity_unavailable',
          600,
        );
        if (deferred) {
          await recordCommunicationJobSummaryBestEffort(
            job,
            'queue_retry_pending',
            'capacity-wait:' + (Number(job.capacity_attempt_count) + 1),
          );
        }
      } else if (outcome === 'cancelled') {
        // Release platform inventory before finalizing the central queue state.
        await settleCommunicationAdminInventory(job, 'release', 'appointment_communication_cancelled');
        // Keep central queue diagnostics aligned when a concurrent appointment
        // update/cancel superseded this claimed Tenant Outbox row.
        await cancelClaimedCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID);
        await recordCommunicationJobSummaryBestEffort(job, 'queue_cancelled', 'cancelled');
      } else if (outcome === 'blocked') {
        await settleCommunicationAdminInventory(job, 'release', 'communication_blocked');
        await blockCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID, 'communication_blocked');
        await recordCommunicationJobSummaryBestEffort(job, 'queue_blocked', 'blocked');
        if (Number(job.released_provider_quota_units) > 0) {
          await recordCommunicationJobSummaryBestEffort(
            job, 'quota_released', 'btime-quota-released', Number(job.released_provider_quota_units),
          );
        }
        if (Number(job.released_provider_units) > 0) {
          await recordCommunicationJobSummaryBestEffort(
            job, 'provider_released', 'supplier-units-released', Number(job.released_provider_units),
          );
        }
        result.blocked++;
      } else if (outcome === 'failed') {
        await settleCommunicationAdminInventory(job, 'release', 'tenant_outbox_message_already_failed');
        await failCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID, 'tenant_outbox_message_already_failed');
        await recordCommunicationJobSummaryBestEffort(job, 'failed', 'failed');
        await recordCommunicationJobSummaryBestEffort(job, 'queue_failed', 'queue-failed', 1, { attemptCount: job.attempt_count, errorCode: 'tenant_outbox_message_already_failed' });
        result.failed++;
      } else {
        await settleCommunicationAdminInventory(job, 'release', 'tenant_outbox_message_missing');
        await failCommunicationDispatchJob(
          job.id,
          COMMUNICATION_WORKER_ID,
          'tenant_outbox_message_missing',
        );
        await recordCommunicationJobSummaryBestEffort(job, 'queue_failed', 'queue-failed', 1, { attemptCount: job.attempt_count, errorCode: 'tenant_outbox_message_missing' });
        result.failed++;
      }
    } catch (error) {
      if (isRetryableCommunicationInfrastructureError(error) && job.attempt_count < 4) {
        const delaySeconds = communicationRetryDelaySeconds(job.attempt_count);
        const rescheduled = await retryCommunicationDispatchJob(
          job.id,
          COMMUNICATION_WORKER_ID,
          delaySeconds,
          String((error as { code?: string })?.code ?? 'temporary_database_error'),
        );
        if (rescheduled) {
          await recordCommunicationJobSummaryBestEffort(job, 'retry', 'retry');
          await recordCommunicationJobSummaryBestEffort(job, 'queue_retry_pending', 'retry-pending');
          result.retried++;
        }
      } else {
        const errorCode = String((error as { code?: string })?.code ?? 'communication_worker_error').slice(0, 128);
        const released = await markTenantCommunicationFailedBestEffort(job.tenant_id, job.communication_id, errorCode);
        if (!released.updated) {
          // Tenant DB outage or an unexpected row state: keep the central job
          // recoverable. Never mark it terminal while Tenant Outbox is unknown.
          const rescheduled = await retryCommunicationDispatchJob(
            job.id, COMMUNICATION_WORKER_ID, 600, 'tenant_outbox_terminal_update_pending',
          );
          if (rescheduled) result.retried++;
          return;
        }
        await settleCommunicationAdminInventory(job, 'release', errorCode);
        await failCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID, errorCode);
        if (released.providerQuotaUnits > 0) {
          await recordCommunicationJobSummaryBestEffort(job, 'quota_released', 'btime-quota-released', released.providerQuotaUnits);
        }
        if (released.providerUnits > 0) {
          await recordCommunicationJobSummaryBestEffort(job, 'provider_released', 'supplier-units-released', released.providerUnits);
        }
        await recordCommunicationJobSummaryBestEffort(job, 'failed', 'failed');
        await recordCommunicationJobSummaryBestEffort(job, 'queue_failed', 'queue-failed', 1, { attemptCount: job.attempt_count, errorCode });
        result.failed++;
      }
    }
  }));

  if (jobs.length) {
    console.info(
      'Communication preparation worker claimed ' + result.claimed +
      ', ready for provider ' + result.readyForProvider + ', blocked ' + result.blocked +
      ', retried ' + result.retried + ', failed ' + result.failed + '.',
    );
  }
  const providerDispatch = options.skipProviderDispatch ? { claimed: 0, accepted: 0, rejected: 0, unknown: 0, skipped: 0 } : await dispatchReadyVibrateSms();
  const providerReconciliation = options.skipProviderDispatch
    ? { claimed: 0, resolved: 0, pending: 0 }
    : await reconcileUnknownVibrateCommunications();
  if (providerReconciliation.claimed > 0) {
    console.info('Vibrate unknown reconciliation claimed ' + providerReconciliation.claimed +
      ', resolved ' + providerReconciliation.resolved + ', pending ' + providerReconciliation.pending + '.');
  }
  if (providerDispatch.claimed > 0) {
    console.info('Provider dispatch result: ' + JSON.stringify(providerDispatch) + '.');
  }
  return result;
  } finally {
    communicationWorkerRunInFlight = false;
  }
}

