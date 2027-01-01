import pg from 'pg';
import { applyTenantMigrations, getLatestTenantMigrationVersion, getPendingTenantMigrations } from '../src/tenantMigrations';
import { isTenantMigrationAuthorizedWithoutBackup } from '../src/tenantMigrationPolicy';
import { assertTenantRlsSecurity } from '../src/tenantRlsPostflight';
import { isTenantAwareAppointmentOverlapDefinition } from '../src/appointmentOverlap';
import { adminConnectionStringForTarget } from '../src/storageAdminResolver';
import { groupTenantSchemaMigrationTargets, type TenantSchemaMigrationAssignment } from '../src/tenantSchemaMigrationTargets';

const registryUrl = process.env.SUPERADMIN_DATABASE_URL;
const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;

if (!registryUrl) {
  throw new Error('SUPERADMIN_DATABASE_URL is required');
}

function databaseUrl(serverId: string, databaseName: string): string {
  return adminConnectionStringForTarget(serverId, databaseName, process.env);
}

const TRANSIENT_DB_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH',
  '57P03', '08001', '08006',
]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(connectionString: string, label: string): Promise<pg.Client> {
  const maxAttempts = 12;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = new pg.Client({
      connectionString,
      ssl,
      connectionTimeoutMillis: 5000,
    });

    try {
      await client.connect();
      if (attempt > 1) {
        console.log(`Connected to ${label} after ${attempt} attempts.`);
      }
      return client;
    } catch (err) {
      await client.end().catch(() => {});
      const code = (err as { code?: string }).code;
      if (!code || !TRANSIENT_DB_CODES.has(code) || attempt === maxAttempts) throw err;

      const delayMs = Math.min(1000 * attempt, 5000);
      console.warn(
        `PostgreSQL connection to ${label} is not ready (attempt ${attempt}/${maxAttempts}; code ${code}); retrying in ${delayMs}ms.`,
      );
      await sleep(delayMs);
    }
  }

  throw new Error(`PostgreSQL connection to ${label} did not become available.`);
}

