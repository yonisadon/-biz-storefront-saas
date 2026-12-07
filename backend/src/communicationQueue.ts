import type pg from 'pg';
import { randomUUID } from 'node:crypto';

const RELAY_LOCK_NAMESPACE = 74123;
const RELAY_LOCK_KEY = 93004;
const TENANTS_PER_TICK = 50;
const MESSAGES_PER_TENANT_PER_TICK = 25;
// The relay is a recovery sweep, not the normal delivery path. Business routes
// nudge it immediately after commit; a slower sweep recovers missed nudges.
const RELAY_INTERVAL_MS = 30 * 60_000;
const RELAY_WAKEUP_INTERVAL_MS = 60_000;
const RELAY_WAKEUP_BATCH_SIZE = 50;
const RELAY_WAKEUP_LEASE_SECONDS = 180;
const RELAY_WAKEUP_WORKER_ID = 'btime-relay-wakeup-' + process.pid + '-' + randomUUID();

type PendingCommunication = {
  id: string;
  channel: 'sms' | 'whatsapp';
  event_type: string;
};

type RelayInsert = (tenantId: string, message: PendingCommunication) => Promise<void>;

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
): Promise<number> {
  const pending = await db.query(
    `SELECT id, channel, event_type
       FROM public.communication_outbox
      WHERE status = 'pending_dispatch'
        AND dispatch_enqueued_at IS NULL
      ORDER BY created_at, id
      FOR UPDATE SKIP LOCKED
      LIMIT $1`,
    [Math.max(1, Math.min(100, limit))],
  );
  const rows = pending.rows as PendingCommunication[];
  if (!rows.length) return 0;

  for (const message of rows) {
    await insertCentral(tenantId, message);
  }

  const ids = rows.map((row) => row.id);
  await db.query(
    `UPDATE public.communication_outbox
        SET dispatch_enqueued_at = now(), updated_at = now()
      WHERE id = ANY($1::uuid[])
        AND status = 'pending_dispatch'
        AND dispatch_enqueued_at IS NULL`,
    [ids],
  );
  return rows.length;
}

export async function relayTenantCommunicationOutbox(
  tenantId: string,
  limit = MESSAGES_PER_TENANT_PER_TICK,
): Promise<number> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  return withTenant(tenantId, async (db) => relayPendingCommunicationRows(
    db,
    tenantId,
    async (businessId, message) => {
      await queryRegistryWithRetry(
        `INSERT INTO public.platform_communication_dispatch_queue
           (tenant_id, communication_id, channel, event_type, priority)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, communication_id) DO NOTHING`,
        [
          businessId,
          message.id,
          message.channel,
          message.event_type,
          message.event_type === 'appointment_cancelled' ? 20
            : message.event_type === 'appointment_updated' || message.event_type === 'appointment_updated_by_business' ? 10
              : message.event_type === 'appointment_confirmation' ? 5 : 1,
        ],
      );
    },
    limit,
  ));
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

export async function runCommunicationRelayWakeups(): Promise<CommunicationRelayWakeupResult> {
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

    await Promise.all(wakeups.map(async (wakeup) => {
      const tenantId = String(wakeup.tenant_id);
      const generation = String(wakeup.generation);
      try {
        const relayed = await relayTenantCommunicationOutbox(tenantId, 100);
        result.tenantsRelayed++;
        result.messagesRelayed += relayed;
        if (relayed > 0) {
          void runCommunicationWorker().catch((error) => {
            console.warn('Worker nudge after targeted relay failed; scheduled worker will recover.', error instanceof Error ? error.message : 'unknown error');
          });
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
          console.warn('Could not reschedule communication wakeup; periodic safety sweep will recover.', registryError instanceof Error ? registryError.message : 'unknown error');
        });
        console.warn('Targeted communication relay failed for tenant ' + tenantId + ':', error instanceof Error ? error.message : 'unknown error');
      }
    }));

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

export function startCommunicationRelayWakeupScheduler(): NodeJS.Timeout {
  console.info('Communication targeted recovery scheduler enabled; central wakeup poll interval: 60 seconds.');
  void runCommunicationRelayWakeups().catch((error) => {
    console.error('Initial targeted communication recovery failed:', error instanceof Error ? error.message : 'unknown error');
  });
  const timer = setInterval(() => {
    void runCommunicationRelayWakeups().catch((error) => {
      console.error('Targeted communication recovery failed:', error instanceof Error ? error.message : 'unknown error');
    });
  }, RELAY_WAKEUP_INTERVAL_MS);
  timer.unref();
  return timer;
}

