import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveStorageMapping } from '../src/storageMapping';

const tenantId = '01234567-89ab-cdef-0123-456789abcdef';
const databaseName = 'biz_0123456789abcdef01234567';

test('legacy mapping remains on primary dedicated database', () => {
  assert.deepEqual(resolveStorageMapping({ tenantId, databaseName }),
    { serverId: 'primary', databaseName, mode: 'dedicated' });
});

test('shared mappings can refer to the same database', () => {
  const location = { databaseName: 'btime_shared', serverId: 'secondary', mode: 'shared' };
  assert.deepEqual(resolveStorageMapping({ tenantId, ...location }),
    resolveStorageMapping({ tenantId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', ...location }));
});

test('incomplete and mismatched mappings fail rather than falling back', () => {
  assert.throws(() => resolveStorageMapping({ tenantId, databaseName, serverId: 'secondary' }));
  assert.throws(() => resolveStorageMapping({ tenantId, databaseName, mode: 'dedicated' }));
  assert.throws(() => resolveStorageMapping({ tenantId, databaseName: 'biz_ffffffffffffffffffffffff' }));
  assert.throws(() => resolveStorageMapping({ tenantId, databaseName, serverId: 'primary', mode: 'shared' }));
  assert.throws(() => resolveStorageMapping({ tenantId, databaseName, serverId: 'primary', mode: 'unknown' }));
});
