import test from 'node:test';
import assert from 'node:assert/strict';
import {
  customerLeadQueryTokens,
  customerLeadSearchTokens,
  customerPhoneLookupHash,
  decryptCommunicationPii,
  decryptCustomerPii,
  encryptCustomerPii,
  normalizeCustomerSearchText,
} from '../src/customerPiiCrypto';

const encryptionKey = '11'.repeat(32);
const hmacKey = '22'.repeat(32);

test('customer PII encryption round-trips Hebrew, English, punctuation and digits', () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const original = 'דנה O\'Connor +972-50-1234567';
  const encrypted = encryptCustomerPii('tenant-a', 'leads', 'customer_name', original);
  assert.ok(encrypted?.startsWith('btime-pii:v1:'));
  assert.notEqual(encrypted, original);
  assert.equal(decryptCustomerPii('tenant-a', 'leads', 'customer_name', encrypted), original);
});

test('customer PII encryption uses fresh nonces and binds ciphertext to tenant and field', () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const a = encryptCustomerPii('tenant-a', 'leads', 'customer_name', 'דנה');
  const b = encryptCustomerPii('tenant-a', 'leads', 'customer_name', 'דנה');
  assert.notEqual(a, b);
  assert.throws(() => decryptCustomerPii('tenant-b', 'leads', 'customer_name', a));
  assert.throws(() => decryptCustomerPii('tenant-a', 'waitlist_entries', 'customer_name', a));
});

test('appointment customer names use their own tenant-bound encrypted field context', () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const name = 'דנה לוי';
  const encrypted = encryptCustomerPii('tenant-a', 'appointments', 'customer_name', name);
  assert.ok(encrypted?.startsWith('btime-pii:v1:'));
  assert.notEqual(encrypted, name);
  assert.equal(decryptCustomerPii('tenant-a', 'appointments', 'customer_name', encrypted), name);
  assert.throws(() => decryptCustomerPii('tenant-a', 'appointments', 'customer_phone', encrypted));
  assert.throws(() => decryptCustomerPii('tenant-b', 'appointments', 'customer_name', encrypted));
  assert.equal(encryptCustomerPii('tenant-a', 'appointments', 'customer_name', null), null);
});

test('legacy plaintext remains readable and null remains null', () => {
  assert.equal(decryptCustomerPii('tenant-a', 'leads', 'customer_name', null, 'legacy'), 'legacy');
  assert.equal(decryptCustomerPii('tenant-a', 'leads', 'customer_name', null), null);
  assert.throws(() => decryptCustomerPii('tenant-a', 'leads', 'customer_name', 'unrecognized-ciphertext', 'legacy'));
});

test('tampered ciphertext fails authentication', () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const encrypted = encryptCustomerPii('tenant-a', 'appointments', 'customer_phone', '+972501234567')!;
  const parts = encrypted.split(':');
  parts[3] = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1);
  const tampered = parts.join(':');
  assert.throws(() => decryptCustomerPii('tenant-a', 'appointments', 'customer_phone', tampered));
});

test('blind indexes are keyed, tenant-separated and support short and long substring queries', () => {
  process.env.CUSTOMER_PII_SEARCH_HMAC_KEY = hmacKey;
  const tokens = customerLeadSearchTokens('tenant-a', 'דנה לוי', '+972501234567');
  assert.ok(customerLeadQueryTokens('tenant-a', 'ד').every((token) => tokens.includes(token)));
  assert.ok(customerLeadQueryTokens('tenant-a', 'דנ').every((token) => tokens.includes(token)));
  assert.ok(customerLeadQueryTokens('tenant-a', '123').every((token) => tokens.includes(token)));
  assert.notDeepEqual(customerLeadSearchTokens('tenant-a', 'דנה לוי', '+972501234567'), customerLeadSearchTokens('tenant-b', 'דנה לוי', '+972501234567'));
  assert.notEqual(customerPhoneLookupHash('tenant-a', '+972501234567'), customerPhoneLookupHash('tenant-b', '+972501234567'));
  assert.notEqual(customerPhoneLookupHash('tenant-a', '+972501234567'), customerPhoneLookupHash('tenant-a', '+972501234568'));
});

test('search normalization is stable for compatibility characters and whitespace', () => {
  assert.equal(normalizeCustomerSearchText('  Dana\tלוי  '), '  dana\tלוי  ');
});

test('every substring of the combined CRM name and phone has a matching blind-index token', () => {
  process.env.CUSTOMER_PII_SEARCH_HMAC_KEY = hmacKey;
  const name = 'דנה O\'Connor';
  const phone = '+972-50-1234567';
  const indexed = customerLeadSearchTokens('tenant-a', name, phone);
  const combined = normalizeCustomerSearchText(name + ' ' + phone);
  for (let start = 0; start < combined.length; start++) {
    for (let end = start + 1; end <= combined.length; end++) {
      const query = combined.slice(start, end);
      assert.ok(
        customerLeadQueryTokens('tenant-a', query).every((token) => indexed.includes(token)),
        'missing blind-index token for substring: ' + query,
      );
    }
  }
});

test('encrypted values fail closed when the encryption key is missing or incorrect', () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const encrypted = encryptCustomerPii('tenant-a', 'leads', 'customer_phone', '+972501234567');
  delete process.env.CUSTOMER_PII_ENCRYPTION_KEY;
  assert.throws(() => decryptCustomerPii('tenant-a', 'leads', 'customer_phone', encrypted));
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = '33'.repeat(32);
  assert.throws(() => decryptCustomerPii('tenant-a', 'leads', 'customer_phone', encrypted));
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
});

test('blind-index operations fail closed when the HMAC key is missing', () => {
  delete process.env.CUSTOMER_PII_SEARCH_HMAC_KEY;
  assert.throws(() => customerLeadSearchTokens('tenant-a', 'דנה', '+972501234567'));
  assert.throws(() => customerPhoneLookupHash('tenant-a', '+972501234567'));
  process.env.CUSTOMER_PII_SEARCH_HMAC_KEY = hmacKey;
});

test('communication ledger content and links are encrypted and legacy SMS phone context remains readable', () => {
  process.env.CUSTOMER_PII_ENCRYPTION_KEY = encryptionKey;
  const message = 'תור 02/12 16:00 https://btime.co.il/t/demo/abcdefghijklmnop';
  const encryptedMessage = encryptCustomerPii('tenant-a', 'communication_outbox', 'message_text', message);
  const encryptedUrl = encryptCustomerPii('tenant-a', 'communication_outbox', 'management_url', 'https://btime.co.il/t/demo/abcdefghijklmnop');
  assert.notEqual(encryptedMessage, message);
  assert.notEqual(encryptedUrl, 'https://btime.co.il/t/demo/abcdefghijklmnop');
  assert.equal(decryptCommunicationPii('tenant-a', 'message_text', encryptedMessage), message);
  assert.equal(decryptCommunicationPii('tenant-a', 'management_url', encryptedUrl), 'https://btime.co.il/t/demo/abcdefghijklmnop');

  const legacyPhone = encryptCustomerPii('tenant-a', 'sms_outbox', 'recipient_phone', '+972501234567');
  assert.equal(decryptCommunicationPii('tenant-a', 'recipient_phone', legacyPhone), '+972501234567');
  assert.equal(decryptCommunicationPii('tenant-a', 'message_text', 'legacy preview text'), 'legacy preview text');
});
