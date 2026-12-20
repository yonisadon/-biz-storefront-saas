import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { HttpError } from './errors';

const ENVELOPE_PREFIX = 'btime-pii:v1:';
const FIELD_CONTEXTS = new Set([
  'leads.customer_name',
  'leads.customer_phone',
  'appointments.customer_name',
  'appointments.customer_phone',
  'sms_outbox.recipient_phone',
  'communication_outbox.recipient_phone',
  'communication_outbox.message_text',
  'communication_outbox.management_url',
  'waitlist_entries.customer_name',
  'waitlist_entries.customer_phone',
]);

function readKey(name: 'CUSTOMER_PII_ENCRYPTION_KEY' | 'CUSTOMER_PII_SEARCH_HMAC_KEY'): Buffer {
  const value = process.env[name];
  if (!value || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new HttpError(503, 'customer_pii_not_configured');
  }
  return Buffer.from(value, 'hex');
}

function aad(tenantId: string, entity: string, field: string): Buffer {
  const context = entity + '.' + field;
  if (!FIELD_CONTEXTS.has(context)) throw new Error('customer_pii_invalid_context');
  return Buffer.from('btime:customer-pii:v1:' + tenantId + ':' + context, 'utf8');
}

export function isEncryptedCustomerPii(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

export function encryptCustomerPii(
  tenantId: string, entity: string, field: string, value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const key = readKey('CUSTOMER_PII_ENCRYPTION_KEY');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(tenantId, entity, field));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENVELOPE_PREFIX + [iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
}

export function decryptCustomerPii(
  tenantId: string, entity: string, field: string, encryptedValue: string | null | undefined,
  legacyValue?: string | null,
): string | null {
  if (encryptedValue === null || encryptedValue === undefined) return legacyValue ?? null;
  if (!isEncryptedCustomerPii(encryptedValue)) throw new Error('customer_pii_ciphertext_invalid');
  const parts = encryptedValue.slice(ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('customer_pii_ciphertext_invalid');
  const [ivText, tagText, ciphertextText] = parts;
  const iv = Buffer.from(ivText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  const ciphertext = Buffer.from(ciphertextText, 'base64url');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('customer_pii_ciphertext_invalid');
  const decipher = createDecipheriv('aes-256-gcm', readKey('CUSTOMER_PII_ENCRYPTION_KEY'), iv);
  decipher.setAAD(aad(tenantId, entity, field));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function normalizeCustomerSearchText(value: string): string {
  return value.toLowerCase();
}

function hmac(tenantId: string, purpose: string, value: string): string {
  return createHmac('sha256', readKey('CUSTOMER_PII_SEARCH_HMAC_KEY'))
    .update('btime:customer-pii-index:v1\0' + tenantId + '\0' + purpose + '\0' + value, 'utf8')
    .digest('hex');
}

export function customerPhoneLookupHash(tenantId: string, normalizedPhone: string): string {
  return hmac(tenantId, 'waitlist-phone-exact', normalizedPhone);
}

export function customerLeadSearchTokens(tenantId: string, name: string | null, phone: string | null): string[] {
  const searchable = normalizeCustomerSearchText((name ?? '') + ' ' + (phone ?? ''));
  const chars = Array.from(searchable);
  const grams = new Set<string>();
  for (const size of [1, 2, 3]) {
    for (let i = 0; i + size <= chars.length; i++) grams.add(size + ':' + chars.slice(i, i + size).join(''));
  }
  if (!grams.size) grams.add('empty:');
  return [...grams].map((gram) => hmac(tenantId, 'lead-search', gram));
}

export function customerLeadQueryTokens(tenantId: string, query: string): string[] {
  const normalized = normalizeCustomerSearchText(query);
  const chars = Array.from(normalized);
  if (!chars.length) return [];
  const size = chars.length >= 3 ? 3 : chars.length;
  const grams = new Set<string>();
  for (let i = 0; i + size <= chars.length; i++) grams.add(size + ':' + chars.slice(i, i + size).join(''));
  return [...grams].map((gram) => hmac(tenantId, 'lead-search', gram));
}

/**
 * Decrypts communication-ledger fields. Plaintext fallback supports rows written
 * by the first dry-run schema before the channel-neutral migration. Recipient
 * phone ciphertext also supports its original SMS-specific AAD context.
 */
export function decryptCommunicationPii(
  tenantId: string, field: 'recipient_phone' | 'message_text' | 'management_url', value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  if (!isEncryptedCustomerPii(value)) return value;
  try {
    return decryptCustomerPii(tenantId, 'communication_outbox', field, value);
  } catch (error) {
    if (field === 'recipient_phone') {
      return decryptCustomerPii(tenantId, 'sms_outbox', field, value);
    }
    throw error;
  }
}
