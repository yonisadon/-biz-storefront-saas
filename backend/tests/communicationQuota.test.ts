import assert from 'node:assert/strict';
import test from 'node:test';
import { monthlyAllowanceDelta, monthlyAllowanceTarget, monthlyAllowanceValidationError } from '../src/communicationQuota';

test('monthly allowance cannot be negative or below simulated, reserved or provider-billed units', () => {
  assert.equal(monthlyAllowanceValidationError(30, 12), null);
  assert.equal(monthlyAllowanceValidationError(12, 12), null);
  assert.equal(monthlyAllowanceValidationError(11, 12), 'allowance_below_consumption');
  const simulatedAndReservedUnits = 7 + 3;
  assert.equal(monthlyAllowanceValidationError(9, simulatedAndReservedUnits), 'allowance_below_consumption',
    'quota reductions must protect both simulated usage and future provider reservations');
  assert.equal(monthlyAllowanceValidationError(0, 0), null);
  assert.equal(monthlyAllowanceValidationError(-1, 0), 'allowance_cannot_be_negative');
  assert.equal(monthlyAllowanceValidationError(1000001, 0), 'allowance_too_high');
});


test('direct monthly quota updates calculate the ledger delta without signed user input', () => {
  assert.equal(monthlyAllowanceDelta(100, 80), -20, 'lowering 100 to 80 creates an internal negative delta');
  assert.equal(monthlyAllowanceDelta(100, 120), 20, 'raising 100 to 120 creates an internal positive delta');
  assert.equal(monthlyAllowanceDelta(100, 100), 0, 'an unchanged quota creates no ledger change');
});


test('explicit add and subtract actions calculate the resulting monthly quota', () => {
  assert.equal(monthlyAllowanceTarget(100, 'add', 25), 125);
  assert.equal(monthlyAllowanceTarget(100, 'subtract', 25), 75);
  assert.equal(monthlyAllowanceTarget(100, 'subtract', 100), 0);
  assert.equal(monthlyAllowanceValidationError(monthlyAllowanceTarget(100, 'subtract', 90), 15), 'allowance_below_consumption');
});
