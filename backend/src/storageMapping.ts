import { legacyStorageTarget, type StorageTarget } from './storageTarget';

// Pure contract only. Existing runtime routing does not use this module yet.
export type StorageMapping = {
  tenantId: string;
  databaseName: string;
  serverId?: string | null;
  mode?: string | null;
};

export function resolveStorageMapping(mapping: StorageMapping): StorageTarget {
  // Old rows remain dedicated on the original server. Partial new rows are
  // rejected rather than silently redirected to the original server.
  if (mapping.serverId == null && mapping.mode == null) {
    return legacyStorageTarget(mapping);
  }
  if (!mapping.serverId || !/^[a-z][a-z0-9_-]{0,62}$/.test(mapping.serverId)) {
    throw new Error('invalid_storage_server');
  }
  if (mapping.mode === 'dedicated') {
    legacyStorageTarget(mapping);
  } else if (mapping.mode === 'shared') {
    if (!/^btime_shared(?:_[a-z0-9]+)*$/.test(mapping.databaseName) || mapping.databaseName.length > 63) {
      throw new Error('invalid_shared_database');
    }
  } else {
    throw new Error('invalid_storage_mode');
  }
  return { serverId: mapping.serverId, databaseName: mapping.databaseName, mode: mapping.mode };
}
