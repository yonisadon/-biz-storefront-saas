import type { PoolClient, Client } from 'pg';
import { adminServerConnectionString, adminConnectionStringForTarget } from './storageAdminResolver';
import { connectionStringForTarget } from './storageTargetResolver';

export type ProvisioningStorageChoice =
  | { mode: 'dedicated'; serverId: string }
  | { mode: 'shared'; serverId: string; targetId?: string };

export type ProvisioningStoragePlan =
  | { mode: 'dedicated'; serverId: string }
  | { mode: 'shared'; serverId: string; targetId: string; databaseName: string; schemaVersion: string };

// Planning only: does not create databases, assign tenants or change defaults.
// Callers must authorize the request, freeze the resolved target in an operation
// snapshot, and revalidate/lock it in the final assignment transaction. No
// implicit fallback to primary.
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
        AND ($2::uuid IS NULL OR target_id = $2)
        AND lifecycle_state = 'ready' AND schema_version IS NOT NULL
        AND readiness_verified_at IS NOT NULL`,
    [choice.serverId, choice.targetId ?? null],
  );
  if (shared.rowCount !== 1) throw new Error('shared_target_not_ready');
  const target = shared.rows[0];
  return {
    mode: 'shared', serverId: choice.serverId, targetId: target.target_id,
    databaseName: target.database_name, schemaVersion: target.schema_version,
  };
}

// Validate deployment configuration before allocating resources. Never return or
// persist credentials in a plan. This is not a connectivity/readiness probe.
export function validateProvisioningStorageConfiguration(
  plan: ProvisioningStoragePlan,
  environment: Record<string, string | undefined>,
): void {
  adminServerConnectionString(plan.serverId, environment);
  if (plan.mode === 'shared') {
    adminConnectionStringForTarget(plan.serverId, plan.databaseName, environment);
    connectionStringForTarget(plan.serverId, plan.databaseName, environment);
  } else {
    // Dedicated runtime URLs are resolved after the tenant ID is allocated.
    connectionStringForTarget(plan.serverId, 'postgres', environment);
  }
}

/**
 * Revalidate the frozen provisioning target in the final Registry transaction,
 * immediately before the tenant assignment is committed. This prevents a
 * server/target disabled during the longer provisioning steps from receiving
 * a new active assignment. FOR SHARE keeps the verified rows stable until
 * the assignment transaction commits.
 */
export async function assertProvisioningTargetReady(
  registry: Pick<PoolClient | Client, 'query'>,
  input: {
    serverId: string;
    targetId: string;
    databaseName: string;
    mode: 'shared' | 'dedicated';
    schemaVersion: string;
  },
): Promise<void> {
  const server = await registry.query(
    'SELECT 1 FROM app.storage_servers WHERE server_id = $1 AND enabled = true FOR SHARE',
    [input.serverId],
  );
  if (!server.rowCount) throw new Error('storage_server_not_enabled');

  const target = await registry.query(
    `SELECT 1 FROM app.storage_targets
      WHERE target_id = $1 AND server_id = $2 AND database_name = $3
        AND storage_mode = $4 AND lifecycle_state = 'ready'
        AND schema_version = $5 AND readiness_verified_at IS NOT NULL
      FOR SHARE`,
    [input.targetId, input.serverId, input.databaseName, input.mode, input.schemaVersion],
  );
  if (!target.rowCount) throw new Error('storage_target_not_ready');
}
