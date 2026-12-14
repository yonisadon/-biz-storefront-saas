import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import {
  createVibrateWebhookRoutes,
  isRefundableVibrateSmsFailureCode,
  isValidVibrateWebhookSignature,
  vibrateWebhookSignature,
} from '../src/routes/vibrateWebhook';

const secret = 'test-vibrate-webhook-secret-at-least-32-characters';
const nowMs = Date.UTC(2026, 11, 14, 8, 0, 0);
const timestamp = String(Math.floor(nowMs / 1000));

function event(overrides: Record<string, unknown> = {}) {
  return {
    apiVersion: 'v1',
    event: 'sms.status',
    messageId: 'vibrate-message-123',
    runId: 'vibrate-run-123',
    campaignId: null,
    subAccountId: null,
    recipient: '972501234567',
    sender: 'BTime',
    status: 'delivered',
    final: true,
    error: null,
    sentAt: '2026-12-14T07:59:00.000Z',
    occurredAt: '2026-12-14T08:00:00.000Z',
    ...overrides,
  };
}

test('Vibrate webhook signature uses timestamp plus raw body and rejects stale timestamps', () => {
  const raw = Buffer.from(JSON.stringify(event()));
  const signature = vibrateWebhookSignature(secret, timestamp, raw);
  assert.equal(isValidVibrateWebhookSignature({
    secret, timestamp, signature, rawBody: raw, nowMs,
  }), true);
  assert.equal(isValidVibrateWebhookSignature({
    secret, timestamp: String(Number(timestamp) - 301), signature, rawBody: raw, nowMs,
  }), false);
  assert.equal(isValidVibrateWebhookSignature({
    secret, timestamp, signature: 'sha256=' + '0'.repeat(64), rawBody: raw, nowMs,
  }), false);
});

