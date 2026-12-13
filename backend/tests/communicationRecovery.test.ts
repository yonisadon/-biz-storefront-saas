import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { createCommunicationRecoveryRoutes } from '../src/routes/communicationRecovery';
import {
  parseCommunicationRunnerConfig,
  requestCommunicationTask,
  startCommunicationRunner,
  type CommunicationRunnerConfig,
} from '../src/communicationRunner';

const token = 'test-communication-recovery-token-32-bytes';
const config: CommunicationRunnerConfig = {
  apiUrl: 'https://btime-api.example',
  token,
  registryDatabaseUrl: 'postgres://registry.example/registry',
  databaseSsl: false,
  workerIntervalMs: 600_000,
  relayWakeupIntervalMs: 1_800_000,
  relaySweepEnabled: false,
  relaySweepIntervalMs: 72_000_000,
  requestTimeoutMs: 10_000,
};

test('internal worker route authenticates and invokes the existing worker', async () => {
  const app = Fastify();
  let workerCalls = 0;
  let relayCalls = 0;
  await app.register(createCommunicationRecoveryRoutes({
    token,
    runWorker: async () => { workerCalls++; return { claimed: 2, readyForProvider: 2 }; },
    runRelayWakeups: async () => { relayCalls++; return { claimed: 0 }; },
    runRelaySweep: async () => ({ tenantsChecked: 0, messagesRelayed: 0, failures: 0, skipped: false, hasMore: false }),
  }), { prefix: '/internal/communication' });

  const response = await app.inject({
    method: 'POST',
    url: '/internal/communication/worker',
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().ok, true);
  assert.equal(response.json().task, 'worker');
  assert.equal(response.json().result.readyForProvider, 2);
  assert.equal(workerCalls, 1);
  assert.equal(relayCalls, 0);
  await app.close();
});

test('internal relay route invokes only targeted Relay Wakeups', async () => {
  const app = Fastify();
  let workerCalls = 0;
  let relayCalls = 0;
  await app.register(createCommunicationRecoveryRoutes({
    token,
    runWorker: async () => { workerCalls++; return {}; },
    runRelayWakeups: async () => { relayCalls++; return { claimed: 1, tenantsRelayed: 1 }; },
    runRelaySweep: async () => ({ tenantsChecked: 1, messagesRelayed: 0, failures: 0, skipped: false, hasMore: false }),
  }), { prefix: '/internal/communication' });

  const response = await app.inject({
    method: 'POST',
    url: '/internal/communication/relay-wakeups',
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().ok, true);
  assert.equal(response.json().task, 'relay-wakeups');
  assert.equal(response.json().result.claimed, 1);
  assert.equal(workerCalls, 0);
  assert.equal(relayCalls, 1);
  await app.close();
});

test('internal recovery routes hide themselves when authorization is missing or invalid', async () => {
  const app = Fastify();
  let calls = 0;
  await app.register(createCommunicationRecoveryRoutes({
    token,
    runWorker: async () => { calls++; return {}; },
    runRelayWakeups: async () => { calls++; return {}; },
    runRelaySweep: async () => { calls++; return {}; },
  }), { prefix: '/internal/communication' });

  const missing = await app.inject({ method: 'POST', url: '/internal/communication/worker' });
  const invalid = await app.inject({
    method: 'POST',
    url: '/internal/communication/worker',
    headers: { authorization: 'Bearer wrong-token' },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(invalid.statusCode, 404);
  assert.equal(calls, 0);
  await app.close();
});

test('internal recovery route returns a retryable failure when task execution throws', async () => {
  const app = Fastify();
  await app.register(createCommunicationRecoveryRoutes({
    token,
    runWorker: async () => { throw Object.assign(new Error('database detail must not leak'), { code: 'ECONNRESET' }); },
    runRelayWakeups: async () => ({}),
    runRelaySweep: async () => ({}),
  }), { prefix: '/internal/communication' });

  const response = await app.inject({
    method: 'POST',
    url: '/internal/communication/worker',
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().ok, false);
  assert.equal(response.json().error, 'task_failed');
  assert.equal(response.body.includes('database detail'), false);
  await app.close();
});

test('runner sends an authenticated POST and reports the API task result', async () => {
  let calledUrl = '';
  let calledAuthorization = '';
  const result = await requestCommunicationTask('worker', config, {
    fetcher: async (input, init) => {
      calledUrl = String(input);
      calledAuthorization = String(new Headers(init?.headers).get('authorization'));
      return new Response(JSON.stringify({ ok: true, task: 'worker', result: { claimed: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    sleep: async () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 1);
  assert.equal(calledUrl, 'https://btime-api.example/internal/communication/worker');
  assert.equal(calledAuthorization, 'Bearer ' + token);
});

test('runner retries a cold-start gateway failure and succeeds on the next request', async () => {
  let calls = 0;
  const slept: number[] = [];
  const result = await requestCommunicationTask('relay-wakeups', config, {
    fetcher: async () => {
      calls++;
      if (calls === 1) return new Response('warming up', { status: 502 });
      return new Response(JSON.stringify({ ok: true, task: 'relay-wakeups', result: { claimed: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    sleep: async (ms) => { slept.push(ms); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(calls, 2);
  assert.deepEqual(slept, [1_000]);
});

test('runner schedules only Worker and targeted Relay Wakeups while safety sweep is disabled', async () => {
  const scheduled: Array<{ callback: () => void; interval: number }> = [];
  const cleared: unknown[] = [];
  const calls: string[] = [];
  const runner = startCommunicationRunner(config, {
    hasDueWork: async () => true,
    fetcher: async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    sleep: async () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    setIntervalFn: ((callback: () => void, interval: number) => {
      scheduled.push({ callback, interval });
      return { interval } as unknown as NodeJS.Timeout;
    }) as typeof setInterval,
    clearIntervalFn: ((timer: NodeJS.Timeout) => { cleared.push(timer); }) as typeof clearInterval,
  });

  assert.deepEqual(scheduled.map((entry) => entry.interval), [600_000, 1_800_000]);
  assert.equal(calls.length, 0, 'the runner must wait for the first interval before waking the API');
  scheduled[0].callback();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1, 'the worker interval callback must send an API request');
  assert.equal(calls[0], 'https://btime-api.example/internal/communication/worker');
  runner.stop();
  assert.equal(cleared.length, 2);
});

test('scheduled safety sweep processes exactly one tenant batch per invocation', async () => {
  const scheduled: Array<{ callback: () => void; interval: number }> = [];
  const urls: string[] = [];
  let batch = 0;
  const runner = startCommunicationRunner({ ...config, relaySweepEnabled: true }, {
    hasDueWork: async () => true,
    fetcher: async (input) => {
      urls.push(String(input));
      batch++;
      const hasMore = batch === 1;
      return new Response(JSON.stringify({
        ok: true,
        task: 'relay-sweep',
        result: { tenantsChecked: 50, messagesRelayed: 0, failures: 0, skipped: false, hasMore },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    sleep: async () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    setIntervalFn: ((callback: () => void, interval: number) => {
      scheduled.push({ callback, interval });
      return { interval } as unknown as NodeJS.Timeout;
    }) as typeof setInterval,
    clearIntervalFn: (() => {}) as typeof clearInterval,
  });

  scheduled[2].callback();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(batch, 1, 'hasMore must defer the remaining tenants to the next 20-hour scheduled run');
  assert.deepEqual(urls, ['https://btime-api.example/internal/communication/relay-sweep']);
  runner.stop();
});

test('runner retries transient gateway failures for up to five HTTP attempts', async () => {
  let calls = 0;
  const slept: number[] = [];
  const result = await requestCommunicationTask('worker', config, {
    fetcher: async () => {
      calls++;
      return new Response('gateway unavailable', { status: 502 });
    },
    sleep: async (ms) => { slept.push(ms); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.attempts, 5);
  assert.equal(calls, 5);
  assert.deepEqual(slept, [1_000, 3_000, 7_000, 15_000]);
});

test('runner config defaults to 10-minute Worker and 30-minute Relay and supports temporary overrides', () => {
  const defaults = parseCommunicationRunnerConfig({
    COMMUNICATION_API_URL: 'https://btime-api.example/',
    COMMUNICATION_RECOVERY_TOKEN: token,
    APP_DATABASE_URL: 'postgres://registry.example/registry',
  });
  assert.equal(defaults.apiUrl, 'https://btime-api.example');
  assert.equal(defaults.workerIntervalMs, 600_000);
  assert.equal(defaults.relayWakeupIntervalMs, 1_800_000);

  const testIntervals = parseCommunicationRunnerConfig({
    COMMUNICATION_API_URL: 'https://btime-api.example',
    COMMUNICATION_RECOVERY_TOKEN: token,
    APP_DATABASE_URL: 'postgres://registry.example/registry',
    COMMUNICATION_WORKER_INTERVAL_MS: '900000',
    COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS: '300000',
  });
  assert.equal(testIntervals.workerIntervalMs, 900_000);
  assert.equal(testIntervals.relayWakeupIntervalMs, 300_000);
  assert.throws(() => parseCommunicationRunnerConfig({
    COMMUNICATION_API_URL: 'http://btime-api.example',
    COMMUNICATION_RECOVERY_TOKEN: token,
    APP_DATABASE_URL: 'postgres://registry.example/registry',
  }));
});

test('runner coalesces overlapping triggers for the same task', async () => {
  let resolveFetch!: (response: Response) => void;
  const pendingResponse = new Promise<Response>((resolve) => { resolveFetch = resolve; });
  const runner = startCommunicationRunner(config, {
    hasDueWork: async () => true,
    fetcher: async () => pendingResponse,
    sleep: async () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    setIntervalFn: (() => ({}) as unknown as NodeJS.Timeout) as typeof setInterval,
    clearIntervalFn: (() => {}) as typeof clearInterval,
  });

  const first = runner.trigger('worker');
  await Promise.resolve();
  const second = await runner.trigger('worker');
  assert.equal(second, null, 'a second trigger must not overlap an active request');
  resolveFetch(new Response(JSON.stringify({ ok: true, result: {} }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }));
  assert.equal((await first)?.ok, true);
  runner.stop();
});
