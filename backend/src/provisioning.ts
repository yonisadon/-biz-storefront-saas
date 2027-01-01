import { randomUUID } from 'node:crypto';
import { createManagementToken } from './managementTokenCrypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { env } from './config';
import { HttpError } from './errors';
import { normalizeILPhone } from './util';
import { applyTenantMigrations } from './tenantMigrations';
import { adminConnectionStringForTarget, adminServerConnectionString } from './storageAdminResolver';
import { assertProvisioningTargetReady, planProvisioningStorage } from './provisioningStoragePlan';
import { assertTenantRlsSecurity } from './tenantRlsPostflight';
import { configureTenantRuntimeRole, runtimeConnectionStringForTarget } from './storageTargetResolver';

export type OwnerBusinessInput = {
  name: string;
  slug: string;
  whatsapp_number?: string;
  storefront_language: 'he' | 'en' | 'ru';
};

export type OwnerIdentity = {
  id: string;
  email: string;
  phone: string;
};

const TRANSIENT_DB_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH',
  '57P03', '08001', '08006',
]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectClientWithRetry(connectionString: string): Promise<pg.Client> {
  const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
  for (let attempt = 1; attempt <= 12; attempt++) {
    const client = new pg.Client({ connectionString, ...options, connectionTimeoutMillis: 5000 });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      const code = (error as { code?: string }).code;
      if (!code || !TRANSIENT_DB_CODES.has(code) || attempt === 12) throw error;
      await sleep(Math.min(1000 * attempt, 5000));
    }
  }
  throw new Error('PostgreSQL did not become available');
}

async function verifyTenantRuntimeAccess(
  serverId: string,
  databaseName: string,
  tenantId: string,
): Promise<void> {
  const runtime = await connectClientWithRetry(
    runtimeConnectionStringForTarget(serverId, databaseName, process.env),
  );
  try {
    await runtime.query('BEGIN');
    await runtime.query(
      "SELECT set_config('app.current_tenant', $1, true)",
      [tenantId],
    );
    const business = await runtime.query(
      'SELECT id FROM public.businesses WHERE id = $1',
      [tenantId],
    );
    if (business.rowCount !== 1) throw new Error('tenant_runtime_probe_failed');
    await runtime.query('ROLLBACK');
  } catch (error) {
    await runtime.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await runtime.end().catch(() => {});
  }
}

