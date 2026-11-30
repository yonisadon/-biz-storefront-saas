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

  try {
    await client.query(`
      CREATE TEMP TABLE leads (
        id uuid PRIMARY KEY,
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
        lead_id uuid NOT NULL,
        item_name text NOT NULL,
        unit_price_agorot integer,
        quantity integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TEMP TABLE lead_notes (
        lead_id uuid NOT NULL,
        body text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `INSERT INTO leads (id, customer_name, customer_phone, submission_channel, status, metadata, created_at)
       VALUES
         ($1, 'Customer One', '+972501111111', 'site', 'pending_approval', '{}'::jsonb, '2026-01-03T10:00:00Z'),
         ($2, 'Customer Two', '+972502222222', 'site', 'approved', '{}'::jsonb, '2026-01-02T10:00:00Z'),
         ($3, 'Customer Three', '+972503333333', 'site', 'approved', '{}'::jsonb, '2026-01-01T10:00:00Z')`,
      [firstId, secondId, thirdId],
    );
    await client.query(
      'INSERT INTO lead_items (lead_id, item_name, unit_price_agorot, quantity) VALUES ($1, $2, $3, $4)',
      [firstId, 'Service One', 10000, 1],
    );
    await client.query('INSERT INTO lead_notes (lead_id, body) VALUES ($1, $2)', [firstId, 'Test note']);

    const firstPage = await client.query(CRM_LEADS_LIST_SQL, [null, null, 2, 0]);
    assert.equal(firstPage.rows.length, 2);
    assert.equal(Number(firstPage.rows[0].total), 3);
    assert.equal(firstPage.rows[0].id, firstId);
    assert.equal(firstPage.rows[0].items[0].name, 'Service One');
    assert.equal(firstPage.rows[0].notes[0].body, 'Test note');

    const secondPage = await client.query(CRM_LEADS_LIST_SQL, [null, null, 2, 1]);
    assert.equal(secondPage.rows.length, 2);
    assert.equal(secondPage.rows[0].id, secondId);

    const filtered = await client.query(CRM_LEADS_LIST_SQL, ['approved', null, 2, 0]);
    assert.equal(filtered.rows.length, 2);
    assert.ok(filtered.rows.every((row) => row.status === 'approved'));

    // Search mode supplies candidate UUIDs and intentionally fetches all candidates
    // before decrypting/verifying and applying the requested page in application code.
    const candidates = await client.query(CRM_LEADS_LIST_SQL, [null, [secondId, thirdId], 2, 0]);
    assert.equal(candidates.rows.length, 2);
    assert.deepEqual(candidates.rows.map((row) => row.id), [secondId, thirdId]);
  } finally {
    client.release();
    await pool.end();
  }
});
