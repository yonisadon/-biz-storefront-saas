import type { StorageTarget } from './storageTarget';

// Pure planning only: no database connections, writes or runtime callers.
export type ProvisioningPolicy = {
  defaultServerId: string;
  defaultMode: 'shared' | 'dedicated';
  sharedDatabaseName: string;
};

export function planNewTenantStorage(
  tenantId: string,
  policy: ProvisioningPolicy,
): StorageTarget {
  const compactId = tenantId.replace(/-/g, '');
  if (!/^[a-f0-9]{32}$/.test(compactId)) throw new Error('invalid_tenant_id');
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(policy.defaultServerId)) {
    throw new Error('invalid_storage_server');
  }
  if (policy.defaultMode === 'dedicated') {
    return { serverId: policy.defaultServerId, databaseName: 'biz_' + compactId.slice(0, 24), mode: 'dedicated' };
  }
  if (policy.defaultMode !== 'shared') throw new Error('invalid_storage_mode');
  if (!/^btime_shared(?:_[a-z0-9]+)*$/.test(policy.sharedDatabaseName) || policy.sharedDatabaseName.length > 63) {
    throw new Error('invalid_shared_database');
  }
  return { serverId: policy.defaultServerId, databaseName: policy.sharedDatabaseName, mode: 'shared' };
}
