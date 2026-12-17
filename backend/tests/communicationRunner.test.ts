import assert from 'node:assert/strict';
import test from 'node:test';
import { hasDueCommunicationWork, parseCommunicationRunnerConfig, startCommunicationRunner, type CommunicationRunnerConfig } from '../src/communicationRunner';

const config: CommunicationRunnerConfig = {
  apiUrl: 'https://btime.example',
  token: 't'.repeat(40),
  registryDatabaseUrl: 'postgres://registry.example/registry',
  databaseSsl: false,
  workerIntervalMs: 600_000,
  relayWakeupIntervalMs: 1_800_000,
  relaySweepEnabled: false,
  relaySweepIntervalMs: 72_000_000,
  requestTimeoutMs: 5_000,
};

test('Runner defaults to the approved ten-minute worker cadence', () => {
  const parsed = parseCommunicationRunnerConfig({
    COMMUNICATION_API_URL: 'https://btime.example',
    COMMUNICATION_RECOVERY_TOKEN: 't'.repeat(40),
    APP_DATABASE_URL: 'postgres://registry.example/registry',
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.workerIntervalMs, 600_000);
  assert.equal(parsed.relayWakeupIntervalMs, 1_800_000);
  assert.equal(parsed.relaySweepEnabled, false);
  assert.equal(parsed.relaySweepIntervalMs, 72_000_000);
  const enabled = parseCommunicationRunnerConfig({
    COMMUNICATION_API_URL: 'https://btime.example',
    COMMUNICATION_RECOVERY_TOKEN: 't'.repeat(40),
    APP_DATABASE_URL: 'postgres://registry.example/registry',
    COMMUNICATION_RELAY_SWEEP_ENABLED: 'true',
  } as NodeJS.ProcessEnv);
  assert.equal(enabled.relaySweepEnabled, true);
});

const logger = { info() {}, warn() {}, error() {} };
const noTimers = {
  setIntervalFn: (() => ({} as NodeJS.Timeout)) as typeof setInterval,
  clearIntervalFn: (() => {}) as typeof clearInterval,
};

test('Disabled safety sweep cannot be triggered manually', async () => {
  let checks = 0;
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    hasDueWork: async () => { checks++; return true; },
    fetcher: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  try {
    const result = await runner.trigger('relay-sweep');
    assert.equal(result?.skipped, true);
    assert.equal(checks, 0);
  } finally {
    runner.stop();
  }
});

test('Runner does not wake the API when the central queue has no due work', async () => {
  let requests = 0;
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    hasDueWork: async () => false,
    fetcher: async () => {
      requests++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  try {
    const result = await runner.trigger('worker');
    assert.equal(result?.skipped, true);
    assert.equal(requests, 0);
  } finally {
    runner.stop();
  }
});

test('Runner fails closed after bounded Registry retries and does not wake the API', async () => {
  let requests = 0;
  let checks = 0;
  const slept: number[] = [];
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    hasDueWork: async () => {
      checks++;
      throw Object.assign(new Error('registry unavailable'), { code: 'ECONNREFUSED' });
    },
    sleep: async (ms) => { slept.push(ms); },
    fetcher: async () => {
      requests++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  try {
    const result = await runner.trigger('worker');
    assert.equal(result?.skipped, true);
    assert.equal(checks, 5);
    assert.deepEqual(slept, [1_000, 3_000, 7_000, 15_000]);
    assert.equal(requests, 0);
  } finally {
    runner.stop();
  }
});

test('Runner does not retry a non-transient Registry schema/preflight error', async () => {
  let checks = 0;
  let requests = 0;
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    hasDueWork: async () => {
      checks++;
      throw new Error('Registry queue schema is not ready');
    },
    sleep: async () => { throw new Error('non-transient errors must not sleep'); },
    fetcher: async () => {
      requests++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  try {
    const result = await runner.trigger('worker');
    assert.equal(result?.skipped, true);
    assert.equal(checks, 1);
    assert.equal(requests, 0);
  } finally {
    runner.stop();
  }
});

test('Runner retries transient Registry preflight failures a bounded number of times before deciding', async () => {
  let checks = 0;
  let requests = 0;
  const slept: number[] = [];
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    hasDueWork: async () => {
      checks++;
      if (checks < 5) throw Object.assign(new Error('registry starting'), { code: 'ECONNREFUSED' });
      return true;
    },
    sleep: async (ms) => { slept.push(ms); },
    fetcher: async () => {
      requests++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  try {
    const result = await runner.trigger('worker');
    assert.equal(result?.ok, true);
    assert.equal(checks, 5);
    assert.equal(requests, 1);
    assert.deepEqual(slept, [1_000, 3_000, 7_000, 15_000]);
  } finally {
    runner.stop();
  }
});


test('Worker preflight detects due preparation, provider dispatch, provider reconciliation, and expired work', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const registry = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return sql.includes('to_regclass')
        ? { rows: [{ queue_ready: true, state_ready: true }] }
        : { rows: [{ has_work: false }] };
    },
  };
  const hasWork = await hasDueCommunicationWork('worker', registry as unknown as import('pg').Pool);
  assert.equal(hasWork, false);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].values, ['public.platform_communication_dispatch_queue', 'public.platform_communication_relay_state']);
  assert.match(calls[1].sql, /q\.status IN \('pending', 'waiting_for_capacity'\) AND q\.available_at <= now\(\)/);
  assert.match(calls[1].sql, /q\.status = 'processing' AND \(q\.locked_until IS NULL OR q\.locked_until <= now\(\)\)/);
  assert.match(calls[1].sql, /q\.status = 'completed'/);
  assert.match(calls[1].sql, /q\.provider_status IS NULL/);
  assert.match(calls[1].sql, /q\.provider_account_id IS NOT NULL/);
  assert.match(calls[1].sql, /q\.available_at <= now\(\)/);
  assert.match(calls[1].sql, /COALESCE\(q\.completed_at, q\.created_at\) <= now\(\) - interval '24 hours'/);
  assert.match(calls[1].sql, /q\.provider_status IN \('unknown', 'accepted', 'sent'\)/);
  assert.match(calls[1].sql, /q\.provider_reconcile_after_at IS NULL OR q\.provider_reconcile_after_at <= now\(\)/);
  assert.match(calls[1].sql, /q\.provider_reconcile_manual_review_at IS NULL/);
  assert.match(calls[1].sql, /q\.provider_inventory_settlement_state IN \('reserved', 'settlement_pending'\)/);
  assert.match(calls[1].sql, /q\.provider_status IN \('sent', 'delivered', 'failed', 'rejected'\)/);
  assert.match(calls[1].sql, /NOT EXISTS/);
  assert.match(calls[1].sql, /active\.tenant_id = q\.tenant_id/);
  assert.match(calls[1].sql, /active\.locked_until > now\(\)/);
  assert.doesNotMatch(calls[1].sql, /tenant_database|communication_outbox|recipient_phone|message_text/);
});

