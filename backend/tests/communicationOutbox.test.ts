import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { decryptCommunicationPii } from '../src/customerPiiCrypto';
import { calculateBTimeQuotaRelease, isProviderStatusProgressionAllowed, shouldApplyProviderStatusEvent, supersedePendingAppointmentCommunicationsBestEffort, writeCommunicationOutbox, type CommunicationInput } from '../src/communicationOutbox';

const encryptionKey = '44'.repeat(32);

function fakeDb(options: {
  selectedChannel?: 'sms' | 'whatsapp';
  enabled?: boolean;
  duplicate?: boolean;
  quotaAvailable?: boolean;
  appointmentDateCurrentOrFuture?: boolean;
} = {}) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('FROM appointments a')) {
        return { rows: [{ communication_date_is_current_or_future: options.appointmentDateCurrentOrFuture ?? true }], rowCount: 1 };
      }
      if (sql.includes('FROM customer_communication_preferences')) {
        return { rows: [{ channel: options.selectedChannel ?? 'sms', enabled: options.enabled ?? true }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO communication_outbox')) {
        return { rows: options.duplicate ? [] : [{ id: 'outbox-message-1' }], rowCount: options.duplicate ? 0 : 1 };
      }
      if (sql.includes('INSERT INTO communication_quota_counters')) {
        return { rows: options.quotaAvailable === false ? [] : [{ provider_quota_units_reserved: Number(values[1] ?? 1) }], rowCount: options.quotaAvailable === false ? 0 : 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  };
  return { db: db as unknown as pg.PoolClient, calls };
}

function smsInput(overrides: Partial<CommunicationInput> = {}): CommunicationInput {
  return {
    channel: 'sms',
    appointmentId: 'appointment-a',
    eventType: 'appointment_confirmation',
    idempotencyKey: 'appointment:appointment-a:appointment_confirmation:created',
    language: 'he',
    recipientPhone: '+972501234567',
    messageText: 'תור 02/12 16:00',
    managementUrl: 'https://btime.co.il/t/demo/abcdefghijklmnop',
    smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
    ...overrides,
  };
}

test('BTime quota remains allocated on acceptance or unknown status and releases only on definitive failure', () => {
  const base = {
    currentProviderStatus: null,
    acceptedAt: null,
    responseIsNewer: true,
    allocatedUnits: 3,
  } as const;
  assert.equal(calculateBTimeQuotaRelease({ ...base, incomingProviderStatus: 'submitted' }), 0);
  assert.equal(calculateBTimeQuotaRelease({ ...base, incomingProviderStatus: 'unknown' }), 0);
  assert.equal(calculateBTimeQuotaRelease({ ...base, incomingProviderStatus: 'accepted' }), 0);
  assert.equal(calculateBTimeQuotaRelease({ ...base, incomingProviderStatus: 'failed' }), 3);
  assert.equal(calculateBTimeQuotaRelease({ ...base, incomingProviderStatus: 'rejected' }), 3);
  assert.equal(calculateBTimeQuotaRelease({
    ...base, currentProviderStatus: 'accepted', incomingProviderStatus: 'failed',
  }), 0, 'a failure reported after provider acceptance must not release consumed quota');
  assert.equal(calculateBTimeQuotaRelease({
    ...base, incomingProviderStatus: 'failed', responseIsNewer: false,
  }), 0, 'an out-of-order provider event must not release quota');
});

test('provider status progression rejects later but older lifecycle stages', () => {
  assert.equal(isProviderStatusProgressionAllowed(null, 'submitted'), true);
  assert.equal(isProviderStatusProgressionAllowed('submitted', 'unknown'), true);
  assert.equal(isProviderStatusProgressionAllowed('unknown', 'submitted'), false);
  assert.equal(isProviderStatusProgressionAllowed('accepted', 'unknown'), false);
  assert.equal(isProviderStatusProgressionAllowed('accepted', 'sent'), true);
  assert.equal(isProviderStatusProgressionAllowed('accepted', 'failed'), true);
  assert.equal(isProviderStatusProgressionAllowed('failed', 'delivered'), false);
  assert.equal(isProviderStatusProgressionAllowed('failed', 'rejected'), false);
  assert.equal(isProviderStatusProgressionAllowed('delivered', 'failed'), false);
  assert.equal(isProviderStatusProgressionAllowed('delivered', 'delivered'), false);
});

test('provider state applies forward transitions despite timestamp skew but ignores regressions', () => {
  assert.equal(shouldApplyProviderStatusEvent('accepted', 'sent', false), true);
  assert.equal(shouldApplyProviderStatusEvent('unknown', 'accepted', false), true);
  assert.equal(shouldApplyProviderStatusEvent('accepted', 'accepted', false), false);
  assert.equal(shouldApplyProviderStatusEvent('accepted', 'accepted', true), true);
  assert.equal(shouldApplyProviderStatusEvent('accepted', 'submitted', true), false);
  assert.equal(shouldApplyProviderStatusEvent('failed', 'delivered', true), false);
});

test('Outbox encrypts SMS data, records pending dispatch and reserves exact segment units', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const { db, calls } = fakeDb();
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput(), 10);
  assert.equal(saved, true);
  assert.equal(calls.length, 6);
  assert.equal(calls[2].sql, 'SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.some((call) => call.sql.includes('communication_monthly_summaries')), false, 'the Outbox trigger is the only tenant summary writer');
  assert.match(calls[1].sql, /customer_communication_preferences/);
  assert.match(calls[3].sql, /'pending_dispatch'/);
  assert.doesNotMatch(calls[3].sql, /delivery_mode|simulation/);
  assert.ok(calls[3].sql.includes('ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING'));
  assert.match(calls[3].sql, /provider_quota_units_reserved/);
  assert.equal(calls[4].values[1], 'sms');
  assert.equal(calls[4].values[7], 'UCS-2');
  assert.equal(calls[4].values[8], 1);
  assert.equal(calls[4].values[10], smsInput().idempotencyKey);
  assert.equal(calls[4].values[11], 1);
  assert.ok(calls[4].sql.includes('provider_quota_units_reserved = communication_quota_counters.provider_quota_units_reserved + EXCLUDED.provider_quota_units_reserved'));
  assert.match(calls[4].sql, /<= \$3/);
  assert.deepEqual(calls[4].values, ['sms', 1, 10]);
  assert.equal(calls[5].sql, 'RELEASE SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.some((call) => /simulation_units|delivery_mode/.test(call.sql)), false);
  assert.equal(decryptCommunicationPii('tenant-a', 'recipient_phone', calls[3].values[4] as string), '+972501234567');
  assert.equal(decryptCommunicationPii('tenant-a', 'message_text', calls[3].values[5] as string), 'תור 02/12 16:00');
  assert.equal(decryptCommunicationPii('tenant-a', 'management_url', calls[3].values[6] as string), 'https://btime.co.il/t/demo/abcdefghijklmnop');
});

test('WhatsApp Outbox has no SMS segment metadata and consumes one channel unit', async () => {
  const { db, calls } = fakeDb({ selectedChannel: 'whatsapp' });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput({
    channel: 'whatsapp',
    eventType: 'appointment_reminder',
    idempotencyKey: 'appointment:appointment-a:appointment_reminder:version-1',
    smsLength: undefined,
    messageText: 'Appointment reminder',
  }), 3);
  assert.equal(saved, true);
  assert.equal(calls[4].values[1], 'whatsapp');
  assert.equal(calls[4].values[7], null);
  assert.equal(calls[4].values[8], null);
  assert.equal(calls[3].values[9], null);
  assert.equal(calls[4].values[11], 1);
  assert.deepEqual(calls[4].values, ['whatsapp', 1, 3]);
});

test('a changed channel cannot create a second message for the same event', async () => {
  const { db, calls } = fakeDb({ selectedChannel: 'whatsapp' });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput(), 10);
  assert.equal(saved, false);
  assert.equal(calls.length, 2, 'preference mismatch must stop before outbox insert');
});

