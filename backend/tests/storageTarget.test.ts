import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyStorageTarget, storagePoolKey } from '../src/storageTarget';

const tenantId = '01234567-89ab-cdef-0123-456789abcdef';
const databaseName = 'biz_0123456789abcdef01234567';

test('legacy mappings retain their dedicated location', () => {
  assert.deepEqual(legacyStorageTarget({ tenantId, databaseName }), {
    serverId: 'primary', databaseName, mode: 'dedicated',
  });
});

test('legacy mappings reject a different database', () => {
  assert.throws(() => legacyStorageTarget({ tenantId, databaseName: 'biz_ffffffffffffffffffffffff' }));
});

test('pool identity distinguishes servers and permits shared database reuse', () => {
  const target = { serverId: 'primary', databaseName: 'btime_shared', mode: 'shared' as const };
  assert.equal(storagePoolKey(target), storagePoolKey({ ...target }));
  assert.notEqual(storagePoolKey(target), storagePoolKey({ ...target, serverId: 'secondary' }));
});
