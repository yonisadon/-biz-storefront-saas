import type pg from 'pg';

const RELAY_LOCK_NAMESPACE = 74123;
const RELAY_LOCK_KEY = 93004;
const TENANTS_PER_TICK = 50;
const MESSAGES_PER_TENANT_PER_TICK = 25;
const RELAY_INTERVAL_MS = 15_000;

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
 * Claim at most one due job per tenant in a single batch. A locked cursor row
 * serializes only the short claim transaction; actual delivery work can run in
 * parallel in separate workers. Expired leases are reclaimable after crashes.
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
                  ORDER BY q.priority DESC, q.available_at, q.created_at
                ) AS tenant_rank
           FROM public.platform_communication_dispatch_queue q
          WHERE (q.status = 'pending' AND q.available_at <= now())
             OR (q.status = 'processing' AND (q.locked_until IS NULL OR q.locked_until <= now()))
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
  const { connectRegistryWithRetry } = await import('./db');
  const client = await connectRegistryWithRetry();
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
  const { connectRegistryWithRetry, queryRegistryWithRetry } = await import('./db');
  const lockClient = await connectRegistryWithRetry();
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
        messagesRelayed += await relayTenantCommunicationOutbox(tenantId);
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

export function startCommunicationRelayScheduler(): NodeJS.Timeout {
  console.info('Communication outbox relay scheduler enabled; interval: 15 seconds.');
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
