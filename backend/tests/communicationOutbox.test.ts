import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { decryptCommunicationPii } from '../src/customerPiiCrypto';
import { calculateBTimeQuotaRelease, resolveProviderInventorySettlement, isProviderStatusProgressionAllowed, shouldApplyProviderStatusEvent, supersedePendingAppointmentCommunicationsBestEffort, writeCommunicationOutbox, type CommunicationInput } from '../src/communicationOutbox';

const encryptionKey = '44'.repeat(32);

function fakeDb(options: {
  selectedChannel?: 'sms' | 'whatsapp';
  enabled?: boolean;
  duplicate?: boolean;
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

test('BTime quota remains reserved on acceptance and releases on a definitive pre-send failure', () => {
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
  }), 3, 'accepted is not proof of sending; a later failure releases the reservation');
  assert.equal(calculateBTimeQuotaRelease({
    ...base, currentProviderStatus: 'sent', incomingProviderStatus: 'failed',
  }), 0, 'a failure after confirmed sending must not release consumed quota');
  assert.equal(calculateBTimeQuotaRelease({
    ...base, incomingProviderStatus: 'failed', responseIsNewer: false,
  }), 0, 'an out-of-order provider event must not release quota');
});

test('supplier inventory follows explicit billing evidence separately from BTime quota', () => {
  assert.equal(resolveProviderInventorySettlement({
    providerSentEver: false, providerBilledUnits: 0, providerBillingConfirmed: false, providerFailed: false,
  }), 'retain', 'missing billing evidence keeps supplier inventory reserved');
  assert.equal(resolveProviderInventorySettlement({
    providerSentEver: false, providerBilledUnits: 1, providerBillingConfirmed: true, providerFailed: false,
  }), 'consume', 'a provider can bill at acceptance before delivery status arrives');
  assert.equal(resolveProviderInventorySettlement({
    providerSentEver: false, providerBilledUnits: 1, providerBillingConfirmed: true, providerFailed: true,
  }), 'consume', 'a later delivery failure must not release units already billed');
  assert.equal(resolveProviderInventorySettlement({
    providerSentEver: false, providerBilledUnits: 0, providerBillingConfirmed: true, providerFailed: true,
  }), 'release', 'an explicit zero-billing confirmation plus failure releases the reservation');
  assert.equal(resolveProviderInventorySettlement({
    providerSentEver: false, providerBilledUnits: 0, providerBillingConfirmed: false, providerFailed: true,
  }), 'retain', 'a failure without explicit billing evidence is ambiguous and keeps the reservation');
  assert.equal(resolveProviderInventorySettlement({
    providerSentEver: true, providerBilledUnits: 0, providerBillingConfirmed: false, providerFailed: true,
  }), 'consume', 'a failure after sending does not undo consumed supplier inventory');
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

test('Outbox encrypts SMS data and records eligible intent without reserving quota', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const { db, calls } = fakeDb();
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput());
  assert.equal(saved, true);
  assert.equal(calls.length, 3);
  assert.match(calls[2].sql, /INSERT INTO communication_outbox/);
  assert.equal(calls.some((call) => call.sql.includes('communication_monthly_summaries')), false, 'the Outbox trigger is the only tenant summary writer');
  assert.match(calls[1].sql, /customer_communication_preferences/);
  assert.match(calls[2].sql, /'pending_dispatch'/);
  assert.match(calls[2].sql, /appointment_start_at_snapshot/);
  assert.match(calls[2].sql, /SELECT a\.start_at FROM public\.appointments/);
  assert.match(calls[2].sql, /appointment_updated_at_snapshot/);
  assert.match(calls[2].sql, /SELECT a\.updated_at FROM public\.appointments/);
  assert.doesNotMatch(calls[2].sql, /delivery_mode|simulation/);
  assert.ok(calls[2].sql.includes('ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING'));
  assert.match(calls[2].sql, /provider_quota_units_reserved/);
  assert.match(calls[2].sql, /'pending_dispatch'.*\$12, \$13, 0, 0/s);
  assert.equal(calls[2].values[1], null, 'existing immediate events have no scheduled dispatch timestamp');
  assert.equal(calls[2].values[2], 'sms');
  assert.equal(calls[2].values[8], 'UCS-2');
  assert.equal(calls[2].values[9], 1);
  assert.equal(calls[2].values[11], smsInput().idempotencyKey);
  assert.equal(calls[2].values[12], 1);
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false,
    'quota is reserved later by the central worker');
  assert.equal(calls.some((call) => /simulation_units|delivery_mode/.test(call.sql)), false);
  assert.equal(decryptCommunicationPii('tenant-a', 'recipient_phone', calls[2].values[5] as string), '+972501234567');
  assert.equal(decryptCommunicationPii('tenant-a', 'message_text', calls[2].values[6] as string), 'תור 02/12 16:00');
  assert.equal(decryptCommunicationPii('tenant-a', 'management_url', calls[2].values[7] as string), 'https://btime.co.il/t/demo/abcdefghijklmnop');
  assert.equal(calls[2].values[1], null);
});

