import assert from 'node:assert/strict';
import test from 'node:test';
import { groupTenantSchemaMigrationTargets } from '../src/tenantSchemaMigrationTargets';

const ready = {
  assignedBy: 'super_admin',
  storageMode: 'shared',
  serverId: 'secondary',
  targetDatabaseName: 'btime_shared_main',
  lifecycleState: 'ready',
  schemaVersion: '044',
  readinessVerifiedAt: '2026-12-28T00:00:00Z',
  serverEnabled: true,
};

test('groups multiple Shared tenants into one physical schema migration target', () => {
  const targets = groupTenantSchemaMigrationTargets([
    { tenantId: '11111111-1111-4111-8111-111111111111', ...ready },
    { tenantId: '22222222-2222-4222-8222-222222222222', ...ready },
  ]);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].serverId, 'secondary');
  assert.equal(targets[0].databaseName, 'btime_shared_main');
  assert.equal(targets[0].mode, 'shared');
  assert.deepEqual(targets[0].tenantIds, [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
  ]);
});

test('keeps Dedicated databases separate even on the same server', () => {
  const targets = groupTenantSchemaMigrationTargets([
    { tenantId: '11111111-1111-4111-8111-111111111111', assignedBy: 'admin', storageMode: 'dedicated', serverId: 'secondary', targetDatabaseName: 'biz_111111111111411181111111', lifecycleState: 'ready', schemaVersion: '044', readinessVerifiedAt: new Date(), serverEnabled: true },
    { tenantId: '22222222-2222-4222-8222-222222222222', assignedBy: 'admin', storageMode: 'dedicated', serverId: 'secondary', targetDatabaseName: 'biz_222222222222422282222222', lifecycleState: 'ready', schemaVersion: '044', readinessVerifiedAt: new Date(), serverEnabled: true },
  ]);
  assert.equal(targets.length, 2);
  assert.ok(targets.every((target) => target.mode === 'dedicated'));
});

test('keeps legacy mappings on primary Dedicated and groups by database', () => {
  const targets = groupTenantSchemaMigrationTargets([
    { tenantId: '11111111-1111-4111-8111-111111111111', legacyDatabaseName: 'biz_111111111111411181111111' },
  ]);
  assert.deepEqual(targets, [{
    serverId: 'primary',
    databaseName: 'biz_111111111111411181111111',
    mode: 'dedicated',
    tenantIds: ['11111111-1111-4111-8111-111111111111'],
  }]);
});

test('fails closed when a normalized assignment has no assigned_by actor', () => {
  assert.throws(() => groupTenantSchemaMigrationTargets([{
    tenantId: '11111111-1111-4111-8111-111111111111',
    hasAssignment: true,
    assignedBy: null,
    storageMode: 'dedicated',
    serverId: 'primary',
    targetDatabaseName: 'biz_111111111111411181111111',
    lifecycleState: 'ready',
    schemaVersion: '044',
    readinessVerifiedAt: '2026-12-28T00:00:00Z',
    serverEnabled: true,
    legacyDatabaseName: 'biz_111111111111411181111111',
  }]), /tenant_storage_assignment_actor_missing/);
});

test('fails closed for unready or invalid assignments', () => {
  assert.throws(() => groupTenantSchemaMigrationTargets([
    { tenantId: '11111111-1111-4111-8111-111111111111', ...ready, readinessVerifiedAt: null },
  ]), /tenant_storage_target_not_ready/);
  assert.throws(() => groupTenantSchemaMigrationTargets([
    { tenantId: '11111111-1111-4111-8111-111111111111', ...ready, targetDatabaseName: 'biz_other' },
  ]), /tenant_shared_database_invalid/);
});
