import pg from 'pg';
import { resolveLegacyDedicatedStorage, resolveReadyStorageAssignment, type StorageAssignmentRow } from '../src/storageTargetResolver';
import {
  customerLeadSearchTokens,
  customerPhoneLookupHash,
  decryptCustomerPii,
} from '../src/customerPiiCrypto';
import { normalizeILPhone } from '../src/util';

const registryUrl = process.env.APP_DATABASE_URL;
const encryptionKey = process.env.CUSTOMER_PII_ENCRYPTION_KEY;
const hmacKey = process.env.CUSTOMER_PII_SEARCH_HMAC_KEY;
const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
if (!registryUrl) throw new Error('APP_DATABASE_URL is required');
if (!encryptionKey || !/^[a-f0-9]{64}$/i.test(encryptionKey)) throw new Error('CUSTOMER_PII_ENCRYPTION_KEY must be a 32-byte hex secret');
if (!hmacKey || !/^[a-f0-9]{64}$/i.test(hmacKey)) throw new Error('CUSTOMER_PII_SEARCH_HMAC_KEY must be a 32-byte hex secret');

type Tenant = StorageAssignmentRow & {
  tenant_id: string;
  legacy_database_name: string | null;
  has_assignment: boolean;
};
function tenantDatabaseUrl(tenant: Tenant): string {
  if (tenant.has_assignment && tenant.assigned_by !== 'legacy-backfill') {
    if (!tenant.assigned_by) throw new Error('Tenant storage assignment actor is missing; refusing operation.');
    return resolveReadyStorageAssignment(tenant.tenant_id, tenant, process.env).connectionString;
  }
  if (tenant.has_assignment && tenant.assigned_by !== 'legacy-backfill') throw new Error('Invalid tenant storage assignment; refusing customer contact index backfill.');
  if (tenant.storage_mode && tenant.storage_mode !== 'dedicated') {
    throw new Error('Legacy tenant storage mapping is not Dedicated; refusing customer contact index backfill.');
  }
  if (tenant.server_id && tenant.server_id !== 'primary') {
    throw new Error('Legacy tenant storage server is not primary; refusing customer contact index backfill.');
  }
  if (tenant.database_name !== tenant.legacy_database_name) {
    throw new Error('Legacy and normalized tenant mappings disagree; refusing customer contact index backfill.');
  }
  return resolveLegacyDedicatedStorage(
    tenant.tenant_id, tenant.legacy_database_name ?? tenant.database_name, process.env,
  ).connectionString;
}

async function backfillTenant(tenant: Tenant): Promise<{ leads: number; waitlist: number }> {
  const db = new pg.Client({ connectionString: tenantDatabaseUrl(tenant), ssl, connectionTimeoutMillis: 10000 });
  await db.connect();
  let leadCount = 0;
  let waitlistCount = 0;
  const activeWaitlistKeys = new Map<string, string>();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenant.tenant_id]);
    const schema = await db.query(
      "SELECT to_regclass('public.lead_customer_search_grams') AS grams, " +
      "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='waitlist_entries' AND column_name='customer_phone_lookup_hash') AS waitlist_hash",
    );
    if (!schema.rows[0]?.grams || !schema.rows[0]?.waitlist_hash) {
      throw new Error('Tenant ' + tenant.database_name + ' is missing tenant-024 customer PII index schema; run tenant migrations first.');
    }

    let lastLeadId: string | null = null;
    while (true) {
      const leads = await db.query(
        `SELECT id, customer_name, customer_phone, customer_name_encrypted, customer_phone_encrypted
           FROM public.leads
          WHERE ($1::uuid IS NULL OR id > $1::uuid)
          ORDER BY id
          LIMIT 300`,
        [lastLeadId],
      );
      if (!leads.rows.length) break;
      const leadIds: string[] = [];
      const tokens: string[] = [];
      for (const row of leads.rows) {
        const name = decryptCustomerPii(tenant.tenant_id, 'leads', 'customer_name', row.customer_name_encrypted, row.customer_name);
        const phone = decryptCustomerPii(tenant.tenant_id, 'leads', 'customer_phone', row.customer_phone_encrypted, row.customer_phone);
        for (const token of customerLeadSearchTokens(tenant.tenant_id, name, phone)) {
          leadIds.push(row.id as string);
          tokens.push(token);
        }
        leadCount++;
      }
      await db.query(
        'DELETE FROM public.lead_customer_search_grams WHERE tenant_id = app.current_tenant_id() AND lead_id = ANY($1::uuid[])',
        [leads.rows.map((row) => row.id)],
      );
      if (tokens.length) {
        await db.query(
          'INSERT INTO public.lead_customer_search_grams (tenant_id, lead_id, token) ' +
          'SELECT app.current_tenant_id(), x.lead_id, x.token FROM unnest($1::uuid[], $2::text[]) AS x(lead_id, token) ON CONFLICT DO NOTHING',
          [leadIds, tokens],
        );
      }
      lastLeadId = leads.rows[leads.rows.length - 1].id as string;
    }

    let lastWaitlistId: string | null = null;
    while (true) {
      const entries = await db.query(
        `SELECT id, status, service_ids, preferred_date::text AS preferred_date,
                preferred_time::text AS preferred_time, customer_phone,
                customer_phone_encrypted, customer_phone_lookup_hash
           FROM public.waitlist_entries
          WHERE ($1::uuid IS NULL OR id > $1::uuid)
          ORDER BY id
          LIMIT 300`,
        [lastWaitlistId],
      );
      if (!entries.rows.length) break;
      const ids: string[] = [];
      const hashes: string[] = [];
      for (const row of entries.rows) {
        const phone = decryptCustomerPii(
          tenant.tenant_id, 'waitlist_entries', 'customer_phone',
          row.customer_phone_encrypted, row.customer_phone,
        );
        const normalizedPhone = phone ? normalizeILPhone(phone) : null;
        if (!normalizedPhone) {
          throw new Error('Waitlist entry ' + row.id + ' has an invalid or missing customer phone; refusing to build a partial lookup index.');
        }
        const hash = customerPhoneLookupHash(tenant.tenant_id, normalizedPhone);
        if (row.status === 'waiting') {
          const duplicateKey = JSON.stringify([
            hash,
            row.service_ids,
            row.preferred_date,
            row.preferred_time ?? '00:00:00',
          ]);
          const previousId = activeWaitlistKeys.get(duplicateKey);
          if (previousId) {
            throw new Error(
              'Duplicate active waitlist requests detected in ' + tenant.database_name +
              ' (entry IDs ' + previousId + ' and ' + row.id +
              '). Resolve these records before retrying the customer PII index backfill.',
            );
          }
          activeWaitlistKeys.set(duplicateKey, row.id as string);
        }
        if (hash !== row.customer_phone_lookup_hash) {
          ids.push(row.id as string);
          hashes.push(hash);
        }
        waitlistCount++;
      }
      if (ids.length) {
        await db.query(
          'UPDATE public.waitlist_entries w SET customer_phone_lookup_hash = x.hash ' +
          'FROM unnest($1::uuid[], $2::text[]) AS x(id, hash) WHERE w.id = x.id',
          [ids, hashes],
        );
      }
      lastWaitlistId = entries.rows[entries.rows.length - 1].id as string;
    }

    const verification = await db.query(
      `SELECT
         (SELECT count(*)::int
            FROM public.leads l
           WHERE NOT EXISTS (
             SELECT 1 FROM public.lead_customer_search_grams g
              WHERE g.tenant_id = l.tenant_id AND g.lead_id = l.id
           )) AS leads_missing_search_index,
         (SELECT count(*)::int
            FROM public.waitlist_entries
           WHERE customer_phone_lookup_hash IS NULL) AS waitlist_missing_phone_hash`,
    );
    const missingLeads = Number(verification.rows[0]?.leads_missing_search_index ?? 0);
    const missingWaitlist = Number(verification.rows[0]?.waitlist_missing_phone_hash ?? 0);
    if (missingLeads || missingWaitlist) {
      throw new Error(
        'Customer PII index verification failed for ' + tenant.database_name +
        ': leads missing search index=' + missingLeads +
        ', waitlist entries missing phone hash=' + missingWaitlist + '.',
      );
    }

    await db.query('COMMIT');
    return { leads: leadCount, waitlist: waitlistCount };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await db.end();
  }
}

