import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateProviderInventoryDeltas, calculateProviderInventoryUnits, reserveProviderInventoryWithClient, type InventoryMovementInput } from '../src/communicationInventory';
import { measureSms } from '../src/smsTemplates';
import { calculateVibrateSmsUnits } from '../src/vibrateSms';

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

test('admin inventory uses the selected provider unit policy, not BTime quota units blindly', () => {
  assert.equal(calculateProviderInventoryUnits('btime_sms_segments', 'sms', 3, 500), 3);
  assert.equal(calculateProviderInventoryUnits('vibrate_256_chars', 'sms', 3, 257), 2);
  assert.equal(calculateProviderInventoryUnits('vibrate_256_chars', 'sms', 1, 256), 1);
  assert.equal(calculateProviderInventoryUnits('single_message', 'whatsapp', 1, 900), 1);
});

test('BTime quota measurement and Vibrate billing remain separate for the same Hebrew SMS', () => {
  const message = 'א'.repeat(257);
  const btime = measureSms(message);
  const vibrateUnits = calculateVibrateSmsUnits(message);
  assert.equal(btime.encoding, 'UCS-2');
  assert.equal(btime.units, 4, 'BTime UCS-2 multipart quota uses 67 UTF-16 code units per segment');
  assert.equal(vibrateUnits, 2, 'Vibrate bills one unit per 256 Unicode code points');
  assert.equal(
    calculateProviderInventoryUnits('vibrate_256_chars', 'sms', btime.units, Array.from(message.trim()).length),
    vibrateUnits,
    'the inventory reservation policy must match the Vibrate adapter billing calculation',
  );
});

test('provider unit policies reject incompatible channels and invalid message lengths', () => {
  assert.throws(
    () => calculateProviderInventoryUnits('vibrate_256_chars', 'whatsapp', 1, 20),
    /provider_inventory_policy_channel_mismatch/,
  );
  assert.throws(
    () => calculateProviderInventoryUnits('vibrate_256_chars', 'sms', 1, 0),
    /provider_inventory_message_length_invalid/,
  );
});


test('WhatsApp inventory reservation is blocked until a provider adapter is implemented', async () => {
  const result = await reserveProviderInventoryWithClient({} as never, {
    channel: 'whatsapp',
    tenantId: 'tenant-1',
    communicationId: 'message-1',
    idempotencyKey: 'message-1:reserve',
    btimeQuotaUnits: 1,
    messageLength: 30,
  });
  assert.deepEqual(result, { reserved: false, reason: 'provider_channel_not_supported' });
});
