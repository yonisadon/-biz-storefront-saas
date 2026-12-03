import assert from 'node:assert/strict';
import test from 'node:test';
import { LeadInput } from '../src/schemas';

const base = {
  route: 'reserve' as const,
  idempotency_key: 'a7e8b6f0-7bde-4df4-ae1f-19f0a5a52b13',
  appointment_at: '2026-12-10T10:30',
  items: [{ product_id: 'd6b9d6a0-88de-4a39-9d1d-20f6b60e1111', quantity: 1 }],
};

test('public service reservation requires a valid Israeli phone', () => {
  for (const customer_phone of [undefined, null, 'not-an-israeli-number']) {
    const result = LeadInput.safeParse({ ...base, customer_phone });
    assert.equal(result.success, false);
  }
  const valid = LeadInput.safeParse({ ...base, customer_phone: '0501234567' });
  assert.equal(valid.success, true);
});

test('public site inquiry still requires a valid Israeli phone', () => {
  const result = LeadInput.safeParse({ route: 'site', items: base.items, customer_phone: 'not-an-israeli-number' });
  assert.equal(result.success, false);
});
