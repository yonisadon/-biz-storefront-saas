import assert from 'node:assert/strict';
import test from 'node:test';
import { monthlyAllowanceValidationError } from '../src/communicationQuota';

test('monthly allowance cannot be negative or below provider-consumed units', () => {
  assert.equal(monthlyAllowanceValidationError(30, 12), null);
  assert.equal(monthlyAllowanceValidationError(12, 12), null);
  assert.equal(monthlyAllowanceValidationError(11, 12), 'allowance_below_consumption');
  assert.equal(monthlyAllowanceValidationError(0, 0), null);
  assert.equal(monthlyAllowanceValidationError(-1, 0), 'allowance_cannot_be_negative');
});
