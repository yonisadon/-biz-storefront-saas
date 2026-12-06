import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { relayPendingCommunicationRows } from '../src/communicationQueue';

function fakeTenantDb(rows: Array<{ id: string; channel: 'sms' | 'whatsapp'; event_type: string }>) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('SELECT id, channel, event_type')) return { rows, rowCount: rows.length };
      return { rows: [], rowCount: rows.length };
    },
  };
  return { db: db as unknown as pg.PoolClient, calls };
}

test('relay inserts central references before marking tenant outbox rows', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000001', channel: 'sms' as const, event_type: 'appointment_confirmation' },
    { id: '00000000-0000-0000-0000-000000000002', channel: 'whatsapp' as const, event_type: 'appointment_cancelled' },
  ];
  const { db, calls } = fakeTenantDb(rows);
  const inserted: Array<{ tenantId: string; messageId: string; channel: string }> = [];

  const count = await relayPendingCommunicationRows(db, 'tenant-a', async (tenantId, message) => {
    inserted.push({ tenantId, messageId: message.id, channel: message.channel });
  });

  assert.equal(count, 2);
  assert.deepEqual(inserted, [
    { tenantId: 'tenant-a', messageId: rows[0].id, channel: 'sms' },
    { tenantId: 'tenant-a', messageId: rows[1].id, channel: 'whatsapp' },
  ]);
  assert.match(calls[0].sql, /status = 'pending_dispatch'/);
  assert.match(calls[0].sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(calls[1].sql, /SET dispatch_enqueued_at = now()/);
  assert.deepEqual(calls[1].values, [rows.map((row) => row.id)]);
});

test('relay leaves tenant rows eligible when the central insert fails', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000003', channel: 'sms' as const, event_type: 'appointment_updated' },
  ];
  const { db, calls } = fakeTenantDb(rows);
  await assert.rejects(
    () => relayPendingCommunicationRows(db, 'tenant-a', async () => {
      throw new Error('registry temporarily unavailable');
    }),
    /registry temporarily unavailable/,
  );
  assert.equal(calls.length, 1, 'tenant dispatch marker must not be updated after a failed central insert');
});

test('relay does not issue central inserts or marker updates when no tenant messages are pending', async () => {
  const { db, calls } = fakeTenantDb([]);
  let centralInsertCount = 0;
  const count = await relayPendingCommunicationRows(db, 'tenant-a', async () => {
    centralInsertCount++;
  });
  assert.equal(count, 0);
  assert.equal(centralInsertCount, 0);
  assert.equal(calls.length, 1);
});