test('Vibrate webhook verifies raw bytes and records the correlated delivery event', async () => {
  let saved: Record<string, unknown> | null = null;
  const app = Fastify();
  await app.register(createVibrateWebhookRoutes({
    secret,
    now: () => nowMs,
    findCommunication: async (runId) => runId === 'vibrate-run-123'
      ? { tenantId: 'tenant-1', communicationId: '00000000-0000-4000-8000-000000000001' }
      : null,
    recordEvent: async (input) => { saved = input as unknown as Record<string, unknown>; return true; },
  }), { prefix: '/api/webhooks/vibrate' });

  try {
    const raw = JSON.stringify(event());
    const signature = vibrateWebhookSignature(secret, timestamp, raw);
    const response = await app.inject({
      method: 'POST',
      url: '/api/webhooks/vibrate/sms-status',
      headers: {
        'content-type': 'application/json',
        'x-vibrate-event': 'sms.status',
        'x-vibrate-message-id': 'vibrate-message-123',
        'x-vibrate-timestamp': timestamp,
        'x-vibrate-signature': signature,
      },
      payload: raw,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { received: true, updated: 1 });
    assert.equal(saved?.tenantId, 'tenant-1');
    assert.equal(saved?.communicationId, '00000000-0000-4000-8000-000000000001');
    assert.equal(saved?.providerName, 'vibrate');
    assert.equal(saved?.providerRunId, 'vibrate-run-123');
    assert.equal(saved?.providerMessageId, 'vibrate-message-123');
    assert.equal(saved?.providerStatus, 'delivered');
    assert.match(String(saved?.eventId), /^vibrate:[0-9a-f]{64}$/);
    assert.equal(saved?.source, 'webhook');
  } finally {
    await app.close();
  }
});

test('Vibrate webhook rejects invalid signatures before looking up a run', async () => {
  let lookupCalls = 0;
  const app = Fastify();
  await app.register(createVibrateWebhookRoutes({
    secret,
    now: () => nowMs,
    findCommunication: async () => { lookupCalls++; return null; },
    recordEvent: async () => true,
  }), { prefix: '/api/webhooks/vibrate' });
  try {
    const raw = JSON.stringify(event());
    const response = await app.inject({
      method: 'POST',
      url: '/api/webhooks/vibrate/sms-status',
      headers: {
        'content-type': 'application/json',
        'x-vibrate-event': 'sms.status',
        'x-vibrate-message-id': 'vibrate-message-123',
        'x-vibrate-timestamp': timestamp,
        'x-vibrate-signature': 'sha256=' + '0'.repeat(64),
      },
      payload: raw,
    });
    assert.equal(response.statusCode, 401);
    assert.equal(lookupCalls, 0);
  } finally {
    await app.close();
  }
});

test('Vibrate webhook acknowledges dashboard test events without touching a communication', async () => {
  let lookupCalls = 0;
  const app = Fastify();
  await app.register(createVibrateWebhookRoutes({
    secret,
    now: () => nowMs,
    findCommunication: async () => { lookupCalls++; return null; },
    recordEvent: async () => true,
  }), { prefix: '/api/webhooks/vibrate' });
  try {
    const raw = JSON.stringify(event({ messageId: 'test_abc', runId: null }));
    const response = await app.inject({
      method: 'POST',
      url: '/api/webhooks/vibrate/sms-status',
      headers: {
        'content-type': 'application/json',
        'x-vibrate-event': 'sms.status',
        'x-vibrate-message-id': 'test_abc',
        'x-vibrate-timestamp': timestamp,
        'x-vibrate-signature': vibrateWebhookSignature(secret, timestamp, raw),
      },
      payload: raw,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { received: true, test: true, updated: 0 });
    assert.equal(lookupCalls, 0);
  } finally {
    await app.close();
  }
});

test('Vibrate webhook asks the provider to retry when the run is not yet correlated', async () => {
  const app = Fastify();
  await app.register(createVibrateWebhookRoutes({
    secret,
    now: () => nowMs,
    findCommunication: async () => null,
    recordEvent: async () => true,
  }), { prefix: '/api/webhooks/vibrate' });
  try {
    const raw = JSON.stringify(event());
    const response = await app.inject({
      method: 'POST',
      url: '/api/webhooks/vibrate/sms-status',
      headers: {
        'content-type': 'application/json',
        'x-vibrate-event': 'sms.status',
        'x-vibrate-message-id': 'vibrate-message-123',
        'x-vibrate-timestamp': timestamp,
        'x-vibrate-signature': vibrateWebhookSignature(secret, timestamp, raw),
      },
      payload: raw,
    });
    assert.equal(response.statusCode, 503);
  } finally {
    await app.close();
  }
});


test('Vibrate refunds only explicit pre-carrier or provider-internal failure codes', () => {
  for (const code of ['SMPP_THROTTLED', 'SMPP_INVALID_DESTINATION', 'SMPP_QUEUE_FULL', 'SMPP_REJECTED', 'SMPP_NO_RESPONSE', 'SMS_CANCELLED', 'SMS_GATEWAY_ERROR']) {
    assert.equal(isRefundableVibrateSmsFailureCode(code), true, code);
  }
  assert.equal(isRefundableVibrateSmsFailureCode('smpp_no_response'), true, 'codes are normalized case-insensitively');
  for (const code of ['UNDELIV', 'EXPIRED', 'REJECTD', 'UNKNOWN_ERROR', null]) {
    assert.equal(isRefundableVibrateSmsFailureCode(code), false, String(code));
  }
});

test('Vibrate webhook invokes refund accounting only for refundable failure codes', async () => {
  const refundCalls: Array<Record<string, unknown>> = [];
  const app = Fastify();
  await app.register(createVibrateWebhookRoutes({
    secret,
    now: () => nowMs,
    findCommunication: async () => ({
      tenantId: 'tenant-1',
      communicationId: '00000000-0000-4000-8000-000000000001',
    }),
    recordEvent: async () => true,
    recordRefund: async (input) => { refundCalls.push(input as unknown as Record<string, unknown>); return true; },
  }), { prefix: '/api/webhooks/vibrate' });

  try {
    for (const [messageId, code] of [
      ['vibrate-message-refund', 'SMPP_NO_RESPONSE'],
      ['vibrate-message-carrier-failure', 'UNDELIV'],
    ] as const) {
      const raw = JSON.stringify(event({
        messageId,
        status: 'failed',
        final: true,
        error: { message: 'delivery failed', code },
      }));
      const response = await app.inject({
        method: 'POST',
        url: '/api/webhooks/vibrate/sms-status',
        headers: {
          'content-type': 'application/json',
          'x-vibrate-event': 'sms.status',
          'x-vibrate-message-id': messageId,
          'x-vibrate-timestamp': timestamp,
          'x-vibrate-signature': vibrateWebhookSignature(secret, timestamp, raw),
        },
        payload: raw,
      });
      assert.equal(response.statusCode, 200);
    }
    assert.equal(refundCalls.length, 1);
    assert.equal(refundCalls[0].providerMessageId, 'vibrate-message-refund');
    assert.equal(refundCalls[0].tenantId, 'tenant-1');
  } finally {
    await app.close();
  }
});
