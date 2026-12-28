import type { PoolClient, Client } from 'pg';

export type ProvisioningStorageChoice =
  | { mode: 'dedicated'; serverId: string }
  | { mode: 'shared'; serverId: string };

export type ProvisioningStoragePlan =
  | { mode: 'dedicated'; serverId: string }
  | { mode: 'shared'; serverId: string; targetId: string; databaseName: string; schemaVersion: string };

// Planning only: does not create databases, assign tenants or change defaults.
// Callers must authorize the request and revalidate the plan in the operation
// transaction before any provisioning work. No implicit fallback to primary.
export async function planProvisioningStorage(
  registry: Pick<PoolClient | Client, 'query'>,
  choice: ProvisioningStorageChoice,
): Promise<ProvisioningStoragePlan> {
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(choice.serverId) ||
      !['shared', 'dedicated'].includes(choice.mode)) {
    throw new Error('invalid_storage_choice');
  }
  const server = await registry.query(
    'SELECT server_id FROM app.storage_servers WHERE server_id = $1 AND enabled = true',
    [choice.serverId],
  );
  if (!server.rowCount) throw new Error('storage_server_not_enabled');
  if (choice.mode === 'dedicated') return { mode: 'dedicated', serverId: choice.serverId };

  const shared = await registry.query(
    `SELECT target_id, database_name, schema_version
       FROM app.storage_targets
      WHERE server_id = $1 AND storage_mode = 'shared' AND is_default_shared = true
        AND lifecycle_state = 'ready' AND schema_version IS NOT NULL
        AND readiness_verified_at IS NOT NULL`,
    [choice.serverId],
  );
  if (shared.rowCount !== 1) throw new Error('shared_target_not_ready');
  const target = shared.rows[0];
  return {
    mode: 'shared', serverId: choice.serverId, targetId: target.target_id,
    databaseName: target.database_name, schemaVersion: target.schema_version,
  };
}
