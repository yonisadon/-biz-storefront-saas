import assert from 'node:assert/strict';
import test from 'node:test';
import { monthlyAllowanceDelta, monthlyAllowanceValidationError } from '../src/communicationQuota';

test('monthly allowance cannot be negative or below provider-consumed units', () => {
  assert.equal(monthlyAllowanceValidationError(30, 12), null);
  assert.equal(monthlyAllowanceValidationError(12, 12), null);
  assert.equal(monthlyAllowanceValidationError(11, 12), 'allowance_below_consumption');
  assert.equal(monthlyAllowanceValidationError(0, 0), null);
  assert.equal(monthlyAllowanceValidationError(-1, 0), 'allowance_cannot_be_negative');
});


test('direct monthly quota updates calculate the ledger delta without signed user input', () => {
  assert.equal(monthlyAllowanceDelta(100, 80), -20, 'lowering 100 to 80 creates an internal negative delta');
  assert.equal(monthlyAllowanceDelta(100, 120), 20, 'raising 100 to 120 creates an internal positive delta');
  assert.equal(monthlyAllowanceDelta(100, 100), 0, 'an unchanged quota creates no ledger change');
});
