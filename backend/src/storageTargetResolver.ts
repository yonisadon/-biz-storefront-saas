import type { Client } from 'pg';
import { adminServerConnectionString } from './storageAdminResolver';
export function runtimeCredentialsForTarget(
  serverId: string,
  environment: Record<string, string | undefined>,
): { username: 'app_runtime'; password: string } {
  const url = new URL(connectionStringForTarget(serverId, 'postgres', environment));
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (environment.NODE_ENV === 'test' && username !== 'app_runtime') {
    return { username: 'app_runtime', password: 'integration-runtime-only' };
  }
  if (username !== 'app_runtime' || !password || (password === 'CHANGE_ME_RUNTIME' && environment.NODE_ENV !== 'test')) {
    throw new Error('storage_runtime_url_must_use_app_runtime_with_a_configured_password');
  }
  return { username: 'app_runtime', password };
}

export function runtimeConnectionStringForTarget(
  serverId: string,
  databaseName: string,
  environment: Record<string, string | undefined>,
): string {
  const url = new URL(connectionStringForTarget(serverId, databaseName, environment));
  const credentials = runtimeCredentialsForTarget(serverId, environment);
  url.username = credentials.username;
  url.password = credentials.password;
  return url.toString();
}

// The tenant schema bootstraps a placeholder password only for first-time role
// creation. Replace it with the password from the server's runtime URL before
// marking a target ready; credentials are never persisted in Registry.
export async function configureTenantRuntimeRole(
  client: Pick<Client, 'query'>,
  serverId: string,
  environment: Record<string, string | undefined>,
): Promise<void> {
  const credentials = runtimeCredentialsForTarget(serverId, environment);
  const passwordLiteral = credentials.password.replace(/'/g, "''");
  await client.query(
    `ALTER ROLE app_runtime WITH LOGIN PASSWORD '${passwordLiteral}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
  );

  // app_superadmin is needed as a login only when the Registry connection itself
  // uses that role on this same PostgreSQL server. Otherwise disable login so
  // the tenant schema's bootstrap placeholder can never be used on this target.
  const envSuffix = serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const loginOverride = environment[`STORAGE_SERVER_${envSuffix}_APP_SUPERADMIN_LOGIN`];
  const registryConnection = environment.SUPERADMIN_DATABASE_URL
    ? new URL(environment.SUPERADMIN_DATABASE_URL)
    : null;
  const adminConnection = new URL(adminServerConnectionString(serverId, environment));
  const registryUsesAppSuperadmin = Boolean(
    registryConnection &&
    decodeURIComponent(registryConnection.username) === 'app_superadmin' &&
    registryConnection.hostname === adminConnection.hostname &&
    (registryConnection.port || '5432') === (adminConnection.port || '5432'),
  );
  const appSuperadminLoginRequired = loginOverride === 'true' ||
    (loginOverride !== 'false' && registryUsesAppSuperadmin);
  if (!appSuperadminLoginRequired) {
    await client.query(
      'ALTER ROLE app_superadmin NOLOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE',
    );
  }
}

export type StorageAssignmentRow = {
  storage_mode: string;
  assigned_by: string | null;
  database_name: string;
  server_id: string;
  lifecycle_state: string;
  schema_version: string | null;
  readiness_verified_at: string | Date | null;
  server_enabled: boolean;
};

export type ResolvedTenantStorage = {
  serverId: string;
  databaseName: string;
  connectionString: string;
  cacheKey: string;
};

export function expectedDedicatedDatabaseName(tenantId: string): string {
  return `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
}

export function isStorageAssignmentReady(row: StorageAssignmentRow | undefined): row is StorageAssignmentRow {
  return Boolean(row &&
    row.server_enabled === true &&
    row.lifecycle_state === 'ready' &&
    row.schema_version &&
    row.readiness_verified_at);
}

export function connectionStringForTarget(
  serverId: string,
  databaseName: string,
  environment: Record<string, string | undefined>,
): string {
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(serverId) ||
      !/^[a-z][a-z0-9_]{0,62}$/.test(databaseName)) {
    throw new Error('Invalid storage target identity');
  }
  const envKey = `STORAGE_SERVER_${serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_DATABASE_URL`;
  const configuredUrl = environment[envKey] ||
    (serverId === 'primary' ? environment.APP_DATABASE_URL : undefined);
  if (!configuredUrl) throw new Error('Storage server connection is not configured');
  const url = new URL(configuredUrl);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Unsupported database URL protocol');
  }
  url.pathname = `/${databaseName}`;
  return url.toString();
}

export function resolveReadyStorageAssignment(
  tenantId: string,
  row: StorageAssignmentRow,
  environment: Record<string, string | undefined>,
): ResolvedTenantStorage {
  if (!isStorageAssignmentReady(row)) throw new Error('Storage target is not ready');
  const mode = row.storage_mode;
  const validDatabase = mode === 'dedicated'
    ? row.database_name === expectedDedicatedDatabaseName(tenantId)
    : mode === 'shared' && /^btime_shared(?:_[a-z0-9]+)*$/.test(row.database_name);
  if (!validDatabase) throw new Error('Storage target does not match tenant/mode');
  runtimeCredentialsForTarget(row.server_id, environment);
  return {
    serverId: row.server_id,
    databaseName: row.database_name,
    connectionString: connectionStringForTarget(row.server_id, row.database_name, environment),
    cacheKey: `${row.server_id}:${row.database_name}`,
  };
}

export function resolveLegacyDedicatedStorage(
  tenantId: string,
  databaseName: unknown,
  environment: Record<string, string | undefined>,
): ResolvedTenantStorage {
  const expected = expectedDedicatedDatabaseName(tenantId);
  if (databaseName !== expected) throw new Error('Legacy tenant database mapping is invalid');
  runtimeCredentialsForTarget('primary', environment);
  return {
    serverId: 'primary',
    databaseName: expected,
    connectionString: connectionStringForTarget('primary', expected, environment),
    cacheKey: `primary:${expected}`,
  };
}

export function mayUseLegacyDedicatedFallback(
  row: Pick<StorageAssignmentRow, 'assigned_by'> | undefined,
): boolean {
  return !row || row.assigned_by === 'legacy-backfill';
}

export function isSafePrimaryDedicatedDeletionTarget(row: StorageAssignmentRow): boolean {
  return row.storage_mode === 'dedicated' &&
    row.server_id === 'primary' &&
    isStorageAssignmentReady(row);
}
