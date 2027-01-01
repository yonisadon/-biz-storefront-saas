import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTenantStorageKey } from '../src/tenantStorageKeys';

const tenantA = '01234567-89ab-cdef-0123-456789abcdef';
const tenantB = '11234567-89ab-cdef-0123-456789abcdef';
const asset = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

test('accepts only canonical main and Open Graph media keys for the requested tenant', () => {
  assert.equal(isTenantStorageKey(tenantA, tenantA + '/' + asset + '.jpg'), true);
  assert.equal(isTenantStorageKey(tenantA, tenantA + '/' + asset + '.og.jpg'), true);
});

test('rejects another tenant prefix and malformed/path-traversal keys', () => {
  assert.equal(isTenantStorageKey(tenantA, tenantB + '/' + asset + '.jpg'), false);
  assert.equal(isTenantStorageKey(tenantA, tenantA + '/../' + asset + '.jpg'), false);
  assert.equal(isTenantStorageKey(tenantA, tenantA + '/' + asset + '.png'), false);
  assert.equal(isTenantStorageKey('not-a-tenant', tenantA + '/' + asset + '.jpg'), false);
  assert.equal(isTenantStorageKey(tenantA, null), false);
});
