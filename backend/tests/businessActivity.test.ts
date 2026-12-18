import test from 'node:test';
import assert from 'node:assert/strict';
import { recordBusinessActivity } from '../src/businessActivity';

test('business activity writes event and monthly aggregate through one idempotent SQL statement', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    async query(sql: string, values: unknown[]) {
      calls.push({ sql, values });
      return { rowCount: 1 };
    },
  };
  const recorded = await recordBusinessActivity(db, {
    eventType: 'appointment_booked',
    actor: 'customer',
    origin: 'website',
    timezone: 'Asia/Jerusalem',
    appointmentId: '00000000-0000-0000-0000-000000000001',
    serviceName: 'Nail treatment',
    idempotencyKey: 'appointment:00000000-0000-0000-0000-000000000001:booked',
  });
  assert.equal(recorded, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /ON CONFLICT \(tenant_id, idempotency_key\) DO NOTHING/);
  assert.match(calls[0].sql, /business_activity_monthly_summaries/);
  assert.match(calls[0].sql, /date_trunc\('month', local_date\)/);
});

test('duplicate business activity idempotency key does not increment the summary', async () => {
  const db = { async query() { return { rowCount: 0 }; } };
  const recorded = await recordBusinessActivity(db, {
    eventType: 'appointment_cancelled_by_customer',
    actor: 'customer',
    origin: 'website',
    timezone: 'Asia/Jerusalem',
    appointmentId: '00000000-0000-0000-0000-000000000001',
    idempotencyKey: 'appointment:00000000-0000-0000-0000-000000000001:cancelled:1',
  });
  assert.equal(recorded, false);
});

test('business activity rejects missing timezone or idempotency key before issuing SQL', async () => {
  let calls = 0;
  const db = { async query() { calls++; return { rowCount: 1 }; } };
  const base = {
    eventType: 'waitlist_requested' as const,
    actor: 'customer' as const,
    origin: 'website' as const,
    timezone: 'Asia/Jerusalem',
    idempotencyKey: 'waitlist:request:1',
  };
  await assert.rejects(() => recordBusinessActivity(db, { ...base, timezone: ' ' }), /timezone_required/);
  await assert.rejects(() => recordBusinessActivity(db, { ...base, idempotencyKey: ' ' }), /idempotency_key_required/);
  assert.equal(calls, 0);
});
