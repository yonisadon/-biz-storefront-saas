import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { CRM_LEADS_LIST_SQL } from '../src/crmLeadsQuery';

const connectionString = process.env.CRM_TEST_DATABASE_URL;

test('CRM lead-list SQL paginates and filters with PostgreSQL using both normal and blind-index paths', {
  skip: !connectionString,
}, async () => {
  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  const firstId = '00000000-0000-0000-0000-000000000001';
  const secondId = '00000000-0000-0000-0000-000000000002';
  const thirdId = '00000000-0000-0000-0000-000000000003';
  const foreignId = '00000000-0000-0000-0000-000000000004';
  const tenantA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const tenantB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

  try {
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS app;
      CREATE OR REPLACE FUNCTION app.current_tenant_id()
      RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT NULLIF(current_setting('app.current_tenant', true), '')::uuid $$;
      CREATE TEMP TABLE leads (
        id uuid PRIMARY KEY,
        tenant_id uuid NOT NULL,
        customer_name text,
        customer_phone text,
        customer_name_encrypted text,
        customer_phone_encrypted text,
        customer_email text,
        message text,
        submission_channel text,
        status text,
        estimated_total_agorot integer,
        metadata jsonb,
        created_at timestamptz NOT NULL
      );
      CREATE TEMP TABLE lead_items (
        tenant_id uuid NOT NULL,
        lead_id uuid NOT NULL,
        item_name text NOT NULL,
        unit_price_agorot integer,
        quantity integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TEMP TABLE lead_notes (
        tenant_id uuid NOT NULL,
        lead_id uuid NOT NULL,
        body text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `INSERT INTO leads (id, tenant_id, customer_name, customer_phone, submission_channel, status, metadata, created_at)
       VALUES
         ($1, $4, 'Customer One', '+972501111111', 'site', 'pending_approval', '{}'::jsonb, '2026-01-03T10:00:00Z'),
         ($2, $4, 'Customer Two', '+972502222222', 'site', 'approved', '{}'::jsonb, '2026-01-02T10:00:00Z'),
         ($3, $4, 'Customer Three', '+972503333333', 'site', 'approved', '{}'::jsonb, '2026-01-01T10:00:00Z'),
         ($5, $6, 'Foreign Customer', '+972504444444', 'site', 'approved', '{}'::jsonb, '2026-01-04T10:00:00Z')`,
      [firstId, secondId, thirdId, tenantA, foreignId, tenantB],
    );
    await client.query(
      'INSERT INTO lead_items (tenant_id, lead_id, item_name, unit_price_agorot, quantity) VALUES ($1, $2, $3, $4, $5), ($6, $2, $7, $4, $5)',
      [tenantA, firstId, 'Service One', 10000, 1, tenantB, 'Foreign Service'],
    );
    await client.query(
      'INSERT INTO lead_notes (tenant_id, lead_id, body) VALUES ($1, $2, $3), ($4, $2, $5)',
      [tenantA, firstId, 'Test note', tenantB, 'Foreign note'],
    );
    await client.query("SELECT set_config('app.current_tenant', $1, false)", [tenantA]);

    const firstPage = await client.query(CRM_LEADS_LIST_SQL, [null, null, 2, 0]);
    assert.equal(firstPage.rows.length, 2);
    assert.equal(firstPage.rows[0].id, firstId);
    assert.equal(firstPage.rows[0].items[0].name, 'Service One');
    assert.equal(firstPage.rows[0].notes[0].body, 'Test note');
    assert.equal(firstPage.rows[0].items.length, 1, 'lead item aggregation must not cross tenant boundaries');
    assert.equal(firstPage.rows[0].notes.length, 1, 'lead note aggregation must not cross tenant boundaries');
    assert.ok(firstPage.rows.every((row) => row.id !== foreignId), 'lead list must explicitly filter the active tenant');

    const secondPage = await client.query(CRM_LEADS_LIST_SQL, [null, null, 2, 1]);
    assert.equal(secondPage.rows.length, 2);
    assert.equal(secondPage.rows[0].id, secondId);

    const filtered = await client.query(CRM_LEADS_LIST_SQL, ['approved', null, 2, 0]);
    assert.equal(filtered.rows.length, 2);
    assert.ok(filtered.rows.every((row) => row.status === 'approved'));

    // Candidate UUID filtering remains supported by the shared SQL query.
    const candidates = await client.query(CRM_LEADS_LIST_SQL, [null, [secondId, thirdId], 2, 0]);
    assert.equal(candidates.rows.length, 2);
    assert.deepEqual(candidates.rows.map((row) => row.id), [secondId, thirdId]);
  } finally {
    client.release();
    await pool.end();
  }
});
