import pg from 'pg';
import { resolveLegacyDedicatedStorage, resolveReadyStorageAssignment, type StorageAssignmentRow } from '../src/storageTargetResolver';

const registryUrl = process.env.APP_DATABASE_URL;
const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
if (!registryUrl) throw new Error('APP_DATABASE_URL is required');

type PlanCode = 'standard' | 'plus';
type PolicyRow = {
  plan_code: PlanCode; record_type: 'lead' | 'appointment' | 'waitlist' | 'push';
  record_status: string; delete_enabled: boolean; retention_days: number | null;
};
type Tenant = StorageAssignmentRow & {
  tenant_id: string;
  legacy_database_name: string | null;
  has_assignment: boolean;
  plan_code: PlanCode;
  status: string;
};
type CommunicationTenant = Tenant;
type TenantPolicy = Record<string, number | null>;

const statuses = [
  'lead:open', 'lead:closed', 'appointment:reserved', 'appointment:cancelled',
  'waitlist:waiting', 'waitlist:rejected', 'waitlist:closed', 'waitlist:scheduled_without_booking', 'push:completed',
];

function tenantDatabaseUrl(tenant: Tenant): string {
  if (tenant.has_assignment && tenant.assigned_by !== 'legacy-backfill') {
    if (!tenant.assigned_by) throw new Error('Tenant storage assignment actor is missing; refusing operation.');
    return resolveReadyStorageAssignment(tenant.tenant_id, tenant, process.env).connectionString;
  }
  if (tenant.has_assignment && tenant.assigned_by !== 'legacy-backfill') throw new Error('Invalid tenant storage assignment; refusing cleanup.');
  if (tenant.storage_mode && tenant.storage_mode !== 'dedicated') {
    throw new Error('Legacy tenant storage mapping is not Dedicated; refusing cleanup.');
  }
  if (tenant.server_id && tenant.server_id !== 'primary') {
    throw new Error('Legacy tenant storage server is not primary; refusing cleanup.');
  }
  if (tenant.database_name !== tenant.legacy_database_name) {
    throw new Error('Legacy and normalized tenant mappings disagree; refusing cleanup.');
  }
  return resolveLegacyDedicatedStorage(
    tenant.tenant_id, tenant.legacy_database_name ?? tenant.database_name, process.env,
  ).connectionString;
}
const MAX_COMMUNICATION_RETENTION_ROWS_PER_TENANT = 2000;
const COMMUNICATION_RETENTION_BATCH_SIZE = 500;
const MAX_PLATFORM_SUMMARY_EVENTS_PER_RUN = 5000;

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

type CommunicationRetentionResult = {
  found: number;
  deleted: number;
  retainedReferences: number;
  centralQueueFound: number;
  centralQueueDeleted: number;
};

