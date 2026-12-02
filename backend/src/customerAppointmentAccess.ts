import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16}$/;

/**
 * Customer appointment links are independent from seller management and Push
 * capabilities. 96 bits of cryptographic entropy are used in the URL; only the
 * SHA-256 digest is stored in the tenant database.
 */
export function createCustomerAppointmentAccessToken(): { token: string; tokenHash: string } {
  const token = randomBytes(12).toString('base64url');
  return { token, tokenHash: hashCustomerAppointmentAccessToken(token) };
}

export function hashCustomerAppointmentAccessToken(token: string): string {
  if (!TOKEN_PATTERN.test(token)) throw new Error('invalid_customer_appointment_token');
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function customerAppointmentAccessTokenMatches(token: string, expectedHash: string): boolean {
  if (!TOKEN_PATTERN.test(token) || !/^[a-f0-9]{64}$/i.test(expectedHash)) return false;
  const actual = Buffer.from(hashCustomerAppointmentAccessToken(token), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const CUSTOMER_APPOINTMENT_TOKEN_PATTERN = TOKEN_PATTERN;
