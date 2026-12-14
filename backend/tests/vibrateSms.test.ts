import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateVibrateSmsUnits,
  sendVibrateSms,
  VibrateApiError,
  VIBRATE_API_BASE_URL,
} from '../src/vibrateSms';

const baseInput = {
  token: 'test-token',
  sender: 'BTime',
  recipient: '0501234567',
  message: 'שלום עולם',
  idempotencyKey: '00000000-0000-4000-8000-000000000001',
};

test('Vibrate billing counts trimmed Unicode code points in blocks of 256', () => {
  assert.equal(calculateVibrateSmsUnits('א '.repeat(128)), 1);
  assert.equal(calculateVibrateSmsUnits('א'.repeat(256)), 1);
  assert.equal(calculateVibrateSmsUnits('א'.repeat(257)), 2);
  assert.equal(calculateVibrateSmsUnits('😀'.repeat(257)), 2);
  assert.throws(() => calculateVibrateSmsUnits('   '), /vibrate_sms_message_empty/);
});

test('Vibrate SMS uses sendBulk for a single recipient and sends a stable idempotency key', async () => {
  let requestedUrl = '';
  let requestedInit: RequestInit | undefined;
  const result = await sendVibrateSms(baseInput, {
    fetcher: async (input, init) => {
      requestedUrl = String(input);
      requestedInit = init;
      return new Response(JSON.stringify({
        success: true,
        message: 'SMS batch queued successfully',
        data: { runId: 'run-123' },
      }), { status: 202, headers: { 'Content-Type': 'application/json' } });
    },
  });

  assert.equal(requestedUrl, VIBRATE_API_BASE_URL + '/sms/sendBulk');
  assert.equal(requestedInit?.method, 'POST');
  const headers = new Headers(requestedInit?.headers);
  assert.equal(headers.get('Authorization'), baseInput.token);
  assert.equal(headers.get('Idempotency-Key'), baseInput.idempotencyKey);
  assert.deepEqual(JSON.parse(String(requestedInit?.body)), {
    sender: baseInput.sender,
    messages: [{ recipient: baseInput.recipient, message: baseInput.message }],
  });
  assert.deepEqual(result, {
    provider: 'vibrate',
    runId: 'run-123',
    httpStatus: 202,
    providerStatus: 'accepted',
    providerBilledUnits: 1,
  });
});

test('Vibrate explicit 400 and 403 errors are classified as not accepted', async () => {
  for (const status of [400, 403]) {
    await assert.rejects(
      sendVibrateSms(baseInput, {
        fetcher: async () => new Response(JSON.stringify({
          code: status === 400 ? 'SMS_INSUFFICIENT_CREDITS' : 'ACCESS_TOKEN_INVALID',
          message: 'Request rejected',
          hints: 'No message was queued',
        }), { status, headers: { 'Content-Type': 'application/json' } }),
      }),
      (error: unknown) => error instanceof VibrateApiError &&
        error.httpStatus === status && error.certainty === 'not_accepted',
    );
  }
});

test('Vibrate 5xx and network failures remain unknown and must not release reservations', async () => {
  await assert.rejects(
    sendVibrateSms(baseInput, {
      fetcher: async () => new Response(JSON.stringify({ code: 'SMS_GATEWAY_TIMEOUT' }), { status: 504 }),
    }),
    (error: unknown) => error instanceof VibrateApiError && error.certainty === 'unknown',
  );
  await assert.rejects(
    sendVibrateSms(baseInput, {
      fetcher: async () => { throw new Error('socket closed'); },
    }),
    (error: unknown) => error instanceof VibrateApiError &&
      error.code === 'VIBRATE_NETWORK_OUTCOME_UNKNOWN' && error.certainty === 'unknown',
  );
});

test('Vibrate accepted response without runId remains unknown', async () => {
  await assert.rejects(
    sendVibrateSms(baseInput, {
      fetcher: async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 202 }),
    }),
    (error: unknown) => error instanceof VibrateApiError &&
      error.code === 'VIBRATE_ACCEPTED_WITHOUT_RUN_ID' && error.certainty === 'unknown',
  );
});

test('Vibrate adapter rejects missing credentials, sender, recipient and idempotency key before network access', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return new Response('{}', { status: 500 });
  };
  await assert.rejects(sendVibrateSms({ ...baseInput, token: ' ' }, { fetcher }), /vibrate_api_token_missing/);
  await assert.rejects(sendVibrateSms({ ...baseInput, sender: ' ' }, { fetcher }), /vibrate_sms_sender_missing/);
  await assert.rejects(sendVibrateSms({ ...baseInput, recipient: ' ' }, { fetcher }), /vibrate_sms_recipient_missing/);
  await assert.rejects(sendVibrateSms({ ...baseInput, idempotencyKey: ' ' }, { fetcher }), /vibrate_sms_idempotency_key_invalid/);
  assert.equal(calls, 0);
});


