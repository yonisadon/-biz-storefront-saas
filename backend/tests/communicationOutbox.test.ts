import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { decryptCommunicationPii } from '../src/customerPiiCrypto';
import { writeDryRunCommunication, writeDryRunCommunicationBestEffort } from '../src/communicationOutbox';

const encryptionKey = '44'.repeat(32);

function fakeDb(
  settings: Record<string, boolean> = {
    appointment_confirmation: true,
    appointment_reminder: true,
    appointment_updated: true,
    appointment_cancelled: true,
  },
  selectedChannel: 'sms' | 'whatsapp' = 'sms',
) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes('FROM customer_communication_preferences')) {
        const eventType = String(values[0] ?? '');
        return { rows: [{ channel: selectedChannel, enabled: settings[eventType] ?? false }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  };
  return { db: db as unknown as pg.PoolClient, calls };
}

test('shared outbox encrypts SMS data and stores its segment decision', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const { db, calls } = fakeDb();
  await writeDryRunCommunication(db, 'tenant-a', {
    channel: 'sms',
    appointmentId: 'appointment-a',
    eventType: 'appointment_confirmation',
    language: 'he',
    recipientPhone: '+972501234567',
    messageText: 'תור 02/12 16:00',
    managementUrl: 'https://btime.co.il/t/demo/abcdefghijklmnop',
    smsLength: { encoding: 'UCS-2', units: 1, singleUnitLimit: 70, fitsSingleUnit: true },
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /customer_communication_preferences/);
  assert.match(calls[1].sql, /INSERT INTO communication_outbox/);
  const values = calls[1].values;
  assert.equal(values[1], 'sms');
  assert.equal(values[7], 'UCS-2');
  assert.equal(values[8], 1);
  assert.equal(values[9], true);
  assert.equal(values[10], 'dry_run');
  assert.equal(decryptCommunicationPii('tenant-a', 'recipient_phone', values[4] as string), '+972501234567');
  assert.equal(decryptCommunicationPii('tenant-a', 'message_text', values[5] as string), 'תור 02/12 16:00');
  assert.equal(decryptCommunicationPii('tenant-a', 'management_url', values[6] as string), 'https://btime.co.il/t/demo/abcdefghijklmnop');
});

test('SMS over one segment remains a multi-unit dry run and WhatsApp has no SMS segment metadata', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const sms = fakeDb();
  await writeDryRunCommunication(sms.db, 'tenant-a', {
    channel: 'sms', appointmentId: null, eventType: 'appointment_reminder',
    language: 'en', recipientPhone: '+972501234567', messageText: 'x'.repeat(71),
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  });
  assert.equal(sms.calls[1].values[8], 2);
  assert.equal(sms.calls[1].values[9], false);
  assert.equal(sms.calls[1].values[10], 'dry_run');

  const whatsapp = fakeDb(undefined, 'whatsapp');
  await writeDryRunCommunication(whatsapp.db, 'tenant-a', {
    channel: 'whatsapp', appointmentId: null, eventType: 'appointment_reminder',
    language: 'en', recipientPhone: '+972501234567', messageText: 'Reminder',
  });
  assert.equal(whatsapp.calls[1].values[1], 'whatsapp');
  assert.equal(whatsapp.calls[1].values[7], null);
  assert.equal(whatsapp.calls[1].values[8], null);
  assert.equal(whatsapp.calls[1].values[9], null);
  assert.equal(whatsapp.calls[1].values[10], 'dry_run');
});

test('a different selected channel prevents a second transport from receiving the same event', async () => {
  const whatsappSelected = fakeDb(undefined, 'whatsapp');
  await writeDryRunCommunication(whatsappSelected.db, 'tenant-a', {
    channel: 'sms', appointmentId: 'appointment-a', eventType: 'appointment_confirmation',
    language: 'he', recipientPhone: '+972501234567', messageText: 'Confirmation',
    smsLength: { encoding: 'GSM-7', units: 1, singleUnitLimit: 160, fitsSingleUnit: true },
  });
  assert.equal(whatsappSelected.calls.length, 1, 'the preference lookup runs');
  assert.equal(whatsappSelected.calls.some((call) => /INSERT INTO communication_outbox/.test(call.sql)), false,
    'SMS must not be recorded when WhatsApp is the selected event channel');
});

