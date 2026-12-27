import test from 'node:test';
import assert from 'node:assert/strict';
import { adminConnectionStringForTarget, adminServerConnectionString } from '../src/storageAdminResolver';

test('primary target retains the existing Railway admin connection behavior', () => {
  const result = adminConnectionStringForTarget('primary', 'biz_123456781234123412341234', {
    DATABASE_ADMIN_URL: 'postgresql://admin:secret@primary.example:5432/railway?sslmode=require',
  });
  const url = new URL(result);
  assert.equal(url.hostname, 'primary.example');
  assert.equal(url.pathname, '/biz_123456781234123412341234');
  assert.equal(url.searchParams.get('sslmode'), 'require');
});

test('secondary target uses only its own server-side admin URL', () => {
  const result = adminConnectionStringForTarget('secondary-1', 'btime_shared', {
    DATABASE_ADMIN_URL: 'postgresql://admin:secret@primary.example:5432/railway',
    STORAGE_SERVER_SECONDARY_1_ADMIN_DATABASE_URL: 'postgresql://admin2:secret@secondary.example:5432/postgres',
  });
  const url = new URL(result);
  assert.equal(url.hostname, 'secondary.example');
  assert.equal(url.pathname, '/btime_shared');
});

test('secondary target never falls back to primary admin credentials', () => {
  assert.throws(() => adminConnectionStringForTarget('secondary', 'btime_shared', {
    DATABASE_ADMIN_URL: 'postgresql://admin:secret@primary.example:5432/railway',
  }), /not configured/);
});

test('rejects unsafe identifiers and non-PostgreSQL connection URLs', () => {
  assert.throws(() => adminConnectionStringForTarget('secondary;drop', 'btime_shared', {
    STORAGE_SERVER_SECONDARY_DROP_ADMIN_DATABASE_URL: 'postgresql://admin:secret@secondary.example:5432/postgres',
  }), /Invalid storage target identity/);
  assert.throws(() => adminConnectionStringForTarget('primary', 'biz_123456781234123412341234', {
    DATABASE_ADMIN_URL: 'https://example.test/database',
  }), /Unsupported database admin URL protocol/);
});

test('server-level admin connection preserves the configured maintenance database for CREATE DATABASE', () => {
  const result = adminServerConnectionString('secondary-1', {
    DATABASE_ADMIN_URL: 'postgresql://admin:secret@primary.example:5432/railway',
    STORAGE_SERVER_SECONDARY_1_ADMIN_DATABASE_URL: 'postgresql://admin2:secret@secondary.example:5432/railway',
  });
  const url = new URL(result);
  assert.equal(url.hostname, 'secondary.example');
  assert.equal(url.pathname, '/railway');
});
