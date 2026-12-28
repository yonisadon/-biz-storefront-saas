import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';

const databaseUrl = process.env.STORAGE_INTEGRATION_DATABASE_URL;

test('Super Admin provisions Shared targets and preserves per-business storage overrides', {
  skip: !databaseUrl,
}, async () => {
  process.env.APP_DATABASE_URL = databaseUrl!;
  process.env.SUPERADMIN_DATABASE_URL = databaseUrl!;
  process.env.DATABASE_ADMIN_URL = databaseUrl!;
  process.env.MEDIA_BASE_URL = 'http://localhost:3000';
  process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
  process.env.DATABASE_SSL = 'false';
  process.env.NODE_ENV = 'test';
  process.env.SUPERADMIN_API_TOKEN = 's'.repeat(48);
  process.env.MANAGEMENT_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);

  const [{ buildServer }] = await Promise.all([import('../src/server')]);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const app = await buildServer();
  const headers = { authorization: `Bearer ${process.env.SUPERADMIN_API_TOKEN}` };

  try {
    await app.ready();

    const registered = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/servers',
      headers,
      payload: { server_id: 'primary', display_name: 'CI PostgreSQL', provider: 'postgres' },
    });
    assert.equal(registered.statusCode, 200, registered.body);
    assert.equal(JSON.parse(registered.body).connection_verified, true);

    const initialized = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/shared-target',
      headers,
      payload: { server_id: 'primary' },
    });
    assert.equal(initialized.statusCode, 200, initialized.body);
    const target = JSON.parse(initialized.body).target as {
      target_id: string; database_name: string; lifecycle_state: string;
    };
    assert.equal(target.database_name, 'btime_shared');
    assert.equal(target.lifecycle_state, 'ready');

    const targetRow = await pool.query(
      `SELECT lifecycle_state, schema_version, readiness_verified_at, is_default_shared
         FROM app.storage_targets WHERE target_id = $1`,
      [target.target_id],
    );
    assert.equal(targetRow.rowCount, 1);
    assert.equal(targetRow.rows[0].lifecycle_state, 'ready');
    assert.ok(targetRow.rows[0].schema_version);
    assert.ok(targetRow.rows[0].readiness_verified_at);
    assert.equal(targetRow.rows[0].is_default_shared, true);

    const sharedSlug = `shared-explicit-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const explicitShared = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: { name: 'Explicit Shared Integration', slug: sharedSlug, storage_mode: 'shared', storage_server_id: 'primary' },
    });
    assert.equal(explicitShared.statusCode, 201, explicitShared.body);
    const sharedBusiness = JSON.parse(explicitShared.body);

    const sharedAssignment = await pool.query(
      'SELECT storage_mode, target_id FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [sharedBusiness.id],
    );
    assert.equal(sharedAssignment.rows[0]?.storage_mode, 'shared');
    assert.equal(sharedAssignment.rows[0]?.target_id, target.target_id);
    const legacyMapping = await pool.query(
      'SELECT 1 FROM app.tenant_databases WHERE tenant_id = $1',
      [sharedBusiness.id],
    );
    assert.equal(legacyMapping.rowCount, 0, 'new Shared businesses must not create legacy Dedicated mappings');

    const sharedDbUrl = new URL(databaseUrl!);
    sharedDbUrl.pathname = '/btime_shared';
    const sharedDb = new pg.Client({ connectionString: sharedDbUrl.toString() });
    await sharedDb.connect();
    try {
      const row = await sharedDb.query(
        'SELECT id, slug FROM public.businesses WHERE id = $1',
        [sharedBusiness.id],
      );
      assert.equal(row.rowCount, 1);
      assert.equal(row.rows[0].slug, sharedSlug);
    } finally {
      await sharedDb.end();
    }

    const policyBefore = await pool.query(
      'SELECT default_mode FROM app.storage_default_policy WHERE policy_id = 1',
    );
    assert.equal(policyBefore.rows[0]?.default_mode, 'dedicated',
      'an explicit per-business Shared choice must not change the global default');

    const savedPolicy = await app.inject({
      method: 'PUT',
      url: '/api/admin/storage/default-policy',
      headers,
      payload: { default_mode: 'shared', default_server_id: 'primary', default_shared_target_id: target.target_id },
    });
    assert.equal(savedPolicy.statusCode, 200, savedPolicy.body);

    const inheritedSlug = `shared-default-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const inherited = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: { name: 'Default Shared Integration', slug: inheritedSlug },
    });
    assert.equal(inherited.statusCode, 201, inherited.body);
    const inheritedBusiness = JSON.parse(inherited.body);
    const inheritedAssignment = await pool.query(
      'SELECT storage_mode, target_id FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [inheritedBusiness.id],
    );
    assert.equal(inheritedAssignment.rows[0]?.storage_mode, 'shared');
    assert.equal(inheritedAssignment.rows[0]?.target_id, target.target_id);

    const dedicatedSlug = `dedicated-override-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const explicitDedicated = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: { name: 'Dedicated Override Integration', slug: dedicatedSlug, storage_mode: 'dedicated', storage_server_id: 'primary' },
    });
    assert.equal(explicitDedicated.statusCode, 201, explicitDedicated.body);
    const dedicatedBusiness = JSON.parse(explicitDedicated.body);
    const dedicatedAssignment = await pool.query(
      'SELECT storage_mode, target_id FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [dedicatedBusiness.id],
    );
    assert.equal(dedicatedAssignment.rows[0]?.storage_mode, 'dedicated');
    const policyAfterOverride = await pool.query(
      'SELECT default_mode, default_shared_target_id FROM app.storage_default_policy WHERE policy_id = 1',
    );
    assert.equal(policyAfterOverride.rows[0]?.default_mode, 'shared');
    assert.equal(policyAfterOverride.rows[0]?.default_shared_target_id, target.target_id,
      'a per-business Dedicated override must not change the persisted Shared default');
  } finally {
    await app.close();
    await pool.end();
  }
});