test('WhatsApp Outbox creation is disabled until a provider adapter is implemented', async () => {
  const { db, calls } = fakeDb({ selectedChannel: 'whatsapp' });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput({
    channel: 'whatsapp',
    eventType: 'appointment_reminder',
    idempotencyKey: 'appointment:appointment-a:appointment_reminder:version-1',
    smsLength: undefined,
    messageText: 'Appointment reminder',
  }));
  assert.equal(saved, false);
  assert.equal(calls.length, 0, 'unsupported channel must stop before reading preferences or inserting Outbox');
});

test('a changed channel cannot create a second message for the same event', async () => {
  const { db, calls } = fakeDb({ selectedChannel: 'whatsapp' });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput());
  assert.equal(saved, false);
  assert.equal(calls.length, 2, 'preference mismatch must stop before outbox insert');
});

test('duplicate event idempotency key does not create a second Outbox intent', async () => {
  const { db, calls } = fakeDb({ duplicate: true });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput());
  assert.equal(saved, false);
  assert.equal(calls.length, 3);
  assert.match(calls[2].sql, /INSERT INTO communication_outbox/);
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false);
});

test('business updates and cancellations require the exact appointment start to remain in the future', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  for (const eventType of ['appointment_updated', 'appointment_updated_by_business', 'appointment_cancelled'] as const) {
    const { db, calls } = fakeDb();
    const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput({
      eventType,
      idempotencyKey: `appointment:appointment-a:${eventType}:strict-time-check`,
    }));
    assert.equal(saved, true);
    assert.match(calls[0].sql, /ELSE a\.start_at > now\(\)/);
    assert.doesNotMatch(calls[0].sql, /AT TIME ZONE b\.timezone\)::date >=/);
  }
});

test('past appointment dates do not create Outbox messages', async () => {
  const { db, calls } = fakeDb({ appointmentDateCurrentOrFuture: false });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput());
  assert.equal(saved, false);
  assert.equal(calls.length, 1, 'past-date gate must stop before preferences, Outbox, and quota');
  assert.match(calls[0].sql, /communication_date_is_current_or_future/);
  assert.match(calls[0].sql, /appointment_confirmation', 'appointment_reminder'.*a\.start_at > now\(\)/s);
  assert.deepEqual(calls[0].values, ['appointment-a', 'appointment_confirmation']);
  assert.equal(calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false);
});

test('appointment event types require an appointment reference; waitlist rejection does not', async () => {
  const missingAppointment = fakeDb();
  const missingSaved = await writeCommunicationOutbox(
    missingAppointment.db,
    'tenant-a',
    smsInput({ appointmentId: null, eventType: 'appointment_confirmation' }),
  );
  assert.equal(missingSaved, false);
  assert.equal(missingAppointment.calls.length, 0);

  const waitlist = fakeDb();
  const waitlistSaved = await writeCommunicationOutbox(
    waitlist.db,
    'tenant-a',
    smsInput({ appointmentId: null, eventType: 'waitlist_rejected' }),
  );
  assert.equal(waitlistSaved, true);
  assert.equal(waitlist.calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), true);
});

test('Outbox does not inspect quota availability before recording eligible intent', async () => {
  const { db, calls } = fakeDb({ quotaAvailable: false });
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput());
  assert.equal(saved, true);
  assert.equal(calls.some((call) => call.sql.includes('communication_quota_counters')), false);
  assert.equal(calls.some((call) => /simulation_units|delivery_mode/.test(call.sql)), false);
});

test('invalid phone is blocked, while multi-segment SMS intent is retained for central quota checks', async () => {
  const invalid = fakeDb();
  const invalidSaved = await writeCommunicationOutbox(invalid.db, 'tenant-a', smsInput({ recipientPhone: 'not-a-phone' }));
  assert.equal(invalidSaved, false);
  assert.equal(invalid.calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), false);

  const multiSegment = fakeDb();
  const multiSegmentSaved = await writeCommunicationOutbox(multiSegment.db, 'tenant-a', smsInput({
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  }));
  assert.equal(multiSegmentSaved, true, 'valid multi-segment messages must not be silently dropped');
  assert.equal(multiSegment.calls.length, 3);
  assert.equal(multiSegment.calls[2].values[8], 2);
  assert.equal(multiSegment.calls[2].values[11], 2);
  assert.equal(multiSegment.calls.some((call) => call.sql.includes('communication_quota_counters')), false);

  const insufficient = fakeDb();
  const insufficientSaved = await writeCommunicationOutbox(insufficient.db, 'tenant-a', smsInput({
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  }));
  assert.equal(insufficientSaved, true, 'central worker decides whether current quota can be reserved');
  assert.equal(insufficient.calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), true);
});