async function main() {
  const registry = new pg.Client({ connectionString: registryUrl, ssl, connectionTimeoutMillis: 10000 });
  await registry.connect();
  try {
    let tenants: Tenant[];
    try {
      const result = await registry.query(
        `SELECT b.id::text AS tenant_id, COALESCE(t.database_name, td.database_name) AS database_name,
                td.database_name AS legacy_database_name,
                COALESCE(t.server_id, 'primary') AS server_id,
                COALESCE(a.storage_mode, 'dedicated') AS storage_mode,
                a.assigned_by, a.tenant_id IS NOT NULL AS has_assignment,
                t.lifecycle_state, t.schema_version, t.readiness_verified_at,
                s.enabled AS server_enabled
           FROM public.businesses b
           LEFT JOIN app.tenant_storage_assignments a ON a.tenant_id = b.id
           LEFT JOIN app.storage_targets t ON t.target_id = a.target_id
           LEFT JOIN app.storage_servers s ON s.server_id = t.server_id
           LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id
          WHERE a.tenant_id IS NOT NULL OR td.tenant_id IS NOT NULL
          ORDER BY b.id`,
      );
      tenants = result.rows as Tenant[];
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== '42P01' && code !== '3F000') throw error;
      const legacy = await registry.query(
        `SELECT tenant_id::text, database_name, database_name AS legacy_database_name,
                'primary'::text AS server_id, 'dedicated'::text AS storage_mode,
                NULL::text AS assigned_by, false AS has_assignment, NULL::text AS lifecycle_state,
                NULL::text AS schema_version, NULL::timestamptz AS readiness_verified_at,
                true AS server_enabled
           FROM app.tenant_databases ORDER BY tenant_id`,
      );
      tenants = legacy.rows as Tenant[];
    }
    // Validate the complete inventory before changing any tenant search indexes.
    for (const tenant of tenants) tenantDatabaseUrl(tenant);
    let totalLeads = 0;
    let totalWaitlist = 0;
    for (const tenant of tenants) {
      const counts = await backfillTenant(tenant);
      totalLeads += counts.leads;
      totalWaitlist += counts.waitlist;
      console.log('Customer contact index backfill completed for ' + tenant.server_id + '/' + tenant.database_name +
        ': processed ' + counts.leads + ' CRM leads and ' + counts.waitlist + ' waitlist entries.');
    }
    console.log('Customer contact index backfill complete. CRM leads: ' + totalLeads + '; waitlist entries: ' + totalWaitlist + '.');
  } finally {
    await registry.end();
  }
}

main().catch((error) => {
  console.error('Customer contact index backfill failed:', error instanceof Error ? error.message : 'unknown_error');
  process.exitCode = 1;
});