async function deleteExpiredTenantCommunicationRows(
  db: pg.Client,
  registry: pg.Client,
  tenantId: string,
  apply: boolean,
): Promise<CommunicationRetentionResult> {
  let cursorUpdatedAt: Date | null = null;
  let cursorId: string | null = null;
  let found = 0;
  let deleted = 0;
  let retainedReferences = 0;
  let centralQueueFound = 0;
  let scanned = 0;
  while (scanned < MAX_COMMUNICATION_RETENTION_ROWS_PER_TENANT) {
    const retentionCandidateSql = `SELECT id, updated_at
         FROM public.communication_outbox
        WHERE tenant_id = app.current_tenant_id()
          AND (
            (status = 'blocked' AND updated_at <= now() - interval '24 hours')
            OR (
              status IN ('expired', 'failed', 'cancelled')
              AND updated_at <= now() - interval '7 days'
            )
            OR (
              status = 'ready_for_provider'
              AND provider_status IN ('sent', 'delivered', 'failed', 'rejected')
              AND updated_at <= now() - interval '7 days'
            )
          )
          AND provider_status IS DISTINCT FROM 'unknown'
          AND provider_status IS DISTINCT FROM 'submitted'
          AND provider_units_reserved = 0
          AND provider_quota_units_reserved = 0`;
    const batchLimit = Math.min(
      COMMUNICATION_RETENTION_BATCH_SIZE,
      MAX_COMMUNICATION_RETENTION_ROWS_PER_TENANT - scanned,
    );
    const candidates = cursorUpdatedAt === null
      ? await db.query(retentionCandidateSql + ' ORDER BY updated_at, id LIMIT ' + batchLimit)
      : await db.query(
          retentionCandidateSql + ' AND (updated_at, id) > ($1::timestamptz, $2::uuid) ORDER BY updated_at, id LIMIT ' + batchLimit,
          [cursorUpdatedAt, cursorId],
        );
    if (!candidates.rows.length) break;
    found += candidates.rows.length;
    scanned += candidates.rows.length;
    const last = candidates.rows[candidates.rows.length - 1] as { id: string; updated_at: Date };
    cursorUpdatedAt = new Date(last.updated_at);
    cursorId = last.id;
    const candidateIds = candidates.rows.map((row: { id: string }) => row.id);
    const eligibleQueue = await registry.query(
      `SELECT communication_id
         FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1
          AND communication_id = ANY($2::uuid[])
          AND (
            (status = 'blocked' AND updated_at <= now() - interval '24 hours')
            OR (status IN ('completed', 'failed', 'cancelled')
                AND updated_at <= now() - interval '7 days'
                AND (status <> 'completed' OR provider_status IS NOT NULL))
          )
          AND provider_status IS DISTINCT FROM 'unknown'
          AND provider_status IS DISTINCT FROM 'submitted'
          AND provider_status IS DISTINCT FROM 'accepted'
          AND provider_inventory_reserved_units = 0`,
      [tenantId, candidateIds],
    );
    const allQueue = await registry.query(
      `SELECT communication_id
         FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1 AND communication_id = ANY($2::uuid[])`,
      [tenantId, candidateIds],
    );
    const eligibleQueueIds = new Set(
      eligibleQueue.rows.map((row: { communication_id: string }) => row.communication_id),
    );
    const remainingQueueIds = new Set(
      allQueue.rows
        .map((row: { communication_id: string }) => row.communication_id)
        .filter((id: string) => !eligibleQueueIds.has(id)),
    );
    centralQueueFound += eligibleQueueIds.size;
    retainedReferences += remainingQueueIds.size;
    const eligibleOutboxIds = candidateIds.filter((id: string) => !remainingQueueIds.has(id));
    if (apply && eligibleOutboxIds.length) {
      const result = await db.query(
        `DELETE FROM public.communication_outbox
          WHERE tenant_id = app.current_tenant_id() AND id = ANY($1::uuid[])
          RETURNING id`,
        [eligibleOutboxIds],
      );
      deleted += result.rowCount ?? 0;
    } else if (!apply) {
      deleted += eligibleOutboxIds.length;
    }
  }
  return {
    found, deleted, retainedReferences, centralQueueFound,
    centralQueueDeleted: apply ? 0 : centralQueueFound,
  };
}

