import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isStorageAssignmentReady,
  isSafePrimaryDedicatedDeletionTarget,
  mayUseLegacyDedicatedFallback,
  resolveLegacyDedicatedStorage,
  resolveReadyStorageAssignment,
  type StorageAssignmentRow,
} from '../src/storageTargetResolver';

const tenantId = '12345678-1234-1234-1234-123456789abc';
const dedicatedName = 'biz_123456781234123412341234';

function assignment(overrides: Partial<StorageAssignmentRow> = {}): StorageAssignmentRow {
  return {
    storage_mode: 'dedicated',
    assigned_by: 'provision-operation',
    database_name: dedicatedName,
    server_id: 'primary',
    lifecycle_state: 'ready',
    schema_version: '044',
    readiness_verified_at: '2026-12-27T00:00:00.000Z',
    server_enabled: true,
    ...overrides,
  };
}

test('ready Dedicated assignment preserves the primary connection and tenant-specific pool key', () => {
  const resolved = resolveReadyStorageAssignment(tenantId, assignment(), {
    APP_DATABASE_URL: 'postgresql://user:pass@primary.example:5432/registry?sslmode=require',
  });
  assert.equal(resolved.databaseName, dedicatedName);
  assert.equal(resolved.cacheKey, `primary:${dedicatedName}`);
  const url = new URL(resolved.connectionString);
  assert.equal(url.hostname, 'primary.example');
  assert.equal(url.pathname, `/${dedicatedName}`);
  assert.equal(url.searchParams.get('sslmode'), 'require');
});

test('Shared assignment resolves to its configured physical server and shares its pool key', () => {
  const resolved = resolveReadyStorageAssignment(tenantId, assignment({
    storage_mode: 'shared',
    database_name: 'btime_shared_eu',
    server_id: 'secondary-1',
  }), {
    APP_DATABASE_URL: 'postgresql://registry:secret@primary.example:5432/registry',
    STORAGE_SERVER_SECONDARY_1_DATABASE_URL: 'postgres://runtime:secret@secondary.example:5432/postgres',
  });
  assert.equal(resolved.cacheKey, 'secondary-1:btime_shared_eu');
  const url = new URL(resolved.connectionString);
  assert.equal(url.hostname, 'secondary.example');
  assert.equal(url.pathname, '/btime_shared_eu');
});

test('non-ready or disabled targets are not eligible for runtime routing', () => {
  assert.equal(isStorageAssignmentReady(assignment({ lifecycle_state: 'provisioning' })), false);
  assert.equal(isStorageAssignmentReady(assignment({ server_enabled: false })), false);
  assert.equal(isStorageAssignmentReady(assignment({ readiness_verified_at: null })), false);
});

test('Dedicated assignment cannot point at another tenant database', () => {
  assert.throws(
    () => resolveReadyStorageAssignment(tenantId, assignment({ database_name: 'biz_aaaaaaaaaaaaaaaaaaaaaaaa' }), {
      APP_DATABASE_URL: 'postgresql://user:pass@primary.example:5432/registry',
    }),
    /does not match tenant/,
  );
});

test('non-primary server without its Railway-side URL fails closed', () => {
  assert.throws(
    () => resolveReadyStorageAssignment(tenantId, assignment({
      storage_mode: 'shared',
      database_name: 'btime_shared',
      server_id: 'secondary',
    }), { APP_DATABASE_URL: 'postgresql://user:pass@primary.example:5432/registry' }),
    /not configured/,
  );
});

test('legacy mapping remains Dedicated on primary and validates tenant identity', () => {
  const resolved = resolveLegacyDedicatedStorage(tenantId, dedicatedName, {
    APP_DATABASE_URL: 'postgresql://user:pass@primary.example:5432/registry',
  });
  assert.equal(resolved.cacheKey, `primary:${dedicatedName}`);
  assert.throws(() => resolveLegacyDedicatedStorage(tenantId, 'biz_other_tenant', {
    APP_DATABASE_URL: 'postgresql://user:pass@primary.example:5432/registry',
  }), /mapping is invalid/);
});

test('legacy fallback is limited to missing migration metadata or explicit legacy-backfill rows', () => {
  assert.equal(mayUseLegacyDedicatedFallback(undefined), true);
  assert.equal(mayUseLegacyDedicatedFallback({ assigned_by: 'legacy-backfill' }), true);
  assert.equal(mayUseLegacyDedicatedFallback({ assigned_by: 'provision-operation' }), false);
  assert.equal(mayUseLegacyDedicatedFallback({ assigned_by: 'admin' }), false);
});

test('physical database deletion is allowed only for a ready Dedicated target on primary', () => {
  assert.equal(isSafePrimaryDedicatedDeletionTarget(assignment()), true);
  assert.equal(isSafePrimaryDedicatedDeletionTarget(assignment({
    storage_mode: 'shared',
    database_name: 'btime_shared',
  })), false);
  assert.equal(isSafePrimaryDedicatedDeletionTarget(assignment({ server_id: 'secondary' })), false);
  assert.equal(isSafePrimaryDedicatedDeletionTarget(assignment({ lifecycle_state: 'provisioning' })), false);
  assert.equal(isSafePrimaryDedicatedDeletionTarget(assignment({ server_enabled: false })), false);
});
