import assert from 'node:assert/strict';
import test from 'node:test';
import { startCommunicationRunner, type CommunicationRunnerConfig } from '../src/communicationRunner';

const config: CommunicationRunnerConfig = {
  apiUrl: 'https://btime.example',
  token: 't'.repeat(40),
  registryDatabaseUrl: 'postgres://registry.example/registry',
  databaseSsl: false,
  workerIntervalMs: 120_000,
  relayWakeupIntervalMs: 1_800_000,
  requestTimeoutMs: 5_000,
};

const logger = { info() {}, warn() {}, error() {} };
const noTimers = {
  setIntervalFn: (() => ({} as NodeJS.Timeout)) as typeof setInterval,
  clearIntervalFn: (() => {}) as typeof clearInterval,
};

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

test('Runner fails open and wakes the API when the Registry preflight fails', async () => {
  let requests = 0;
  const runner = startCommunicationRunner(config, {
    ...noTimers,
    logger,
    hasDueWork: async () => { throw new Error('registry unavailable'); },
    fetcher: async () => {
      requests++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  try {
    const result = await runner.trigger('worker');
    assert.equal(result?.ok, true);
    assert.equal(requests, 1);
  } finally {
    runner.stop();
  }
});
