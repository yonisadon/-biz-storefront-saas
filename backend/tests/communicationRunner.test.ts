import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseCommunicationRunnerConfig,
  requestCommunicationTask,
  startCommunicationRunner,
  type CommunicationRunnerConfig,
} from '../src/communicationRunner';

const config: CommunicationRunnerConfig = {
  apiUrl: 'https://btime.example',
  token: 't'.repeat(40),
  workerIntervalMs: 600_000,
  relayWakeupIntervalMs: 1_800_000,
  relaySweepIntervalMs: 72_000_000,
  requestTimeoutMs: 5_000,
};

const logger = { info() {}, warn() {}, error() {} };
const noTimers = {
  setIntervalFn: (() => ({} as NodeJS.Timeout)) as typeof setInterval,
  clearIntervalFn: (() => {}) as typeof clearInterval,
};

test('Runner uses the approved worker, targeted wakeup and safety sweep cadences', () => {
  const parsed = parseCommunicationRunnerConfig({
    COMMUNICATION_API_URL: 'https://btime.example',
    COMMUNICATION_RECOVERY_TOKEN: 't'.repeat(40),
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.workerIntervalMs, 600_000);
  assert.equal(parsed.relayWakeupIntervalMs, 1_800_000);
  assert.equal(parsed.relaySweepIntervalMs, 72_000_000);
});

test('Runner schedules tasks without an immediate API request', () => {
  const scheduled: Array<{ callback: () => void; interval: number }> = [];
  let requests = 0;
  const runner = startCommunicationRunner(config, {
    logger,
    fetcher: async () => {
      requests++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    setIntervalFn: ((callback: () => void, interval: number) => {
      scheduled.push({ callback, interval });
      return { interval } as unknown as NodeJS.Timeout;
    }) as typeof setInterval,
    clearIntervalFn: (() => {}) as typeof clearInterval,
  });
  assert.deepEqual(scheduled.map((entry) => entry.interval), [600_000, 1_800_000, 72_000_000]);
  assert.equal(requests, 0);
  runner.stop();
});

test('Every scheduled communication task wakes the API before database work', async () => {
  let requestedUrl = '';
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    fetcher: async (input) => {
      requestedUrl = String(input);
      return new Response(JSON.stringify({ ok: true, task: 'worker', result: { claimed: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  try {
    const result = await runner.trigger('worker');
    assert.equal(result?.ok, true);
    assert.equal(requestedUrl, 'https://btime.example/internal/communication/worker');
  } finally {
    runner.stop();
  }
});

test('Each retry is a fresh API request so the server can wake again', async () => {
  let requests = 0;
  const delays: number[] = [];
  const result = await requestCommunicationTask('worker', config, {
    fetcher: async () => {
      requests++;
      if (requests === 1) return new Response('warming up', { status: 502 });
      return new Response(JSON.stringify({ ok: true, task: 'worker' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    sleep: async (ms) => { delays.push(ms); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(requests, 2);
  assert.deepEqual(delays, [1_000]);
});