test('duplicate event idempotency key does not reserve another quota unit', async () => {
  const { db, calls } = fakeDb({ duplicate: true });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput(), 10);
  assert.equal(saved, false);
  assert.equal(calls.length, 5);
  assert.equal(calls[2].sql, 'SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls[4].sql, 'RELEASE SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false);
});

test('past appointment dates do not create messages or reserve quota', async () => {
  const { db, calls } = fakeDb({ appointmentDateCurrentOrFuture: false });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput(), 10);
  assert.equal(saved, false);
  assert.equal(calls.length, 1, 'past-date gate must stop before preferences, Outbox, and quota');
  assert.match(calls[0].sql, /communication_date_is_current_or_future/);
  assert.equal(calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false);
});

test('quota exhaustion removes the tentative outbox row and consumes no units', async () => {
  const { db, calls } = fakeDb({ quotaAvailable: false });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput(), 1);
  assert.equal(saved, false);
  assert.equal(calls.some((call) => call.sql.includes('DELETE FROM communication_outbox')), false);
  assert.equal(calls.at(-2)?.sql, 'ROLLBACK TO SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.at(-1)?.sql, 'RELEASE SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.some((call) => /simulation_units|delivery_mode/.test(call.sql)), false);
});

test('invalid phone is blocked, while multi-segment SMS is allowed only within quota', async () => {
  const invalid = fakeDb();
  const invalidSaved = await writeCommunicationOutbox(invalid.db, 'tenant-a', smsInput({ recipientPhone: 'not-a-phone' }), 10);
  assert.equal(invalidSaved, false);
  assert.equal(invalid.calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);

  const multiSegment = fakeDb();
  const multiSegmentSaved = await writeCommunicationOutbox(multiSegment.db, 'tenant-a', smsInput({
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  }), 10);
  assert.equal(multiSegmentSaved, true, 'valid multi-segment messages must not be silently dropped');
  assert.equal(multiSegment.calls[4].values[8], 2);
  assert.equal(multiSegment.calls[4].values[11], 2);
  assert.deepEqual(multiSegment.calls[4].values, ['sms', 2, 10]);
  assert.equal(multiSegment.calls[5].sql, 'RELEASE SAVEPOINT btime_communication_insert_reservation');

  const insufficient = fakeDb();
  const insufficientSaved = await writeCommunicationOutbox(insufficient.db, 'tenant-a', smsInput({
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  }), 1);
  assert.equal(insufficientSaved, false);
  assert.equal(insufficient.calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);
});