test('eligible intent is recorded without reading the current BTime quota', async () => {
  const { db, calls } = fakeDb();
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput());
  assert.equal(saved, true);
  assert.equal(calls.some((call) => call.sql.includes('INSERT INTO communication_outbox')), true);
});

test('Outbox requires a deterministic event idempotency key', async () => {
  const { db } = fakeDb();
  await assert.rejects(
    () => writeCommunicationOutbox(db, 'tenant-a', smsInput({ idempotencyKey: '' })),
    /communication_idempotency_key_required/,
  );
});


function fakeSupersessionDb(options: { failOnUpdate?: boolean; dispatchLockAvailable?: boolean } = {}) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('pg_try_advisory_xact_lock')) {
        return { rows: [{ locked: options.dispatchLockAvailable ?? true }], rowCount: 1 };
      }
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
  assert.match(calls[1].sql, /pg_try_advisory_xact_lock/);
  assert.deepEqual(calls[1].values, ['appointment-a']);
  assert.match(calls[2].sql, /status IN \('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity', 'ready_for_provider'\)/);
  assert.match(calls[2].sql, /provider_status IS NULL/);
  assert.match(calls[2].sql, /FOR UPDATE/);
  assert.match(calls[2].sql, /SET status = 'cancelled'/);
  assert.match(calls[2].sql, /provider_quota_units_reserved = GREATEST\(0, c\.provider_quota_units_reserved - totals\.provider_quota_units\)/);
  assert.match(calls[2].sql, /provider_units_reserved = GREATEST\(0, c\.provider_units_reserved - totals\.provider_units\)/);
  assert.match(calls[2].sql, /provider_quota_units_reserved = 0/);
  assert.match(calls[2].sql, /provider_units_reserved = 0/);
  assert.match(calls[2].sql, /appointment_id = \$1/);
  assert.deepEqual(calls[2].values, ['appointment-a', false]);
  assert.equal(calls[3].sql, 'RELEASE SAVEPOINT btime_supersede_appointment_messages');
});

test('service-only edits preserve a pending reminder when the appointment start is unchanged', async () => {
  const { db, calls } = fakeSupersessionDb();
  await supersedePendingAppointmentCommunicationsBestEffort(db, 'appointment-a', { preserveReminderForSameStart: true });
  assert.match(calls[2].sql, /event_type <> 'appointment_reminder' OR NOT \$2::boolean/);
  assert.deepEqual(calls[2].values, ['appointment-a', true]);
});

test('appointment supersession skips an in-flight provider dispatch without blocking the appointment action', async () => {
  const { db, calls } = fakeSupersessionDb({ dispatchLockAvailable: false });
  const ids = await supersedePendingAppointmentCommunicationsBestEffort(db, 'appointment-a');
  assert.deepEqual(ids, []);
  assert.match(calls[1].sql, /pg_try_advisory_xact_lock/);
  assert.equal(calls.at(-1)?.sql, 'RELEASE SAVEPOINT btime_supersede_appointment_messages');
  assert.equal(calls.some((call) => call.sql.includes('WITH pending AS')), false,
    'an in-flight provider request must retain its Outbox and reservations until its result is known');
});

test('appointment supersession failure rolls back its savepoint and returns without blocking the appointment action', async () => {
  const { db, calls } = fakeSupersessionDb({ failOnUpdate: true });
  const ids = await supersedePendingAppointmentCommunicationsBestEffort(db, 'appointment-a');
  assert.deepEqual(ids, []);
  assert.equal(calls[0].sql, 'SAVEPOINT btime_supersede_appointment_messages');
  assert.match(calls[1].sql, /pg_try_advisory_xact_lock/);
  assert.equal(calls.at(-2)?.sql, 'ROLLBACK TO SAVEPOINT btime_supersede_appointment_messages');
  assert.equal(calls.at(-1)?.sql, 'RELEASE SAVEPOINT btime_supersede_appointment_messages');
});

test('scheduled reminder Outbox preserves its original due timestamp without changing immediate defaults', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const { db, calls } = fakeDb();
  const dueAt = new Date('2026-12-22T11:00:00.000Z');
  const saved = await writeCommunicationOutbox(db, 'tenant-a', smsInput({
    eventType: 'appointment_reminder',
    idempotencyKey: 'appointment:appointment-a:reminder:2026-12-22T13:00:00.000Z',
    dispatchNotBefore: dueAt,
    messageText: 'Appointment reminder',
  }));
  assert.equal(saved, true);
  const insert = calls.find((call) => call.sql.includes('INSERT INTO communication_outbox'))!;
  assert.match(insert.sql, /appointment_updated_at_snapshot, dispatch_not_before/);
  assert.equal(insert.values[1], dueAt);
  assert.equal(insert.values[3], 'appointment_reminder');
});
