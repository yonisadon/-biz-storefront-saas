import pg from 'pg';
import {
  customerLeadSearchTokens,
  customerPhoneLookupHash,
  decryptCustomerPii,
} from '../src/customerPiiCrypto';

const registryUrl = process.env.APP_DATABASE_URL;
const encryptionKey = process.env.CUSTOMER_PII_ENCRYPTION_KEY;
const hmacKey = process.env.CUSTOMER_PII_SEARCH_HMAC_KEY;
const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
if (!registryUrl) throw new Error('APP_DATABASE_URL is required');
if (!encryptionKey || !/^[a-f0-9]{64}$/i.test(encryptionKey)) throw new Error('CUSTOMER_PII_ENCRYPTION_KEY must be a 32-byte hex secret');
if (!hmacKey || !/^[a-f0-9]{64}$/i.test(hmacKey)) throw new Error('CUSTOMER_PII_SEARCH_HMAC_KEY must be a 32-byte hex secret');

type Tenant = { tenant_id: string; database_name: string };
function databaseUrl(name: string): string {
  const url = new URL(registryUrl!);
  url.pathname = '/' + name;
  return url.toString();
}
function expectedDatabaseName(id: string): string {
  return 'biz_' + id.replace(/-/g, '').slice(0, 24);
}

async function backfillTenant(tenant: Tenant): Promise<{ leads: number; waitlist: number }> {
  if (tenant.database_name !== expectedDatabaseName(tenant.tenant_id)) {
    throw new Error('Unexpected tenant database mapping; refusing PII index backfill.');
  }
  const db = new pg.Client({ connectionString: databaseUrl(tenant.database_name), ssl, connectionTimeoutMillis: 10000 });
  await db.connect();
  let leadCount = 0;
  let waitlistCount = 0;
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenant.tenant_id]);
    const schema = await db.query(
      "SELECT to_regclass('public.lead_customer_search_grams') AS grams, " +
      "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='waitlist_entries' AND column_name='customer_phone_lookup_hash') AS waitlist_hash",
    );
    if (!schema.rows[0]?.grams || !schema.rows[0]?.waitlist_hash) {
      throw new Error('Tenant ' + tenant.database_name + ' is missing tenant-024 PII index schema; run tenant migrations first.');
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
      for (const row of leads.rows) {
        const name = decryptCustomerPii(tenant.tenant_id, 'leads', 'customer_name', row.customer_name_encrypted, row.customer_name);
        const phone = decryptCustomerPii(tenant.tenant_id, 'leads', 'customer_phone', row.customer_phone_encrypted, row.customer_phone);
        const tokens = customerLeadSearchTokens(tenant.tenant_id, name, phone);
        if (tokens.length) {
          await db.query(
            'INSERT INTO public.lead_customer_search_grams (tenant_id, lead_id, token) SELECT app.current_tenant_id(), $1, token FROM unnest($2::text[]) AS token ON CONFLICT DO NOTHING',
            [row.id, tokens],
          );
        }
        leadCount++;
      }
      lastLeadId = leads.rows[leads.rows.length - 1].id as string;
    }

    let lastWaitlistId: string | null = null;
    while (true) {
      const entries = await db.query(
        `SELECT id, customer_phone, customer_phone_encrypted, customer_phone_lookup_hash
           FROM public.waitlist_entries
          WHERE ($1::uuid IS NULL OR id > $1::uuid)
          ORDER BY id
          LIMIT 300`,
        [lastWaitlistId],
      );
      if (!entries.rows.length) break;
      for (const row of entries.rows) {
        const phone = decryptCustomerPii(tenant.tenant_id, 'waitlist_entries', 'customer_phone', row.customer_phone_encrypted, row.customer_phone);
        if (phone) {
          const hash = customerPhoneLookupHash(tenant.tenant_id, phone);
          if (hash !== row.customer_phone_lookup_hash) {
            await db.query('UPDATE public.waitlist_entries SET customer_phone_lookup_hash = $1 WHERE id = $2', [hash, row.id]);
          }
        }
        waitlistCount++;
      }
      lastWaitlistId = entries.rows[entries.rows.length - 1].id as string;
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
    const result = await registry.query(
      'SELECT tenant_id::text, database_name FROM app.tenant_databases ORDER BY tenant_id',
    );
    let totalLeads = 0;
    let totalWaitlist = 0;
    for (const tenant of result.rows as Tenant[]) {
      const counts = await backfillTenant(tenant);
      totalLeads += counts.leads;
      totalWaitlist += counts.waitlist;
      console.log('PII blind-index backfill completed for ' + tenant.database_name +
        ': processed ' + counts.leads + ' CRM leads and ' + counts.waitlist + ' waitlist entries.');
    }
    console.log('PII blind-index backfill complete. CRM leads: ' + totalLeads + '; waitlist entries: ' + totalWaitlist + '.');
  } finally {
    await registry.end();
  }
}

main().catch((error) => {
  console.error('Customer PII blind-index backfill failed:', error instanceof Error ? error.message : 'unknown_error');
  process.exitCode = 1;
});
