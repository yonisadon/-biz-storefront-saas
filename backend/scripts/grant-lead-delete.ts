import pg from 'pg';
import { adminConnectionStringForTarget } from '../src/storageAdminResolver';
import { resolveLegacyDedicatedStorage, resolveReadyStorageAssignment, type StorageAssignmentRow } from '../src/storageTargetResolver';

const environment = process.env;
const registryUrl = process.env.SUPERADMIN_DATABASE_URL;
const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;

if (!registryUrl) throw new Error('SUPERADMIN_DATABASE_URL is required');

type TargetMapping = StorageAssignmentRow & { tenant_id: string; legacy_database_name: string | null; has_assignment: boolean };
function adminUrlFor(mapping: TargetMapping): string {
  if (mapping.has_assignment && mapping.assigned_by !== 'legacy-backfill') {
    if (!mapping.assigned_by) throw new Error(`Missing storage assignment actor for tenant ${mapping.tenant_id}`);
    const resolved = resolveReadyStorageAssignment(mapping.tenant_id, mapping, environment);
    return adminConnectionStringForTarget(resolved.serverId, resolved.databaseName, environment);
  }
  if (mapping.has_assignment && mapping.assigned_by !== 'legacy-backfill') throw new Error(`Invalid tenant storage assignment for tenant ${mapping.tenant_id}`);
  if (mapping.storage_mode && mapping.storage_mode !== 'dedicated') {
    throw new Error(`Refusing non-Dedicated legacy mapping for tenant ${mapping.tenant_id}`);
  }
  if (mapping.server_id && mapping.server_id !== 'primary') {
    throw new Error(`Refusing non-primary legacy mapping for tenant ${mapping.tenant_id}`);
  }
  const resolved = resolveLegacyDedicatedStorage(
    mapping.tenant_id, mapping.legacy_database_name ?? mapping.database_name, environment,
  );
  return adminConnectionStringForTarget(resolved.serverId, resolved.databaseName, environment);
}

function identifier(value: string) {
  return '"' + value.replace(/"/g, '""') + '"';
}

/**
 * Applies the lead-delete privilege to already-provisioned tenant databases.
 * This changes permissions only; it does not delete or modify inquiry data.
 * Run deliberately before deploying the seller deletion endpoint.
 */
async function main() {
  const registry = new pg.Client({ connectionString: registryUrl, ssl });
  await registry.connect();

  try {
    let mappings: TargetMapping[];
    try {
      const result = await registry.query(
        `SELECT b.id::text AS tenant_id, COALESCE(t.database_name, td.database_name) AS database_name,
                td.database_name AS legacy_database_name,
                COALESCE(t.server_id, 'primary') AS server_id,
                COALESCE(a.storage_mode, 'dedicated') AS storage_mode,
                a.assigned_by, a.tenant_id IS NOT NULL AS has_assignment,
                t.lifecycle_state, t.schema_version, t.readiness_verified_at,
                s.enabled AS server_enabled
           FROM public.businesses b
           LEFT JOIN app.tenant_storage_assignments a ON a.tenant_id = b.id
           LEFT JOIN app.storage_targets t ON t.target_id = a.target_id
           LEFT JOIN app.storage_servers s ON s.server_id = t.server_id
           LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id
          WHERE a.tenant_id IS NOT NULL OR td.tenant_id IS NOT NULL
          ORDER BY b.id`,
      );
      mappings = result.rows as TargetMapping[];
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== '42P01' && code !== '3F000') throw error;
      const result = await registry.query(
        `SELECT tenant_id::text, database_name, database_name AS legacy_database_name,
                'primary'::text AS server_id, 'dedicated'::text AS storage_mode,
                NULL::text AS assigned_by, false AS has_assignment, NULL::text AS lifecycle_state,
                NULL::text AS schema_version, NULL::timestamptz AS readiness_verified_at,
                true AS server_enabled
           FROM app.tenant_databases ORDER BY tenant_id`,
      );
      mappings = result.rows as TargetMapping[];
    }

    // A Shared target may serve many tenants; grant once per physical server/database.
    const targets = new Map<string, { mapping: TargetMapping; url: string }>();
    for (const mapping of mappings) {
      const url = adminUrlFor(mapping);
      const key = JSON.stringify([mapping.server_id, mapping.database_name]);
      if (!targets.has(key)) targets.set(key, { mapping, url });
    }

    for (const { mapping, url } of targets.values()) {
      const tenant = new pg.Client({ connectionString: url, ssl });
      await tenant.connect();
      try {
        await tenant.query('GRANT DELETE ON public.leads TO app_runtime');
        console.log(`UPDATED ${mapping.server_id}/${mapping.database_name}`);
      } finally {
        await tenant.end();
      }
    }

    console.log(`Done. Updated ${targets.size} physical tenant target(s); no inquiry rows were changed.`);
  } finally {
    await registry.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