test('Safety sweep preflight uses the configured interval and reads only central state', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const registry = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return sql.includes('to_regclass')
        ? { rows: [{ queue_ready: true, state_ready: true }] }
        : { rows: [{ has_work: true }] };
    },
  };
  const hasWork = await hasDueCommunicationWork('relay-sweep', registry as unknown as import('pg').Pool, 72_000_000);
  assert.equal(hasWork, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].values, ['public.platform_communication_relay_state', null]);
  assert.match(calls[1].sql, /last_full_sweep_at <= now\(\) - \(\$1::bigint \* interval '1 millisecond'\)/);
  assert.deepEqual(calls[1].values, [72_000_000]);
  assert.doesNotMatch(calls[1].sql, /tenant_database|communication_outbox|recipient_phone|message_text/);
});

test('hasDueCommunicationWork rejects when the Registry schema is missing', async () => {
  const registry = {
    query: async () => ({ rows: [{ queue_ready: false, state_ready: false }] }),
  };
  await assert.rejects(
    hasDueCommunicationWork('worker', registry as unknown as import('pg').Pool),
    /Registry queue schema is not ready/,
  );
});

test('Relay preflight checks only due targeted wakeups in the central Registry', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const registry = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return sql.includes('to_regclass')
        ? { rows: [{ queue_ready: true, state_ready: true }] }
        : { rows: [{ has_work: true }] };
    },
  };
  const hasWork = await hasDueCommunicationWork('relay-wakeups', registry as unknown as import('pg').Pool);
  assert.equal(hasWork, true);
  assert.deepEqual(calls[0].values, ['public.platform_communication_relay_wakeups', null]);
  assert.match(calls[1].sql, /available_at <= now\(\)/);
  assert.match(calls[1].sql, /locked_until IS NULL OR locked_until <= now\(\)/);
  assert.doesNotMatch(calls[1].sql, /tenant_database|communication_outbox|recipient_phone|message_text/);
});


test('Each API retry is a fresh request after Registry preflight confirms work', async () => {
  let requests = 0;
  const delays: number[] = [];
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    hasDueWork: async () => true,
    sleep: async (ms) => { delays.push(ms); },
    fetcher: async () => {
      requests++;
      if (requests === 1) return new Response('warming up', { status: 502 });
      return new Response(JSON.stringify({ ok: true, task: 'worker' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  try {
    const result = await runner.trigger('worker');
    assert.equal(result?.ok, true);
    assert.equal(result?.attempts, 2);
    assert.equal(requests, 2);
    assert.deepEqual(delays, [1_000]);
  } finally {
    runner.stop();
  }
});
