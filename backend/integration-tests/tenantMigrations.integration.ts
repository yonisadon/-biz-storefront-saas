import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { applyTenantMigrations } from '../src/tenantMigrations';

test('tenant schema migrations serialize per physical database and release locks after failure', async () => {
  const adminUrlValue = process.env.DATABASE_ADMIN_URL;
  assert.ok(adminUrlValue, 'DATABASE_ADMIN_URL is required for the disposable migration-lock test');
  const adminUrl = new URL(adminUrlValue);
  const databaseName = 'btime_migration_lock_' + randomUUID().replace(/-/g, '').slice(0, 12);
  const tenantUrl = new URL(adminUrlValue);
  tenantUrl.pathname = '/' + databaseName;
  const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
  const admin = new pg.Client({ connectionString: adminUrl.toString(), ssl });
  const first = new pg.Client({ connectionString: tenantUrl.toString(), ssl });
  const second = new pg.Client({ connectionString: tenantUrl.toString(), ssl });
  const migrationsDir = mkdtempSync(join(tmpdir(), 'btime-tenant-migrations-'));
  const migrationPath = join(migrationsDir, 'tenant-001-lock-probe.sql');

  await admin.connect();
  try {
    await admin.query('CREATE DATABASE "' + databaseName + '"');
    await Promise.all([first.connect(), second.connect()]);

    writeFileSync(
      migrationPath,
      'CREATE TABLE public.migration_lock_probe (id integer PRIMARY KEY); SELECT 1 / 0;',
      'utf8',
    );
    await assert.rejects(
      applyTenantMigrations(first, migrationsDir),
      /Tenant migration tenant-001-lock-probe\.sql failed/,
    );

    // The failed migration must roll back and release its session lock. Two
    // independent connections then race to apply the corrected migration.
    writeFileSync(
      migrationPath,
      `CREATE TABLE public.migration_lock_probe (id integer PRIMARY KEY);
       INSERT INTO public.migration_lock_probe (id) VALUES (1);
       SELECT pg_sleep(0.5);`,
      'utf8',
    );
    const results = await Promise.all([
      applyTenantMigrations(first, migrationsDir),
      applyTenantMigrations(second, migrationsDir),
    ]);
    assert.equal(results.reduce((count, applied) => count + applied.length, 0), 1,
      'exactly one concurrent migration runner must apply the pending migration');

    const [probe, ledger] = await Promise.all([
      first.query('SELECT count(*)::int AS n FROM public.migration_lock_probe'),
      first.query('SELECT count(*)::int AS n FROM public.tenant_schema_migrations WHERE version = $1', ['tenant-001-lock-probe.sql']),
    ]);
    assert.equal(probe.rows[0].n, 1, 'the migration side effect must occur exactly once');
    assert.equal(ledger.rows[0].n, 1, 'the migration ledger must contain exactly one version row');
  } finally {
    await Promise.all([first.end().catch(() => {}), second.end().catch(() => {})]);
    await admin.query('DROP DATABASE IF EXISTS "' + databaseName + '" WITH (FORCE)').catch(() => {});
    await admin.end().catch(() => {});
    rmSync(migrationsDir, { recursive: true, force: true });
  }
});
