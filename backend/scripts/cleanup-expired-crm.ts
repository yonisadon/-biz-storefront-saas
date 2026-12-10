import pg from 'pg';

const registryUrl = process.env.APP_DATABASE_URL;
const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
if (!registryUrl) throw new Error('APP_DATABASE_URL is required');

type PlanCode = 'standard' | 'plus';
type PolicyRow = {
  plan_code: PlanCode; record_type: 'lead' | 'appointment' | 'waitlist' | 'push';
  record_status: string; delete_enabled: boolean; retention_days: number | null;
};
type Tenant = { tenant_id: string; database_name: string; plan_code: PlanCode };
type CommunicationTenant = { tenant_id: string; database_name: string };
type TenantPolicy = Record<string, number | null>;

const statuses = [
  'lead:open', 'lead:closed', 'appointment:reserved', 'appointment:cancelled',
  'waitlist:waiting', 'waitlist:rejected', 'waitlist:closed', 'waitlist:scheduled_without_booking', 'push:completed',
];

function databaseUrl(name: string): string {
  const url = new URL(registryUrl!); url.pathname = '/' + name; return url.toString();
}
function expectedDatabaseName(id: string): string { return 'biz_' + id.replace(/-/g, '').slice(0, 24); }
const TRANSIENT_DB_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
  '57P03', '08001', '08006',
]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectWithRetry(url: string, label: string): Promise<pg.Client> {
  const maxAttempts = 12;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = new pg.Client({ connectionString: url, ssl, connectionTimeoutMillis: 5000 });
    try {
      await client.connect();
      if (attempt > 1) console.log('Connected to ' + label + ' after ' + attempt + ' attempts.');
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      const code = (error as { code?: string }).code;
      if (!code || !TRANSIENT_DB_CODES.has(code) || attempt === maxAttempts) {
        console.error('Database connection failed for ' + label + ' (attempt ' + attempt + '/' + maxAttempts + '; code ' + (code ?? 'unknown') + ').');
        throw error;
      }
      const delayMs = Math.min(1000 * attempt, 5000);
      console.warn('Database connection not ready for ' + label + ' (attempt ' + attempt + '/' + maxAttempts + '; code ' + code + '); retrying in ' + delayMs + 'ms.');
      await sleep(delayMs);
    }
  }
  throw new Error('PostgreSQL connection did not become available for ' + label + '.');
}

// A successful TCP/PostgreSQL handshake is not enough on a waking Railway
// database: the first SQL statement can still fail while the service starts.
// Probe before acquiring the advisory lock so cleanup never begins half-ready.
async function connectReadyWithRetry(url: string, label: string): Promise<pg.Client> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = await connectWithRetry(url, label);
    try {
      await client.query('SELECT 1');
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      const code = (error as { code?: string }).code;
      if (!code || !TRANSIENT_DB_CODES.has(code) || attempt === maxAttempts) throw error;
      const delayMs = Math.min(1000 * attempt, 3000);
      console.warn('Database accepted a connection but is not ready for ' + label + ' (attempt ' + attempt + '/' + maxAttempts + '; code ' + code + '); retrying in ' + delayMs + 'ms.');
      await sleep(delayMs);
    }
  }
  throw new Error('PostgreSQL did not become ready for ' + label + '.');
}
function getDays(row: PolicyRow | undefined): number | null {
  if (!row) throw new Error('Retention policy is incomplete; refusing cleanup.');
  if (!row.delete_enabled) return null;
  if (!Number.isInteger(row.retention_days) || !row.retention_days || row.retention_days < 1 || row.retention_days > 3650) {
    throw new Error('Invalid retention period; refusing cleanup.');
  }
  return row.retention_days;
}
function policyFor(plan: PlanCode, rows: PolicyRow[]): TenantPolicy {
  const byKey = new Map(rows.filter(r => r.plan_code === plan).map(r => [r.record_type + ':' + r.record_status, r]));
  const get = (key: string) => byKey.get(key);
  for (const key of statuses) if (!get(key)) throw new Error('Missing retention policy ' + plan + '/' + key + '; no data will be deleted.');
  return {
    leadOpen: getDays(get('lead:open')), leadClosed: getDays(get('lead:closed')),
    appointmentReserved: getDays(get('appointment:reserved')), appointmentCancelled: getDays(get('appointment:cancelled')),
    waitlistWaiting: getDays(get('waitlist:waiting')), waitlistRejected: getDays(get('waitlist:rejected')),
    waitlistClosed: getDays(get('waitlist:closed')), waitlistScheduled: getDays(get('waitlist:scheduled_without_booking')),
    pushHistory: getDays(get('push:completed')),
  };
}

