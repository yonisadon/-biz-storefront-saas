import assert from 'node:assert/strict';
import test from 'node:test';
import { nextCrmCleanupAt } from '../src/crmCommunicationRunner';

test('CRM cleanup keeps the existing 22:00 and 23:00 UTC schedule', () => {
  assert.equal(
    nextCrmCleanupAt(new Date('2026-12-07T21:59:00.000Z')).toISOString(),
    '2026-12-07T22:00:00.000Z',
  );
  assert.equal(
    nextCrmCleanupAt(new Date('2026-12-07T22:00:00.000Z')).toISOString(),
    '2026-12-07T23:00:00.000Z',
  );
  assert.equal(
    nextCrmCleanupAt(new Date('2026-12-07T23:00:00.000Z')).toISOString(),
    '2026-12-08T22:00:00.000Z',
  );
});

test('CRM cleanup schedule is calculated in UTC across daylight-saving boundaries', () => {
  assert.equal(
    nextCrmCleanupAt(new Date('2026-03-27T23:30:00.000Z')).toISOString(),
    '2026-03-28T22:00:00.000Z',
  );
  assert.equal(
    nextCrmCleanupAt(new Date('2026-10-25T21:30:00.000Z')).toISOString(),
    '2026-10-25T22:00:00.000Z',
  );
});
