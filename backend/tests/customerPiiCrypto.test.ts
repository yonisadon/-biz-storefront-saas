import test from 'node:test';
import assert from 'node:assert/strict';
import {
  customerLeadQueryTokens,
  customerLeadSearchTokens,
  customerPhoneLookupHash,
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