async function deleteExpiredOrphanedCommunicationQueueRows(
  db: pg.Client,
  registry: pg.Client,
  tenantId: string,
  apply: boolean,
): Promise<{ found: number; deleted: number }> {
  // The caller's transaction-local tenant setting was cleared by COMMIT.
  // Restore a session-scoped setting on this dedicated connection before RLS reads.
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  let cursorUpdatedAt: Date | null = null;
  let cursorCommunicationId: string | null = null;
  let found = 0;
  let deleted = 0;
  let scanned = 0;
  while (scanned < MAX_COMMUNICATION_RETENTION_ROWS_PER_TENANT) {
    const candidates = cursorUpdatedAt === null
      ? await registry.query(
          `SELECT id, communication_id, updated_at
             FROM public.platform_communication_dispatch_queue q
            WHERE q.tenant_id = $1
              AND (
                (q.status = 'blocked' AND q.updated_at <= now() - interval '24 hours')
                OR (q.status IN ('completed', 'failed', 'cancelled')
                    AND q.updated_at <= now() - interval '7 days'
                    AND (q.status <> 'completed' OR q.provider_status IS NOT NULL))
              )
              AND q.provider_status IS DISTINCT FROM 'unknown'
              AND q.provider_status IS DISTINCT FROM 'submitted'
              AND q.provider_status IS DISTINCT FROM 'accepted'
              AND q.provider_inventory_reserved_units = 0
            ORDER BY q.updated_at, q.communication_id
            LIMIT ${COMMUNICATION_RETENTION_BATCH_SIZE}`,
          [tenantId],
        )
      : await registry.query(
          `SELECT id, communication_id, updated_at
             FROM public.platform_communication_dispatch_queue q
            WHERE q.tenant_id = $1
              AND (
                (q.status = 'blocked' AND q.updated_at <= now() - interval '24 hours')
                OR (q.status IN ('completed', 'failed', 'cancelled')
                    AND q.updated_at <= now() - interval '7 days'
                    AND (q.status <> 'completed' OR q.provider_status IS NOT NULL))
              )
              AND q.provider_status IS DISTINCT FROM 'unknown'
              AND q.provider_status IS DISTINCT FROM 'submitted'
              AND q.provider_status IS DISTINCT FROM 'accepted'
              AND q.provider_inventory_reserved_units = 0
              AND (q.updated_at, q.communication_id) > ($2::timestamptz, $3::uuid)
            ORDER BY q.updated_at, q.communication_id
            LIMIT ${COMMUNICATION_RETENTION_BATCH_SIZE}`,
          [tenantId, cursorUpdatedAt, cursorCommunicationId],
        );
    if (!candidates.rows.length) break;
    scanned += candidates.rows.length;
    const last = candidates.rows[candidates.rows.length - 1] as { communication_id: string; updated_at: Date };
    cursorUpdatedAt = new Date(last.updated_at);
    cursorCommunicationId = last.communication_id;
    const communicationIds = candidates.rows.map((row: { communication_id: string }) => row.communication_id);
    const stillPresent = await db.query(
      `SELECT id FROM public.communication_outbox
        WHERE tenant_id = app.current_tenant_id() AND id = ANY($1::uuid[])`,
      [communicationIds],
    );
    const presentIds = new Set(stillPresent.rows.map((row: { id: string }) => row.id));
    const orphanQueueIds = candidates.rows
      .filter((row: { communication_id: string }) => !presentIds.has(row.communication_id))
      .map((row: { id: string }) => row.id);
    found += orphanQueueIds.length;
    if (!apply || !orphanQueueIds.length) {
      if (!apply) deleted += orphanQueueIds.length;
      continue;
    }
    const removed = await registry.query(
      `DELETE FROM public.platform_communication_dispatch_queue
        WHERE tenant_id = $1 AND id = ANY($2::uuid[])
        RETURNING id`,
      [tenantId, orphanQueueIds],
    );
    deleted += removed.rowCount ?? 0;
  }
  return { found, deleted };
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
              to_regclass('public.idx_platform_communication_queue_tenant_terminal_updated') IS NOT NULL AS has_queue_retention_index,
              to_regclass('public.idx_platform_communication_summary_events_created') IS NOT NULL AS has_summary_event_retention_index,
              EXISTS (
                SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public'
                   AND table_name = 'platform_communication_summary_events'
                   AND column_name = 'communication_id'
              ) AS has_summary_event_communication_reference,
              has_table_privilege(current_user, to_regclass('public.platform_communication_dispatch_queue'), 'DELETE') AS can_delete_queue,
              has_table_privilege(current_user, to_regclass('public.platform_communication_summary_events'), 'DELETE') AS can_delete_summary_events`,
    );
    if (!communicationSchema.rows[0]?.has_dispatch_queue ||
        !communicationSchema.rows[0]?.has_summary_events ||
        !communicationSchema.rows[0]?.has_queue_retention_index ||
        !communicationSchema.rows[0]?.has_summary_event_retention_index ||
        !communicationSchema.rows[0]?.has_summary_event_communication_reference ||
        !communicationSchema.rows[0]?.can_delete_queue ||
        !communicationSchema.rows[0]?.can_delete_summary_events) {
      throw new Error('Communication Registry retention schema is incomplete; refusing cleanup.');
    }

    let inventoryRows: Tenant[];
    try {
      const inventory = await registry.query(
        `SELECT b.id::text AS tenant_id, COALESCE(t.database_name, td.database_name) AS database_name,
                td.database_name AS legacy_database_name,
                COALESCE(t.server_id, 'primary') AS server_id,
                COALESCE(a.storage_mode, 'dedicated') AS storage_mode,
                a.assigned_by, a.tenant_id IS NOT NULL AS has_assignment,
                t.lifecycle_state, t.schema_version, t.readiness_verified_at,
                s.enabled AS server_enabled, app.get_tenant_plan_code(b.id) AS plan_code,
                b.status
           FROM public.businesses b
           LEFT JOIN app.tenant_storage_assignments a ON a.tenant_id = b.id
           LEFT JOIN app.storage_targets t ON t.target_id = a.target_id
           LEFT JOIN app.storage_servers s ON s.server_id = t.server_id
           LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id
          WHERE a.tenant_id IS NOT NULL OR td.tenant_id IS NOT NULL
          ORDER BY b.id`,
      );
      inventoryRows = inventory.rows as Tenant[];
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== '42P01' && code !== '3F000') throw error;
      const legacy = await registry.query(
        `SELECT b.id::text AS tenant_id, td.database_name, td.database_name AS legacy_database_name,
                'primary'::text AS server_id, 'dedicated'::text AS storage_mode,
                NULL::text AS assigned_by, false AS has_assignment, NULL::text AS lifecycle_state,
                NULL::text AS schema_version, NULL::timestamptz AS readiness_verified_at,
                true AS server_enabled, app.get_tenant_plan_code(b.id) AS plan_code, b.status
           FROM app.tenant_databases td
           JOIN public.businesses b ON b.id = td.tenant_id
          ORDER BY b.id`,
      );
      inventoryRows = legacy.rows as Tenant[];
    }

    // Validate every tenant's physical target before any cleanup starts. Shared
    // tenants may point to the same database; each remains processed under its
    // own tenant context and is never treated as a separate physical database.
    for (const tenant of inventoryRows) tenantDatabaseUrl(tenant);
    const communicationTenants = inventoryRows as CommunicationTenant[];
    const policyResult = await registry.query(
      'SELECT plan_code, record_type, record_status, delete_enabled, retention_days FROM public.platform_retention_policies',
    );
    const tenants = inventoryRows.filter((tenant) => tenant.status === 'active');
    const rows = policyResult.rows as PolicyRow[];
    const policies = new Map<PlanCode, TenantPolicy>([
      ['standard', policyFor('standard', rows)], ['plus', policyFor('plus', rows)],
    ]);

    // Check every tenant before the first destructive operation.
    for (const tenant of tenants) {
      if (tenant.plan_code !== 'standard' && tenant.plan_code !== 'plus') throw new Error('Unsupported tenant plan; refusing cleanup.');
      let preflightPassed = false;
      for (let preflightAttempt = 1; preflightAttempt <= 3; preflightAttempt++) {
        let db: pg.Client | undefined;
        try {
          db = await connectWithRetry(tenantDatabaseUrl(tenant), 'preflight for ' + tenant.database_name);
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
            "to_regclass('public.idx_communication_outbox_terminal_reconcile') IS NOT NULL AS has_communication_retention_index, " +
            "has_table_privilege(current_user, to_regclass('public.communication_outbox'), 'DELETE') AS can_delete_outbox, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='communication_outbox' AND column_name='provider_status') AS has_provider_status, " +
            "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='communication_outbox' AND column_name='updated_at') AS has_communication_updated_at, " +
            "EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public.communication_provider_event_ledger') AND confrelid=to_regclass('public.communication_outbox') AND contype='f' AND confdeltype='c') AS provider_events_cascade"
          );
          const c = check.rows[0];
          if (!c?.has_closed_at || !c?.has_opened_at || !c?.preserves_appointments || !c?.has_waitlist || !c?.has_waitlist_link ||
              !c?.has_preferred_time || !c?.has_status_changed_at || !c?.has_waitlist_fk || !c?.has_waitlist_lead_link || !c?.preserves_waitlist_leads ||
              !c?.has_push_outbox || !c?.has_push_deliveries || !c?.has_push_targets || !c?.has_push_capabilities || !c?.has_push_retention_index || !c?.has_media_deletion_tracking || !c?.has_media_deletion_index ||
              !c?.has_communication_outbox || !c?.has_provider_ledger || !c?.has_communication_retention_index || !c?.can_delete_outbox ||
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

    const summaryEventRetentionWhere = `e.created_at <= now() - interval '90 days'
      AND (
        e.communication_id IS NULL
        OR NOT EXISTS (
          SELECT 1
            FROM public.platform_communication_dispatch_queue q
           WHERE q.tenant_id = e.tenant_id
             AND q.communication_id = e.communication_id
        )
      )`;
    const summaryEventsFound = await registry.query(
      'SELECT count(*)::int AS n FROM (SELECT 1 FROM public.platform_communication_summary_events e WHERE ' +
        summaryEventRetentionWhere + ' ORDER BY e.created_at, e.tenant_id, e.event_key LIMIT ' +
        MAX_PLATFORM_SUMMARY_EVENTS_PER_RUN + ') AS eligible_summary_events',
    );
    let summaryEventsDeleted = 0;
    if (apply) {
      while (summaryEventsDeleted < MAX_PLATFORM_SUMMARY_EVENTS_PER_RUN) {
        const remainingBatch = Math.min(
          COMMUNICATION_RETENTION_BATCH_SIZE,
          MAX_PLATFORM_SUMMARY_EVENTS_PER_RUN - summaryEventsDeleted,
        );
        const deletedEvents = await registry.query(
          `WITH expired AS (
             SELECT e.tenant_id, e.event_key
               FROM public.platform_communication_summary_events e
              WHERE ${summaryEventRetentionWhere}
              ORDER BY e.created_at, e.tenant_id, e.event_key
              LIMIT ${remainingBatch}
           )
           DELETE FROM public.platform_communication_summary_events e
            USING expired
            WHERE e.tenant_id = expired.tenant_id
              AND e.event_key = expired.event_key
            RETURNING e.event_key`,
        );
        const deletedCount = deletedEvents.rowCount ?? 0;
        summaryEventsDeleted += deletedCount;
        if (deletedCount < remainingBatch) break;
      }
    }

    let communicationOutboxFound = 0;
    let communicationOutboxDeleted = 0;
    let centralQueueFound = 0;
    let centralQueueDeleted = 0;
    for (const tenant of tenants) {
      const p = policies.get(tenant.plan_code);
      if (!p) throw new Error('No retention policy for tenant plan; refusing cleanup.');
      const db = await connectReadyWithRetry(tenantDatabaseUrl(tenant), 'cleanup for ' + tenant.database_name);
      try {
        await db.query('BEGIN');
        await db.query("SELECT set_config('app.current_tenant', $1, true), set_config('statement_timeout', '30000', true)", [tenant.tenant_id]);

        const leadWhere = "(status IN ('rejected','cancelled','completed','customer_cancelled') AND $1::int IS NOT NULL AND retention_closed_at IS NOT NULL AND retention_closed_at + ($1::int * interval '1 day') <= now()) " +
          "OR (status NOT IN ('rejected','cancelled','completed','customer_cancelled') AND $2::int IS NOT NULL AND retention_opened_at IS NOT NULL AND retention_opened_at + ($2::int * interval '1 day') <= now())";
        const leadParams = [p.leadClosed, p.leadOpen];
        const leadCount = await db.query('SELECT count(*)::int AS n FROM public.leads WHERE ' + leadWhere, leadParams);

        // Do not remove a target while its outbox event or any delivery is still
        // pending/processing. Cancellation notifications must finish first.
        const appointmentWhere = "((a.status = 'reserved' AND $1::int IS NOT NULL AND a.end_at + ($1::int * interval '1 day') <= now()) " +
          "OR (a.status = 'cancelled' AND $2::int IS NOT NULL AND a.status_changed_at + ($2::int * interval '1 day') <= now())) " +
          "AND NOT EXISTS (SELECT 1 FROM public.push_outbox o WHERE o.tenant_id = app.current_tenant_id() AND o.target_type = 'appointment' AND o.target_id = a.id " +
          "AND (o.status IN ('pending','processing') OR EXISTS (SELECT 1 FROM public.push_deliveries d WHERE d.tenant_id = o.tenant_id AND d.outbox_id = o.id AND d.status IN ('pending','processing'))))";
        const appointmentParams = [p.appointmentReserved, p.appointmentCancelled];
        const appointmentCount = await db.query('SELECT count(*)::int AS n FROM public.appointments a WHERE ' + appointmentWhere, appointmentParams);

        const waitlistWhere = "((w.status = 'waiting' AND $1::int IS NOT NULL AND ((w.preferred_date + COALESCE(w.preferred_time, TIME '23:59:59')) AT TIME ZONE b.timezone) + ($1::int * interval '1 day') <= now()) " +
          "OR (w.status = 'rejected' AND $2::int IS NOT NULL AND w.updated_at + ($2::int * interval '1 day') <= now()) " +
          "OR (w.status = 'closed' AND $3::int IS NOT NULL AND w.updated_at + ($3::int * interval '1 day') <= now()) " +
          "OR (w.status = 'scheduled_without_booking' AND $4::int IS NOT NULL AND w.updated_at + ($4::int * interval '1 day') <= now())) " +
          "AND NOT EXISTS (SELECT 1 FROM public.push_outbox o WHERE o.tenant_id = app.current_tenant_id() AND o.target_type = 'waitlist' AND o.target_id = w.id " +
          "AND (o.status IN ('pending','processing') OR EXISTS (SELECT 1 FROM public.push_deliveries d WHERE d.tenant_id = o.tenant_id AND d.outbox_id = o.id AND d.status IN ('pending','processing'))))";
        const waitlistParams = [p.waitlistWaiting, p.waitlistRejected, p.waitlistClosed, p.waitlistScheduled];
        const waitlistFrom = 'public.waitlist_entries w JOIN public.businesses b ON b.id = w.tenant_id WHERE w.tenant_id = app.current_tenant_id() AND (' + waitlistWhere + ')';
        const waitlistCount = await db.query('SELECT count(*)::int AS n FROM ' + waitlistFrom, waitlistParams);

        // Keep completed Push history for the configured period. The explicit delivery guard
        // protects retries even if an event's outbox status is unexpectedly inconsistent.
        const pushHistoryWhere = "o.tenant_id = app.current_tenant_id() AND o.status = 'done' AND o.processed_at IS NOT NULL " +
          "AND $1::int IS NOT NULL AND o.processed_at <= now() - ($1::int * interval '1 day') " +
          "AND NOT EXISTS (SELECT 1 FROM public.push_deliveries d WHERE d.tenant_id = o.tenant_id " +
          "AND d.outbox_id = o.id AND d.status IN ('pending','processing'))";
        const pushHistoryCount = await db.query('SELECT count(*)::int AS n FROM public.push_outbox o WHERE ' + pushHistoryWhere, [p.pushHistory]);

        const mediaDeletionCount = await db.query(
          `SELECT count(*)::int AS n FROM public.media_assets m
            WHERE m.tenant_id = app.current_tenant_id() AND m.deleted_at <= now() - interval '15 minutes'
              AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.image_asset_id = m.id)
              AND NOT EXISTS (SELECT 1 FROM public.product_images pi WHERE pi.asset_id = m.id)
              AND NOT EXISTS (SELECT 1 FROM public.portfolio_images g WHERE g.asset_id = m.id)`
        );
        // Physical media deletion is handled by the API process, which owns the
        // mounted local volume. This service only reports pending rows; it must
        // never use its own local filesystem to finalize API media records.
        let tenantLeadsDeleted = 0, tenantAppointmentsDeleted = 0, tenantWaitlistDeleted = 0, tenantPushHistoryDeleted = 0;
        if (apply) {
          const deletedWaitlist = await db.query(
            'DELETE FROM public.waitlist_entries w WHERE w.id IN (' +
            'SELECT w2.id FROM public.waitlist_entries w2 JOIN public.businesses b ON b.id = w2.tenant_id ' +
            'WHERE w2.tenant_id = app.current_tenant_id() AND (' + waitlistWhere.replaceAll('w.', 'w2.') + ')) RETURNING w.id',
            waitlistParams,
          );
          const deletedWaitlistIds = deletedWaitlist.rows.map((row: { id: string }) => row.id);
          tenantWaitlistDeleted = deletedWaitlistIds.length;
          const deletedAppointments = await db.query(
            'DELETE FROM public.appointments a WHERE ' + appointmentWhere + ' RETURNING a.id',
            appointmentParams,
          );
          const deletedAppointmentIds = deletedAppointments.rows.map((row: { id: string }) => row.id);
          tenantAppointmentsDeleted = deletedAppointmentIds.length;

          // These tables intentionally have no FK to appointments/waitlist because
          // they must survive long enough to deliver cancellation/scheduling events.
          // Once retention is eligible and no delivery is pending, remove the now
          // useless target links and short-lived capabilities.
          if (deletedWaitlistIds.length) {
            await db.query(
              "DELETE FROM public.push_subscription_targets WHERE tenant_id = app.current_tenant_id() AND target_type = 'waitlist' AND target_id = ANY($1::uuid[])",
              [deletedWaitlistIds],
            );
            await db.query(
              "DELETE FROM public.push_target_link_capabilities WHERE tenant_id = app.current_tenant_id() AND target_type = 'waitlist' AND target_id = ANY($1::uuid[])",
              [deletedWaitlistIds],
            );
          }
          if (deletedAppointmentIds.length) {
            await db.query(
              "DELETE FROM public.push_subscription_targets WHERE tenant_id = app.current_tenant_id() AND target_type = 'appointment' AND target_id = ANY($1::uuid[])",
              [deletedAppointmentIds],
            );
            await db.query(
              "DELETE FROM public.push_target_link_capabilities WHERE tenant_id = app.current_tenant_id() AND target_type = 'appointment' AND target_id = ANY($1::uuid[])",
              [deletedAppointmentIds],
            );
          }
          const deletedPushHistory = await db.query('DELETE FROM public.push_outbox o WHERE ' + pushHistoryWhere + ' RETURNING o.id', [p.pushHistory]);
          tenantPushHistoryDeleted = deletedPushHistory.rowCount ?? 0;
          const deletedLeads = await db.query('DELETE FROM public.leads WHERE ' + leadWhere + ' RETURNING id', leadParams);
          tenantLeadsDeleted = deletedLeads.rowCount ?? 0;
        }
        let communicationRetention: CommunicationRetentionResult = {
          found: 0, deleted: 0, retainedReferences: 0, centralQueueFound: 0,
          centralQueueDeleted: 0,
        };
        await db.query('SAVEPOINT communication_retention');
        try {
          communicationRetention = await deleteExpiredTenantCommunicationRows(db, registry, tenant.tenant_id, apply);
          await db.query('RELEASE SAVEPOINT communication_retention');
          communicationOutboxFound += communicationRetention.found;
          communicationOutboxDeleted += communicationRetention.deleted;
          if (!apply) {
            centralQueueFound += communicationRetention.centralQueueFound;
            centralQueueDeleted += communicationRetention.centralQueueDeleted;
          }
        } catch (error) {
          await db.query('ROLLBACK TO SAVEPOINT communication_retention');
          await db.query('RELEASE SAVEPOINT communication_retention');
          console.warn('Communication retention deferred for ' + tenant.database_name +
            '; CRM retention can continue independently. ' +
            (error instanceof Error ? error.message : String(error)));
        }
        await db.query('COMMIT');
        try {
          const queueRetention = await deleteExpiredOrphanedCommunicationQueueRows(
            db, registry, tenant.tenant_id, apply,
          );
          communicationRetention.centralQueueDeleted += queueRetention.deleted;
          centralQueueFound += queueRetention.found;
          centralQueueDeleted += queueRetention.deleted;
        } catch (error) {
          console.warn('Central communication queue cleanup deferred for ' + tenant.database_name +
            '; the committed Tenant Outbox cleanup remains valid and the next run can retry. ' +
            (error instanceof Error ? error.message : String(error)));
        }

        const foundLeads = Number(leadCount.rows[0]?.n ?? 0);
        const foundAppointments = Number(appointmentCount.rows[0]?.n ?? 0);
        const foundWaitlist = Number(waitlistCount.rows[0]?.n ?? 0);
        const foundPushHistory = Number(pushHistoryCount.rows[0]?.n ?? 0);
        const foundMediaObjects = Number(mediaDeletionCount.rows[0]?.n ?? 0);
        leadsDeleted += tenantLeadsDeleted; leadsFound += foundLeads;
        appointmentsDeleted += tenantAppointmentsDeleted; appointmentsFound += foundAppointments;
        waitlistDeleted += tenantWaitlistDeleted; waitlistFound += foundWaitlist;
        pushHistoryDeleted += tenantPushHistoryDeleted; pushHistoryFound += foundPushHistory;
        mediaObjectsFound += foundMediaObjects;
        console.log(tenant.database_name + ' (' + tenant.plan_code + '): ' +
          (apply ? 'deleted ' + tenantLeadsDeleted : 'would delete ' + foundLeads) + ' lead(s); ' +
          (apply ? 'deleted ' + tenantAppointmentsDeleted : 'would delete ' + foundAppointments) + ' appointment(s); ' +
          (apply ? 'deleted ' + tenantWaitlistDeleted : 'would delete ' + foundWaitlist) + ' waitlist request(s); ' +
          (apply ? 'deleted ' + tenantPushHistoryDeleted : 'would delete ' + foundPushHistory) + ' Push history event(s); ' +
          (apply ? 'pending for API cleanup ' + foundMediaObjects : 'pending ' + foundMediaObjects) + ' media asset(s); ' +
          'communication queue ' + (apply ? 'deleted ' : 'would delete ') + communicationRetention.centralQueueDeleted + '; ' +
          'communication Outbox ' + (apply ? 'deleted ' : 'would delete ') + communicationRetention.deleted + '/' + communicationRetention.found + '; ' +
          'each record type is evaluated independently; monthly communication summaries are retained.');
      } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw new Error('CRM cleanup deletion failed for ' + tenant.database_name + ': ' + (error instanceof Error ? error.message : String(error)));
      } finally {
        await db.end().catch(() => {});
      }
    }
    const activeTenantIds = new Set(tenants.map((tenant) => tenant.tenant_id));
    for (const tenant of communicationTenants) {
      if (activeTenantIds.has(tenant.tenant_id)) continue;
      const db = await connectReadyWithRetry(tenantDatabaseUrl(tenant), 'communication retention for ' + tenant.database_name);
      try {
        const schema = await db.query(
          `SELECT to_regclass('public.communication_outbox') IS NOT NULL AS has_outbox,
                  to_regclass('public.communication_provider_event_ledger') IS NOT NULL AS has_provider_ledger,
                  to_regclass('public.idx_communication_outbox_terminal_reconcile') IS NOT NULL AS has_retention_index,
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
            !schema.rows[0]?.has_retention_index || !schema.rows[0]?.can_delete_outbox || !schema.rows[0]?.has_provider_status ||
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
        try {
          const queueRetention = await deleteExpiredOrphanedCommunicationQueueRows(
            db, registry, tenant.tenant_id, apply,
          );
          retention.centralQueueDeleted += queueRetention.deleted;
          centralQueueFound += queueRetention.found;
          centralQueueDeleted += queueRetention.deleted;
        } catch (error) {
          console.warn('Central communication queue cleanup deferred for ' + tenant.database_name +
            '; the next scheduled cleanup can retry. ' +
            (error instanceof Error ? error.message : String(error)));
        }
        communicationOutboxFound += retention.found;
        communicationOutboxDeleted += retention.deleted;
        if (!apply) {
          centralQueueFound += retention.centralQueueFound;
          centralQueueDeleted += retention.centralQueueDeleted;
        }
        console.log(tenant.database_name + ': ' +
          (apply ? 'deleted ' : 'would delete ') + retention.deleted +
          ' expired communication Outbox row(s); ' +
          (apply ? 'deleted ' : 'would delete ') + retention.centralQueueDeleted +
          ' expired central queue row(s); ' + retention.retainedReferences +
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
      ': central queue ' + centralQueueDeleted +
      ', tenant Outbox ' + communicationOutboxDeleted +
      ', platform event ledger ' + (apply ? summaryEventsDeleted : Number(summaryEventsFound.rows[0]?.n ?? 0)) +
      '. Monthly tenant and platform summary tables were not modified.');
    
    console.log('Retention cleanup complete. Mode: ' + (apply ? 'APPLY' : 'DRY_RUN') +
      '; tenants: ' + tenants.length + '; leads deleted/found: ' + leadsDeleted + '/' + leadsFound +
      '; appointments deleted/found: ' + appointmentsDeleted + '/' + appointmentsFound +
      '; waitlist deleted/found: ' + waitlistDeleted + '/' + waitlistFound +
      '; Push history deleted/found: ' + pushHistoryDeleted + '/' + pushHistoryFound +
      '; media assets pending for API cleanup: ' + mediaObjectsFound +
      '; communication queue deleted/eligible: ' + centralQueueDeleted + '/' + centralQueueFound +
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
