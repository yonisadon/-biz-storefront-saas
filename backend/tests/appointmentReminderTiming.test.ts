import assert from 'node:assert/strict';
import test from 'node:test';
import { appointmentReminderKey, appointmentReminderTiming, appointmentReminderDispatchWindow, isValidBusinessReminderLeadMinutes } from '../src/appointmentReminderTiming';

const at = (time: string) => new Date('2026-12-20T' + time + ':00Z');

test('reminder timing becomes due at the configured lead time and never after appointment start', () => {
  const startAt = at('13:00');
  assert.equal(appointmentReminderTiming({ startAt, now: at('11:59'), leadMinutes: 60, active: true }).state, 'scheduled');
  assert.equal(appointmentReminderTiming({ startAt, now: at('12:00'), leadMinutes: 60, active: true }).state, 'due');
  assert.equal(appointmentReminderTiming({ startAt, now: at('13:00'), leadMinutes: 60, active: true }).state, 'past');
});

test('rescheduling creates a distinct reminder identity for the new appointment start', () => {
  const oldStart = at('13:00'), newStart = at('14:00');
  assert.notEqual(appointmentReminderKey('a', oldStart), appointmentReminderKey('a', newStart));
  assert.equal(appointmentReminderKey('a', newStart), appointmentReminderKey('a', newStart));
  const timing = appointmentReminderTiming({ startAt: newStart, now: at('12:00'), leadMinutes: 60, active: true });
  assert.equal(timing.state, 'scheduled');
  assert.deepEqual(timing.dueAt, at('13:00'));
  assert.equal(appointmentReminderTiming({ startAt: newStart, now: at('13:00'), leadMinutes: 60, active: true }).state, 'due');
});

test('inactive appointments do not schedule reminders and invalid lead times are rejected', () => {
  assert.equal(appointmentReminderTiming({ startAt: at('13:00'), now: at('12:00'), leadMinutes: 60, active: false }).state, 'inactive');
  assert.throws(() => appointmentReminderTiming({ startAt: at('13:00'), now: at('12:00'), leadMinutes: 0, active: true }));
});

test('the default lead time is two hours', () => {
  const startAt = at('15:00');
  assert.equal(appointmentReminderTiming({ startAt, now: at('12:59'), active: true }).state, 'scheduled');
  assert.equal(appointmentReminderTiming({ startAt, now: at('13:00'), active: true }).state, 'due');
  assert.equal(appointmentReminderTiming({ startAt, now: at('15:00'), active: true }).state, 'past');
});

test('business lead time overrides the default', () => {
  const startAt = at('15:00');
  assert.equal(appointmentReminderTiming({ startAt, now: at('13:00'), leadMinutes: 60, active: true }).state, 'scheduled');
  assert.equal(appointmentReminderTiming({ startAt, now: at('14:00'), leadMinutes: 60, active: true }).state, 'due');
});

test('business lead time accepts only whole minutes between 30 and 240', () => {
  for (const n of [30, 60, 120, 240]) assert.equal(isValidBusinessReminderLeadMinutes(n), true);
  for (const n of [0, 15, 29, 241, 30.5]) assert.equal(isValidBusinessReminderLeadMinutes(n), false);
});

test('late reminder grace is half the configured lead time and includes its final boundary', () => {
  const startAt = at('15:00');
  const window = (time: string) => appointmentReminderDispatchWindow({ startAt, now: at(time), leadMinutes: 120 });
  assert.equal(window('12:59'), 'early');
  assert.equal(window('13:00'), 'eligible');
  assert.equal(window('14:00'), 'eligible');
  assert.equal(window('14:01'), 'expired');
  assert.equal(appointmentReminderDispatchWindow({ startAt, now: at('14:46'), leadMinutes: 30 }), 'expired');
});
