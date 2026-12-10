import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { decryptCommunicationPii } from '../src/customerPiiCrypto';
import { mapProviderStatusToOutboxStatus, reserveCommunicationProviderQuota, supersedePendingAppointmentCommunicationsBestEffort, writeSimulationCommunication, type CommunicationInput } from '../src/communicationOutbox';

const encryptionKey = '44'.repeat(32);

function fakeDb(options: {
  selectedChannel?: 'sms' | 'whatsapp';
  enabled?: boolean;
  duplicate?: boolean;
  quotaAvailable?: boolean;
} = {}) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('FROM customer_communication_preferences')) {
        return { rows: [{ channel: options.selectedChannel ?? 'sms', enabled: options.enabled ?? true }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO communication_outbox')) {
        return { rows: options.duplicate ? [] : [{ id: 'outbox-message-1' }], rowCount: options.duplicate ? 0 : 1 };
      }
      if (sql.includes('INSERT INTO communication_quota_counters')) {
        return { rows: options.quotaAvailable === false ? [] : [{ simulation_units_used: Number(values[1] ?? 1) }], rowCount: options.quotaAvailable === false ? 0 : 1 };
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

test('provider sent remains in provider status while Outbox uses provider_accepted', () => {
  for (const providerStatus of ['accepted', 'sent'] as const) {
    assert.equal(mapProviderStatusToOutboxStatus({
      providerStatus,
      wasAccepted: false,
      responseIsNewer: true,
      currentStatus: 'processing',
    }), 'provider_accepted');
  }
  assert.equal(mapProviderStatusToOutboxStatus({
    providerStatus: 'delivered',
    wasAccepted: true,
    responseIsNewer: true,
    currentStatus: 'provider_accepted',
  }), 'delivered');
  assert.equal(mapProviderStatusToOutboxStatus({
    providerStatus: 'sent',
    wasAccepted: true,
    responseIsNewer: false,
    currentStatus: 'sent',
  }), 'sent', 'legacy Outbox sent rows remain unchanged when processing stale provider events');
  assert.equal(mapProviderStatusToOutboxStatus({
    providerStatus: 'unknown',
    wasAccepted: false,
    responseIsNewer: true,
    currentStatus: 'processing',
  }), 'unknown');
});

test('simulation encrypts SMS data, records pending dispatch and reserves exact segment units', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const { db, calls } = fakeDb();
  const saved = await writeSimulationCommunication(db, 'tenant-a', smsInput(), 10);
  assert.equal(saved, true);
  assert.equal(calls.length, 6);
  assert.equal(calls[1].sql, 'SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.some((call) => call.sql.includes('communication_monthly_summaries')), false, 'the Outbox trigger is the only tenant summary writer');
  assert.match(calls[0].sql, /customer_communication_preferences/);
  assert.match(calls[2].sql, /'pending_dispatch'/);
  assert.match(calls[2].sql, /'simulation'/);
  assert.ok(calls[2].sql.includes('ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING'));
  assert.equal(calls[2].values[1], 'sms');
  assert.equal(calls[2].values[7], 'UCS-2');
  assert.equal(calls[2].values[8], 1);
  assert.equal(calls[2].values[10], smsInput().idempotencyKey);
  assert.equal(calls[2].values[11], 1);
  assert.ok(calls[3].sql.includes('simulation_units_used = communication_quota_counters.simulation_units_used + EXCLUDED.simulation_units_used'));
  assert.match(calls[3].sql, /<= \$3/);
  assert.deepEqual(calls[3].values, ['sms', 1, 10]);
  assert.match(calls[4].sql, /SET simulation_units_consumed = \$1/);
  assert.equal(calls[4].values[0], 1);
  assert.equal(calls[5].sql, 'RELEASE SAVEPOINT btime_communication_insert_reservation');
  assert.equal(decryptCommunicationPii('tenant-a', 'recipient_phone', calls[2].values[4] as string), '+972501234567');
  assert.equal(decryptCommunicationPii('tenant-a', 'message_text', calls[2].values[5] as string), 'תור 02/12 16:00');
  assert.equal(decryptCommunicationPii('tenant-a', 'management_url', calls[2].values[6] as string), 'https://btime.co.il/t/demo/abcdefghijklmnop');
});

test('WhatsApp simulation has no SMS segment metadata and consumes one channel unit', async () => {
  const { db, calls } = fakeDb({ selectedChannel: 'whatsapp' });
  const saved = await writeSimulationCommunication(db, 'tenant-a', smsInput({
    channel: 'whatsapp',
    eventType: 'appointment_reminder',
    idempotencyKey: 'appointment:appointment-a:appointment_reminder:version-1',
    smsLength: undefined,
    messageText: 'Appointment reminder',
  }), 3);
  assert.equal(saved, true);
  assert.equal(calls[2].values[1], 'whatsapp');
  assert.equal(calls[2].values[7], null);
  assert.equal(calls[2].values[8], null);
  assert.equal(calls[2].values[9], null);
  assert.equal(calls[2].values[11], 1);
  assert.deepEqual(calls[3].values, ['whatsapp', 1, 3]);
});

test('a changed channel cannot create a second message for the same event', async () => {
  const { db, calls } = fakeDb({ selectedChannel: 'whatsapp' });
  const saved = await writeSimulationCommunication(db, 'tenant-a', smsInput(), 10);
  assert.equal(saved, false);
  assert.equal(calls.length, 1, 'preference mismatch must stop before outbox insert');
});

test('duplicate event idempotency key does not reserve another quota unit', async () => {
  const { db, calls } = fakeDb({ duplicate: true });
  const saved = await writeSimulationCommunication(db, 'tenant-a', smsInput(), 10);
  assert.equal(saved, false);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].sql, 'SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls[3].sql, 'RELEASE SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false);
});

test('quota exhaustion removes the tentative outbox row and consumes no units', async () => {
  const { db, calls } = fakeDb({ quotaAvailable: false });
  const saved = await writeSimulationCommunication(db, 'tenant-a', smsInput(), 1);
  assert.equal(saved, false);
  assert.equal(calls.some((call) => call.sql.includes('DELETE FROM communication_outbox')), false);
  assert.equal(calls.at(-2)?.sql, 'ROLLBACK TO SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.at(-1)?.sql, 'RELEASE SAVEPOINT btime_communication_insert_reservation');
  assert.equal(calls.some((call) => call.sql.includes('SET simulation_units_consumed')), false);
});

test('invalid phone is blocked, while multi-segment SMS is allowed only within quota', async () => {
  const invalid = fakeDb();
  const invalidSaved = await writeSimulationCommunication(invalid.db, 'tenant-a', smsInput({ recipientPhone: 'not-a-phone' }), 10);
  assert.equal(invalidSaved, false);
  assert.equal(invalid.calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);

  const multiSegment = fakeDb();
  const multiSegmentSaved = await writeSimulationCommunication(multiSegment.db, 'tenant-a', smsInput({
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  }), 10);
  assert.equal(multiSegmentSaved, true, 'valid multi-segment messages must not be silently dropped');
  assert.equal(multiSegment.calls[2].values[8], 2);
  assert.equal(multiSegment.calls[2].values[11], 2);
  assert.deepEqual(multiSegment.calls[3].values, ['sms', 2, 10]);
  assert.equal(multiSegment.calls[4].values[0], 2);

  const insufficient = fakeDb();
  const insufficientSaved = await writeSimulationCommunication(insufficient.db, 'tenant-a', smsInput({
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  }), 1);
  assert.equal(insufficientSaved, false);
  assert.equal(insufficient.calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);
});

test('zero simulated quota never creates an outbox row', async () => {
  const { db, calls } = fakeDb();
  const saved = await writeSimulationCommunication(db, 'tenant-a', smsInput(), 0);
  assert.equal(saved, false);
  assert.equal(calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);
});

test('simulation requires a deterministic event idempotency key', async () => {
  const { db } = fakeDb();
  await assert.rejects(
    () => writeSimulationCommunication(db, 'tenant-a', smsInput({ idempotencyKey: '' }), 10),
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

test('appointment supersession cancels only pending messages and releases their reserved units transactionally', async () => {
  const { db, calls } = fakeSupersessionDb();
  const ids = await supersedePendingAppointmentCommunicationsBestEffort(db, 'appointment-a');
  assert.deepEqual(ids, ['message-old-1', 'message-old-2']);
  assert.equal(calls[0].sql, 'SAVEPOINT btime_supersede_appointment_messages');
  assert.match(calls[1].sql, /status IN \('pending_dispatch', 'queued', 'processing'\)/);
  assert.match(calls[1].sql, /FOR UPDATE/);
  assert.match(calls[1].sql, /SET status = 'cancelled'/);
  assert.match(calls[1].sql, /simulation_units_consumed = 0/);
  assert.match(calls[1].sql, /simulation_units_used = GREATEST\(0, c\.simulation_units_used - totals\.units\)/);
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


test('provider quota is reserved atomically before dispatch and kept separate from supplier units', async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('SELECT tenant_id, channel, quota_units')) {
        return { rows: [{ tenant_id: 'tenant-a', channel: 'sms', quota_units: 3, created_at: new Date('2026-12-01T10:00:00Z') }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.communication_quota_counters')) {
        return { rows: [{ provider_quota_units_reserved: 3 }], rowCount: 1 };
      }
      if (sql.includes('UPDATE public.communication_outbox')) return { rows: [{ id: 'outbox-message-1' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  };
  const reserved = await reserveCommunicationProviderQuota(db as unknown as pg.PoolClient, 'outbox-message-1', 10, 4);
  assert.equal(reserved, true);
  assert.equal(calls.length, 3);
  assert.match(calls[0].sql, /delivery_mode = 'provider'/);
  assert.match(calls[1].sql, /provider_quota_units_reserved/);
  assert.match(calls[1].sql, /provider_units_reserved/);
  assert.match(calls[1].sql, /simulation_units_used/);
  assert.match(calls[1].sql, /provider_quota_units_used/);
  assert.deepEqual(calls[1].values.slice(2), [3, 4, 10]);
  assert.match(calls[2].sql, /SET provider_quota_units_reserved = \$2/);
  assert.deepEqual(calls[2].values, ['outbox-message-1', 3, 4]);
});

test('provider quota reservation refuses to overbook the monthly BTime allowance', async () => {
  const calls: string[] = [];
  const db = {
    query: async (sql: string) => {
      calls.push(sql);
      if (sql.includes('SELECT tenant_id, channel, quota_units')) {
        return { rows: [{ tenant_id: 'tenant-a', channel: 'sms', quota_units: 3, created_at: new Date('2026-12-01T10:00:00Z') }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO public.communication_quota_counters')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
  };
  const reserved = await reserveCommunicationProviderQuota(db as unknown as pg.PoolClient, 'outbox-message-1', 2, 4);
  assert.equal(reserved, false);
  assert.equal(calls.some((sql) => sql.includes('UPDATE public.communication_outbox')), false);
});
