import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { claimCommunicationDispatchJobsWithClient, communicationRetryDelaySeconds, isRetryableCommunicationInfrastructureError, relayPendingCommunicationRows } from '../src/communicationQueue';

function fakeTenantDb(rows: Array<{ id: string; channel: 'sms' | 'whatsapp'; event_type: string; delivery_mode: 'preview' | 'simulation' | 'provider'; quota_units: number }>) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('SELECT id, channel, event_type, delivery_mode, quota_units')) return { rows, rowCount: rows.length };
      return { rows: [], rowCount: rows.length };
    },
  };
  return { db: db as unknown as pg.PoolClient, calls };
}

function fakeRegistryClient(options: {
  cursor?: string | null;
  jobs?: Array<Record<string, unknown>>;
  failClaim?: boolean;
}) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql === 'SELECT last_dispatched_tenant_id FROM public.platform_communication_relay_state WHERE id = 1 FOR UPDATE') {
        return { rows: [{ last_dispatched_tenant_id: options.cursor ?? null }], rowCount: 1 };
      }
      if (sql.includes('WITH ranked AS')) {
        if (options.failClaim) throw new Error('claim_failed');
        return { rows: options.jobs ?? [], rowCount: (options.jobs ?? []).length };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => {},
  };
  return { client: client as unknown as pg.PoolClient, calls };
}

test('central claim takes one due job per tenant with a lease and fair cursor', async () => {
  const jobs = [
    { id: 'job-a', tenant_id: 'tenant-a', communication_id: 'message-a', channel: 'sms', event_type: 'appointment_confirmation', priority: 5, attempt_count: 1 },
    { id: 'job-b', tenant_id: 'tenant-b', communication_id: 'message-b', channel: 'whatsapp', event_type: 'appointment_cancelled', priority: 20, attempt_count: 1 },
  ];
  const { client, calls } = fakeRegistryClient({ cursor: 'tenant-0', jobs });
  const claimed = await claimCommunicationDispatchJobsWithClient(client, 20, 'worker-ci', 45);
  assert.deepEqual(claimed, jobs);
  assert.equal(calls[0].sql, 'BEGIN');
  assert.match(calls[1].sql, /FOR UPDATE/);
  assert.match(calls[2].sql, /row_number\(\) OVER/);
  assert.match(calls[2].sql, /FOR UPDATE OF q SKIP LOCKED/);
  assert.match(calls[2].sql, /locked_until = now\(\) \+ make_interval/);
  assert.match(calls[2].sql, /attempt_count = q.attempt_count \+ 1/);
  assert.ok(calls[2].sql.includes('last_dispatched_tenant_id'));
  assert.ok(calls[2].sql.includes("active.status = 'processing'"));
  assert.ok(calls[2].sql.includes('active.locked_until > now()'));
  assert.deepEqual(calls[2].values, [20, 'tenant-0', 45, 'worker-ci']);
  assert.equal(calls.at(-1)?.sql, 'COMMIT');
});

test('failed central claim rolls back its transaction', async () => {
  const { client, calls } = fakeRegistryClient({ failClaim: true });
  const { claimCommunicationDispatchJobsWithClient } = await import('../src/communicationQueue');
  await assert.rejects(
    () => claimCommunicationDispatchJobsWithClient(client, 10, 'worker-ci'),
    /claim_failed/,
  );
  assert.equal(calls.at(-1)?.sql, 'ROLLBACK');
});

test('relay inserts central references before marking tenant outbox rows', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000001', channel: 'sms' as const, event_type: 'appointment_confirmation', delivery_mode: 'simulation' as const, quota_units: 2 },
    { id: '00000000-0000-0000-0000-000000000002', channel: 'whatsapp' as const, event_type: 'appointment_cancelled', delivery_mode: 'simulation' as const, quota_units: 1 },
  ];
  const { db, calls } = fakeTenantDb(rows);
  const inserted: Array<{ tenantId: string; messageId: string; channel: string; deliveryMode: string; quotaUnits: number }> = [];

  const count = await relayPendingCommunicationRows(db, 'tenant-a', async (tenantId, message) => {
    inserted.push({ tenantId, messageId: message.id, channel: message.channel, deliveryMode: message.delivery_mode, quotaUnits: message.quota_units });
  });

  assert.equal(count, 2);
  assert.deepEqual(inserted, [
    { tenantId: 'tenant-a', messageId: rows[0].id, channel: 'sms', deliveryMode: 'simulation', quotaUnits: 2 },
    { tenantId: 'tenant-a', messageId: rows[1].id, channel: 'whatsapp', deliveryMode: 'simulation', quotaUnits: 1 },
  ]);
  assert.match(calls[0].sql, /status = 'pending_dispatch'/);
  assert.match(calls[0].sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(calls[1].sql, /SET status = 'queued', dispatch_enqueued_at = now()/);
  assert.deepEqual(calls[1].values, [rows.map((row) => row.id)]);
});

test('relay leaves tenant rows eligible when the central insert fails', async () => {
  const rows = [
    { id: '00000000-0000-0000-0000-000000000003', channel: 'sms' as const, event_type: 'appointment_updated', delivery_mode: 'simulation' as const, quota_units: 1 },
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

test('communication retries only transient infrastructure errors with capped exponential backoff', () => {
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'ECONNRESET' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'ETIMEDOUT' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '40001' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '57P01' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '57P02' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '57P03' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'EAI_AGAIN' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'ENETUNREACH' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '08000' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: '08003' }), true);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'invalid_phone' }), false);
  assert.equal(isRetryableCommunicationInfrastructureError({ code: 'channel_not_entitled' }), false);
  assert.equal(isRetryableCommunicationInfrastructureError(new Error('unknown')), false);
  assert.equal(communicationRetryDelaySeconds(1), 300, 'the first central dispatch retry waits five minutes');
  assert.equal(communicationRetryDelaySeconds(2), 600);
  assert.equal(communicationRetryDelaySeconds(3), 900);
  assert.equal(communicationRetryDelaySeconds(4), 900, 'retry delay remains capped at 15 minutes');
});