test('Vibrate account balance query reads smsAmount without sending anything', async () => {
  const { getVibrateSmsBalance } = await import('../src/vibrateSms');
  let requestedUrl = '';
  let requestedMethod = '';
  const result = await getVibrateSmsBalance('test-token', {
    fetcher: async (input, init) => {
      requestedUrl = String(input);
      requestedMethod = String(init?.method);
      return new Response(JSON.stringify({
        success: true, data: { smsAmount: 38 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(requestedUrl, VIBRATE_API_BASE_URL + '/user/info');
  assert.equal(requestedMethod, 'GET');
  assert.deepEqual(result, { smsAmount: 38 });
  await assert.rejects(getVibrateSmsBalance('test-token', {
    fetcher: async () => new Response(JSON.stringify({ success: true, data: { smsAmount: null } }), { status: 200 }),
  }), (error: unknown) => error instanceof VibrateApiError && error.code === 'VIBRATE_BALANCE_RESPONSE_INVALID');
});

test('Vibrate delivery-status query uses the existing runId and never sends', async () => {
  const { getVibrateSmsRunStatus } = await import('../src/vibrateSms');
  let requestedUrl = '';
  const result = await getVibrateSmsRunStatus('test-token', 'run/123', {
    fetcher: async (input, init) => {
      requestedUrl = String(input);
      assert.equal(init?.method, 'GET');
      return new Response(JSON.stringify({
        success: true,
        data: {
          runId: 'run/123', allDelivered: false,
          summary: { total: 1, delivered: 0, pending: 1 },
          nonDeliveredMessages: [{ messageId: 'msg-1', status: 'sent' }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(requestedUrl, VIBRATE_API_BASE_URL + '/sms/run/run%2F123/delivery-status');
  assert.equal(result.nonDeliveredMessages?.[0]?.status, 'sent');
});

test('Vibrate message history lookup returns failed error codes for refund reconciliation', async () => {
  const { getVibrateSmsMessages, getVibrateSmsFailureCode, isRefundableVibrateSmsFailureCode } = await import('../src/vibrateSms');
  let requestedUrl = '';
  const messages = await getVibrateSmsMessages('test-token', 'run-456', {
    fetcher: async (input, init) => {
      requestedUrl = String(input);
      assert.equal(init?.method, 'GET');
      return new Response(JSON.stringify({
        success: true,
        data: {
          messages: [{
            id: 'message-456',
            runId: 'run-456',
            status: 'failed',
            statusHistory: [
              { state: 'queued', occurredAt: '2026-12-14T10:00:00.000Z' },
              { state: 'failed', occurredAt: '2026-12-14T10:00:01.000Z', errorCodes: ['SMPP_NO_RESPONSE'] },
            ],
          }],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(requestedUrl, VIBRATE_API_BASE_URL + '/sms/messages?runId=run-456&page=1&limit=10');
  assert.equal(messages[0]?.id, 'message-456');
  const code = getVibrateSmsFailureCode(messages[0]);
  assert.equal(code, 'SMPP_NO_RESPONSE');
  assert.equal(isRefundableVibrateSmsFailureCode(code), true);
  assert.equal(isRefundableVibrateSmsFailureCode('SMS_CANCELLED'), true);
  assert.equal(isRefundableVibrateSmsFailureCode('SMS_GATEWAY_ERROR'), true);
  assert.equal(isRefundableVibrateSmsFailureCode('EXPIRED'), false);
  assert.equal(isRefundableVibrateSmsFailureCode('UNDELIV'), false);
});

test('Vibrate message history lookup rejects a malformed messages payload', async () => {
  const { getVibrateSmsMessages } = await import('../src/vibrateSms');
  await assert.rejects(getVibrateSmsMessages('test-token', 'run-456', {
    fetcher: async () => new Response(JSON.stringify({ success: true, data: { messages: null } }), { status: 200 }),
  }), (error: unknown) => error instanceof VibrateApiError && error.code === 'VIBRATE_MESSAGES_RESPONSE_INVALID');
});

test('Vibrate balance query rejects malformed balances and provider errors', async () => {
  const { getVibrateSmsBalance } = await import('../src/vibrateSms');
  await assert.rejects(getVibrateSmsBalance('test-token', {
    fetcher: async () => new Response(JSON.stringify({ success: true, data: { smsAmount: 'many' } }), { status: 200 }),
  }), (error: unknown) => error instanceof VibrateApiError && error.code === 'VIBRATE_BALANCE_RESPONSE_INVALID');
  await assert.rejects(getVibrateSmsBalance('test-token', {
    fetcher: async () => new Response(JSON.stringify({ success: false, code: 'ACCESS_TOKEN_INVALID' }), { status: 403 }),
  }), (error: unknown) => error instanceof VibrateApiError && error.code === 'ACCESS_TOKEN_INVALID');
});
