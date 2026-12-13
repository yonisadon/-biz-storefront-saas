import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateProviderInventoryDeltas, type InventoryMovementInput } from '../src/communicationInventory';

function movement(overrides: Partial<InventoryMovementInput> = {}): InventoryMovementInput {
  return {
    accountId: 'account-1',
    eventType: 'purchase',
    idempotencyKey: 'inventory-test-1',
    units: 10,
    reason: 'Test movement',
    actorPlatformAccountId: '00000000-0000-0000-0000-000000000001',
    ...overrides,
  };
}

test('provider inventory purchase increases available and cumulative purchased balances', () => {
  assert.deepEqual(calculateProviderInventoryDeltas(movement()), {
    availableDelta: 10, reservedDelta: 0, consumedDelta: 0, purchasedDelta: 10,
  });
});

test('provider inventory reservation moves units from available to reserved', () => {
  assert.deepEqual(calculateProviderInventoryDeltas(movement({ eventType: 'reserve' })), {
    availableDelta: -10, reservedDelta: 10, consumedDelta: 0, purchasedDelta: 0,
  });
});

test('provider acceptance moves reserved units to consumed without changing available balance', () => {
  assert.deepEqual(calculateProviderInventoryDeltas(movement({ eventType: 'consume' })), {
    availableDelta: 0, reservedDelta: -10, consumedDelta: 10, purchasedDelta: 0,
  });
});

test('definitive pre-acceptance failure releases reserved units back to available', () => {
  assert.deepEqual(calculateProviderInventoryDeltas(movement({ eventType: 'release' })), {
    availableDelta: 10, reservedDelta: -10, consumedDelta: 0, purchasedDelta: 0,
  });
});

test('admin debit and purchase reversal reduce available inventory with different purchase accounting', () => {
  assert.deepEqual(calculateProviderInventoryDeltas(movement({ eventType: 'debit' })), {
    availableDelta: -10, reservedDelta: 0, consumedDelta: 0, purchasedDelta: 0,
  });
  assert.deepEqual(calculateProviderInventoryDeltas(movement({ eventType: 'purchase_reversal' })), {
    availableDelta: -10, reservedDelta: 0, consumedDelta: 0, purchasedDelta: -10,
  });
});

test('consumption correction restores availability when billed consumption is reduced', () => {
  assert.deepEqual(calculateProviderInventoryDeltas(movement({
    eventType: 'consumption_adjustment', consumedDelta: -4, units: 4,
  })), {
    availableDelta: 4, reservedDelta: 0, consumedDelta: -4, purchasedDelta: 0,
  });
});

test('consumption correction rejects zero or mismatched signed deltas', () => {
  assert.throws(() => calculateProviderInventoryDeltas(movement({
    eventType: 'consumption_adjustment', consumedDelta: 0,
  })), /provider_inventory_consumption_adjustment_invalid/);
  assert.throws(() => calculateProviderInventoryDeltas(movement({
    eventType: 'consumption_adjustment', consumedDelta: -3, units: 4,
  })), /provider_inventory_consumption_adjustment_invalid/);
});

test('inventory movements reject non-positive or non-integer units', () => {
  assert.throws(() => calculateProviderInventoryDeltas(movement({ units: 0 })), /provider_inventory_units_invalid/);
  assert.throws(() => calculateProviderInventoryDeltas(movement({ units: 1.5 })), /provider_inventory_units_invalid/);
});