test('zero BTime quota never creates an outbox row', async () => {
  const { db, calls } = fakeDb();
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput(), 0);
  assert.equal(saved, false);
  assert.equal(calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);
});

test('Outbox requires a deterministic event idempotency key', async () => {
  const { db } = fakeDb();
  await assert.rejects(
    () => writeCommunicationOutbox(db, 'tenant-a', smsInput({ idempotencyKey: '' }), 10),
    /communication_idempotency_key_required/,
  );
});


function fakeSupersessionDb(options: { failOnUpdate?: boolean } = {}) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (options.failOnUpdate && sql.includes('WITH pending AS')) throw new Error('temporary db error');
      if (sql.includes('WITH pending AS')) return { rows: [{ id: 'message-old-1' }, { id: 'message-old-2' }], rowCount: 2 };
      return { rows: [], rowCount: 1 };
    },
  };
  return { db: db as unknown as pg.PoolClient, calls };
}

test('appointment supersession cancels unsent messages, including provider-ready rows, and releases quota transactionally', async () => {
  const { db, calls } = fakeSupersessionDb();
  const ids = await supersedePendingAppointmentCommunicationsBestEffort(db, 'appointment-a');
  assert.deepEqual(ids, ['message-old-1', 'message-old-2']);
  assert.equal(calls[0].sql, 'SAVEPOINT btime_supersede_appointment_messages');
  assert.match(calls[1].sql, /status IN \('pending_dispatch', 'queued', 'processing', 'ready_for_provider'\)/);
  assert.match(calls[1].sql, /provider_status IS NULL/);
  assert.match(calls[1].sql, /FOR UPDATE/);
  assert.match(calls[1].sql, /SET status = 'cancelled'/);
  assert.match(calls[1].sql, /provider_quota_units_reserved = GREATEST\(0, c\.provider_quota_units_reserved - totals\.provider_quota_units\)/);
  assert.match(calls[1].sql, /provider_units_reserved = GREATEST\(0, c\.provider_units_reserved - totals\.provider_units\)/);
  assert.match(calls[1].sql, /provider_quota_units_reserved = 0/);
  assert.match(calls[1].sql, /provider_units_reserved = 0/);
  assert.match(calls[1].sql, /appointment_id = \$1/);
  assert.deepEqual(calls[1].values, ['appointment-a']);
  assert.equal(calls[2].sql, 'RELEASE SAVEPOINT btime_supersede_appointment_messages');
});

test('appointment supersession failure rolls back its savepoint and returns without blocking the appointment action', async () => {
  const { db, calls } = fakeSupersessionDb({ failOnUpdate: true });
  const ids = await supersedePendingAppointmentCommunicationsBestEffort(db, 'appointment-a');
  assert.deepEqual(ids, []);
  assert.equal(calls[0].sql, 'SAVEPOINT btime_supersede_appointment_messages');
  assert.equal(calls.at(-2)?.sql, 'ROLLBACK TO SAVEPOINT btime_supersede_appointment_messages');
  assert.equal(calls.at(-1)?.sql, 'RELEASE SAVEPOINT btime_supersede_appointment_messages');
});
