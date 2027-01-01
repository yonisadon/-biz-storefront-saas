import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planNewTenantStorage } from '../src/storageProvisioningPlan';

const id = '12345678-1234-1234-1234-123456789abc';
const policy = { defaultServerId: 'primary', defaultMode: 'dedicated' as const, sharedDatabaseName: 'btime_shared' };

test('plans dedicated storage on the selected server', () => {
  assert.deepEqual(planNewTenantStorage(id, policy), {
    serverId: 'primary', databaseName: 'biz_123456781234123412341234', mode: 'dedicated',
  });
});

test('plans shared storage only when explicitly selected', () => {
  assert.deepEqual(
    planNewTenantStorage(id, { ...policy, defaultServerId: 'secondary', defaultMode: 'shared' }),
    { serverId: 'secondary', databaseName: 'btime_shared', mode: 'shared' },
  );
});

test('rejects invalid tenant and shared database names', () => {
  assert.throws(() => planNewTenantStorage('bad', policy), /invalid_tenant_id/);
  assert.throws(
    () => planNewTenantStorage(id, { ...policy, defaultMode: 'shared', sharedDatabaseName: 'postgres' }),
    /invalid_shared_database/,
  );
});