async function deleteExpiredTenantCommunicationRows(
  db: pg.Client,
  registry: pg.Client,
  tenantId: string,
  apply: boolean,
): Promise<{ found: number; deleted: number; retainedReferences: number }> {
  let cursorUpdatedAt: Date | null = null;
  let cursorId: string | null = null;
  let found = 0;
  let deleted = 0;
  let retainedReferences = 0;
  while (true) {
    const retentionCandidateSql = `SELECT id, updated_at
         FROM public.communication_outbox
        WHERE tenant_id = app.current_tenant_id()
          AND (
            (status IN ('blocked', 'blocked_length') AND updated_at <= now() - interval '24 hours')
            OR (status IN ('dry_run', 'expired', 'accepted', 'simulated_sent', 'provider_accepted',
                           'sent', 'delivered', 'failed', 'cancelled')
                AND updated_at <= now() - interval '7 days')
          )
          AND provider_status IS DISTINCT FROM 'unknown'
          AND provider_status IS DISTINCT FROM 'submitted'`;
    const candidates = cursorUpdatedAt === null
      ? await db.query(retentionCandidateSql + ' ORDER BY updated_at, id LIMIT 500')
      : await db.query(
          retentionCandidateSql + ' AND (updated_at, id) > ($1::timestamptz, $2::uuid) ORDER BY updated_at, id LIMIT 500',
          [cursorUpdatedAt, cursorId],
        );
    if (!candidates.rows.length) break;
    found += candidates.rows.length;
    const last = candidates.rows[candidates.rows.length - 1] as { id: string; updated_at: Date };
    cursorUpdatedAt = new Date(last.updated_at);
    cursorId = last.id;
    const candidateIds = candidates.rows.map((row: { id: string }) => row.id);
    const retainedQueueRows = await registry.query(
      `SELECT communication_id
         FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])`,
      [tenantId, candidateIds],
    );
    const retainedQueueIds = new Set(
      retainedQueueRows.rows.map((row: { communication_id: string }) => row.communication_id),
    );
    retainedReferences += retainedQueueIds.size;
    const eligibleIds = candidateIds.filter((id: string) => !retainedQueueIds.has(id));
    if (apply && eligibleIds.length) {
      const result = await db.query(
        `DELETE FROM public.communication_outbox
          WHERE tenant_id = app.current_tenant_id() AND id = ANY($1::uuid[])
          RETURNING id`,
        [eligibleIds],
      );
      deleted += result.rowCount ?? 0;
    } else if (!apply) {
      deleted += eligibleIds.length;
    }
  }
  return { found, deleted, retainedReferences };
}

