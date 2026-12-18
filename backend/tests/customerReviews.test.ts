import test from 'node:test';
import assert from 'node:assert/strict';
import { isCustomerReviewsEnabled } from '../src/customerReviews';

test('customer reviews remain enabled for legacy businesses without a preference', () => {
  assert.equal(isCustomerReviewsEnabled({}), true);
  assert.equal(isCustomerReviewsEnabled({ reviews: {} }), true);
  assert.equal(isCustomerReviewsEnabled(null), true);
});

test('customer review visibility follows the explicit business preference', () => {
  assert.equal(isCustomerReviewsEnabled({ reviews: { enabled: true } }), true);
  assert.equal(isCustomerReviewsEnabled({ reviews: { enabled: false } }), false);
});
