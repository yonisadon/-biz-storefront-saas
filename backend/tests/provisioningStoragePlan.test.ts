import test from 'node:test';
import assert from 'node:assert/strict';
import type { Client } from 'pg';
import { planProvisioningStorage, validateProvisioningStorageConfiguration } from '../src/provisioningStoragePlan';

function registry(responses: { rowCount: number; rows: unknown[] }[]) {
  const calls: unknown[][] = [];
  const client = {
    query: async (sql: string, values: unknown[]) => {
      calls.push([sql, values]);
      const result = responses.shift();
      if (!result) throw new Error('unexpected query');
      return result;
    },
  };
  return { client: client as unknown as Client, calls };
}

test('Dedicated planning selects only the requested enabled server', async () => {
  const { client, calls } = registry([{ rowCount: 1, rows: [{ server_id: 'external' }] }]);
  assert.deepEqual(await planProvisioningStorage(client, { mode: 'dedicated', serverId: 'external' }),
    { mode: 'dedicated', serverId: 'external' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], ['external']);
});

test('Shared planning resolves the designated ready target on the selected server', async () => {
  const { client } = registry([
    { rowCount: 1, rows: [{ server_id: 'external' }] },
    { rowCount: 1, rows: [{ target_id: 'target', database_name: 'btime_shared', schema_version: '1' }] },
  ]);
  assert.deepEqual(await planProvisioningStorage(client, { mode: 'shared', serverId: 'external' }),
    { mode: 'shared', serverId: 'external', targetId: 'target', databaseName: 'btime_shared', schemaVersion: '1' });
});

test('planning fails without an enabled server or a ready Shared target', async () => {
  await assert.rejects(planProvisioningStorage(registry([{ rowCount: 0, rows: [] }]).client,
    { mode: 'dedicated', serverId: 'external' }), /storage_server_not_enabled/);
  await assert.rejects(planProvisioningStorage(registry([
    { rowCount: 1, rows: [{ server_id: 'external' }] }, { rowCount: 0, rows: [] },
  ]).client, { mode: 'shared', serverId: 'external' }), /shared_target_not_ready/);
});

test('configuration validation requires both server-specific connection URLs', () => {
  const plan = { mode: 'dedicated' as const, serverId: 'external' };
  assert.throws(() => validateProvisioningStorageConfiguration(plan, {
    DATABASE_ADMIN_URL: 'postgresql://admin@primary.example/postgres',
    APP_DATABASE_URL: 'postgresql://runtime@primary.example/postgres',
  }), /not configured/);
  assert.throws(() => validateProvisioningStorageConfiguration(plan, {
    STORAGE_SERVER_EXTERNAL_ADMIN_DATABASE_URL: 'postgresql://admin@external.example/postgres',
  }), /not configured/);
  assert.doesNotThrow(() => validateProvisioningStorageConfiguration(plan, {
    STORAGE_SERVER_EXTERNAL_ADMIN_DATABASE_URL: 'postgresql://admin@external.example/postgres',
    STORAGE_SERVER_EXTERNAL_DATABASE_URL: 'postgresql://runtime@external.example/postgres',
  }));
});
