import assert from 'node:assert/strict';
import test from 'node:test';
import type pg from 'pg';
import { decryptCommunicationPii } from '../src/customerPiiCrypto';
import { writeDryRunCommunication } from '../src/communicationOutbox';

const encryptionKey = '44'.repeat(32);

function fakeDb() {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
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
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO communication_outbox/);
  const values = calls[0].values;
  assert.equal(values[1], 'sms');
  assert.equal(values[7], 'UCS-2');
  assert.equal(values[8], 1);
  assert.equal(values[9], true);
  assert.equal(values[10], 'dry_run');
  assert.equal(decryptCommunicationPii('tenant-a', 'recipient_phone', values[4] as string), '+972501234567');
  assert.equal(decryptCommunicationPii('tenant-a', 'message_text', values[5] as string), 'תור 02/12 16:00');
  assert.equal(decryptCommunicationPii('tenant-a', 'management_url', values[6] as string), 'https://btime.co.il/t/demo/abcdefghijklmnop');
});

test('SMS over one segment is blocked and WhatsApp has no SMS segment metadata', async () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const sms = fakeDb();
  await writeDryRunCommunication(sms.db, 'tenant-a', {
    channel: 'sms', appointmentId: null, eventType: 'appointment_reminder',
    language: 'en', recipientPhone: '+972501234567', messageText: 'x'.repeat(71),
    smsLength: { encoding: 'UCS-2', units: 2, singleUnitLimit: 70, fitsSingleUnit: false },
  });
  assert.equal(sms.calls[0].values[10], 'blocked_length');

  const whatsapp = fakeDb();
  await writeDryRunCommunication(whatsapp.db, 'tenant-a', {
    channel: 'whatsapp', appointmentId: null, eventType: 'appointment_reminder',
    language: 'en', recipientPhone: '+972501234567', messageText: 'Reminder',
  });
  assert.equal(whatsapp.calls[0].values[1], 'whatsapp');
  assert.equal(whatsapp.calls[0].values[7], null);
  assert.equal(whatsapp.calls[0].values[8], null);
  assert.equal(whatsapp.calls[0].values[9], null);
  assert.equal(whatsapp.calls[0].values[10], 'dry_run');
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