async function main() {
  const expectedLocalHour = process.env.CRM_CLEANUP_LOCAL_HOUR;
  if (expectedLocalHour !== undefined && expectedLocalHour !== '') {
    const expected = Number(expectedLocalHour);
    if (!Number.isInteger(expected) || expected < 0 || expected > 23) throw new Error('CRM_CLEANUP_LOCAL_HOUR must be an hour from 0 to 23.');
    const zone = process.env.CRM_CLEANUP_TIMEZONE || 'Asia/Jerusalem';
    const localHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    if (localHour !== expected) {
      console.log('CRM cleanup skipped: local hour in ' + zone + ' is ' + String(localHour).padStart(2, '0') + '; expected ' + String(expected).padStart(2, '0') + '.');
      return;
    }
  }

  const apply = process.argv.includes('--apply');
  const registry = await connectReadyWithRetry(registryUrl!, 'tenant registry');
  let lockAcquired = false;
  let leadsDeleted = 0, leadsFound = 0, appointmentsDeleted = 0, appointmentsFound = 0;
  let waitlistDeleted = 0, waitlistFound = 0;
  let pushHistoryDeleted = 0, pushHistoryFound = 0;
  let mediaObjectsFound = 0;
  try {
    const lock = await registry.query('SELECT pg_try_advisory_lock($1, $2) AS locked', [74122, 93002]);
    if (!lock.rows[0]?.locked) {
      console.log('CRM cleanup skipped: another cleanup run already holds the lock.');
      return;
    }
    lockAcquired = true;

    const communicationSchema = await registry.query(
      `SELECT to_regclass('public.platform_communication_dispatch_queue') IS NOT NULL AS has_dispatch_queue,
              to_regclass('public.platform_communication_summary_events') IS NOT NULL AS has_summary_events,
              to_regclass('public.platform_communication_relay_state') IS NOT NULL AS has_relay_state,
              has_table_privilege(current_user, to_regclass('public.platform_communication_dispatch_queue'), 'DELETE') AS can_delete_queue,
              has_table_privilege(current_user, to_regclass('public.platform_communication_summary_events'), 'DELETE') AS can_delete_summary_events`,
    );
    if (!communicationSchema.rows[0]?.has_dispatch_queue ||
        !communicationSchema.rows[0]?.has_summary_events ||
        !communicationSchema.rows[0]?.has_relay_state ||
        !communicationSchema.rows[0]?.can_delete_queue ||
        !communicationSchema.rows[0]?.can_delete_summary_events) {
      throw new Error('Communication Registry retention schema is incomplete; refusing cleanup.');
    }

    const communicationTenantResult = await registry.query(
      `SELECT td.tenant_id, td.database_name
         FROM app.tenant_databases td
         JOIN public.businesses b ON b.id = td.tenant_id
        ORDER BY td.tenant_id`,
    );
    const communicationTenants = communicationTenantResult.rows as CommunicationTenant[];

    const tenantResult = await registry.query(
      'SELECT td.tenant_id, td.database_name, app.get_tenant_plan_code(td.tenant_id) AS plan_code FROM app.tenant_databases td JOIN public.businesses b ON b.id = td.tenant_id WHERE b.status = \'active\' ORDER BY td.tenant_id',
    );
    const policyResult = await registry.query(
      'SELECT plan_code, record_type, record_status, delete_enabled, retention_days FROM public.platform_retention_policies',
    );
    const tenants = tenantResult.rows as Tenant[];
    const rows = policyResult.rows as PolicyRow[];
    const policies = new Map<PlanCode, TenantPolicy>([
      ['standard', policyFor('standard', rows)], ['plus', policyFor('plus', rows)],
    ]);

    // Check every tenant before the first destructive operation.
    for (const tenant of tenants) {
      if (tenant.database_name !== expectedDatabaseName(tenant.tenant_id)) throw new Error('Unexpected tenant database mapping; refusing cleanup.');
      if (tenant.plan_code !== 'standard' && tenant.plan_code !== 'plus') throw new Error('Unsupported tenant plan; refusing cleanup.');
      let preflightPassed = false;
      for (let preflightAttempt = 1; preflightAttempt <= 3; preflightAttempt++) {
        let db: pg.Client | undefined;
        try {
          db = await connectWithRetry(databaseUrl(tenant.database_name), 'preflight for ' + tenant.database_name);
          const check = await db.query(
            "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='leads' AND column_name='retention_closed_at') AS has_closed_at, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='leads' AND column_name='retention_opened_at') AS has_opened_at, " +
            "EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.appointments'::regclass AND conname='appointments_tenant_id_lead_id_fkey' AND pg_get_constraintdef(oid) LIKE '%ON DELETE SET NULL (lead_id)%') AS preserves_appointments, " +
            "to_regclass('public.waitlist_entries') IS NOT NULL AS has_waitlist, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='waitlist_entries' AND column_name='appointment_id') AS has_waitlist_link, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='waitlist_entries' AND column_name='lead_id') AS has_waitlist_lead_link, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='waitlist_entries' AND column_name='preferred_time') AS has_preferred_time, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='appointments' AND column_name='status_changed_at') AS has_status_changed_at, " +
            "EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.waitlist_entries') AND conname='waitlist_entries_tenant_appointment_fkey' AND pg_get_constraintdef(oid) LIKE '%ON DELETE SET NULL (appointment_id)%') AS has_waitlist_fk, " +
            "EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.waitlist_entries') AND conname='waitlist_entries_tenant_lead_fkey' AND pg_get_constraintdef(oid) LIKE '%ON DELETE SET NULL (lead_id)%') AS preserves_waitlist_leads, " +
            "to_regclass('public.push_outbox') IS NOT NULL AS has_push_outbox, " +
            "to_regclass('public.push_deliveries') IS NOT NULL AS has_push_deliveries, " +
            "to_regclass('public.push_subscription_targets') IS NOT NULL AS has_push_targets, " +
            "to_regclass('public.push_target_link_capabilities') IS NOT NULL AS has_push_capabilities, " +
            "to_regclass('public.idx_push_outbox_processed_at') IS NOT NULL AS has_push_retention_index, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='media_assets' AND column_name='deleted_at') AS has_media_deletion_tracking, " +
            "to_regclass('public.idx_media_assets_pending_deletion') IS NOT NULL AS has_media_deletion_index, " +
            "to_regclass('public.communication_outbox') IS NOT NULL AS has_communication_outbox, " +
            "to_regclass('public.communication_provider_event_ledger') IS NOT NULL AS has_provider_ledger, " +
            "has_table_privilege(current_user, to_regclass('public.communication_outbox'), 'DELETE') AS can_delete_outbox, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='communication_outbox' AND column_name='provider_status') AS has_provider_status, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='communication_outbox' AND column_name='updated_at') AS has_communication_updated_at, " +
            "EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.communication_provider_event_ledger') AND confrelid=to_regclass('public.communication_outbox') AND contype='f' AND confdeltype='c') AS provider_events_cascade"
          );
          const c = check.rows[0];
          if (!c?.has_closed_at || !c?.has_opened_at || !c?.preserves_appointments || !c?.has_waitlist || !c?.has_waitlist_link ||
              !c?.has_preferred_time || !c?.has_status_changed_at || !c?.has_waitlist_fk || !c?.has_waitlist_lead_link || !c?.preserves_waitlist_leads ||
              !c?.has_push_outbox || !c?.has_push_deliveries || !c?.has_push_targets || !c?.has_push_capabilities || !c?.has_push_retention_index || !c?.has_media_deletion_tracking || !c?.has_media_deletion_index ||
              !c?.has_communication_outbox || !c?.has_provider_ledger || !c?.can_delete_outbox ||
              !c?.has_provider_status || !c?.has_communication_updated_at || !c?.provider_events_cascade) {
            throw new Error('Required configurable-retention migrations are incomplete.');
          }
          preflightPassed = true;
          break;
        } catch (error) {
          const code = (error as { code?: string }).code;
          if (!code || !TRANSIENT_DB_CODES.has(code) || preflightAttempt === 3) {
            throw new Error('CRM cleanup preflight failed for ' + tenant.database_name + ': ' + (error instanceof Error ? error.message : String(error)));
          }
          const delayMs = Math.min(1000 * preflightAttempt, 3000);
          console.warn('Transient preflight failure for ' + tenant.database_name + ' (attempt ' + preflightAttempt + '/3; code ' + code + '); reconnecting in ' + delayMs + 'ms.');
          await sleep(delayMs);
        } finally {
          if (db) await db.end().catch(() => {});
        }
      }
      if (!preflightPassed) throw new Error('CRM cleanup preflight did not complete for ' + tenant.database_name + '.');
    }
    console.log('Retention cleanup preflight passed for ' + tenants.length + ' active tenant database(s).');

    const centralQueueRetentionWhere = `(
      (
        (status = 'blocked' AND updated_at <= now() - interval '24 hours')
        OR (status IN ('completed', 'failed', 'cancelled')
            AND updated_at <= now() - interval '7 days'
            AND (status <> 'failed' OR last_error_code IS DISTINCT FROM 'provider_outcome_unknown'))
      )
      AND EXISTS (
        SELECT 1
          FROM public.platform_communication_relay_state sweep
         WHERE sweep.id = 1
           AND sweep.sweep_has_failures = false
           AND sweep.last_full_sweep_at >= now() - interval '20 hours'
      )
    )`;
    const centralQueueFound = await registry.query(
      'SELECT count(*)::int AS n FROM public.platform_communication_dispatch_queue WHERE ' + centralQueueRetentionWhere,
    );
    const summaryEventsFound = await registry.query(
      `SELECT count(*)::int AS n
         FROM public.platform_communication_summary_events
        WHERE created_at <= now() - interval '90 days'`,
    );
    let centralQueueDeleted = 0;
    let summaryEventsDeleted = 0;
    if (apply) {
      const deletedQueue = await registry.query(
        'DELETE FROM public.platform_communication_dispatch_queue WHERE ' + centralQueueRetentionWhere + ' RETURNING id',
      );
      centralQueueDeleted = deletedQueue.rowCount ?? 0;
      const deletedEvents = await registry.query(
        `DELETE FROM public.platform_communication_summary_events
          WHERE created_at <= now() - interval '90 days'
          RETURNING event_key`,
      );
      summaryEventsDeleted = deletedEvents.rowCount ?? 0;
    }

    const activeTenantIds = new Set(tenants.map((tenant) => tenant.tenant_id));
    for (const tenant of communicationTenants) {
      if (activeTenantIds.has(tenant.tenant_id)) continue;
      const db = await connectReadyWithRetry(databaseUrl(tenant.database_name), 'communication retention for ' + tenant.database_name);
      try {
        const schema = await db.query(
          `SELECT to_regclass('public.communication_outbox') IS NOT NULL AS has_outbox,
                  to_regclass('public.communication_provider_event_ledger') IS NOT NULL AS has_provider_ledger,
                  has_table_privilege(current_user, to_regclass('public.communication_outbox'), 'DELETE') AS can_delete_outbox,
                  EXISTS (
                    SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'communication_outbox'
                       AND column_name = 'provider_status'
                  ) AS has_provider_status,
                  EXISTS (
                    SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'communication_outbox'
                       AND column_name = 'updated_at'
                  ) AS has_updated_at,
                  EXISTS (
                    SELECT 1 FROM pg_constraint
                     WHERE conrelid = to_regclass('public.communication_provider_event_ledger')
                       AND confrelid = to_regclass('public.communication_outbox')
                       AND contype = 'f' AND confdeltype = 'c'
                  ) AS provider_events_cascade`,
        );
        if (!schema.rows[0]?.has_outbox || !schema.rows[0]?.has_provider_ledger ||
            !schema.rows[0]?.can_delete_outbox || !schema.rows[0]?.has_provider_status ||
            !schema.rows[0]?.has_updated_at || !schema.rows[0]?.provider_events_cascade) {
          throw new Error('Communication retention schema or provider-event cascade is incomplete.');
        }
        await db.query('BEGIN');
        await db.query(
          "SELECT set_config('app.current_tenant', $1, true), set_config('statement_timeout', '30000', true)",
          [tenant.tenant_id],
        );
        const retention = await deleteExpiredTenantCommunicationRows(db, registry, tenant.tenant_id, apply);
        await db.query('COMMIT');
        communicationOutboxFound += retention.found;
        communicationOutboxDeleted += retention.deleted;
        console.log(tenant.database_name + ': ' +
          (apply ? 'deleted ' : 'would delete ') + retention.deleted +
          ' expired communication Outbox row(s); ' + retention.retainedReferences +
          ' candidate row(s) remain referenced by the central queue.');
      } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw new Error('Communication retention failed for ' + tenant.database_name + ': ' +
          (error instanceof Error ? error.message : String(error)));
      } finally {
        await db.end().catch(() => {});
      }
    }

    console.log('Communication retention ' + (apply ? 'deleted' : 'would delete') +
      ': central queue ' + (apply ? centralQueueDeleted : Number(centralQueueFound.rows[0]?.n ?? 0)) +
      ', tenant Outbox ' + communicationOutboxDeleted +
      ', platform event ledger ' + (apply ? summaryEventsDeleted : Number(summaryEventsFound.rows[0]?.n ?? 0)) +
      '. Monthly tenant and platform summary tables were not modified.');
    
    console.log('Retention cleanup complete. Mode: ' + (apply ? 'APPLY' : 'DRY_RUN') +
      '; tenants: ' + tenants.length + '; leads deleted/found: ' + leadsDeleted + '/' + leadsFound +
      '; appointments deleted/found: ' + appointmentsDeleted + '/' + appointmentsFound +
      '; waitlist deleted/found: ' + waitlistDeleted + '/' + waitlistFound +
      '; Push history deleted/found: ' + pushHistoryDeleted + '/' + pushHistoryFound +
      '; media assets pending for API cleanup: ' + mediaObjectsFound +
      '; communication queue deleted/found: ' + centralQueueDeleted + '/' + Number(centralQueueFound.rows[0]?.n ?? 0) +
      '; communication Outbox deleted/found: ' + communicationOutboxDeleted + '/' + communicationOutboxFound +
      '; platform summary events deleted/found: ' + summaryEventsDeleted + '/' + Number(summaryEventsFound.rows[0]?.n ?? 0) + '.');
  } finally {
    if (lockAcquired) {
      await registry.query('SELECT pg_advisory_unlock($1, $2)', [74122, 93002]).catch(() => {});
    }
    await registry.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