async function main() {
  const registry = await connect(registryUrl!, 'tenant registry');
  try {
    let assignments: TenantSchemaMigrationAssignment[];
    try {
      const result = await registry.query(
        `SELECT b.id::text AS tenant_id, td.database_name AS legacy_database_name,
                a.assigned_by, a.tenant_id IS NOT NULL AS has_assignment, a.storage_mode, t.server_id,
                t.database_name AS target_database_name, t.lifecycle_state,
                t.schema_version, t.readiness_verified_at, s.enabled AS server_enabled
           FROM public.businesses b
           LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id
           LEFT JOIN app.tenant_storage_assignments a ON a.tenant_id = b.id
           LEFT JOIN app.storage_targets t ON t.target_id = a.target_id
           LEFT JOIN app.storage_servers s ON s.server_id = t.server_id
          WHERE td.tenant_id IS NOT NULL OR a.tenant_id IS NOT NULL
          ORDER BY b.id`,
      );
      assignments = result.rows.map((row) => ({
        tenantId: row.tenant_id as string,
        legacyDatabaseName: row.legacy_database_name as string | null,
        assignedBy: row.assigned_by as string | null,
        hasAssignment: row.has_assignment as boolean,
        storageMode: row.storage_mode as string | null,
        serverId: row.server_id as string | null,
        targetDatabaseName: row.target_database_name as string | null,
        lifecycleState: row.lifecycle_state as string | null,
        schemaVersion: row.schema_version as string | null,
        readinessVerifiedAt: row.readiness_verified_at as string | Date | null,
        serverEnabled: row.server_enabled as boolean | null,
      }));
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== '42P01' && code !== '3F000') throw error;
      // Before Registry migration 044 exists, retain the legacy Dedicated-only
      // inventory. This keeps the pre-migration workflow backward compatible.
      const legacy = await registry.query(
        'SELECT tenant_id, database_name FROM app.tenant_databases ORDER BY tenant_id',
      );
      assignments = legacy.rows.map((row) => ({
        tenantId: row.tenant_id as string,
        legacyDatabaseName: row.database_name as string,
        hasAssignment: false,
      }));
    }

    const targets = groupTenantSchemaMigrationTargets(assignments);
    if (!targets.length) {
      console.log('No tenant storage targets are registered; nothing to migrate.');
      return;
    }

    // Schema migrations and their postflight run once per physical database.
    // Each logical tenant is still checked independently before any changes.
    const pendingByTarget = new Map<string, string[]>();
    for (const target of targets) {
      const targetKey = JSON.stringify([target.serverId, target.databaseName]);
      const db = await connect(databaseUrl(target.serverId, target.databaseName), `tenant target ${target.serverId}/${target.databaseName}`);
      try {
        const pendingMigrations = await getPendingTenantMigrations(db);
        pendingByTarget.set(targetKey, pendingMigrations);
        const schema = await db.query(
          `SELECT to_regclass('public.businesses') AS businesses,
                  to_regclass('public.products') AS products,
                  to_regclass('public.leads') AS leads,
                  to_regclass('public.portfolio_images') AS portfolio_images`,
        );
        const row = schema.rows[0];
        if (!row.businesses || !row.products || !row.leads || !row.portfolio_images) {
          throw new Error(`Tenant database ${target.databaseName} is missing expected core tables; stopped before applying migrations.`);
        }

        for (const tenantId of target.tenantIds) {
          const tenantRow = await db.query('SELECT id FROM public.businesses WHERE id = $1', [tenantId]);
          if (!tenantRow.rowCount) {
            throw new Error(`Tenant target ${target.databaseName} does not contain mapped business row ${tenantId}; stopped before applying migrations.`);
          }
        }

        const columnResult = await db.query(
          `SELECT table_name, column_name, data_type, udt_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name IN ('products', 'leads')`,
        );
        const columns = new Map(
          columnResult.rows.map((column) => [
            `${column.table_name}.${column.column_name}`,
            column,
          ]),
        );
        for (const required of ['leads.customer_name', 'leads.customer_phone']) {
          if (!columns.has(required)) {
            throw new Error(`Tenant database ${target.databaseName} is missing required column ${required}; stopped before applying migrations.`);
          }
        }
        for (const [name, expectedType] of [
          ['products.appointment_duration_minutes', 'smallint'],
        ] as const) {
          const column = columns.get(name);
          if (column && column.data_type !== expectedType) {
            throw new Error(`Tenant database ${target.databaseName} has unexpected type for ${name}; expected ${expectedType}, found ${column.data_type}. Stopped before applying migrations.`);
          }
        }

        const durationConstraint = await db.query(
          `SELECT pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE conrelid = 'public.products'::regclass
              AND conname = 'products_appointment_duration_minutes_check'`,
        );
        if (durationConstraint.rowCount) {
          const definition = String(durationConstraint.rows[0].definition);
          const foundValues = [...new Set(definition.match(/\d+/g) ?? [])].sort((a, b) => Number(a) - Number(b));
          const expectedValues = ['15', '30', '45', '60', '90', '120', '180', '240'];
          if (JSON.stringify(foundValues) !== JSON.stringify(expectedValues)) {
            throw new Error(`Tenant database ${target.databaseName} has an unexpected appointment duration constraint; stopped before applying migrations.`);
          }
        }

        if (columns.has('products.appointment_duration_minutes')) {
          const invalidDurations = await db.query(
            `SELECT count(*)::int AS n
               FROM public.products
              WHERE appointment_duration_minutes IS NULL
                 OR appointment_duration_minutes NOT IN (15, 30, 45, 60, 90, 120, 180, 240)`,
          );
          if (invalidDurations.rows[0].n > 0) {
            throw new Error(`Tenant database ${target.databaseName} contains appointment durations outside the supported set; stopped before applying migrations.`);
          }
        }
      } finally {
        await db.end();
      }
    }

    console.log(`Preflight passed for ${targets.length} physical target(s) covering ${targets.reduce((count, target) => count + target.tenantIds.length, 0)} tenant(s).`);
    const applyRequested = process.argv.includes('--apply');
    if (!applyRequested) {
      console.log('Dry run only: no changes were made. Use the explicit --apply flag only in the configured Railway pre-deploy migration step.');
      return;
    }
    const pendingCount = [...pendingByTarget.values()].reduce((sum, files) => sum + files.length, 0);
    if (pendingCount === 0) {
      console.log('No pending tenant migrations; backup approval is not required.');
    } else {
      const backupConfirmed = process.env.TENANT_MIGRATION_BACKUP_CONFIRMED === 'true';
      const migrationAuthorized = isTenantMigrationAuthorizedWithoutBackup({
        backupConfirmed,
        githubEventName: process.env.GITHUB_EVENT_NAME,
        proceedWithoutBackup: process.env.PROCEED_WITHOUT_BACKUP,
        railwayAllowWithoutBackup: process.env.TENANT_MIGRATION_ALLOW_WITHOUT_BACKUP,
      });
      const explicitlyApprovedWithoutBackup = migrationAuthorized && !backupConfirmed;

      if (!migrationAuthorized) {
        throw new Error(
          'A verified backup is required. For a manual one-time exception, run this workflow with proceed_without_backup=true.',
        );
      }

      if (explicitlyApprovedWithoutBackup && !backupConfirmed) {
        console.warn(
          'WARNING: the no-backup approval flag is active. ALL currently pending tenant migrations may run without a verified backup. If this was a one-time approval, reset TENANT_MIGRATION_ALLOW_WITHOUT_BACKUP=false immediately after the successful deployment.',
        );
      }
    }
    console.log('Applying pending tenant migrations once per physical target...');
    const storageTargetCatalog = await registry.query(
      "SELECT to_regclass('app.storage_targets') IS NOT NULL AS available",
    );
    const canUpdateStorageTargetVersion = storageTargetCatalog.rows[0]?.available === true;
    for (const target of targets) {
      const db = await connect(databaseUrl(target.serverId, target.databaseName), `tenant target ${target.serverId}/${target.databaseName}`);
      try {
        const applied = await applyTenantMigrations(db);
        const postflight = await db.query(
          `SELECT to_regclass('public.appointments') AS appointments,
                  to_regclass('public.appointment_blocks') AS appointment_blocks,
                  to_regclass('public.products') AS products,
                  to_regclass('public.product_images') AS product_images,
                  to_regclass('public.leads') AS leads,
                  to_regclass('public.business_domains') AS business_domains,
                  to_regclass('public.waitlist_entries') AS waitlist_entries,
                  to_regclass('public.google_calendar_connections') AS google_calendar_connections,
                  to_regclass('public.google_calendar_oauth_states') AS google_calendar_oauth_states,
                  to_regclass('public.google_calendar_sync_jobs') AS google_calendar_sync_jobs,
                  to_regclass('public.customer_appointment_access') AS customer_appointment_access,
                  to_regclass('public.communication_outbox') AS communication_outbox,
                  to_regclass('public.customer_communication_preferences') AS customer_communication_preferences,
                  to_regclass('public.communication_quota_counters') AS communication_quota_counters`,
        );
        const post = postflight.rows[0];
        if (!post.appointments || !post.appointment_blocks || !post.products || !post.product_images || !post.leads || !post.business_domains || !post.waitlist_entries || !post.google_calendar_connections || !post.google_calendar_oauth_states || !post.google_calendar_sync_jobs || !post.customer_appointment_access || !post.communication_outbox || !post.customer_communication_preferences || !post.communication_quota_counters) {
          throw new Error(`Postflight failed for ${target.databaseName}: expected booking/custom-domain/product-image tables are missing.`);
        }
        const appointmentBufferSnapshot = await db.query(
          `SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'appointments'
              AND column_name = 'appointment_buffer_minutes_snapshot'
              AND data_type = 'integer' AND is_nullable = 'NO'`,
        );
        if (!appointmentBufferSnapshot.rowCount) {
          throw new Error(`Postflight failed for ${target.databaseName}: appointment buffer snapshot column is missing or has an unexpected type.`);
        }
        const providerAccountingColumns = await db.query(
          `SELECT table_name, column_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND (table_name, column_name) IN (
                ('communication_outbox', 'provider_run_id'),
                ('communication_outbox', 'provider_refunded_units'),
                ('communication_quota_counters', 'provider_units_refunded'),
                ('communication_monthly_summaries', 'provider_units_refunded'),
                ('communication_provider_event_ledger', 'provider_refunded_units')
              )`,
        );
        const providerAccountingColumnNames = new Set(
          providerAccountingColumns.rows.map((row) => `${row.table_name}.${row.column_name}`),
        );
        for (const required of [
          'communication_outbox.provider_run_id',
          'communication_outbox.provider_refunded_units',
          'communication_quota_counters.provider_units_refunded',
          'communication_monthly_summaries.provider_units_refunded',
          'communication_provider_event_ledger.provider_refunded_units',
        ]) {
          if (!providerAccountingColumnNames.has(required)) {
            throw new Error(`Postflight failed for ${target.databaseName}: missing provider accounting column ${required}.`);
          }
        }
        const productDetailsColumn = await db.query(
          `SELECT data_type, is_nullable
             FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'details'`,
        );
        if (!productDetailsColumn.rowCount || productDetailsColumn.rows[0].data_type !== 'jsonb' || productDetailsColumn.rows[0].is_nullable !== 'NO') {
          throw new Error(`Postflight failed for ${target.databaseName}: products.details is missing or has an unexpected definition.`);
        }
        const productImagesSecurity = await db.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity,
                  EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'product_images' AND p.policyname = 'tenant_isolation') AS tenant_policy,
                  has_table_privilege('app_runtime', 'public.product_images', 'SELECT') AS can_select,
                  has_table_privilege('app_runtime', 'public.product_images', 'INSERT') AS can_insert,
                  has_table_privilege('app_runtime', 'public.product_images', 'UPDATE') AS can_update,
                  has_table_privilege('app_runtime', 'public.product_images', 'DELETE') AS can_delete
             FROM pg_class c WHERE c.oid = 'public.product_images'::regclass`,
        );
        const security = productImagesSecurity.rows[0];
        if (!security?.relrowsecurity || !security.relforcerowsecurity || !security.tenant_policy ||
            !security.can_select || !security.can_insert || !security.can_update || !security.can_delete) {
          throw new Error(`Postflight failed for ${target.databaseName}: product_images tenant isolation or app_runtime permissions are incomplete.`);
        }
        const requiredColumns = await db.query(
          `SELECT table_name, column_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND ((table_name = 'leads' AND column_name IN ('idempotency_key', 'retention_closed_at', 'retention_opened_at'))
                OR (table_name = 'appointments' AND column_name IN ('lead_id', 'start_at', 'end_at', 'status', 'source', 'status_changed_at', 'customer_language'))
                OR (table_name = 'waitlist_entries' AND column_name IN ('preferred_time', 'appointment_id', 'lead_id', 'customer_language'))
                OR (table_name = 'communication_outbox' AND column_name IN ('channel', 'idempotency_key', 'quota_units', 'provider_billed_units', 'dispatch_enqueued_at'))
                OR (table_name = 'customer_communication_preferences' AND column_name IN ('event_type', 'channel', 'enabled'))
                OR (table_name = 'communication_quota_counters' AND column_name IN ('channel', 'period_start', 'provider_quota_units_reserved', 'provider_quota_units_used', 'provider_units_reserved', 'provider_units_billed'))
                OR (table_name = 'appointment_blocks' AND column_name IN ('start_at', 'end_at')))`,
        );
        const present = new Set(requiredColumns.rows.map((row) => `${row.table_name}.${row.column_name}`));
        for (const required of [
          'leads.idempotency_key', 'leads.retention_closed_at', 'leads.retention_opened_at',
          'appointments.lead_id', 'appointments.start_at', 'appointments.end_at',
          'appointments.status', 'appointments.source', 'appointments.status_changed_at', 'appointments.customer_language',
          'waitlist_entries.preferred_time', 'waitlist_entries.appointment_id', 'waitlist_entries.lead_id', 'waitlist_entries.customer_language',
          'communication_outbox.channel', 'communication_outbox.idempotency_key',
          'communication_outbox.quota_units', 'communication_outbox.provider_billed_units',
          'communication_outbox.dispatch_enqueued_at',
          'customer_communication_preferences.event_type', 'customer_communication_preferences.channel',
          'customer_communication_preferences.enabled',
          'communication_quota_counters.channel', 'communication_quota_counters.period_start',
          'communication_quota_counters.provider_quota_units_reserved', 'communication_quota_counters.provider_quota_units_used',
          'communication_quota_counters.provider_units_reserved',
          'communication_quota_counters.provider_units_billed',
          'appointment_blocks.start_at', 'appointment_blocks.end_at',
        ]) {
          if (!present.has(required)) throw new Error(`Postflight failed for ${target.databaseName}: missing ${required}.`);
        }

        const retiredCommunicationColumns = await db.query(
          `SELECT table_name, column_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND ((table_name = 'communication_outbox' AND column_name IN ('delivery_mode', 'simulation_units_consumed', 'simulated_at'))
                OR (table_name = 'communication_quota_counters' AND column_name = 'simulation_units_used')
                OR (table_name = 'communication_monthly_summaries' AND column_name IN ('simulated_count', 'quota_units_consumed')))`,
        );
        if (retiredCommunicationColumns.rowCount) {
          throw new Error(`Postflight failed for ${target.databaseName}: retired communication simulation columns remain: ${retiredCommunicationColumns.rows.map((row) => `${row.table_name}.${row.column_name}`).join(', ')}.`);
        }
        const communicationOutboxStatusConstraint = await db.query(
          `SELECT pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE conrelid = 'public.communication_outbox'::regclass
              AND conname = 'communication_outbox_status_check'`,
        );
        const communicationOutboxStatusDefinition = String(communicationOutboxStatusConstraint.rows[0]?.definition ?? '');
        if (!communicationOutboxStatusDefinition.includes('pending_dispatch') ||
            !communicationOutboxStatusDefinition.includes('ready_for_provider') ||
            !communicationOutboxStatusDefinition.includes('expired') ||
            !communicationOutboxStatusDefinition.includes('failed') ||
            communicationOutboxStatusDefinition.includes('simulated_sent') ||
            communicationOutboxStatusDefinition.includes('provider_accepted')) {
          throw new Error(`Postflight failed for ${target.databaseName}: communication Outbox lifecycle status constraint is missing or incomplete.`);
        }
        const retiredBookingColumns = await db.query(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'products'
              AND column_name IN ('booking_mode', 'requires_appointment')`,
        );
        if (retiredBookingColumns.rowCount) {
          throw new Error(`Postflight failed for ${target.databaseName}: retired product booking columns remain: ${retiredBookingColumns.rows.map((row) => row.column_name).join(', ')}.`);
        }
        const retentionAppointmentFk = await db.query(
          `SELECT pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE conrelid = 'public.appointments'::regclass
              AND conname = 'appointments_tenant_id_lead_id_fkey'`,
        );
        if (!retentionAppointmentFk.rowCount ||
            !String(retentionAppointmentFk.rows[0].definition).includes('ON DELETE SET NULL (lead_id)')) {
          throw new Error(`Postflight failed for ${target.databaseName}: CRM deletion would not preserve calendar appointments.`);
        }
        const waitlistLeadFk = await db.query(
          `SELECT pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE conrelid = 'public.waitlist_entries'::regclass
              AND conname = 'waitlist_entries_tenant_lead_fkey'`,
        );
        if (!waitlistLeadFk.rowCount ||
            !String(waitlistLeadFk.rows[0].definition).includes('ON DELETE SET NULL (lead_id)')) {
          throw new Error(`Postflight failed for ${target.databaseName}: CRM deletion would not preserve waitlist requests.`);
        }
        const waitlistAppointmentFk = await db.query(
          `SELECT pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE conrelid = 'public.waitlist_entries'::regclass
              AND conname = 'waitlist_entries_tenant_appointment_fkey'`,
        );
        if (!waitlistAppointmentFk.rowCount ||
            !String(waitlistAppointmentFk.rows[0].definition).includes('ON DELETE SET NULL (appointment_id)')) {
          throw new Error(`Postflight failed for ${target.databaseName}: appointment deletion would not preserve waitlist requests.`);
        }
        const retentionTrigger = await db.query(
          `SELECT 1 FROM pg_trigger
            WHERE tgrelid = 'public.leads'::regclass
              AND tgname = 'trg_leads_retention_closed_at'
              AND NOT tgisinternal`,
        );
        if (!retentionTrigger.rowCount) {
          throw new Error(`Postflight failed for \${target.databaseName}: lead closure timestamp trigger is missing.`);
        }

        const waitlistSecurity = await db.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity,
                  EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'waitlist_entries' AND p.policyname = 'tenant_isolation') AS tenant_policy,
                  has_table_privilege('app_runtime', 'public.waitlist_entries', 'SELECT') AS can_select,
                  has_table_privilege('app_runtime', 'public.waitlist_entries', 'INSERT') AS can_insert,
                  has_table_privilege('app_runtime', 'public.waitlist_entries', 'UPDATE') AS can_update,
                  has_table_privilege('app_runtime', 'public.waitlist_entries', 'DELETE') AS can_delete
             FROM pg_class c WHERE c.oid = 'public.waitlist_entries'::regclass`,
        );
        const waitlist = waitlistSecurity.rows[0];
        if (!waitlist?.relrowsecurity || !waitlist.relforcerowsecurity || !waitlist.tenant_policy ||
            !waitlist.can_select || !waitlist.can_insert || !waitlist.can_update || !waitlist.can_delete) {
          throw new Error(`Postflight failed for ${target.databaseName}: waitlist tenant isolation or app_runtime permissions are incomplete.`);
        }

        const googleCalendarSecurity = await db.query(
          `SELECT table_name,
                  c.relrowsecurity, c.relforcerowsecurity,
                  EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.policyname = 'tenant_isolation') AS tenant_policy
             FROM pg_class c
             JOIN information_schema.tables t ON t.table_schema = 'public' AND t.table_name = c.relname
            WHERE c.relkind = 'r'
              AND c.relname IN ('google_calendar_connections', 'google_calendar_oauth_states', 'google_calendar_sync_jobs')`,
        );
        if (googleCalendarSecurity.rows.length !== 3 || googleCalendarSecurity.rows.some((row) =>
          !row.relrowsecurity || !row.relforcerowsecurity || !row.tenant_policy)) {
          throw new Error(`Postflight failed for ${target.databaseName}: Google Calendar tables lack tenant RLS protection.`);
        }
        const googleCalendarPrivileges = await db.query(
          `SELECT
             has_table_privilege('app_runtime', 'public.google_calendar_connections', 'SELECT') AS connection_read,
             has_table_privilege('app_runtime', 'public.google_calendar_connections', 'INSERT') AS connection_insert,
             has_table_privilege('app_runtime', 'public.google_calendar_connections', 'UPDATE') AS connection_update,
             has_table_privilege('app_runtime', 'public.google_calendar_connections', 'DELETE') AS connection_delete,
             has_table_privilege('app_runtime', 'public.google_calendar_oauth_states', 'SELECT') AS state_read,
             has_table_privilege('app_runtime', 'public.google_calendar_oauth_states', 'INSERT') AS state_insert,
             has_table_privilege('app_runtime', 'public.google_calendar_oauth_states', 'DELETE') AS state_delete,
             has_table_privilege('app_runtime', 'public.google_calendar_sync_jobs', 'SELECT') AS jobs_read,
             has_table_privilege('app_runtime', 'public.google_calendar_sync_jobs', 'INSERT') AS jobs_insert,
             has_table_privilege('app_runtime', 'public.google_calendar_sync_jobs', 'UPDATE') AS jobs_update,
             has_table_privilege('app_runtime', 'public.google_calendar_sync_jobs', 'DELETE') AS jobs_delete`,
        );
        if (Object.values(googleCalendarPrivileges.rows[0] ?? {}).some((allowed) => allowed !== true)) {
          throw new Error(`Postflight failed for ${target.databaseName}: Google Calendar app_runtime permissions are incomplete.`);
        }
        const googleCalendarTrigger = await db.query(
          `SELECT 1 FROM pg_trigger
            WHERE tgrelid = 'public.appointments'::regclass
              AND tgname = 'trg_google_calendar_appointment_sync'
              AND NOT tgisinternal`,
        );
        if (!googleCalendarTrigger.rowCount) {
          throw new Error(`Postflight failed for ${target.databaseName}: Google Calendar appointment outbox trigger is missing.`);
        }

        await assertTenantRlsSecurity(db, target.databaseName);

        const obsoleteOrderRouteConstraint = await db.query(
          `SELECT 1 FROM pg_constraint
            WHERE conrelid = 'public.businesses'::regclass
              AND conname = 'chk_at_least_one_order_route'`,
        );
        if (obsoleteOrderRouteConstraint.rowCount) {
          throw new Error(`Postflight failed for ${target.databaseName}: obsolete mandatory-contact-route constraint is still present.`);
        }
        const obsoleteBookingModeTrigger = await db.query(
          `SELECT 1 FROM pg_trigger
            WHERE tgrelid = 'public.products'::regclass
              AND tgname = 'trg_products_booking_mode'
              AND NOT tgisinternal`,
        );
        const obsoleteBookingModeFunction = await db.query(
          `SELECT to_regprocedure('app.sync_product_booking_mode()') AS function_name`,
        );
        if (obsoleteBookingModeTrigger.rowCount || obsoleteBookingModeFunction.rows[0]?.function_name) {
          throw new Error(`Postflight failed for ${target.databaseName}: legacy per-service booking synchronization is still active.`);
        }
        const overlapConstraint = await db.query(
          `SELECT pg_get_constraintdef(c.oid) AS definition,
                  EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'btree_gist') AS has_btree_gist
             FROM pg_constraint c
            WHERE c.conrelid = 'public.appointments'::regclass
              AND c.conname = 'appointments_no_reserved_overlap'`,
        );
        const overlapDefinition = String(overlapConstraint.rows[0]?.definition ?? '');
        if (!overlapConstraint.rowCount || overlapConstraint.rows[0]?.has_btree_gist !== true ||
            !isTenantAwareAppointmentOverlapDefinition(overlapDefinition)) {
          throw new Error(`Postflight failed for ${target.databaseName}: appointment overlap constraint is missing or not tenant-aware. Actual definition: ${overlapDefinition || 'missing'}`);
        }
        const latestSchemaVersion = getLatestTenantMigrationVersion();
        if (latestSchemaVersion && canUpdateStorageTargetVersion) {
          await registry.query(
            `UPDATE app.storage_targets
                SET schema_version = $3, updated_at = now()
              WHERE server_id = $1 AND database_name = $2 AND storage_mode = $4`,
            [target.serverId, target.databaseName, latestSchemaVersion, target.mode],
          );
        }
        console.log(`${target.databaseName}: ${applied.length ? applied.join(', ') : 'already up to date'}; booking postflight passed`);
      } finally {
        await db.end();
      }
    }
    console.log('Tenant schema migrations completed. No tenant databases or business rows were deleted.');
  } finally {
    await registry.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
