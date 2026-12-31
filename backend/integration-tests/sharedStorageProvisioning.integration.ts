import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';

const databaseUrl = process.env.STORAGE_INTEGRATION_DATABASE_URL;
const secondaryEndpoint = process.env.STORAGE_INTEGRATION_SECONDARY_DATABASE_URL?.trim();
const secondaryDatabaseUrl = secondaryEndpoint || databaseUrl;
const primaryRuntimeDatabaseUrl = process.env.STORAGE_INTEGRATION_RUNTIME_DATABASE_URL?.trim() || databaseUrl;
const secondaryRuntimeDatabaseUrl = process.env.STORAGE_INTEGRATION_SECONDARY_RUNTIME_DATABASE_URL?.trim() || secondaryDatabaseUrl;
const hasDistinctSecondaryEndpoint = Boolean(secondaryEndpoint);

test('Super Admin provisions Shared targets and preserves per-business storage overrides', {
  skip: !databaseUrl,
}, async () => {
  process.env.APP_DATABASE_URL = databaseUrl!;
  process.env.SUPERADMIN_DATABASE_URL = databaseUrl!;
  process.env.DATABASE_ADMIN_URL = databaseUrl!;
  process.env.STORAGE_SERVER_PRIMARY_ADMIN_DATABASE_URL = databaseUrl!;
  process.env.STORAGE_SERVER_PRIMARY_DATABASE_URL = primaryRuntimeDatabaseUrl!;
  process.env.STORAGE_SERVER_SECONDARY_ADMIN_DATABASE_URL = secondaryDatabaseUrl!;
  process.env.STORAGE_SERVER_SECONDARY_DATABASE_URL = secondaryRuntimeDatabaseUrl!;
  process.env.MEDIA_BASE_URL = 'http://localhost:3000';
  process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
  process.env.DATABASE_SSL = 'false';
  process.env.NODE_ENV = 'test';
  process.env.SUPERADMIN_API_TOKEN = 's'.repeat(48);
  process.env.MANAGEMENT_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = 'b'.repeat(64);
  process.env.CUSTOMER_PII_SEARCH_HMAC_KEY = 'c'.repeat(64);

  const [{ buildServer }] = await Promise.all([import('../src/server')]);
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const secondaryPool = new pg.Pool({ connectionString: secondaryDatabaseUrl! });
  const app = await buildServer();
  const headers = { authorization: `Bearer ${process.env.SUPERADMIN_API_TOKEN}` };

  try {
    await app.ready();
    if (hasDistinctSecondaryEndpoint) {
      const [primaryIdentity, secondaryIdentity] = await Promise.all([
        pool.query('SELECT system_identifier::text AS system_identifier FROM pg_control_system()'),
        secondaryPool.query('SELECT system_identifier::text AS system_identifier FROM pg_control_system()'),
      ]);
      assert.notEqual(primaryIdentity.rows[0]?.system_identifier, secondaryIdentity.rows[0]?.system_identifier,
        'STORAGE_INTEGRATION_SECONDARY_DATABASE_URL must point to a distinct PostgreSQL cluster, not an alias of the primary endpoint');
    }
    // The fixture starts with a Dedicated policy; remove it to verify that
    // first Shared-target readiness bootstraps Shared only when no policy exists.
    await pool.query('DELETE FROM app.storage_default_policy WHERE policy_id = 1');

    const registered = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/servers',
      headers,
      payload: { server_id: 'primary', display_name: 'CI PostgreSQL', provider: 'postgres' },
    });
    assert.equal(registered.statusCode, 200, registered.body);
    assert.equal(JSON.parse(registered.body).admin_connection_verified, true);
    assert.equal(JSON.parse(registered.body).runtime_url_configured, true);

    const secondaryRegistered = await app.inject({
      method: 'POST',
      url: '/api/admin/storage/servers',
      headers,
      payload: { server_id: 'secondary', display_name: 'Secondary CI PostgreSQL', provider: 'postgres' },
    });
    assert.equal(secondaryRegistered.statusCode, 200, secondaryRegistered.body);

    const serverSecretReferences = await pool.query(
      'SELECT server_id, secret_reference FROM app.storage_servers WHERE server_id IN ($1, $2) ORDER BY server_id',
      ['primary', 'secondary'],
    );
    assert.equal(serverSecretReferences.rowCount, 2);
    assert.equal(serverSecretReferences.rows.find((row) => row.server_id === 'primary')?.secret_reference,
      'env:STORAGE_SERVER_PRIMARY_ADMIN_DATABASE_URL');
    assert.equal(serverSecretReferences.rows.find((row) => row.server_id === 'secondary')?.secret_reference,
      'env:STORAGE_SERVER_SECONDARY_ADMIN_DATABASE_URL');
    assert.ok(serverSecretReferences.rows.every((row) => !String(row.secret_reference).includes('postgres://')),
      'Registry stores secret references, never connection strings');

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

    const bootstrappedPolicy = await pool.query(
      'SELECT default_mode, default_server_id, default_shared_target_id FROM app.storage_default_policy WHERE policy_id = 1',
    );
    assert.equal(bootstrappedPolicy.rows[0]?.default_mode, 'shared');
    assert.equal(bootstrappedPolicy.rows[0]?.default_server_id, 'primary');
    assert.equal(bootstrappedPolicy.rows[0]?.default_shared_target_id, target.target_id);

    const switchToDedicated = await app.inject({
      method: 'PUT',
      url: '/api/admin/storage/default-policy',
      headers,
      payload: { default_mode: 'dedicated', default_server_id: 'primary', default_shared_target_id: null },
    });
    assert.equal(switchToDedicated.statusCode, 200, switchToDedicated.body);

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

    // Exercise the independent owner self-signup provisioning flow against the
    // persisted Shared default; it must not use the Super Admin creation route.
    const ownerId = randomUUID();
    const ownerEmail = `shared-owner-${ownerId.slice(0, 8)}@example.test`;
    const ownerPhone = '+972501234567';
    await pool.query(
      `INSERT INTO public.platform_users
         (id, email, phone, password_hash, email_verified_at)
       VALUES ($1, $2, $3, $4, now())`,
      [ownerId, ownerEmail, ownerPhone, randomUUID().replace(/-/g, '').padEnd(64, 'a')],
    );
    const { provisionBusinessForOwner } = await import('../src/provisioning');
    const ownerSlug = `owner-shared-${ownerId.replace(/-/g, '').slice(0, 12)}`;
    const ownerBusiness = await provisionBusinessForOwner(
      { id: ownerId, email: ownerEmail, phone: ownerPhone },
      { name: 'Owner Shared Integration', slug: ownerSlug, storefront_language: 'he' },
    );
    const ownerAssignment = await pool.query(
      'SELECT storage_mode, target_id FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [ownerBusiness.id],
    );
    assert.equal(ownerAssignment.rows[0]?.storage_mode, 'shared');
    assert.equal(ownerAssignment.rows[0]?.target_id, target.target_id);
    const ownerLegacyMapping = await pool.query(
      'SELECT 1 FROM app.tenant_databases WHERE tenant_id = $1',
      [ownerBusiness.id],
    );
    assert.equal(ownerLegacyMapping.rowCount, 0, 'owner Shared signup must not create a legacy Dedicated mapping');
    const ownerSharedDb = new pg.Client({ connectionString: sharedDbUrl.toString() });
    await ownerSharedDb.connect();
    try {
      const ownerRow = await ownerSharedDb.query(
        'SELECT id, slug FROM public.businesses WHERE id = $1',
        [ownerBusiness.id],
      );
      assert.equal(ownerRow.rowCount, 1);
      assert.equal(ownerRow.rows[0].slug, ownerSlug);
    } finally {
      await ownerSharedDb.end();
    }

    // The administrator controls the complete default placement, including
    // Dedicated mode and a non-primary storage server. Owner signup must follow
    // the persisted policy without exposing storage choices to the owner.
    const dedicatedSecondaryDefault = await app.inject({
      method: 'PUT',
      url: '/api/admin/storage/default-policy',
      headers,
      payload: { default_mode: 'dedicated', default_server_id: 'secondary', default_shared_target_id: null },
    });
    assert.equal(dedicatedSecondaryDefault.statusCode, 200, dedicatedSecondaryDefault.body);

    const secondaryOwnerId = randomUUID();
    const secondaryOwnerEmail = `secondary-owner-${secondaryOwnerId.slice(0, 8)}@example.test`;
    await pool.query(
      `INSERT INTO public.platform_users
         (id, email, phone, password_hash, email_verified_at)
       VALUES ($1, $2, $3, $4, now())`,
      [secondaryOwnerId, secondaryOwnerEmail, '+972501234568', randomUUID().replace(/-/g, '').padEnd(64, 'a')],
    );
    const secondaryOwnerSlug = `owner-dedicated-secondary-${secondaryOwnerId.replace(/-/g, '').slice(0, 12)}`;
    const secondaryOwnerBusiness = await provisionBusinessForOwner(
      { id: secondaryOwnerId, email: secondaryOwnerEmail, phone: '+972501234568' },
      { name: 'Owner Dedicated Secondary Integration', slug: secondaryOwnerSlug, storefront_language: 'he' },
    );
    const secondaryOwnerAssignment = await pool.query(
      `SELECT a.storage_mode, t.server_id, t.database_name, t.lifecycle_state
         FROM app.tenant_storage_assignments a
         JOIN app.storage_targets t ON t.target_id = a.target_id
        WHERE a.tenant_id = $1`,
      [secondaryOwnerBusiness.id],
    );
    assert.equal(secondaryOwnerAssignment.rows[0]?.storage_mode, 'dedicated');
    assert.equal(secondaryOwnerAssignment.rows[0]?.server_id, 'secondary');
    assert.equal(secondaryOwnerAssignment.rows[0]?.lifecycle_state, 'ready');
    const secondaryOwnerDatabase = await secondaryPool.query(
      'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
      [secondaryOwnerAssignment.rows[0]?.database_name],
    );
    assert.equal(secondaryOwnerDatabase.rows[0]?.exists, true);

    // Restore Shared/primary as the default for the remaining inheritance checks.
    const restoreSharedDefault = await app.inject({
      method: 'PUT',
      url: '/api/admin/storage/default-policy',
      headers,
      payload: { default_mode: 'shared', default_server_id: 'primary', default_shared_target_id: target.target_id },
    });
    assert.equal(restoreSharedDefault.statusCode, 200, restoreSharedDefault.body);

    // Authenticated HTTP-level owner signup must inherit the saved storage policy.
    const httpOwnerId = randomUUID();
    const httpOwnerEmail = `owner-http-${httpOwnerId.slice(0, 8)}@example.test`;
    const httpOwnerSession = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO public.platform_users (id, email, phone, password_hash, email_verified_at)
       VALUES ($1, $2, NULL, $3, now())`,
      [httpOwnerId, httpOwnerEmail, randomUUID().replace(/-/g, '').padEnd(64, 'b')],
    );
    await pool.query(
      `INSERT INTO public.platform_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 hour')`,
      [httpOwnerId, createHash('sha256').update(httpOwnerSession, 'utf8').digest()],
    );
    const httpOwnerSlug = `owner-http-shared-${httpOwnerId.replace(/-/g, '').slice(0, 10)}`;
    const httpOwnerSignup = await app.inject({
      method: 'POST', url: '/api/auth/business',
      headers: { cookie: `btime_session=${httpOwnerSession}` },
      payload: { name: 'HTTP Shared Owner Signup', slug: httpOwnerSlug, storefront_language: 'he' },
    });
    assert.equal(httpOwnerSignup.statusCode, 201, httpOwnerSignup.body);
    const httpOwnerCreated = httpOwnerSignup.json();
    const httpOwnerAssignment = await pool.query(
      `SELECT a.storage_mode, a.target_id, t.server_id, t.database_name
         FROM app.tenant_storage_assignments a
         JOIN app.storage_targets t ON t.target_id = a.target_id
        WHERE a.tenant_id = $1`,
      [httpOwnerCreated.business.id],
    );
    assert.equal(httpOwnerAssignment.rows[0]?.storage_mode, 'shared');
    assert.equal(httpOwnerAssignment.rows[0]?.server_id, 'primary');
    assert.equal(httpOwnerAssignment.rows[0]?.target_id, target.target_id);
    assert.equal(httpOwnerAssignment.rows[0]?.database_name, 'btime_shared');
    const httpOwnerMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `btime_session=${httpOwnerSession}` },
    });
    assert.equal(httpOwnerMe.statusCode, 200);
    assert.equal(httpOwnerMe.json().user.business_id, httpOwnerCreated.business.id);
    const httpOwnerDbUrl = new URL(databaseUrl!);
    httpOwnerDbUrl.pathname = '/btime_shared';
    const httpOwnerDb = new pg.Client({ connectionString: httpOwnerDbUrl.toString() });
    await httpOwnerDb.connect();
    try {
      const tenantBusiness = await httpOwnerDb.query(
        'SELECT id, slug FROM public.businesses WHERE id = $1',
        [httpOwnerCreated.business.id],
      );
      assert.equal(tenantBusiness.rowCount, 1);
      assert.equal(tenantBusiness.rows[0].slug, httpOwnerSlug);
    } finally {
      await httpOwnerDb.end();
    }
    // Force a failure after the tenant business row is inserted but before
    // assignment commit. The Shared rollback must remove only this tenant's
    // rows and leave the Shared database and other tenants intact.
    const rollbackSlug = `rollback-http-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const rollbackOwnerId = randomUUID();
    const rollbackOwnerEmail = `rollback-owner-${rollbackOwnerId.slice(0, 8)}@example.test`;
    const rollbackSession = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO public.platform_users (id, email, phone, password_hash, email_verified_at)
       VALUES ($1, $2, NULL, $3, now())`,
      [rollbackOwnerId, rollbackOwnerEmail, randomUUID().replace(/-/g, '').padEnd(64, 'c')],
    );
    await pool.query(
      `INSERT INTO public.platform_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 hour')`,
      [rollbackOwnerId, createHash('sha256').update(rollbackSession, 'utf8').digest()],
    );
    const rollbackDbUrl = new URL(databaseUrl!);
    rollbackDbUrl.pathname = '/btime_shared';
    const rollbackDb = new pg.Client({ connectionString: rollbackDbUrl.toString() });
    await rollbackDb.connect();
    try {
      await rollbackDb.query(`
        CREATE OR REPLACE FUNCTION public.fail_test_shared_owner_push_settings()
        RETURNS trigger LANGUAGE plpgsql AS $function$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM public.businesses
             WHERE id = NEW.tenant_id AND slug = '${rollbackSlug}'
          ) THEN
            RAISE EXCEPTION 'forced_shared_owner_provisioning_failure';
          END IF;
          RETURN NEW;
        END;
        $function$`);
      await rollbackDb.query('DROP TRIGGER IF EXISTS fail_test_shared_owner_push_settings ON public.push_settings');
      await rollbackDb.query(`
        CREATE TRIGGER fail_test_shared_owner_push_settings
        BEFORE INSERT ON public.push_settings
        FOR EACH ROW EXECUTE FUNCTION public.fail_test_shared_owner_push_settings()`);
      const rollbackSignup = await app.inject({
        method: 'POST',
        url: '/api/auth/business',
        headers: { cookie: `btime_session=${rollbackSession}` },
        payload: { name: 'Rollback Shared Owner Signup', slug: rollbackSlug, storefront_language: 'he' },
      });
      assert.notEqual(rollbackSignup.statusCode, 201, 'injected tenant initialization failure must not create an active business');
      const registryRollback = await pool.query(
        'SELECT id, status FROM public.businesses WHERE slug = $1',
        [rollbackSlug],
      );
      assert.equal(registryRollback.rowCount, 0, 'failed Shared signup must remove the Registry business row');
      const tenantRollback = await rollbackDb.query(
        'SELECT id FROM public.businesses WHERE slug = $1',
        [rollbackSlug],
      );
      assert.equal(tenantRollback.rowCount, 0, 'failed Shared signup must remove only the partially-created tenant row');
      const sharedStillReady = await pool.query(
        "SELECT lifecycle_state FROM app.storage_targets WHERE target_id = $1",
        [target.target_id],
      );
      assert.equal(sharedStillReady.rows[0]?.lifecycle_state, 'ready', 'Shared target must remain ready after one tenant rollback');
    } finally {
      await rollbackDb.query('DROP TRIGGER IF EXISTS fail_test_shared_owner_push_settings ON public.push_settings').catch(() => {});
      await rollbackDb.query('DROP FUNCTION IF EXISTS public.fail_test_shared_owner_push_settings()').catch(() => {});
      await rollbackDb.end();
    }
    const retrySignup = await app.inject({
      method: 'POST',
      url: '/api/auth/business',
      headers: { cookie: `btime_session=${rollbackSession}` },
      payload: { name: 'Rollback Shared Owner Signup', slug: rollbackSlug, storefront_language: 'he' },
    });
    assert.equal(retrySignup.statusCode, 201, retrySignup.body);
    const retryAssignment = await pool.query(
      'SELECT storage_mode, target_id FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [retrySignup.json().business.id],
    );
    assert.equal(retryAssignment.rows[0]?.storage_mode, 'shared');
    assert.equal(retryAssignment.rows[0]?.target_id, target.target_id);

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

    const secondaryDedicatedSlug = `secondary-dedicated-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const secondaryDedicated = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: {
        name: 'Secondary Dedicated Integration',
        slug: secondaryDedicatedSlug,
        storage_mode: 'dedicated',
        storage_server_id: 'secondary',
      },
    });
    assert.equal(secondaryDedicated.statusCode, 201, secondaryDedicated.body);
    const secondaryBusiness = JSON.parse(secondaryDedicated.body);
    const secondaryAssignment = await pool.query(
      `SELECT a.storage_mode, t.server_id, t.database_name, t.lifecycle_state
         FROM app.tenant_storage_assignments a
         JOIN app.storage_targets t ON t.target_id = a.target_id
        WHERE a.tenant_id = $1`,
      [secondaryBusiness.id],
    );
    assert.equal(secondaryAssignment.rows[0]?.storage_mode, 'dedicated');
    assert.equal(secondaryAssignment.rows[0]?.server_id, 'secondary');
    assert.equal(secondaryAssignment.rows[0]?.lifecycle_state, 'ready');
    const secondaryDatabaseName = secondaryAssignment.rows[0].database_name as string;
    const secondaryDatabaseBeforeDelete = await secondaryPool.query(
      'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
      [secondaryDatabaseName],
    );
    assert.equal(secondaryDatabaseBeforeDelete.rows[0]?.exists, true);

    const secondaryDeletionRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${secondaryBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(secondaryDeletionRequest.statusCode, 201, secondaryDeletionRequest.body);
    const secondaryDeletionRequestId = secondaryDeletionRequest.json().request.id as string;
    const secondaryApproved = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${secondaryDeletionRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Secondary Dedicated integration test' },
    });
    assert.equal(secondaryApproved.statusCode, 200, secondaryApproved.body);
    const secondaryDeleted = await app.inject({
      method: 'POST',
      url: `/api/admin/deletion-requests/${secondaryDeletionRequestId}/execute`,
      headers,
      payload: { backupVerified: true, backupReference: 'secondary-dedicated-backup-integration-001' },
    });
    assert.equal(secondaryDeleted.statusCode, 200, secondaryDeleted.body);
    const secondaryDatabaseAfterDelete = await secondaryPool.query(
      'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
      [secondaryDatabaseName],
    );
    assert.equal(secondaryDatabaseAfterDelete.rows[0]?.exists, false);
    const secondaryTargetAfterDelete = await pool.query(
      'SELECT lifecycle_state FROM app.storage_targets WHERE server_id = $1 AND database_name = $2',
      ['secondary', secondaryDatabaseName],
    );
    assert.equal(secondaryTargetAfterDelete.rows[0]?.lifecycle_state, 'disabled');

    // End-to-end communication routing on Shared storage: two businesses share
    // the primary Shared database, and (when a distinct cluster endpoint is
    // supplied) a third business uses a Shared target on the secondary cluster.
    // Provider dispatch is deliberately skipped; this validates preparation,
    // not real SMS delivery.
    const providerCode = 'integration_shared_storage';
    await pool.query(
      `INSERT INTO public.platform_communication_providers
         (provider_code, display_name, adapter_key, supported_channels, enabled)
       VALUES ($1, 'Shared Storage Integration Provider', 'integration_test', ARRAY['sms']::text[], true)
       ON CONFLICT (provider_code) DO UPDATE
         SET enabled = true, supported_channels = ARRAY['sms']::text[]`,
      [providerCode],
    );
    const providerAccount = await pool.query(
      `INSERT INTO public.platform_communication_provider_accounts
         (provider_code, channel, account_label, external_account_ref, enabled, inventory_unit_policy)
       VALUES ($1, 'sms', $2, $3, true, 'btime_sms_segments')
       RETURNING id`,
      [providerCode, 'Shared Storage Test ' + randomUUID().slice(0, 8), 'shared-storage-' + randomUUID()],
    );
    const providerAccountId = providerAccount.rows[0].id as string;
    await pool.query(
      `INSERT INTO public.platform_communication_provider_channel_routes (channel, account_id, enabled)
       VALUES ('sms', $1, true)
       ON CONFLICT (channel) DO UPDATE SET account_id = EXCLUDED.account_id, enabled = true`,
      [providerAccountId],
    );
    await pool.query(
      `INSERT INTO public.platform_communication_provider_inventory_events
         (account_id, event_type, idempotency_key, units, available_delta, purchased_delta, reason)
       VALUES ($1, 'opening_balance', $2, 100, 100, 100, 'Shared storage integration opening stock')`,
      [providerAccountId, 'shared-storage-opening-' + randomUUID()],
    );
    const planLimits = await pool.query(
      `UPDATE public.platform_communication_plan_limits
          SET enabled = true, monthly_limit = 1000, updated_at = now()
        WHERE channel = 'sms'`,
    );
    assert.ok(planLimits.rowCount >= 1, 'at least one SMS plan limit must be available for the Worker fixture');

    const { withTenant } = await import('../src/db');
    const { writeAuthorizedCommunicationBestEffort } = await import('../src/communicationOutbox');
    const { encryptCustomerPii } = await import('../src/customerPiiCrypto');
    const { enqueueCommunicationRelayWakeup, expireStaleProviderReadyMessages, relayTenantCommunicationOutbox, runCommunicationRelayWakeups, runCommunicationWorker } = await import('../src/communicationQueue');

    let sharedAppointmentSequence = 0;
    const queueSharedCommunication = async (tenantId: string, label: string, relayImmediately = true) => {
      const entitlement = await pool.query(
        `UPDATE public.platform_channel_entitlements
            SET enabled = true, updated_at = now()
          WHERE tenant_id = $1 AND channel = 'sms'
          RETURNING tenant_id`,
        [tenantId],
      );
      assert.equal(entitlement.rowCount, 1, 'Shared test business must have a platform SMS entitlement row');
      const subscription = await pool.query(
        `INSERT INTO public.platform_subscriptions
           (tenant_id, status, plan_code, trial_started_at, trial_ends_at, current_period_ends_at)
         VALUES ($1, 'active', 'standard', now(), now() + interval '30 days', now() + interval '30 days')
         ON CONFLICT (tenant_id) DO UPDATE
           SET status = 'active', current_period_ends_at = now() + interval '30 days'
         RETURNING tenant_id`,
        [tenantId],
      );
      assert.equal(subscription.rowCount, 1, 'Shared test business must have an active subscription row');
      const idempotencyKey = 'shared-storage-communication-' + randomUUID();
      const result = await withTenant(tenantId, async (db) => {
        const database = await db.query(
          'SELECT current_database() AS database_name, current_user AS runtime_role, app.current_tenant_id()::text AS tenant_context',
        );
        assert.equal(database.rows[0]?.tenant_context, tenantId);
        assert.equal(database.rows[0]?.runtime_role, 'app_runtime',
          'Shared communication tenant transactions must use the least-privilege runtime role');
        const appointmentStart = new Date(Date.now() + (3 + sharedAppointmentSequence++ * 60) * 60 * 60 * 1000);
        const appointment = await db.query(
          `INSERT INTO public.appointments
             (tenant_id, service_name, customer_phone, customer_phone_encrypted, customer_language,
              start_at, end_at, source, status)
           VALUES ($1, $2, NULL, $3, 'he', $4, $5, 'manual', 'reserved')
           RETURNING id`,
          [tenantId, label,
            encryptCustomerPii(tenantId, 'appointments', 'customer_phone', '+972501234567'),
            appointmentStart, new Date(appointmentStart.getTime() + 30 * 60 * 1000)],
        );
        const appointmentId = appointment.rows[0].id as string;
        const saved = await writeAuthorizedCommunicationBestEffort(db, tenantId, {
          channel: 'sms',
          appointmentId,
          eventType: 'appointment_confirmation',
          idempotencyKey,
          language: 'he',
          recipientPhone: '+972501234567',
          messageText: 'Shared storage routing integration ' + label,
          smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
        });
        assert.equal(saved, true, 'Shared business must create its own tenant-local Outbox intent');
        const outbox = await db.query(
          'SELECT id, status FROM public.communication_outbox WHERE idempotency_key = $1',
          [idempotencyKey],
        );
        assert.equal(outbox.rowCount, 1);
        return {
          communicationId: outbox.rows[0].id as string,
          outboxStatus: outbox.rows[0].status as string,
          databaseName: database.rows[0].database_name as string,
        };
      });
      assert.equal(result.outboxStatus, 'pending_dispatch');
      assert.equal(result.databaseName, 'btime_shared');
      if (relayImmediately) {
        assert.equal(await relayTenantCommunicationOutbox(tenantId), 1,
          'Relay must read the Outbox from the tenant assigned to this Shared target');
      }
      return result.communicationId;
    };

    const sharedCommunicationIdsForCleanup = await Promise.all([
      queueSharedCommunication(sharedBusiness.id, 'Primary Shared Business A'),
      queueSharedCommunication(inheritedBusiness.id, 'Primary Shared Business B'),
    ]);
    const primarySharedAssignments = await pool.query(
      `SELECT a.tenant_id, a.storage_mode, t.server_id, t.target_id, t.database_name
         FROM app.tenant_storage_assignments a
         JOIN app.storage_targets t ON t.target_id = a.target_id
        WHERE a.tenant_id = ANY($1::uuid[])
        ORDER BY a.tenant_id`,
      [[sharedBusiness.id, inheritedBusiness.id]],
    );
    assert.equal(primarySharedAssignments.rowCount, 2);
    assert.ok(primarySharedAssignments.rows.every((row) =>
      row.storage_mode === 'shared' && row.server_id === 'primary' && row.database_name === 'btime_shared' &&
      row.target_id === target.target_id),
    'two Shared businesses must resolve to the same primary Shared target');
    for (const tenantId of [sharedBusiness.id, inheritedBusiness.id]) {
      const visible = await withTenant(tenantId, async (db) => db.query(
        'SELECT id FROM public.communication_outbox WHERE id = ANY($1::uuid[])',
        [sharedCommunicationIdsForCleanup],
      ));
      assert.equal(visible.rowCount, 1,
        'each business on the same Shared database must see only its own Outbox row under app_runtime');
    }

    const sharedCommunicationTenants = [sharedBusiness.id, inheritedBusiness.id];
    if (hasDistinctSecondaryEndpoint) {
      const secondarySharedInitialized = await app.inject({
        method: 'POST',
        url: '/api/admin/storage/shared-target',
        headers,
        payload: { server_id: 'secondary' },
      });
      assert.equal(secondarySharedInitialized.statusCode, 200, secondarySharedInitialized.body);
      const secondarySharedTarget = secondarySharedInitialized.json().target as {
        target_id: string; database_name: string; lifecycle_state: string;
      };
      assert.equal(secondarySharedTarget.database_name, 'btime_shared');
      assert.equal(secondarySharedTarget.lifecycle_state, 'ready');

      const secondarySharedSlug = 'secondary-shared-' + randomUUID().replace(/-/g, '').slice(0, 12);
      const secondarySharedCreated = await app.inject({
        method: 'POST',
        url: '/api/admin/businesses',
        headers,
        payload: {
          name: 'Secondary Shared Communication Integration',
          slug: secondarySharedSlug,
          storage_mode: 'shared',
          storage_server_id: 'secondary',
        },
      });
      assert.equal(secondarySharedCreated.statusCode, 201, secondarySharedCreated.body);
      const secondarySharedBusiness = secondarySharedCreated.json();
      const secondarySharedAssignment = await pool.query(
        `SELECT a.storage_mode, t.server_id, t.target_id, t.database_name
           FROM app.tenant_storage_assignments a
           JOIN app.storage_targets t ON t.target_id = a.target_id
          WHERE a.tenant_id = $1`,
        [secondarySharedBusiness.id],
      );
      assert.equal(secondarySharedAssignment.rows[0]?.storage_mode, 'shared');
      assert.equal(secondarySharedAssignment.rows[0]?.server_id, 'secondary');
      assert.equal(secondarySharedAssignment.rows[0]?.target_id, secondarySharedTarget.target_id);
      assert.equal(secondarySharedAssignment.rows[0]?.database_name, 'btime_shared');
      const secondaryCommunicationId = await queueSharedCommunication(
        secondarySharedBusiness.id, 'Secondary Shared Business',
      );
      const secondaryVisible = await withTenant(secondarySharedBusiness.id, async (db) => db.query(
        'SELECT current_database() AS database_name, id FROM public.communication_outbox WHERE id = $1',
        [secondaryCommunicationId],
      ));
      assert.equal(secondaryVisible.rows[0]?.database_name, 'btime_shared');
      assert.equal(secondaryVisible.rowCount, 1);
      sharedCommunicationTenants.push(secondarySharedBusiness.id);
      sharedCommunicationIdsForCleanup.push(secondaryCommunicationId);
    }

    const preparedSharedCommunications = await runCommunicationWorker({ skipProviderDispatch: true });
    assert.ok(preparedSharedCommunications.readyForProvider >= sharedCommunicationTenants.length,
      'Worker must prepare messages for two tenants sharing one DB and, when configured, a third tenant on the distinct secondary cluster');
    for (const tenantId of sharedCommunicationTenants) {
      assert.equal(await relayTenantCommunicationOutbox(tenantId), 0,
        'a second Relay pass must not create a duplicate central dispatch reference');
    }
    const replayedWorker = await runCommunicationWorker({ skipProviderDispatch: true });
    assert.equal(replayedWorker.readyForProvider, 0,
      'a second Worker pass must not prepare or dispatch the same communication twice');
    for (const tenantId of sharedCommunicationTenants) {
      const communicationId = await withTenant(tenantId, async (db) => {
        const row = await db.query(
          `SELECT id, status, provider_status
             FROM public.communication_outbox
            WHERE idempotency_key LIKE 'shared-storage-communication-%'
            ORDER BY created_at DESC LIMIT 1`,
        );
        assert.equal(row.rowCount, 1);
        assert.equal(row.rows[0].status, 'ready_for_provider');
        assert.equal(row.rows[0].provider_status, null,
          'provider dispatch must be skipped in the multi-target integration test');
        return row.rows[0].id as string;
      });
      const central = await pool.query(
        `SELECT status, provider_status, provider_account_id
           FROM public.platform_communication_dispatch_queue
          WHERE tenant_id = $1 AND communication_id = $2`,
        [tenantId, communicationId],
      );
      assert.equal(central.rows[0]?.status, 'completed');
      assert.equal(central.rows[0]?.provider_status, null);
      assert.equal(central.rows[0]?.provider_account_id, providerAccountId);
    }


    // expireStaleProviderReadyMessages accepts central dispatch-queue row IDs,
    // not tenant-local communication_outbox IDs.
    // Exercise targeted Wakeup on every physical Shared target. These
    // messages deliberately skip the immediate Relay and are recovered only
    // through the Registry wakeup table. Provider dispatch remains disabled.
    const wakeupCommunicationIds = await Promise.all(sharedCommunicationTenants.map(
      (tenantId, index) => queueSharedCommunication(
        tenantId, 'Shared Wakeup Recovery ' + index, false,
      ),
    ));
    await Promise.all(sharedCommunicationTenants.map((tenantId) =>
      enqueueCommunicationRelayWakeup(tenantId),
    ));
    const wakeupRecovery = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
    // Wakeups are processed concurrently and Worker execution is single-flight;
    // run one final provider-free pass so every relayed tenant is drained even
    // if its relay completed after the shared Worker pass had already claimed.
    await runCommunicationWorker({ skipProviderDispatch: true });
    assert.equal(wakeupRecovery.claimed, sharedCommunicationTenants.length);
    assert.equal(wakeupRecovery.tenantsRelayed, sharedCommunicationTenants.length);
    assert.equal(wakeupRecovery.messagesRelayed, sharedCommunicationTenants.length);
    assert.equal(wakeupRecovery.failures, 0);
    for (let index = 0; index < sharedCommunicationTenants.length; index++) {
      const tenantId = sharedCommunicationTenants[index];
      const communicationId = wakeupCommunicationIds[index];
      const recovered = await withTenant(tenantId, async (db) => db.query(
        'SELECT status, provider_status FROM public.communication_outbox WHERE id = $1',
        [communicationId],
      ));
      assert.equal(recovered.rows[0]?.status, 'ready_for_provider');
      assert.equal(recovered.rows[0]?.provider_status, null);
      const central = await pool.query(
        'SELECT status, provider_status FROM public.platform_communication_dispatch_queue WHERE tenant_id = $1 AND communication_id = $2',
        [tenantId, communicationId],
      );
      assert.equal(central.rows[0]?.status, 'completed');
      assert.equal(central.rows[0]?.provider_status, null);
    }
    const remainingWakeups = await pool.query(
      'SELECT tenant_id FROM public.platform_communication_relay_wakeups WHERE tenant_id = ANY($1::uuid[])',
      [sharedCommunicationTenants],
    );
    assert.equal(remainingWakeups.rowCount, 0,
      'successful targeted Wakeup processing must clear only the generations it claimed');
    sharedCommunicationIdsForCleanup.push(...wakeupCommunicationIds);

    // Inject a central Relay failure; the Wakeup must back off and preserve the intent.
    const retryTenantId = sharedCommunicationTenants[0];
    const retryCommunicationId = await queueSharedCommunication(retryTenantId, 'Wakeup retry', false);
    await enqueueCommunicationRelayWakeup(retryTenantId);
    await pool.query(
      'CREATE FUNCTION public.test_fail_shared_wakeup_relay() RETURNS trigger LANGUAGE plpgsql AS $function$ ' +
      "BEGIN IF NEW.tenant_id::text = TG_ARGV[0] THEN RAISE EXCEPTION 'injected_wakeup_relay_failure'; END IF; RETURN NEW; END $function$",
    );
    try {
      await pool.query(
        "CREATE TRIGGER test_fail_shared_wakeup_relay BEFORE INSERT ON public.platform_communication_dispatch_queue " +
        "FOR EACH ROW EXECUTE FUNCTION public.test_fail_shared_wakeup_relay('" + retryTenantId + "')",
      );
      const failedWakeup = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
      assert.equal(failedWakeup.failures, 1);
      const scheduled = await pool.query(
        'SELECT attempt_count, last_error_code, locked_by, available_at > now() AS deferred ' +
        'FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1', [retryTenantId],
      );
      assert.equal(scheduled.rowCount, 1);
      assert.ok(Number(scheduled.rows[0].attempt_count) >= 1);
      assert.ok(scheduled.rows[0].last_error_code);
      assert.equal(scheduled.rows[0].locked_by, null);
      assert.equal(scheduled.rows[0].deferred, true);
      const pending = await withTenant(retryTenantId, async (db) => db.query(
        'SELECT status FROM public.communication_outbox WHERE id = $1', [retryCommunicationId],
      ));
      assert.equal(pending.rows[0]?.status, 'pending_dispatch');
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS test_fail_shared_wakeup_relay ON public.platform_communication_dispatch_queue');
      await pool.query('DROP FUNCTION IF EXISTS public.test_fail_shared_wakeup_relay()');
    }
    await pool.query(
      'UPDATE public.platform_communication_relay_wakeups SET available_at = now() WHERE tenant_id = $1',
      [retryTenantId],
    );
    const retriedWakeup = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
    assert.equal(retriedWakeup.failures, 0);
    assert.equal(retriedWakeup.messagesRelayed, 1);
    await runCommunicationWorker({ skipProviderDispatch: true });
    const recoveredRetry = await withTenant(retryTenantId, async (db) => db.query(
      'SELECT status, provider_status FROM public.communication_outbox WHERE id = $1', [retryCommunicationId],
    ));
    assert.equal(recoveredRetry.rows[0]?.status, 'ready_for_provider');
    assert.equal(recoveredRetry.rows[0]?.provider_status, null);
    sharedCommunicationIdsForCleanup.push(retryCommunicationId);

    // Simulate a new enqueue after the current generation was claimed, using a
    // test-only trigger on the central insert. The old generation must not delete it.
    const fenceTenantId = sharedCommunicationTenants[0];
    const fenceCommunicationId = await queueSharedCommunication(fenceTenantId, 'Wakeup generation fence', false);
    await enqueueCommunicationRelayWakeup(fenceTenantId);
    const originalGeneration = await pool.query(
      'SELECT generation FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1', [fenceTenantId],
    );
    await pool.query(
      'CREATE FUNCTION public.test_bump_shared_wakeup_generation() RETURNS trigger LANGUAGE plpgsql AS $function$ ' +
      'BEGIN UPDATE public.platform_communication_relay_wakeups SET generation = generation + 1 ' +
      "WHERE tenant_id = NEW.tenant_id; RETURN NEW; END $function$",
    );
    try {
      await pool.query(
        "CREATE TRIGGER test_bump_shared_wakeup_generation AFTER INSERT ON public.platform_communication_dispatch_queue " +
        "FOR EACH ROW WHEN (NEW.tenant_id = '" + fenceTenantId + "'::uuid) " +
        'EXECUTE FUNCTION public.test_bump_shared_wakeup_generation()',
      );
      const fenced = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
      assert.equal(fenced.failures, 0);
      assert.equal(fenced.messagesRelayed, 1);
      const retained = await pool.query(
        'SELECT generation, locked_by, available_at <= now() AS due FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1',
        [fenceTenantId],
      );
      assert.equal(retained.rowCount, 1, 'a newer generation must survive completion of the claimed generation');
      assert.equal(BigInt(retained.rows[0].generation), BigInt(originalGeneration.rows[0].generation) + 1n);
      assert.equal(retained.rows[0].locked_by, null);
      assert.equal(retained.rows[0].due, true);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS test_bump_shared_wakeup_generation ON public.platform_communication_dispatch_queue');
      await pool.query('DROP FUNCTION IF EXISTS public.test_bump_shared_wakeup_generation()');
    }
    const drainedGeneration = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
    assert.equal(drainedGeneration.failures, 0);
    assert.equal(drainedGeneration.messagesRelayed, 0, 'reprocessing a newer generation must not duplicate the relay');
    const clearedGeneration = await pool.query(
      'SELECT tenant_id FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1', [fenceTenantId],
    );
    assert.equal(clearedGeneration.rowCount, 0);
    await runCommunicationWorker({ skipProviderDispatch: true });
    const fencedOutbox = await withTenant(fenceTenantId, async (db) => db.query(
      'SELECT status, provider_status FROM public.communication_outbox WHERE id = $1', [fenceCommunicationId],
    ));
    assert.equal(fencedOutbox.rows[0]?.status, 'ready_for_provider');
    assert.equal(fencedOutbox.rows[0]?.provider_status, null);
    sharedCommunicationIdsForCleanup.push(fenceCommunicationId);

    const cleanupQueueRows = await pool.query(
      `SELECT id
         FROM public.platform_communication_dispatch_queue
        WHERE communication_id = ANY($1::uuid[])
          AND status = 'completed' AND provider_status IS NULL`,
      [sharedCommunicationIdsForCleanup],
    );
    assert.equal(cleanupQueueRows.rowCount, sharedCommunicationIdsForCleanup.length,
      'each provider-free Shared communication, including Wakeup-recovered messages, must have one completed central queue row before cleanup');
    const releasedForTestCleanup = await expireStaleProviderReadyMessages(
      10, cleanupQueueRows.rows.map((row: { id: string }) => row.id), 'provider_ready_expired',
    );
    assert.equal(releasedForTestCleanup, sharedCommunicationIdsForCleanup.length,
      'provider-free Worker/Wakeup preparation must be explicitly expired and its reservations released before deletion');
    const deletionRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${sharedBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(deletionRequest.statusCode, 201, deletionRequest.body);
    const deletionRequestId = deletionRequest.json().request.id as string;
    const approved = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${deletionRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared storage integration test' },
    });
    assert.equal(approved.statusCode, 200, approved.body);

    // First inject a real Shared row-cleanup failure. The whole tenant cleanup
    // transaction must roll back, leaving the business and its rows recoverable.
    const sharedFailureDbUrl = new URL(databaseUrl!);
    sharedFailureDbUrl.pathname = '/btime_shared';
    const sharedFailureDb = new pg.Client({ connectionString: sharedFailureDbUrl.toString() });
    await sharedFailureDb.connect();
    try {
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE');
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()');
      await sharedFailureDb.query(`CREATE TABLE public.integration_delete_guard (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL
      )`);
      await sharedFailureDb.query(`CREATE FUNCTION public.integration_fail_shared_delete()
        RETURNS trigger LANGUAGE plpgsql AS $function$
        BEGIN RAISE EXCEPTION 'integration_shared_delete_blocked' USING ERRCODE = 'P0001'; END
        $function$`);
      await sharedFailureDb.query(`CREATE TRIGGER integration_fail_shared_delete
        BEFORE DELETE ON public.integration_delete_guard
        FOR EACH ROW EXECUTE FUNCTION public.integration_fail_shared_delete()`);
      await sharedFailureDb.query(
        'INSERT INTO public.integration_delete_guard (tenant_id) VALUES ($1)',
        [sharedBusiness.id],
      );

      const failedSharedCleanup = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-cleanup-failure-backup-001' },
      });
      assert.equal(failedSharedCleanup.statusCode, 500, failedSharedCleanup.body);
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must preserve the tenant anchor');
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.integration_delete_guard WHERE tenant_id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must roll back earlier row deletions');
      const failedSharedOperation = await pool.query(
        `SELECT o.status, o.target_snapshot
           FROM app.storage_operations o
           JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
          WHERE r.id = $1`,
        [deletionRequestId],
      );
      assert.equal(failedSharedOperation.rows[0]?.status, 'failed');
      assert.ok(Array.isArray(failedSharedOperation.rows[0]?.target_snapshot?.media_manifest));

      const savedTargetSchema = await pool.query(
        'SELECT schema_version FROM app.storage_targets WHERE target_id = $1',
        [target.target_id],
      );
      const originalTargetSchemaVersion = savedTargetSchema.rows[0]?.schema_version as string;
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, 'integration-mismatched-schema'],
      );
      const rejectedTargetDriftRetry = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-target-drift-backup-001' },
      });
      assert.equal(rejectedTargetDriftRetry.statusCode, 409, rejectedTargetDriftRetry.body);
      assert.equal(rejectedTargetDriftRetry.json().error, 'storage_deletion_operation_mismatch',
        'a retry must not follow a changed target/schema mapping even when the new mapping is ready');
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, originalTargetSchemaVersion],
      );

      // Simulate an operator disabling both normal routing and the target after
      // the first attempt. A retry may use only its exact persisted snapshot.
      await pool.query('UPDATE app.storage_servers SET enabled = false WHERE server_id = $1', ['primary']);
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'disabled', readiness_verified_at = NULL
          WHERE target_id = $1`,
        [target.target_id],
      );
      await sharedFailureDb.query('DROP TRIGGER integration_fail_shared_delete ON public.integration_delete_guard');

      const deleted = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-storage-backup-integration-001' },
      });
      assert.equal(deleted.statusCode, 200, deleted.body);
      assert.match(deleted.json().message, /Shared/);
    } finally {
      await sharedFailureDb.query('DROP TRIGGER IF EXISTS integration_fail_shared_delete ON public.integration_delete_guard').catch(() => {});
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE').catch(() => {});
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()').catch(() => {});
      await sharedFailureDb.end();
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'ready', readiness_verified_at = now()
          WHERE target_id = $1`,
        [target.target_id],
      ).catch(() => {});
      await pool.query('UPDATE app.storage_servers SET enabled = true WHERE server_id = $1', ['primary']).catch(() => {});
    }

    const sharedBusinessAfterDelete = await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1',
      [sharedBusiness.id],
    );
    assert.equal(sharedBusinessAfterDelete.rowCount, 0);
    const deletedAssignment = await pool.query(
      'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [sharedBusiness.id],
    );
    assert.equal(deletedAssignment.rowCount, 0);
    const deletionLedger = await pool.query(
      `SELECT o.status, o.operation_type, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [deletionRequestId],
    );
    assert.equal(deletionLedger.rows[0]?.status, 'succeeded');
    assert.equal(deletionLedger.rows[0]?.operation_type, 'delete');
    assert.equal(deletionLedger.rows[0]?.request_status, 'completed');

    const sharedDbAfterDelete = new pg.Client({ connectionString: sharedDbUrl.toString() });
    await sharedDbAfterDelete.connect();
    try {
      const deletedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [sharedBusiness.id],
      );
      assert.equal(deletedRow.rowCount, 0);
      const preservedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [inheritedBusiness.id],
      );
      assert.equal(preservedRow.rowCount, 1, 'deleting one Shared business must preserve other businesses');
    } finally {
      await sharedDbAfterDelete.end();
    }
    const sharedTargetStillReady = await pool.query(
      'SELECT lifecycle_state, readiness_verified_at FROM app.storage_targets WHERE target_id = $1',
      [target.target_id],
    );
    assert.equal(sharedTargetStillReady.rows[0]?.lifecycle_state, 'ready');
    assert.ok(sharedTargetStillReady.rows[0]?.readiness_verified_at);

    // Exercise the boundary after Shared tenant rows have been committed away
    // but the Registry finalization transaction fails. Retry must use the same
    // snapshot and finish without requiring the deleted tenant anchor.
    const finalizationSlug = `shared-finalize-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const finalizationCreated = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: {
        name: 'Shared Finalization Retry Integration',
        slug: finalizationSlug,
        storage_mode: 'shared',
        storage_server_id: 'primary',
      },
    });
    assert.equal(finalizationCreated.statusCode, 201, finalizationCreated.body);
    const finalizationBusiness = finalizationCreated.json();
    const finalizationRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${finalizationBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(finalizationRequest.statusCode, 201, finalizationRequest.body);
    const finalizationRequestId = finalizationRequest.json().request.id as string;
    const finalizationApproval = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared Registry finalization retry test' },
    });
    assert.equal(finalizationApproval.statusCode, 200, finalizationApproval.body);

    await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses');
    await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()');
    await pool.query(`CREATE FUNCTION public.integration_fail_registry_business_delete()
      RETURNS trigger LANGUAGE plpgsql AS $function$
      BEGIN
        IF OLD.id = '${finalizationBusiness.id}'::uuid THEN
          RAISE EXCEPTION 'integration_registry_finalize_blocked' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
      END
      $function$`);
    await pool.query(`CREATE TRIGGER integration_fail_registry_business_delete
      BEFORE DELETE ON public.businesses
      FOR EACH ROW EXECUTE FUNCTION public.integration_fail_registry_business_delete()`);
    try {
      const failedFinalization = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-finalize-backup-001' },
      });
      assert.equal(failedFinalization.statusCode, 500, failedFinalization.body);
      const sharedAfterFinalizationFailure = new pg.Client({ connectionString: sharedDbUrl.toString() });
      await sharedAfterFinalizationFailure.connect();
      try {
        assert.equal((await sharedAfterFinalizationFailure.query(
          'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
        )).rowCount, 0, 'Shared tenant rows must already be removed before Registry finalization');
      } finally {
        await sharedAfterFinalizationFailure.end();
      }
      assert.equal((await pool.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'Registry business must remain when finalization rolls back');
      assert.equal((await pool.query(
        'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'storage assignment must remain available for a safe retry');
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses').catch(() => {});
      await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()').catch(() => {});
    }

    const completedFinalizationRetry = await app.inject({
      method: 'POST',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
      headers,
      payload: { backupVerified: true, backupReference: 'shared-finalize-backup-retry-001' },
    });
    assert.equal(completedFinalizationRetry.statusCode, 200, completedFinalizationRetry.body);
    assert.equal((await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
    )).rowCount, 0);
    const finalizationLedger = await pool.query(
      `SELECT o.status, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [finalizationRequestId],
    );
    assert.equal(finalizationLedger.rows[0]?.status, 'succeeded');
    assert.equal(finalizationLedger.rows[0]?.request_status, 'completed');
  } finally {
    await app.close();
    await Promise.all([pool.end(), secondaryPool.end()]);
  }
});
,
    );
    try {
      await pool.query(
        "CREATE TRIGGER test_bump_shared_wakeup_generation AFTER INSERT ON public.platform_communication_dispatch_queue " +
        "FOR EACH ROW WHEN (NEW.tenant_id = '" + fenceTenantId + "'::uuid) " +
        'EXECUTE FUNCTION public.test_bump_shared_wakeup_generation()',
      );
      const fenced = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
      assert.equal(fenced.failures, 0);
      assert.equal(fenced.messagesRelayed, 1);
      const retained = await pool.query(
        'SELECT generation, locked_by, available_at <= now() AS due FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1',
        [fenceTenantId],
      );
      assert.equal(retained.rowCount, 1, 'a newer generation must survive completion of the claimed generation');
      assert.equal(BigInt(retained.rows[0].generation), BigInt(originalGeneration.rows[0].generation) + 1n);
      assert.equal(retained.rows[0].locked_by, null);
      assert.equal(retained.rows[0].due, true);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS test_bump_shared_wakeup_generation ON public.platform_communication_dispatch_queue');
      await pool.query('DROP FUNCTION IF EXISTS public.test_bump_shared_wakeup_generation()');
    }
    const drainedGeneration = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
    assert.equal(drainedGeneration.failures, 0);
    assert.equal(drainedGeneration.messagesRelayed, 0, 'reprocessing a newer generation must not duplicate the relay');
    const clearedGeneration = await pool.query(
      'SELECT tenant_id FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1', [fenceTenantId],
    );
    assert.equal(clearedGeneration.rowCount, 0);
    await runCommunicationWorker({ skipProviderDispatch: true });
    const fencedOutbox = await withTenant(fenceTenantId, async (db) => db.query(
      'SELECT status, provider_status FROM public.communication_outbox WHERE id = $1', [fenceCommunicationId],
    ));
    assert.equal(fencedOutbox.rows[0]?.status, 'ready_for_provider');
    assert.equal(fencedOutbox.rows[0]?.provider_status, null);
    sharedCommunicationIdsForCleanup.push(fenceCommunicationId);

    const cleanupQueueRows = await pool.query(
      `SELECT id
         FROM public.platform_communication_dispatch_queue
        WHERE communication_id = ANY($1::uuid[])
          AND status = 'completed' AND provider_status IS NULL`,
      [sharedCommunicationIdsForCleanup],
    );
    assert.equal(cleanupQueueRows.rowCount, sharedCommunicationIdsForCleanup.length,
      'each provider-free Shared communication, including Wakeup-recovered messages, must have one completed central queue row before cleanup');
    const releasedForTestCleanup = await expireStaleProviderReadyMessages(
      10, cleanupQueueRows.rows.map((row: { id: string }) => row.id), 'provider_ready_expired',
    );
    assert.equal(releasedForTestCleanup, sharedCommunicationIdsForCleanup.length,
      'provider-free Worker/Wakeup preparation must be explicitly expired and its reservations released before deletion');
    const deletionRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${sharedBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(deletionRequest.statusCode, 201, deletionRequest.body);
    const deletionRequestId = deletionRequest.json().request.id as string;
    const approved = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${deletionRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared storage integration test' },
    });
    assert.equal(approved.statusCode, 200, approved.body);

    // First inject a real Shared row-cleanup failure. The whole tenant cleanup
    // transaction must roll back, leaving the business and its rows recoverable.
    const sharedFailureDbUrl = new URL(databaseUrl!);
    sharedFailureDbUrl.pathname = '/btime_shared';
    const sharedFailureDb = new pg.Client({ connectionString: sharedFailureDbUrl.toString() });
    await sharedFailureDb.connect();
    try {
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE');
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()');
      await sharedFailureDb.query(`CREATE TABLE public.integration_delete_guard (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL
      )`);
      await sharedFailureDb.query(`CREATE FUNCTION public.integration_fail_shared_delete()
        RETURNS trigger LANGUAGE plpgsql AS $function$
        BEGIN RAISE EXCEPTION 'integration_shared_delete_blocked' USING ERRCODE = 'P0001'; END
        $function$`);
      await sharedFailureDb.query(`CREATE TRIGGER integration_fail_shared_delete
        BEFORE DELETE ON public.integration_delete_guard
        FOR EACH ROW EXECUTE FUNCTION public.integration_fail_shared_delete()`);
      await sharedFailureDb.query(
        'INSERT INTO public.integration_delete_guard (tenant_id) VALUES ($1)',
        [sharedBusiness.id],
      );

      const failedSharedCleanup = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-cleanup-failure-backup-001' },
      });
      assert.equal(failedSharedCleanup.statusCode, 500, failedSharedCleanup.body);
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must preserve the tenant anchor');
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.integration_delete_guard WHERE tenant_id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must roll back earlier row deletions');
      const failedSharedOperation = await pool.query(
        `SELECT o.status, o.target_snapshot
           FROM app.storage_operations o
           JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
          WHERE r.id = $1`,
        [deletionRequestId],
      );
      assert.equal(failedSharedOperation.rows[0]?.status, 'failed');
      assert.ok(Array.isArray(failedSharedOperation.rows[0]?.target_snapshot?.media_manifest));

      const savedTargetSchema = await pool.query(
        'SELECT schema_version FROM app.storage_targets WHERE target_id = $1',
        [target.target_id],
      );
      const originalTargetSchemaVersion = savedTargetSchema.rows[0]?.schema_version as string;
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, 'integration-mismatched-schema'],
      );
      const rejectedTargetDriftRetry = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-target-drift-backup-001' },
      });
      assert.equal(rejectedTargetDriftRetry.statusCode, 409, rejectedTargetDriftRetry.body);
      assert.equal(rejectedTargetDriftRetry.json().error, 'storage_deletion_operation_mismatch',
        'a retry must not follow a changed target/schema mapping even when the new mapping is ready');
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, originalTargetSchemaVersion],
      );

      // Simulate an operator disabling both normal routing and the target after
      // the first attempt. A retry may use only its exact persisted snapshot.
      await pool.query('UPDATE app.storage_servers SET enabled = false WHERE server_id = $1', ['primary']);
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'disabled', readiness_verified_at = NULL
          WHERE target_id = $1`,
        [target.target_id],
      );
      await sharedFailureDb.query('DROP TRIGGER integration_fail_shared_delete ON public.integration_delete_guard');

      const deleted = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-storage-backup-integration-001' },
      });
      assert.equal(deleted.statusCode, 200, deleted.body);
      assert.match(deleted.json().message, /Shared/);
    } finally {
      await sharedFailureDb.query('DROP TRIGGER IF EXISTS integration_fail_shared_delete ON public.integration_delete_guard').catch(() => {});
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE').catch(() => {});
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()').catch(() => {});
      await sharedFailureDb.end();
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'ready', readiness_verified_at = now()
          WHERE target_id = $1`,
        [target.target_id],
      ).catch(() => {});
      await pool.query('UPDATE app.storage_servers SET enabled = true WHERE server_id = $1', ['primary']).catch(() => {});
    }

    const sharedBusinessAfterDelete = await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1',
      [sharedBusiness.id],
    );
    assert.equal(sharedBusinessAfterDelete.rowCount, 0);
    const deletedAssignment = await pool.query(
      'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [sharedBusiness.id],
    );
    assert.equal(deletedAssignment.rowCount, 0);
    const deletionLedger = await pool.query(
      `SELECT o.status, o.operation_type, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [deletionRequestId],
    );
    assert.equal(deletionLedger.rows[0]?.status, 'succeeded');
    assert.equal(deletionLedger.rows[0]?.operation_type, 'delete');
    assert.equal(deletionLedger.rows[0]?.request_status, 'completed');

    const sharedDbAfterDelete = new pg.Client({ connectionString: sharedDbUrl.toString() });
    await sharedDbAfterDelete.connect();
    try {
      const deletedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [sharedBusiness.id],
      );
      assert.equal(deletedRow.rowCount, 0);
      const preservedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [inheritedBusiness.id],
      );
      assert.equal(preservedRow.rowCount, 1, 'deleting one Shared business must preserve other businesses');
    } finally {
      await sharedDbAfterDelete.end();
    }
    const sharedTargetStillReady = await pool.query(
      'SELECT lifecycle_state, readiness_verified_at FROM app.storage_targets WHERE target_id = $1',
      [target.target_id],
    );
    assert.equal(sharedTargetStillReady.rows[0]?.lifecycle_state, 'ready');
    assert.ok(sharedTargetStillReady.rows[0]?.readiness_verified_at);

    // Exercise the boundary after Shared tenant rows have been committed away
    // but the Registry finalization transaction fails. Retry must use the same
    // snapshot and finish without requiring the deleted tenant anchor.
    const finalizationSlug = `shared-finalize-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const finalizationCreated = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: {
        name: 'Shared Finalization Retry Integration',
        slug: finalizationSlug,
        storage_mode: 'shared',
        storage_server_id: 'primary',
      },
    });
    assert.equal(finalizationCreated.statusCode, 201, finalizationCreated.body);
    const finalizationBusiness = finalizationCreated.json();
    const finalizationRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${finalizationBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(finalizationRequest.statusCode, 201, finalizationRequest.body);
    const finalizationRequestId = finalizationRequest.json().request.id as string;
    const finalizationApproval = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared Registry finalization retry test' },
    });
    assert.equal(finalizationApproval.statusCode, 200, finalizationApproval.body);

    await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses');
    await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()');
    await pool.query(`CREATE FUNCTION public.integration_fail_registry_business_delete()
      RETURNS trigger LANGUAGE plpgsql AS $function$
      BEGIN
        IF OLD.id = '${finalizationBusiness.id}'::uuid THEN
          RAISE EXCEPTION 'integration_registry_finalize_blocked' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
      END
      $function$`);
    await pool.query(`CREATE TRIGGER integration_fail_registry_business_delete
      BEFORE DELETE ON public.businesses
      FOR EACH ROW EXECUTE FUNCTION public.integration_fail_registry_business_delete()`);
    try {
      const failedFinalization = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-finalize-backup-001' },
      });
      assert.equal(failedFinalization.statusCode, 500, failedFinalization.body);
      const sharedAfterFinalizationFailure = new pg.Client({ connectionString: sharedDbUrl.toString() });
      await sharedAfterFinalizationFailure.connect();
      try {
        assert.equal((await sharedAfterFinalizationFailure.query(
          'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
        )).rowCount, 0, 'Shared tenant rows must already be removed before Registry finalization');
      } finally {
        await sharedAfterFinalizationFailure.end();
      }
      assert.equal((await pool.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'Registry business must remain when finalization rolls back');
      assert.equal((await pool.query(
        'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'storage assignment must remain available for a safe retry');
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses').catch(() => {});
      await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()').catch(() => {});
    }

    const completedFinalizationRetry = await app.inject({
      method: 'POST',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
      headers,
      payload: { backupVerified: true, backupReference: 'shared-finalize-backup-retry-001' },
    });
    assert.equal(completedFinalizationRetry.statusCode, 200, completedFinalizationRetry.body);
    assert.equal((await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
    )).rowCount, 0);
    const finalizationLedger = await pool.query(
      `SELECT o.status, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [finalizationRequestId],
    );
    assert.equal(finalizationLedger.rows[0]?.status, 'succeeded');
    assert.equal(finalizationLedger.rows[0]?.request_status, 'completed');
  } finally {
    await app.close();
    await Promise.all([pool.end(), secondaryPool.end()]);
  }
});
,
    );
    try {
      await pool.query(
        "CREATE TRIGGER test_bump_shared_wakeup_generation AFTER INSERT ON public.platform_communication_dispatch_queue " +
        "FOR EACH ROW WHEN (NEW.tenant_id = '" + fenceTenantId + "'::uuid) " +
        'EXECUTE FUNCTION public.test_bump_shared_wakeup_generation()',
      );
      const fenced = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
      assert.equal(fenced.failures, 0);
      assert.equal(fenced.messagesRelayed, 1);
      const retained = await pool.query(
        'SELECT generation, locked_by, available_at <= now() AS due FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1',
        [fenceTenantId],
      );
      assert.equal(retained.rowCount, 1, 'a newer generation must survive completion of the claimed generation');
      assert.equal(BigInt(retained.rows[0].generation), BigInt(originalGeneration.rows[0].generation) + 1n);
      assert.equal(retained.rows[0].locked_by, null);
      assert.equal(retained.rows[0].due, true);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS test_bump_shared_wakeup_generation ON public.platform_communication_dispatch_queue');
      await pool.query('DROP FUNCTION IF EXISTS public.test_bump_shared_wakeup_generation()');
    }
    const drainedGeneration = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
    assert.equal(drainedGeneration.failures, 0);
    assert.equal(drainedGeneration.messagesRelayed, 0, 'reprocessing a newer generation must not duplicate the relay');
    const clearedGeneration = await pool.query(
      'SELECT tenant_id FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1', [fenceTenantId],
    );
    assert.equal(clearedGeneration.rowCount, 0);
    await runCommunicationWorker({ skipProviderDispatch: true });
    const fencedOutbox = await withTenant(fenceTenantId, async (db) => db.query(
      'SELECT status, provider_status FROM public.communication_outbox WHERE id = $1', [fenceCommunicationId],
    ));
    assert.equal(fencedOutbox.rows[0]?.status, 'ready_for_provider');
    assert.equal(fencedOutbox.rows[0]?.provider_status, null);
    sharedCommunicationIdsForCleanup.push(fenceCommunicationId);

    const cleanupQueueRows = await pool.query(
      `SELECT id
         FROM public.platform_communication_dispatch_queue
        WHERE communication_id = ANY($1::uuid[])
          AND status = 'completed' AND provider_status IS NULL`,
      [sharedCommunicationIdsForCleanup],
    );
    assert.equal(cleanupQueueRows.rowCount, sharedCommunicationIdsForCleanup.length,
      'each provider-free Shared communication, including Wakeup-recovered messages, must have one completed central queue row before cleanup');
    const releasedForTestCleanup = await expireStaleProviderReadyMessages(
      10, cleanupQueueRows.rows.map((row: { id: string }) => row.id), 'provider_ready_expired',
    );
    assert.equal(releasedForTestCleanup, sharedCommunicationIdsForCleanup.length,
      'provider-free Worker/Wakeup preparation must be explicitly expired and its reservations released before deletion');
    const deletionRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${sharedBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(deletionRequest.statusCode, 201, deletionRequest.body);
    const deletionRequestId = deletionRequest.json().request.id as string;
    const approved = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${deletionRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared storage integration test' },
    });
    assert.equal(approved.statusCode, 200, approved.body);

    // First inject a real Shared row-cleanup failure. The whole tenant cleanup
    // transaction must roll back, leaving the business and its rows recoverable.
    const sharedFailureDbUrl = new URL(databaseUrl!);
    sharedFailureDbUrl.pathname = '/btime_shared';
    const sharedFailureDb = new pg.Client({ connectionString: sharedFailureDbUrl.toString() });
    await sharedFailureDb.connect();
    try {
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE');
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()');
      await sharedFailureDb.query(`CREATE TABLE public.integration_delete_guard (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL
      )`);
      await sharedFailureDb.query(`CREATE FUNCTION public.integration_fail_shared_delete()
        RETURNS trigger LANGUAGE plpgsql AS $function$
        BEGIN RAISE EXCEPTION 'integration_shared_delete_blocked' USING ERRCODE = 'P0001'; END
        $function$`);
      await sharedFailureDb.query(`CREATE TRIGGER integration_fail_shared_delete
        BEFORE DELETE ON public.integration_delete_guard
        FOR EACH ROW EXECUTE FUNCTION public.integration_fail_shared_delete()`);
      await sharedFailureDb.query(
        'INSERT INTO public.integration_delete_guard (tenant_id) VALUES ($1)',
        [sharedBusiness.id],
      );

      const failedSharedCleanup = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-cleanup-failure-backup-001' },
      });
      assert.equal(failedSharedCleanup.statusCode, 500, failedSharedCleanup.body);
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must preserve the tenant anchor');
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.integration_delete_guard WHERE tenant_id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must roll back earlier row deletions');
      const failedSharedOperation = await pool.query(
        `SELECT o.status, o.target_snapshot
           FROM app.storage_operations o
           JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
          WHERE r.id = $1`,
        [deletionRequestId],
      );
      assert.equal(failedSharedOperation.rows[0]?.status, 'failed');
      assert.ok(Array.isArray(failedSharedOperation.rows[0]?.target_snapshot?.media_manifest));

      const savedTargetSchema = await pool.query(
        'SELECT schema_version FROM app.storage_targets WHERE target_id = $1',
        [target.target_id],
      );
      const originalTargetSchemaVersion = savedTargetSchema.rows[0]?.schema_version as string;
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, 'integration-mismatched-schema'],
      );
      const rejectedTargetDriftRetry = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-target-drift-backup-001' },
      });
      assert.equal(rejectedTargetDriftRetry.statusCode, 409, rejectedTargetDriftRetry.body);
      assert.equal(rejectedTargetDriftRetry.json().error, 'storage_deletion_operation_mismatch',
        'a retry must not follow a changed target/schema mapping even when the new mapping is ready');
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, originalTargetSchemaVersion],
      );

      // Simulate an operator disabling both normal routing and the target after
      // the first attempt. A retry may use only its exact persisted snapshot.
      await pool.query('UPDATE app.storage_servers SET enabled = false WHERE server_id = $1', ['primary']);
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'disabled', readiness_verified_at = NULL
          WHERE target_id = $1`,
        [target.target_id],
      );
      await sharedFailureDb.query('DROP TRIGGER integration_fail_shared_delete ON public.integration_delete_guard');

      const deleted = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-storage-backup-integration-001' },
      });
      assert.equal(deleted.statusCode, 200, deleted.body);
      assert.match(deleted.json().message, /Shared/);
    } finally {
      await sharedFailureDb.query('DROP TRIGGER IF EXISTS integration_fail_shared_delete ON public.integration_delete_guard').catch(() => {});
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE').catch(() => {});
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()').catch(() => {});
      await sharedFailureDb.end();
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'ready', readiness_verified_at = now()
          WHERE target_id = $1`,
        [target.target_id],
      ).catch(() => {});
      await pool.query('UPDATE app.storage_servers SET enabled = true WHERE server_id = $1', ['primary']).catch(() => {});
    }

    const sharedBusinessAfterDelete = await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1',
      [sharedBusiness.id],
    );
    assert.equal(sharedBusinessAfterDelete.rowCount, 0);
    const deletedAssignment = await pool.query(
      'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [sharedBusiness.id],
    );
    assert.equal(deletedAssignment.rowCount, 0);
    const deletionLedger = await pool.query(
      `SELECT o.status, o.operation_type, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [deletionRequestId],
    );
    assert.equal(deletionLedger.rows[0]?.status, 'succeeded');
    assert.equal(deletionLedger.rows[0]?.operation_type, 'delete');
    assert.equal(deletionLedger.rows[0]?.request_status, 'completed');

    const sharedDbAfterDelete = new pg.Client({ connectionString: sharedDbUrl.toString() });
    await sharedDbAfterDelete.connect();
    try {
      const deletedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [sharedBusiness.id],
      );
      assert.equal(deletedRow.rowCount, 0);
      const preservedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [inheritedBusiness.id],
      );
      assert.equal(preservedRow.rowCount, 1, 'deleting one Shared business must preserve other businesses');
    } finally {
      await sharedDbAfterDelete.end();
    }
    const sharedTargetStillReady = await pool.query(
      'SELECT lifecycle_state, readiness_verified_at FROM app.storage_targets WHERE target_id = $1',
      [target.target_id],
    );
    assert.equal(sharedTargetStillReady.rows[0]?.lifecycle_state, 'ready');
    assert.ok(sharedTargetStillReady.rows[0]?.readiness_verified_at);

    // Exercise the boundary after Shared tenant rows have been committed away
    // but the Registry finalization transaction fails. Retry must use the same
    // snapshot and finish without requiring the deleted tenant anchor.
    const finalizationSlug = `shared-finalize-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const finalizationCreated = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: {
        name: 'Shared Finalization Retry Integration',
        slug: finalizationSlug,
        storage_mode: 'shared',
        storage_server_id: 'primary',
      },
    });
    assert.equal(finalizationCreated.statusCode, 201, finalizationCreated.body);
    const finalizationBusiness = finalizationCreated.json();
    const finalizationRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${finalizationBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(finalizationRequest.statusCode, 201, finalizationRequest.body);
    const finalizationRequestId = finalizationRequest.json().request.id as string;
    const finalizationApproval = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared Registry finalization retry test' },
    });
    assert.equal(finalizationApproval.statusCode, 200, finalizationApproval.body);

    await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses');
    await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()');
    await pool.query(`CREATE FUNCTION public.integration_fail_registry_business_delete()
      RETURNS trigger LANGUAGE plpgsql AS $function$
      BEGIN
        IF OLD.id = '${finalizationBusiness.id}'::uuid THEN
          RAISE EXCEPTION 'integration_registry_finalize_blocked' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
      END
      $function$`);
    await pool.query(`CREATE TRIGGER integration_fail_registry_business_delete
      BEFORE DELETE ON public.businesses
      FOR EACH ROW EXECUTE FUNCTION public.integration_fail_registry_business_delete()`);
    try {
      const failedFinalization = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-finalize-backup-001' },
      });
      assert.equal(failedFinalization.statusCode, 500, failedFinalization.body);
      const sharedAfterFinalizationFailure = new pg.Client({ connectionString: sharedDbUrl.toString() });
      await sharedAfterFinalizationFailure.connect();
      try {
        assert.equal((await sharedAfterFinalizationFailure.query(
          'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
        )).rowCount, 0, 'Shared tenant rows must already be removed before Registry finalization');
      } finally {
        await sharedAfterFinalizationFailure.end();
      }
      assert.equal((await pool.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'Registry business must remain when finalization rolls back');
      assert.equal((await pool.query(
        'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'storage assignment must remain available for a safe retry');
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses').catch(() => {});
      await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()').catch(() => {});
    }

    const completedFinalizationRetry = await app.inject({
      method: 'POST',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
      headers,
      payload: { backupVerified: true, backupReference: 'shared-finalize-backup-retry-001' },
    });
    assert.equal(completedFinalizationRetry.statusCode, 200, completedFinalizationRetry.body);
    assert.equal((await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
    )).rowCount, 0);
    const finalizationLedger = await pool.query(
      `SELECT o.status, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [finalizationRequestId],
    );
    assert.equal(finalizationLedger.rows[0]?.status, 'succeeded');
    assert.equal(finalizationLedger.rows[0]?.request_status, 'completed');
  } finally {
    await app.close();
    await Promise.all([pool.end(), secondaryPool.end()]);
  }
});
,
    );
    try {
      await pool.query(
        "CREATE TRIGGER test_bump_shared_wakeup_generation AFTER INSERT ON public.platform_communication_dispatch_queue " +
        "FOR EACH ROW WHEN (NEW.tenant_id = '" + fenceTenantId + "'::uuid) " +
        'EXECUTE FUNCTION public.test_bump_shared_wakeup_generation()',
      );
      const fenced = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
      assert.equal(fenced.failures, 0);
      assert.equal(fenced.messagesRelayed, 1);
      const retained = await pool.query(
        'SELECT generation, locked_by, available_at <= now() AS due FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1',
        [fenceTenantId],
      );
      assert.equal(retained.rowCount, 1, 'a newer generation must survive completion of the claimed generation');
      assert.equal(BigInt(retained.rows[0].generation), BigInt(originalGeneration.rows[0].generation) + 1n);
      assert.equal(retained.rows[0].locked_by, null);
      assert.equal(retained.rows[0].due, true);
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS test_bump_shared_wakeup_generation ON public.platform_communication_dispatch_queue');
      await pool.query('DROP FUNCTION IF EXISTS public.test_bump_shared_wakeup_generation()');
    }
    const drainedGeneration = await runCommunicationRelayWakeups({ skipProviderDispatch: true });
    assert.equal(drainedGeneration.failures, 0);
    assert.equal(drainedGeneration.messagesRelayed, 0, 'reprocessing a newer generation must not duplicate the relay');
    const clearedGeneration = await pool.query(
      'SELECT tenant_id FROM public.platform_communication_relay_wakeups WHERE tenant_id = $1', [fenceTenantId],
    );
    assert.equal(clearedGeneration.rowCount, 0);
    await runCommunicationWorker({ skipProviderDispatch: true });
    const fencedOutbox = await withTenant(fenceTenantId, async (db) => db.query(
      'SELECT status, provider_status FROM public.communication_outbox WHERE id = $1', [fenceCommunicationId],
    ));
    assert.equal(fencedOutbox.rows[0]?.status, 'ready_for_provider');
    assert.equal(fencedOutbox.rows[0]?.provider_status, null);
    sharedCommunicationIdsForCleanup.push(fenceCommunicationId);

    const cleanupQueueRows = await pool.query(
      `SELECT id
         FROM public.platform_communication_dispatch_queue
        WHERE communication_id = ANY($1::uuid[])
          AND status = 'completed' AND provider_status IS NULL`,
      [sharedCommunicationIdsForCleanup],
    );
    assert.equal(cleanupQueueRows.rowCount, sharedCommunicationIdsForCleanup.length,
      'each provider-free Shared communication, including Wakeup-recovered messages, must have one completed central queue row before cleanup');
    const releasedForTestCleanup = await expireStaleProviderReadyMessages(
      10, cleanupQueueRows.rows.map((row: { id: string }) => row.id), 'provider_ready_expired',
    );
    assert.equal(releasedForTestCleanup, sharedCommunicationIdsForCleanup.length,
      'provider-free Worker/Wakeup preparation must be explicitly expired and its reservations released before deletion');
    const deletionRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${sharedBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(deletionRequest.statusCode, 201, deletionRequest.body);
    const deletionRequestId = deletionRequest.json().request.id as string;
    const approved = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${deletionRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared storage integration test' },
    });
    assert.equal(approved.statusCode, 200, approved.body);

    // First inject a real Shared row-cleanup failure. The whole tenant cleanup
    // transaction must roll back, leaving the business and its rows recoverable.
    const sharedFailureDbUrl = new URL(databaseUrl!);
    sharedFailureDbUrl.pathname = '/btime_shared';
    const sharedFailureDb = new pg.Client({ connectionString: sharedFailureDbUrl.toString() });
    await sharedFailureDb.connect();
    try {
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE');
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()');
      await sharedFailureDb.query(`CREATE TABLE public.integration_delete_guard (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL
      )`);
      await sharedFailureDb.query(`CREATE FUNCTION public.integration_fail_shared_delete()
        RETURNS trigger LANGUAGE plpgsql AS $function$
        BEGIN RAISE EXCEPTION 'integration_shared_delete_blocked' USING ERRCODE = 'P0001'; END
        $function$`);
      await sharedFailureDb.query(`CREATE TRIGGER integration_fail_shared_delete
        BEFORE DELETE ON public.integration_delete_guard
        FOR EACH ROW EXECUTE FUNCTION public.integration_fail_shared_delete()`);
      await sharedFailureDb.query(
        'INSERT INTO public.integration_delete_guard (tenant_id) VALUES ($1)',
        [sharedBusiness.id],
      );

      const failedSharedCleanup = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-cleanup-failure-backup-001' },
      });
      assert.equal(failedSharedCleanup.statusCode, 500, failedSharedCleanup.body);
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must preserve the tenant anchor');
      assert.equal((await sharedFailureDb.query(
        'SELECT 1 FROM public.integration_delete_guard WHERE tenant_id = $1', [sharedBusiness.id],
      )).rowCount, 1, 'a failed Shared cleanup transaction must roll back earlier row deletions');
      const failedSharedOperation = await pool.query(
        `SELECT o.status, o.target_snapshot
           FROM app.storage_operations o
           JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
          WHERE r.id = $1`,
        [deletionRequestId],
      );
      assert.equal(failedSharedOperation.rows[0]?.status, 'failed');
      assert.ok(Array.isArray(failedSharedOperation.rows[0]?.target_snapshot?.media_manifest));

      const savedTargetSchema = await pool.query(
        'SELECT schema_version FROM app.storage_targets WHERE target_id = $1',
        [target.target_id],
      );
      const originalTargetSchemaVersion = savedTargetSchema.rows[0]?.schema_version as string;
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, 'integration-mismatched-schema'],
      );
      const rejectedTargetDriftRetry = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-target-drift-backup-001' },
      });
      assert.equal(rejectedTargetDriftRetry.statusCode, 409, rejectedTargetDriftRetry.body);
      assert.equal(rejectedTargetDriftRetry.json().error, 'storage_deletion_operation_mismatch',
        'a retry must not follow a changed target/schema mapping even when the new mapping is ready');
      await pool.query(
        'UPDATE app.storage_targets SET schema_version = $2 WHERE target_id = $1',
        [target.target_id, originalTargetSchemaVersion],
      );

      // Simulate an operator disabling both normal routing and the target after
      // the first attempt. A retry may use only its exact persisted snapshot.
      await pool.query('UPDATE app.storage_servers SET enabled = false WHERE server_id = $1', ['primary']);
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'disabled', readiness_verified_at = NULL
          WHERE target_id = $1`,
        [target.target_id],
      );
      await sharedFailureDb.query('DROP TRIGGER integration_fail_shared_delete ON public.integration_delete_guard');

      const deleted = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${deletionRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-storage-backup-integration-001' },
      });
      assert.equal(deleted.statusCode, 200, deleted.body);
      assert.match(deleted.json().message, /Shared/);
    } finally {
      await sharedFailureDb.query('DROP TRIGGER IF EXISTS integration_fail_shared_delete ON public.integration_delete_guard').catch(() => {});
      await sharedFailureDb.query('DROP TABLE IF EXISTS public.integration_delete_guard CASCADE').catch(() => {});
      await sharedFailureDb.query('DROP FUNCTION IF EXISTS public.integration_fail_shared_delete()').catch(() => {});
      await sharedFailureDb.end();
      await pool.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'ready', readiness_verified_at = now()
          WHERE target_id = $1`,
        [target.target_id],
      ).catch(() => {});
      await pool.query('UPDATE app.storage_servers SET enabled = true WHERE server_id = $1', ['primary']).catch(() => {});
    }

    const sharedBusinessAfterDelete = await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1',
      [sharedBusiness.id],
    );
    assert.equal(sharedBusinessAfterDelete.rowCount, 0);
    const deletedAssignment = await pool.query(
      'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1',
      [sharedBusiness.id],
    );
    assert.equal(deletedAssignment.rowCount, 0);
    const deletionLedger = await pool.query(
      `SELECT o.status, o.operation_type, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [deletionRequestId],
    );
    assert.equal(deletionLedger.rows[0]?.status, 'succeeded');
    assert.equal(deletionLedger.rows[0]?.operation_type, 'delete');
    assert.equal(deletionLedger.rows[0]?.request_status, 'completed');

    const sharedDbAfterDelete = new pg.Client({ connectionString: sharedDbUrl.toString() });
    await sharedDbAfterDelete.connect();
    try {
      const deletedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [sharedBusiness.id],
      );
      assert.equal(deletedRow.rowCount, 0);
      const preservedRow = await sharedDbAfterDelete.query(
        'SELECT 1 FROM public.businesses WHERE id = $1',
        [inheritedBusiness.id],
      );
      assert.equal(preservedRow.rowCount, 1, 'deleting one Shared business must preserve other businesses');
    } finally {
      await sharedDbAfterDelete.end();
    }
    const sharedTargetStillReady = await pool.query(
      'SELECT lifecycle_state, readiness_verified_at FROM app.storage_targets WHERE target_id = $1',
      [target.target_id],
    );
    assert.equal(sharedTargetStillReady.rows[0]?.lifecycle_state, 'ready');
    assert.ok(sharedTargetStillReady.rows[0]?.readiness_verified_at);

    // Exercise the boundary after Shared tenant rows have been committed away
    // but the Registry finalization transaction fails. Retry must use the same
    // snapshot and finish without requiring the deleted tenant anchor.
    const finalizationSlug = `shared-finalize-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const finalizationCreated = await app.inject({
      method: 'POST',
      url: '/api/admin/businesses',
      headers,
      payload: {
        name: 'Shared Finalization Retry Integration',
        slug: finalizationSlug,
        storage_mode: 'shared',
        storage_server_id: 'primary',
      },
    });
    assert.equal(finalizationCreated.statusCode, 201, finalizationCreated.body);
    const finalizationBusiness = finalizationCreated.json();
    const finalizationRequest = await app.inject({
      method: 'POST',
      url: `/api/admin/businesses/${finalizationBusiness.id}/deletion-request`,
      headers,
    });
    assert.equal(finalizationRequest.statusCode, 201, finalizationRequest.body);
    const finalizationRequestId = finalizationRequest.json().request.id as string;
    const finalizationApproval = await app.inject({
      method: 'PATCH',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/review`,
      headers,
      payload: { decision: 'approve', note: 'Shared Registry finalization retry test' },
    });
    assert.equal(finalizationApproval.statusCode, 200, finalizationApproval.body);

    await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses');
    await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()');
    await pool.query(`CREATE FUNCTION public.integration_fail_registry_business_delete()
      RETURNS trigger LANGUAGE plpgsql AS $function$
      BEGIN
        IF OLD.id = '${finalizationBusiness.id}'::uuid THEN
          RAISE EXCEPTION 'integration_registry_finalize_blocked' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
      END
      $function$`);
    await pool.query(`CREATE TRIGGER integration_fail_registry_business_delete
      BEFORE DELETE ON public.businesses
      FOR EACH ROW EXECUTE FUNCTION public.integration_fail_registry_business_delete()`);
    try {
      const failedFinalization = await app.inject({
        method: 'POST',
        url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
        headers,
        payload: { backupVerified: true, backupReference: 'shared-finalize-backup-001' },
      });
      assert.equal(failedFinalization.statusCode, 500, failedFinalization.body);
      const sharedAfterFinalizationFailure = new pg.Client({ connectionString: sharedDbUrl.toString() });
      await sharedAfterFinalizationFailure.connect();
      try {
        assert.equal((await sharedAfterFinalizationFailure.query(
          'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
        )).rowCount, 0, 'Shared tenant rows must already be removed before Registry finalization');
      } finally {
        await sharedAfterFinalizationFailure.end();
      }
      assert.equal((await pool.query(
        'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'Registry business must remain when finalization rolls back');
      assert.equal((await pool.query(
        'SELECT 1 FROM app.tenant_storage_assignments WHERE tenant_id = $1', [finalizationBusiness.id],
      )).rowCount, 1, 'storage assignment must remain available for a safe retry');
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS integration_fail_registry_business_delete ON public.businesses').catch(() => {});
      await pool.query('DROP FUNCTION IF EXISTS public.integration_fail_registry_business_delete()').catch(() => {});
    }

    const completedFinalizationRetry = await app.inject({
      method: 'POST',
      url: `/api/admin/deletion-requests/${finalizationRequestId}/execute`,
      headers,
      payload: { backupVerified: true, backupReference: 'shared-finalize-backup-retry-001' },
    });
    assert.equal(completedFinalizationRetry.statusCode, 200, completedFinalizationRetry.body);
    assert.equal((await pool.query(
      'SELECT 1 FROM public.businesses WHERE id = $1', [finalizationBusiness.id],
    )).rowCount, 0);
    const finalizationLedger = await pool.query(
      `SELECT o.status, r.status AS request_status
         FROM app.storage_operations o
         JOIN public.business_deletion_requests r ON r.storage_operation_id = o.operation_id
        WHERE r.id = $1`,
      [finalizationRequestId],
    );
    assert.equal(finalizationLedger.rows[0]?.status, 'succeeded');
    assert.equal(finalizationLedger.rows[0]?.request_status, 'completed');
  } finally {
    await app.close();
    await Promise.all([pool.end(), secondaryPool.end()]);
  }
});