test('channel-specific SMS metadata is validated before persistence', async () => {
  const { db, calls } = fakeDb();
  await assert.rejects(() => writeDryRunCommunication(db, 'tenant-a', {
    channel: 'sms', appointmentId: null, eventType: 'appointment_reminder',
    language: 'en', recipientPhone: '+972501234567', messageText: 'Reminder',
  }), /sms_length_metadata_required/);
  await assert.rejects(() => writeDryRunCommunication(db, 'tenant-a', {
    channel: 'whatsapp', appointmentId: null, eventType: 'appointment_reminder',
    language: 'en', recipientPhone: '+972501234567', messageText: 'Reminder',
    smsLength: { encoding: 'GSM-7', units: 1, singleUnitLimit: 160, fitsSingleUnit: true },
  }), /whatsapp_must_not_use_sms_length_metadata/);
  assert.equal(calls.length, 0, 'invalid channel metadata must not be persisted');
});


test('disabled customer SMS event is enforced in the shared writer', async () => {
  const disabled = fakeDb({
    appointment_confirmation: false,
    appointment_reminder: true,
    appointment_updated: true,
    appointment_cancelled: true,
  });
  await writeDryRunCommunication(disabled.db, 'tenant-a', {
    channel: 'sms', appointmentId: 'appointment-a', eventType: 'appointment_confirmation',
    language: 'he', recipientPhone: '+972501234567', messageText: 'Confirmation',
    smsLength: { encoding: 'GSM-7', units: 1, singleUnitLimit: 160, fitsSingleUnit: true },
  });
  assert.equal(disabled.calls.length, 1, 'only the preference read should occur');
  assert.match(disabled.calls[0].sql, /customer_communication_preferences/);
  assert.equal(disabled.calls.some((call) => /INSERT INTO communication_outbox/.test(call.sql)), false);
});


test('foreign or malformed phone numbers are never written to the Israeli SMS outbox', async () => {
  const foreign = fakeDb();
  await writeDryRunCommunication(foreign.db, 'tenant-a', {
    channel: 'sms', appointmentId: 'appointment-a', eventType: 'appointment_confirmation',
    language: 'he', recipientPhone: '+1 415 555 2671', messageText: 'Confirmation',
    smsLength: { encoding: 'GSM-7', units: 1, singleUnitLimit: 160, fitsSingleUnit: true },
  });
  assert.equal(foreign.calls.length, 0, 'foreign numbers must be skipped before touching the database');

  const malformed = fakeDb();
  await writeDryRunCommunication(malformed.db, 'tenant-a', {
    channel: 'sms', appointmentId: 'appointment-a', eventType: 'appointment_confirmation',
    language: 'he', recipientPhone: 'not-a-phone', messageText: 'Confirmation',
    smsLength: { encoding: 'GSM-7', units: 1, singleUnitLimit: 160, fitsSingleUnit: true },
  });
  assert.equal(malformed.calls.length, 0, 'malformed numbers must be skipped before touching the database');
});

test('business-initiated updates use the customer appointment-updated preference', async () => {
  const disabled = fakeDb({
    appointment_confirmation: true,
    appointment_reminder: true,
    appointment_updated: false,
    appointment_cancelled: true,
  });
  await writeDryRunCommunication(disabled.db, 'tenant-a', {
    channel: 'sms', appointmentId: 'appointment-a', eventType: 'appointment_updated_by_business',
    language: 'he', recipientPhone: '+972501234567', messageText: 'Business update',
    smsLength: { encoding: 'GSM-7', units: 1, singleUnitLimit: 160, fitsSingleUnit: true },
  });
  assert.equal(disabled.calls.length, 1, 'disabled update preference prevents a business update SMS');
});


test('best-effort preview failure rolls back to its savepoint and does not throw', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const statements: string[] = [];
  const db = { query: async (sql: string) => { statements.push(sql); if (sql.includes('INSERT INTO communication_outbox')) throw new Error('simulated_outbox_failure'); return { rows: sql.includes('FROM customer_communication_preferences') ? [{ channel: 'sms', enabled: true }] : [], rowCount: 1 }; } } as unknown as pg.PoolClient;
  const previousWarn = console.warn; console.warn = () => {};
  try {
    const saved = await writeDryRunCommunicationBestEffort(db, 'tenant-a', { channel: 'sms', appointmentId: 'appointment-a', eventType: 'appointment_confirmation', language: 'he', recipientPhone: '+972501234567', messageText: 'Confirmation', smsLength: { encoding: 'GSM-7', units: 1, singleUnitLimit: 160, fitsSingleUnit: true } });
    assert.equal(saved, false); assert.match(statements[0], /SAVEPOINT/); assert.ok(statements.some((sql) => /ROLLBACK TO SAVEPOINT/.test(sql))); assert.ok(statements.some((sql) => /RELEASE SAVEPOINT/.test(sql)));
  } finally { console.warn = previousWarn; }
});
