import pg from 'pg';
import { env } from './config';
import { HttpError } from './errors';

// The central database is the tenant registry only. Tenant data must never
// fall back to this pool when a dedicated database mapping is missing.
export const pool = new pg.Pool({
  connectionString: env.APP_DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 5_000,
  ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
});

pool.on('error', (err) => console.error('pg registry pool error', err));

const TRANSIENT_CONNECTION_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  'EAI_AGAIN', '57P01', '57P02', '57P03', '08000', '08001', '08003', '08006',
]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function retryTransientConnection<T>(operation: () => Promise<T>, label: string): Promise<T> {
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await operation();
      if (attempt > 1) console.info('PostgreSQL connection recovered for ' + label + ' after ' + attempt + ' attempts.');
      return result;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (!code || !TRANSIENT_CONNECTION_CODES.has(code) || attempt === maxAttempts) {
        console.error('PostgreSQL connection failed for ' + label + ' (attempt ' + attempt + '/' + maxAttempts + '; code ' + (code ?? 'unknown') + ').');
        throw error;
      }
      const delayMs = Math.min(250 * (2 ** (attempt - 1)), 3000);
      console.warn('PostgreSQL is not ready for ' + label + ' (attempt ' + attempt + '/' + maxAttempts + '; code ' + code + '); retrying in ' + delayMs + 'ms.');
      await sleep(delayMs);
    }
  }
  throw new Error('PostgreSQL connection did not become available for ' + label + '.');
}

export function connectRegistryWithRetry(): Promise<pg.PoolClient> {
  return retryTransientConnection(() => pool.connect(), 'registry database connection');
}