function quoteIdentifier(identifier: string): string {
  return '"' + identifier.replace(/"/g, '""') + '"';
}

export async function provisionBusinessForOwner(
  owner: OwnerIdentity,
  input: OwnerBusinessInput,
): Promise<{ id: string; name: string; slug: string; database: string; trial_ends_at: string; management_url: string }> {
  if (!env.SUPERADMIN_DATABASE_URL || !env.PUBLIC_BASE_URL) {
    throw new HttpError(503, 'provisioning_not_configured');
  }
  // Fail before provisioning any database resources if the dedicated encryption key is missing.
  const managementToken = createManagementToken();
  const whatsapp = input.whatsapp_number?.trim()
    ? normalizeILPhone(input.whatsapp_number)
    : null;
  if (input.whatsapp_number?.trim() && !whatsapp) throw new HttpError(400, 'invalid_il_phone');

  const options = { ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
  let registry: pg.Client | undefined;
  let databaseAdmin: pg.Client | undefined;
  let tenantAdmin: pg.Client | undefined;
  let tenantId: string | undefined;
  let databaseName: string | undefined;
  let targetId: string | undefined;
  let operationId: string | undefined;
  let storageMode: 'shared' | 'dedicated' | undefined;
  let storageServerId: string | undefined;

  try {
    registry = await connectClientWithRetry(env.SUPERADMIN_DATABASE_URL);

    const existingOwner = await registry.query(
      'SELECT 1 FROM public.platform_business_owners WHERE user_id = $1 LIMIT 1',
      [owner.id],
    );
    if (existingOwner.rowCount) throw new HttpError(409, 'business_already_exists');

    const duplicateContact = await registry.query(
      'SELECT 1 FROM public.businesses WHERE lower(COALESCE(email, \'\')) = $1 LIMIT 1',
      [owner.email.toLowerCase()],
    );
    if (duplicateContact.rowCount) throw new HttpError(409, 'business_contact_already_registered');

    let choice: { mode: 'shared' | 'dedicated'; serverId: string; targetId?: string };
    try {
      const policy = await registry.query(
        'SELECT default_mode, default_server_id, default_shared_target_id FROM app.storage_default_policy WHERE policy_id = 1',
      );
      if (!policy.rows[0]) throw new HttpError(409, 'storage_default_policy_not_configured');
      choice = policy.rows[0].default_mode === 'shared'
        ? { mode: 'shared', serverId: policy.rows[0].default_server_id, targetId: policy.rows[0].default_shared_target_id }
        : { mode: 'dedicated', serverId: policy.rows[0].default_server_id };
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42P01' || code === '3F000') choice = { mode: 'dedicated', serverId: 'primary' };
      else throw error;
    }
    const storagePlan = await planProvisioningStorage(registry, choice);
    storageMode = storagePlan.mode;
    storageServerId = storagePlan.serverId;
    databaseName = storagePlan.mode === 'shared' ? storagePlan.databaseName : undefined;
    databaseAdmin = await connectClientWithRetry(adminServerConnectionString(storageServerId, process.env));

    await registry.query('BEGIN');
    try {
      const created = await registry.query(
        'SELECT app.create_business($1, $2, $3, $4::jsonb) AS id',
        [
          input.slug,
          input.name,
          whatsapp,
          JSON.stringify({
            storefront_language: input.storefront_language,
            contact_options: {
              products: { whatsapp_enabled: false, crm_enabled: true },
              services: { calendar_enabled: true, whatsapp_enabled: false, crm_enabled: false },
            },
            opening_hours: {
              days: { sun: [], mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] },
              out_of_hours_banner: { enabled: false, message: '' },
            },
          }),
        ],
      );
      tenantId = created.rows[0]?.id;
      if (!tenantId) throw new Error('business_creation_failed');
      await registry.query(
        'UPDATE public.businesses SET phone = $2, email = $3, status = $4 WHERE id = $1',
        [tenantId, owner.phone, owner.email, 'suspended'],
      );
      await registry.query('COMMIT');
    } catch (error) {
      await registry.query('ROLLBACK').catch(() => {});
      throw error;
    }

    if (storagePlan.mode === 'dedicated') {
      databaseName = `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
      const migrationFiles = readdirSync(join(process.cwd(), 'migrations'))
        .filter((file) => /^tenant-\\d{3}[-_][a-z0-9_-]+\\.sql$/i.test(file))
        .sort();
      const schemaVersion = migrationFiles[migrationFiles.length - 1] ?? 'tenant-schema.sql';
      const target = await registry.query(
        `INSERT INTO app.storage_targets
           (server_id, database_name, storage_mode, lifecycle_state, schema_version)
         VALUES ($1, $2, 'dedicated', 'provisioning', $3)
         RETURNING target_id`,
        [storageServerId, databaseName, schemaVersion],
      );
      targetId = target.rows[0].target_id;
    } else {
      targetId = storagePlan.targetId;
    }

    const schemaVersion = storagePlan.mode === 'shared'
      ? storagePlan.schemaVersion
      : (await registry.query('SELECT schema_version FROM app.storage_targets WHERE target_id = $1', [targetId])).rows[0]?.schema_version;
    if (!schemaVersion) throw new Error('storage_target_schema_version_missing');

    const operation = await registry.query(
      `INSERT INTO app.storage_operations
         (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by, started_at)
       VALUES ('provision', $1, $2, $3::jsonb, 'running', 'owner_signup', now())
       RETURNING operation_id`,
      [tenantId, randomUUID(), JSON.stringify({
        environment: process.env.NODE_ENV || 'production',
        server_id: storageServerId,
        target_id: targetId,
        database_name: databaseName,
        storage_mode: storageMode,
        schema_version: schemaVersion,
      })],
    );
    operationId = operation.rows[0].operation_id;

    if (storageMode === 'dedicated') {
      if (!databaseName) throw new Error('storage_provisioning_plan_incomplete');
      await databaseAdmin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    }

    tenantAdmin = await connectClientWithRetry(adminConnectionStringForTarget(storageServerId!, databaseName!, process.env));
    if (storageMode === 'dedicated') {
      if (!databaseName) throw new Error('storage_provisioning_plan_incomplete');
      const schema = readFileSync(join(process.cwd(), 'migrations/tenant-schema.sql'), 'utf8');
      await tenantAdmin.query(schema);
      await configureTenantRuntimeRole(tenantAdmin, storageServerId!, process.env);
      await databaseAdmin.query(`GRANT CONNECT ON DATABASE ${quoteIdentifier(databaseName)} TO app_runtime, app_superadmin`);
      await applyTenantMigrations(tenantAdmin);
      await assertTenantRlsSecurity(tenantAdmin, `${storageServerId}/${databaseName}`);
      await registry.query(
        `UPDATE app.storage_targets
            SET lifecycle_state = 'ready', readiness_verified_at = now(), updated_at = now()
          WHERE target_id = $1 AND lifecycle_state = 'provisioning'`,
        [targetId],
      );
    }

    if (!databaseName || !targetId || !operationId) throw new Error('storage_provisioning_plan_incomplete');

    const business = await registry.query(
      `SELECT id, slug, name, status, whatsapp_number, phone, email, about_text,
              locale, timezone, config
         FROM public.businesses WHERE id = $1`,
      [tenantId],
    );
    const b = business.rows[0];
    if (!b) throw new Error('created_business_not_found');

    await tenantAdmin.query(
      `INSERT INTO public.businesses
         (id, slug, name, status, whatsapp_number, phone, email, about_text, locale, timezone, config)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
      [b.id, b.slug, b.name, 'suspended', b.whatsapp_number, b.phone, b.email,
       b.about_text, b.locale, b.timezone, JSON.stringify(b.config)],
    );

    // The schema and tenant migrations run before this business row exists.
    // Initialize its Push settings now, so customer Push works immediately
    // without requiring the owner to open the settings screen first.
    await tenantAdmin.query(
      'INSERT INTO public.push_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING',
      [tenantId],
    );

    // Do not activate an owner-created business until the app_runtime login can
    // enter the tenant context and read that tenant's business row. This probe
    // applies equally to Shared and Dedicated targets.
    await verifyTenantRuntimeAccess(storageServerId!, databaseName!, tenantId);

    // Initialize customer SMS preferences with explicit defaults for every new tenant.

    const client = registry;
    if (!client) throw new Error('registry_connection_unavailable');
    let trialEndsAt = '';
    try {
      await client.query('BEGIN');
      await assertProvisioningTargetReady(client, {
        serverId: storagePlan.serverId,
        targetId,
        databaseName,
        mode: storagePlan.mode,
        schemaVersion,
      });
      await client.query(
        `UPDATE app.storage_operations SET status = 'succeeded', completed_at = now()
          WHERE operation_id = $1 AND status = 'running'`,
        [operationId],
      );
      await client.query(
        `INSERT INTO app.tenant_storage_assignments
           (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
         VALUES ($1, $2, $3, 'owner_signup', $4)`,
        [tenantId, targetId, storageMode, operationId],
      );
      await client.query(
        'INSERT INTO public.platform_business_owners (user_id, tenant_id) VALUES ($1, $2)',
        [owner.id, tenantId],
      );
      await client.query(
        "INSERT INTO public.access_tokens (tenant_id, token_hash, encrypted_token, label) VALUES ($1, $2, $3, 'permanent seller link')",
        [tenantId, managementToken.tokenHash, managementToken.encryptedToken],
      );
      const subscription = await client.query(
        `INSERT INTO public.platform_subscriptions
           (tenant_id, status, plan_code, trial_started_at, trial_ends_at)
         VALUES ($1, 'trialing', 'standard', now(), now() + interval '30 days')
         RETURNING trial_ends_at`,
        [tenantId],
      );
      trialEndsAt = subscription.rows[0].trial_ends_at;
      await client.query(
        'INSERT INTO public.platform_audit_log (actor_type, actor_user_id, actor_email, action, tenant_id, metadata) VALUES (\'owner\', $1, $2, \'business_created\', $3, $4::jsonb)',
        [owner.id, owner.email, tenantId, JSON.stringify({ slug: input.slug, trial_days: 30 })],
      );
      await tenantAdmin.query('UPDATE public.businesses SET status = $2 WHERE id = $1', [tenantId, 'active']);
      await client.query('UPDATE public.businesses SET status = $2 WHERE id = $1', [tenantId, 'active']);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }

    return {
      id: tenantId,
      name: b.name,
      slug: b.slug,
      database: databaseName,
      trial_ends_at: trialEndsAt,
      management_url: `${env.PUBLIC_BASE_URL!.replace(/\/+$/, '')}/manage/${managementToken.token}`,
    };
  } catch (error) {
    if (tenantAdmin) {
      await tenantAdmin.end().catch((cleanupErr) => {
        console.error('Tenant connection close failed during owner provisioning rollback:', cleanupErr);
      });
      tenantAdmin = undefined;
    }

    let cleanupFailed = false;
    if (storageMode === 'dedicated' && databaseName && databaseAdmin) {
      try {
        await databaseAdmin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`);
      } catch (cleanupErr) {
        cleanupFailed = true;
        console.error('Dedicated tenant database cleanup failed; preserving suspended business:', { tenantId, databaseName, storageServerId, error: cleanupErr });
      }
    } else if (storageMode === 'shared' && databaseName && tenantId) {
      let sharedCleanup: pg.Client | undefined;
      try {
        sharedCleanup = await connectClientWithRetry(adminConnectionStringForTarget(storageServerId!, databaseName, process.env));
        await sharedCleanup.query('DELETE FROM public.businesses WHERE id = $1', [tenantId]);
      } catch (cleanupErr) {
        cleanupFailed = true;
        console.error('Shared tenant row cleanup failed; preserving suspended business:', { tenantId, databaseName, storageServerId, error: cleanupErr });
      } finally {
        if (sharedCleanup) await sharedCleanup.end().catch(() => {});
      }
    }

    if (tenantId && registry) {
      if (operationId) {
        await registry.query(
          `UPDATE app.storage_operations SET status = 'failed', last_error = $2, completed_at = now()
            WHERE operation_id = $1 AND status <> 'succeeded'`,
          [operationId, error instanceof Error ? error.message.slice(0, 3900) : 'owner_provisioning_failed'],
        ).catch((recordErr) => console.error('Could not record failed owner storage operation:', recordErr));
      }
      if (cleanupFailed) {
        await registry.query("UPDATE public.businesses SET status = 'suspended' WHERE id = $1", [tenantId]).catch(() => {});
      } else {
        try {
          await registry.query('DELETE FROM public.businesses WHERE id = $1', [tenantId]);
        } catch (cleanupErr) {
          cleanupFailed = true;
          console.error('Registry cleanup failed during owner provisioning rollback:', cleanupErr);
          await registry.query("UPDATE public.businesses SET status = 'suspended' WHERE id = $1", [tenantId]).catch(() => {});
        }
      }
      if (storageMode === 'dedicated' && targetId) {
        await registry.query(
          `UPDATE app.storage_targets SET lifecycle_state = 'error', readiness_verified_at = NULL, updated_at = now()
            WHERE target_id = $1 AND NOT EXISTS (
              SELECT 1 FROM app.tenant_storage_assignments WHERE target_id = $1
            )`,
          [targetId],
        ).catch(() => {});
      }
    }

    if (cleanupFailed) {
      throw new HttpError(500, 'business_provisioning_cleanup_pending',
        'Business setup failed and automatic cleanup could not be completed. The business was kept suspended for safe recovery.');
    }
    if ((error as { code?: string }).code === '23505') {
      throw new HttpError(409, 'slug_or_business_contact_already_exists');
    }
    if (error instanceof HttpError) throw error;
    throw new HttpError(500, 'business_provisioning_failed');
  } finally {
    if (tenantAdmin) await tenantAdmin.end().catch(() => {});
    if (databaseAdmin) await databaseAdmin.end().catch(() => {});
    if (registry) await registry.end().catch(() => {});
  }
}