export type CommunicationDispatchJob = {
  id: string;
  tenant_id: string;
  communication_id: string;
  channel: 'sms' | 'whatsapp';
  event_type: string;
  priority: number;
  attempt_count: number;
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
      `WITH ranked AS (
         SELECT q.id, q.tenant_id,
                row_number() OVER (
                  PARTITION BY q.tenant_id
                  ORDER BY CASE WHEN q.status = 'processing' THEN 0 ELSE 1 END,
                           q.priority DESC, q.available_at, q.created_at
                ) AS tenant_rank
           FROM public.platform_communication_dispatch_queue q
          WHERE (
                  (q.status = 'pending' AND q.available_at <= now())
               OR (q.status = 'processing' AND (q.locked_until IS NULL OR q.locked_until <= now()))
                )
            AND NOT EXISTS (
              SELECT 1
                FROM public.platform_communication_dispatch_queue active
               WHERE active.tenant_id = q.tenant_id
                 AND active.status = 'processing'
                 AND active.locked_until > now()
            )
       ),
       picked AS (
         SELECT q.id, q.tenant_id,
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
                attempt_count = q.attempt_count + 1,
                locked_until = now() + make_interval(secs => $3::int),
                locked_by = $4,
                updated_at = now()
           FROM picked p
          WHERE q.id = p.id
          RETURNING q.id, q.tenant_id, q.communication_id, q.channel,
                    q.event_type, q.priority, q.attempt_count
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

export type CommunicationRelayResult = {
  tenantsChecked: number;
  messagesRelayed: number;
  failures: number;
  skipped: boolean;
};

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
      return { tenantsChecked: 0, messagesRelayed: 0, failures: 0, skipped: true };
    }

    const lock = await lockClient.query(
      'SELECT pg_try_advisory_lock($1, $2) AS locked',
      [RELAY_LOCK_NAMESPACE, RELAY_LOCK_KEY],
    );
    if (!lock.rows[0]?.locked) {
      return { tenantsChecked: 0, messagesRelayed: 0, failures: 0, skipped: true };
    }
    lockAcquired = true;

    const cursor = await lockClient.query(
      'SELECT last_tenant_id FROM public.platform_communication_relay_state WHERE id = 1',
    );
    const lastTenantId = cursor.rows[0]?.last_tenant_id ?? null;
    let tenants = await queryRegistryWithRetry(
      `SELECT td.tenant_id
         FROM app.tenant_databases td
         JOIN public.businesses b ON b.id = td.tenant_id
        WHERE b.status = 'active'
          AND ($1::uuid IS NULL OR td.tenant_id > $1::uuid)
        ORDER BY td.tenant_id
        LIMIT $2`,
      [lastTenantId, TENANTS_PER_TICK],
    );

    // Wrap to the beginning when the cursor reaches the end of the tenant list.
    if (!tenants.rows.length && lastTenantId) {
      tenants = await queryRegistryWithRetry(
        `SELECT td.tenant_id
           FROM app.tenant_databases td
           JOIN public.businesses b ON b.id = td.tenant_id
          WHERE b.status = 'active'
          ORDER BY td.tenant_id
          LIMIT $1`,
        [TENANTS_PER_TICK],
      );
    }

    for (const row of tenants.rows) {
      const tenantId = String(row.tenant_id);
      tenantsChecked++;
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
      } finally {
        // Advance even when one tenant is unavailable so it cannot starve all
        // other tenants. The next full rotation will retry it.
        await lockClient.query(
          `UPDATE public.platform_communication_relay_state
              SET last_tenant_id = $1, updated_at = now()
            WHERE id = 1`,
          [tenantId],
        );
      }
    }

    if (messagesRelayed > 0) {
      void runCommunicationWorker().catch((error) => {
        console.warn('Communication worker nudge after recovery relay failed; scheduled worker will recover.', error instanceof Error ? error.message : 'unknown error');
      });
    }

    if (tenantsChecked) {
      console.info(
        'Communication outbox relay checked ' + tenantsChecked +
        ' tenant(s), relayed ' + messagesRelayed + ' message reference(s), failures: ' + failures + '.',
      );
    }
    return { tenantsChecked, messagesRelayed, failures, skipped: false };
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
 * Nudge the relay immediately after a business transaction commits. The
 * periodic scanner remains the recovery path if this best-effort nudge fails.
 */
export async function dispatchCommunicationOutboxAfterCommit(tenantId: string): Promise<void> {
  try {
    const relayed = await relayTenantCommunicationOutbox(tenantId, 25);
    if (relayed > 0) {
      void runCommunicationWorker().catch((error) => {
        console.warn('Immediate communication simulation worker nudge failed; scheduled worker will recover.', error instanceof Error ? error.message : 'unknown error');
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
      console.warn('Could not register communication recovery wakeup; periodic safety sweep will recover.', wakeupError instanceof Error ? wakeupError.message : 'unknown error');
    }
  }
}

const COMMUNICATION_WORKER_BATCH_SIZE = 10;
const COMMUNICATION_WORKER_LEASE_SECONDS = 45;
// Normal dispatch is nudged immediately after a successful relay. Poll slowly
// while idle; the relay invokes the worker immediately when it recovers rows.
const COMMUNICATION_WORKER_INTERVAL_MS = 60_000;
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
  return Math.min(30 * (2 ** Math.max(0, attemptCount - 1)), 900);
}

async function blockPendingSimulationMessage(
  db: pg.PoolClient,
  communicationId: string,
  errorCode: string,
): Promise<void> {
  const blocked = await db.query(
    `UPDATE public.communication_outbox
        SET status = 'blocked', last_error_code = $2,
            simulation_units_consumed = 0, updated_at = now()
      WHERE id = $1 AND status = 'pending_dispatch'
      RETURNING channel, quota_units, created_at`,
    [communicationId, errorCode],
  );
  const row = blocked.rows[0] as { channel: 'sms' | 'whatsapp'; quota_units: number; created_at: Date } | undefined;
  if (!row) return;
  const units = Math.max(0, Number(row.quota_units ?? 0));
  if (!units) return;
  await db.query(
    `UPDATE public.communication_quota_counters
        SET simulation_units_used = GREATEST(0, simulation_units_used - $3),
            updated_at = now()
      WHERE tenant_id = app.current_tenant_id()
        AND channel = $1
        AND period_start = date_trunc('month', $2::timestamptz AT TIME ZONE 'UTC')::date`,
    [row.channel, row.created_at, units],
  );
}

async function simulateCommunicationDispatch(
  job: CommunicationDispatchJob,
): Promise<'completed' | 'blocked' | 'missing'> {
  const { queryRegistryWithRetry, withTenant } = await import('./db');
  return withTenant<'completed' | 'blocked' | 'missing'>(job.tenant_id, async (db) => {
    const message = (await db.query(
      `SELECT id, status, delivery_mode, channel, event_type
         FROM public.communication_outbox
        WHERE id = $1
        FOR UPDATE`,
      [job.communication_id],
    )).rows[0] as {
      id: string; status: string; delivery_mode: string; channel: string; event_type: string;
    } | undefined;
    if (!message) return 'missing';
    if (message.status === 'simulated_sent') return 'completed';
    const entitlement = await queryRegistryWithRetry(
      `SELECT COALESCE(e.enabled, false) AS entitled,
              app.is_tenant_subscription_accessible(b.id) AS subscription_accessible
         FROM public.businesses b
         LEFT JOIN public.platform_channel_entitlements e
           ON e.tenant_id = b.id AND e.channel = $2
        WHERE b.id = $1 AND b.status = 'active'`,
      [job.tenant_id, job.channel],
    );
    if (entitlement.rows[0]?.entitled !== true || entitlement.rows[0]?.subscription_accessible !== true) {
      await blockPendingSimulationMessage(db, job.communication_id, 'channel_not_entitled');
      return 'blocked';
    }

    if (message.status !== 'pending_dispatch' || message.delivery_mode !== 'simulation' ||
        message.channel !== job.channel || message.event_type !== job.event_type) {
      await blockPendingSimulationMessage(db, job.communication_id, 'unsupported_dispatch_state');
      return 'blocked';
    }

    const preferenceEventType = message.event_type === 'appointment_updated_by_business'
      ? 'appointment_updated'
      : message.event_type;
    const preference = await db.query(
      `SELECT channel, enabled
         FROM public.customer_communication_preferences
        WHERE tenant_id = app.current_tenant_id() AND event_type = $1`,
      [preferenceEventType],
    );
    const selected = preference.rows[0];
    if (!selected || selected.enabled !== true || selected.channel !== message.channel) {
      await blockPendingSimulationMessage(db, job.communication_id, 'seller_channel_preference_changed');
      return 'blocked';
    }

    // Simulation is the only adapter enabled in this phase. No phone/body is
    // decrypted and no provider or network request is made by this worker.
    await db.query(
      `UPDATE public.communication_outbox
          SET status = 'simulated_sent', simulated_at = now(), updated_at = now(),
              last_error_code = NULL
        WHERE id = $1 AND status = 'pending_dispatch'`,
      [job.communication_id],
    );
    return 'completed';
  });
}

export type CommunicationWorkerResult = {
  claimed: number;
  simulated: number;
  blocked: number;
  retried: number;
  failed: number;
  skipped: boolean;
};

let communicationWorkerRunInFlight = false;

export async function runCommunicationWorker(): Promise<CommunicationWorkerResult> {
  if (communicationWorkerRunInFlight) {
    return { claimed: 0, simulated: 0, blocked: 0, retried: 0, failed: 0, skipped: true };
  }
  communicationWorkerRunInFlight = true;
  try {
  const { queryRegistryWithRetry } = await import('./db');
  const schema = await queryRegistryWithRetry(
    `SELECT to_regclass('public.platform_communication_dispatch_queue') AS queue_table,
            to_regclass('public.platform_communication_relay_state') AS dispatch_state`,
  );
  if (!schema.rows[0]?.queue_table || !schema.rows[0]?.dispatch_state) {
    return { claimed: 0, simulated: 0, blocked: 0, retried: 0, failed: 0, skipped: true };
  }

  const jobs = await claimCommunicationDispatchJobs(
    COMMUNICATION_WORKER_BATCH_SIZE,
    COMMUNICATION_WORKER_ID,
    COMMUNICATION_WORKER_LEASE_SECONDS,
  );
  const result: CommunicationWorkerResult = {
    claimed: jobs.length, simulated: 0, blocked: 0, retried: 0, failed: 0, skipped: false,
  };

  await Promise.all(jobs.map(async (job) => {
    try {
      const outcome = await simulateCommunicationDispatch(job);
      if (outcome === 'completed') {
        if (await completeCommunicationDispatchJob(job.id, COMMUNICATION_WORKER_ID)) result.simulated++;
      } else {
        await failCommunicationDispatchJob(
          job.id,
          COMMUNICATION_WORKER_ID,
          outcome === 'missing' ? 'tenant_outbox_message_missing' : 'communication_blocked',
        );
        if (outcome === 'blocked') result.blocked++;
        else result.failed++;
      }
    } catch (error) {
      if (isRetryableCommunicationInfrastructureError(error) && job.attempt_count < 5) {
        const delaySeconds = communicationRetryDelaySeconds(job.attempt_count);
        const rescheduled = await retryCommunicationDispatchJob(
          job.id,
          COMMUNICATION_WORKER_ID,
          delaySeconds,
          String((error as { code?: string })?.code ?? 'temporary_database_error'),
        );
        if (rescheduled) result.retried++;
      } else {
        await failCommunicationDispatchJob(
          job.id,
          COMMUNICATION_WORKER_ID,
          String((error as { code?: string })?.code ?? 'communication_worker_error'),
        );
        result.failed++;
      }
    }
  }));

  if (jobs.length) {
    console.info(
      'Communication simulation worker claimed ' + result.claimed +
      ', simulated ' + result.simulated + ', blocked ' + result.blocked +
      ', retried ' + result.retried + ', failed ' + result.failed + '.',
    );
  }
  return result;
  } finally {
    communicationWorkerRunInFlight = false;
  }
}

export function startCommunicationWorkerScheduler(): NodeJS.Timeout {
  console.info('Communication simulation worker enabled; idle recovery poll interval: 60 seconds; max concurrent jobs per API process: 10.');
  void runCommunicationWorker().catch((error) => {
    console.error('Initial communication simulation worker run failed:', error instanceof Error ? error.message : 'unknown error');
  });
  const timer = setInterval(() => {
    void runCommunicationWorker().catch((error) => {
      console.error('Communication simulation worker run failed:', error instanceof Error ? error.message : 'unknown error');
    });
  }, COMMUNICATION_WORKER_INTERVAL_MS);
  timer.unref();
  return timer;
}

export function startCommunicationRelayScheduler(): NodeJS.Timeout {
  console.info('Communication outbox safety sweep enabled; interval: 30 minutes. Normal dispatch is event-driven; targeted wakeups recover failed post-commit relays.');
  void runCommunicationRelay().catch((error) => {
    console.error('Initial communication outbox relay run failed:', error instanceof Error ? error.message : 'unknown error');
  });
  const timer = setInterval(() => {
    void runCommunicationRelay().catch((error) => {
      console.error('Communication outbox relay scheduler run failed:', error instanceof Error ? error.message : 'unknown error');
    });
  }, RELAY_INTERVAL_MS);
  timer.unref();
  return timer;
}
