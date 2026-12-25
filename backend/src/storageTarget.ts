// Storage location contract. Not connected to live routing until the registry
// migration and provisioning changes are ready together.
export type StorageMode = 'shared' | 'dedicated';

export type StorageTarget = {
  serverId: string;
  databaseName: string;
  mode: StorageMode;
};

export type LegacyStorageMapping = {
  tenantId: string;
  databaseName: string;
};

export function legacyStorageTarget(mapping: LegacyStorageMapping): StorageTarget {
  const expected = `biz_${mapping.tenantId.replace(/-/g, '').slice(0, 24)}`;
  if (!/^biz_[a-f0-9]{24}$/.test(expected) || mapping.databaseName !== expected) {
    throw new Error('invalid_legacy_storage_mapping');
  }
  return { serverId: 'primary', databaseName: mapping.databaseName, mode: 'dedicated' };
}

// Pool identity includes the server as well as the database. The server ID
// refers to configuration, not a connection string or a credential.
export function storagePoolKey(target: StorageTarget): string {
  return JSON.stringify([target.serverId, target.databaseName]);
}