// The Super Admin credential is reserved for central Registry control-plane
// writes (for example, the durable business-sync recovery ledger). Never use it
// to connect to a tenant database.
export function connectSuperAdminRegistryWithRetry(): Promise<pg.Client> {
  if (!env.SUPERADMIN_DATABASE_URL) {
    throw new HttpError(503, 'superadmin_registry_unavailable');
  }
  return retryTransientConnection(async () => {
    const client = new pg.Client({
      connectionString: env.SUPERADMIN_DATABASE_URL,
      connectionTimeoutMillis: 5_000,
      ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      throw error;
    }
  }, 'Super Admin Registry connection');
}

// A successful TCP connection does not always mean a sleeping PostgreSQL service
// is ready to execute SQL. Use this for long-lived worker/relay clients whose
// first statement would otherwise fail outside the retry wrapper.
export function connectRegistryReadyWithRetry(): Promise<pg.PoolClient> {
  return retryTransientConnection(async () => {
    const client = await pool.connect();
    try {
      await client.query('SELECT 1');
      return client;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }, 'registry database readiness');
}

export function queryRegistryWithRetry(queryText: string, values: any[] = []) {
  return retryTransientConnection(() => pool.query(queryText, values), 'registry database query');
}

type TenantPoolEntry = { pool: pg.Pool; lastUsedAt: number; inUse: number };
const tenantPools = new Map<string, TenantPoolEntry>();
const MAX_TENANT_POOLS = 100;

// Keep the pool cache bounded without interrupting requests. Entries are marked
// in-use before being returned to callers; only fully idle, unreferenced pools
// are eligible for least-recently-used eviction.
function evictIdleTenantPools() {
  if (tenantPools.size <= MAX_TENANT_POOLS) return;
  const candidates = [...tenantPools.entries()]
    .filter(([, entry]) => entry.inUse === 0 &&
      entry.pool.totalCount === entry.pool.idleCount &&
      entry.pool.waitingCount === 0)
    .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
  for (const [poolKey, entry] of candidates) {
    if (tenantPools.size <= MAX_TENANT_POOLS) break;
    if (tenantPools.get(poolKey) !== entry || entry.inUse !== 0 ||
        entry.pool.totalCount !== entry.pool.idleCount || entry.pool.waitingCount !== 0) continue;
    tenantPools.delete(databaseName);
    void entry.pool.end().catch((err) => console.warn('pg idle tenant pool eviction failed', err));
  }
}

type ResolvedTenantStorage = {
  serverId: string;
  databaseName: string;
  connectionString: string;
  cacheKey: string;
};

function expectedDedicatedDatabaseName(tenantId: string) {
  return `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
}

function connectionStringForTarget(serverId: string, databaseName: string): string {
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(serverId)) {
    throw new HttpError(503, 'tenant_database_unavailable');
  }
  const envKey = `STORAGE_SERVER_${serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_DATABASE_URL`;
  const configuredUrl = process.env[envKey] || (serverId === 'primary' ? env.APP_DATABASE_URL : undefined);
  if (!configuredUrl) throw new HttpError(503, 'tenant_database_unavailable');
  try {
    const url = new URL(configuredUrl);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
      throw new Error('Unsupported database URL protocol');
    }
    url.pathname = `/${databaseName}`;
    return url.toString();
  } catch {
    throw new HttpError(503, 'tenant_database_unavailable');
  }
}

function legacyTenantStorage(tenantId: string, databaseName: unknown): ResolvedTenantStorage {
  const expected = expectedDedicatedDatabaseName(tenantId);
  if (databaseName !== expected) throw new HttpError(503, 'tenant_database_unavailable');
  return {
    serverId: 'primary',
    databaseName: expected,
    connectionString: connectionStringForTarget('primary', expected),
    cacheKey: `primary:${expected}`,
  };
}

/**
 * Resolves a tenant against the normalized storage catalog when an assignment
 * is fully ready. The migration-044 legacy-backfill rows intentionally remain
 * unready; those continue through the exact legacy mapping without changing
 * existing traffic. Missing migration-044 tables also retain legacy behavior.
 * Any non-legacy assignment that is disabled, unready, malformed or lacks a
 * server-side connection URL fails closed.
 */
async function poolForTenant(tenantId: string): Promise<TenantPoolEntry> {
  let resolved: ResolvedTenantStorage | undefined;
  let assignment: any;
  try {
    const result = await retryTransientConnection(
      () => pool.query(
        `SELECT a.storage_mode, a.assigned_by, t.database_name, t.server_id,
                t.lifecycle_state, t.schema_version, t.readiness_verified_at,
                s.enabled AS server_enabled
           FROM app.tenant_storage_assignments a
           JOIN app.storage_targets t ON t.target_id = a.target_id
           JOIN app.storage_servers s ON s.server_id = t.server_id
          WHERE a.tenant_id = $1`,
        [tenantId],
      ),
      'tenant storage assignment lookup',
    );
    assignment = result.rows[0];
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== '42P01' && code !== '3F000') throw err;
  }

  const isReady = assignment &&
    assignment.server_enabled === true &&
    assignment.lifecycle_state === 'ready' &&
    Boolean(assignment.schema_version) &&
    Boolean(assignment.readiness_verified_at);

  if (isReady) {
    const mode = assignment.storage_mode;
    const databaseName = assignment.database_name;
    const serverId = assignment.server_id;
    const validDatabase = mode === 'dedicated'
      ? databaseName === expectedDedicatedDatabaseName(tenantId)
      : mode === 'shared' && typeof databaseName === 'string' &&
        /^btime_shared(?:_[a-z0-9]+)*$/.test(databaseName);
    if (!validDatabase || typeof serverId !== 'string') {
      throw new HttpError(503, 'tenant_database_unavailable');
    }
    resolved = {
      serverId,
      databaseName,
      connectionString: connectionStringForTarget(serverId, databaseName),
      cacheKey: `${serverId}:${databaseName}`,
    };
  } else if (assignment && assignment.assigned_by !== 'legacy-backfill') {
    // Never fall back from an explicitly provisioned/moved assignment.
    throw new HttpError(503, 'tenant_database_unavailable');
  }

  if (!resolved) {
    let legacyDatabaseName: unknown;
    try {
      const legacy = await retryTransientConnection(
        () => pool.query('SELECT database_name FROM app.tenant_databases WHERE tenant_id = $1', [tenantId]),
        'legacy tenant registry lookup',
      );
      legacyDatabaseName = legacy.rows[0]?.database_name;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === '42P01' || code === '3F000') {
        throw new HttpError(503, 'tenant_database_unavailable');
      }
      throw err;
    }
    resolved = legacyTenantStorage(tenantId, legacyDatabaseName);
  }

  const existing = tenantPools.get(resolved.cacheKey);
  if (existing) {
    existing.inUse++;
    existing.lastUsedAt = Date.now();
    return existing;
  }

  const tenantPool = new pg.Pool({
    connectionString: resolved.connectionString,
    max: 2,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });
  tenantPool.on('error', (err) => console.error('pg tenant pool error', err));
  const entry: TenantPoolEntry = { pool: tenantPool, lastUsedAt: Date.now(), inUse: 1 };
  tenantPools.set(resolved.cacheKey, entry);
  evictIdleTenantPools();
  return entry;
}

export async function closeTenantPools(): Promise<void> {
  await Promise.all([...tenantPools.values()].map((entry) => entry.pool.end()));
  tenantPools.clear();
}

/**
 * Runs fn inside a transaction with app.current_tenant bound LOCALLY
 * (set_config(..., true)), so the value dies at COMMIT/ROLLBACK and can
 * never leak to another request through the pool.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (db: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const selectedEntry = await poolForTenant(tenantId);
  const selectedPool = selectedEntry.pool;
  try {
    // A sleeping PostgreSQL service can accept a pool connection before it is
    // ready to execute the first statement. Retry transaction initialization,
    // but never replay the caller's transaction after its callback has started.
    const client = await retryTransientConnection(async () => {
      const connectedClient = await selectedPool.connect();
      try {
        await connectedClient.query('BEGIN');
        await connectedClient.query(
          "SELECT set_config('app.current_tenant', $1, true), set_config('statement_timeout', '5000', true)",
          [tenantId],
        );
        return connectedClient;
      } catch (error) {
        // Destroy a connection whose transaction setup failed; it may be in an
        // aborted or uncertain transaction state and must not return to the pool.
        connectedClient.release(true);
        throw error;
      }
    }, 'tenant transaction initialization');
    try {
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  } finally {
    selectedEntry.inUse--;
    selectedEntry.lastUsedAt = Date.now();
    evictIdleTenantPools();
  }
}
