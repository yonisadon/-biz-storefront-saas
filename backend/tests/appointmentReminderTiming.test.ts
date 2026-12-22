import { describe, expect, it } from 'vitest';
import { appointmentReminderKey, appointmentReminderTiming, appointmentReminderDispatchWindow, isValidBusinessReminderLeadMinutes } from '../src/appointmentReminderTiming';

const at = (time: string) => new Date('2026-12-20T' + time + ':00Z');

describe('appointment reminder timing', () => {
  it('is due one hour before the current appointment, never after it starts', () => {
    const startAt = at('13:00');
    expect(appointmentReminderTiming({ startAt, now: at('11:59'), leadMinutes: 60, active: true }).state).toBe('scheduled');
    expect(appointmentReminderTiming({ startAt, now: at('12:00'), leadMinutes: 60, active: true }).state).toBe('due');
    expect(appointmentReminderTiming({ startAt, now: at('13:00'), leadMinutes: 60, active: true }).state).toBe('past');
  });
  it('uses the new time after rescheduling and distinguishes reminder identities', () => {
    const oldStart = at('13:00'), newStart = at('14:00');
    expect(appointmentReminderKey('a', oldStart)).not.toBe(appointmentReminderKey('a', newStart));
    expect(appointmentReminderKey('a', newStart)).toBe(appointmentReminderKey('a', newStart));
    const timing = appointmentReminderTiming({ startAt: newStart, now: at('12:00'), leadMinutes: 60, active: true });
    expect(timing.state).toBe('scheduled');
    expect(timing.dueAt).toEqual(at('13:00'));
    expect(appointmentReminderTiming({ startAt: newStart, now: at('13:00'), leadMinutes: 60, active: true }).state).toBe('due');
  });
  it('does not send for inactive appointments and rejects invalid lead times', () => {
    expect(appointmentReminderTiming({ startAt: at('13:00'), now: at('12:00'), leadMinutes: 60, active: false }).state).toBe('inactive');
    expect(() => appointmentReminderTiming({ startAt: at('13:00'), now: at('12:00'), leadMinutes: 0, active: true })).toThrow();
  });
});

describe('default reminder window', () => {
  it('defaults to two hours when the business has not configured a lead time', () => {
    const startAt = at('15:00');
    expect(appointmentReminderTiming({ startAt, now: at('12:59'), active: true }).state).toBe('scheduled');
    expect(appointmentReminderTiming({ startAt, now: at('13:00'), active: true }).state).toBe('due');
    expect(appointmentReminderTiming({ startAt, now: at('15:00'), active: true }).state).toBe('past');
  });
  it('uses the business lead time instead of the default', () => {
    const startAt = at('15:00');
    expect(appointmentReminderTiming({ startAt, now: at('13:00'), leadMinutes: 60, active: true }).state).toBe('scheduled');
    expect(appointmentReminderTiming({ startAt, now: at('14:00'), leadMinutes: 60, active: true }).state).toBe('due');
  });
});

describe('relative reminder dispatch window', () => {
  const startAt = at('15:00');
  it('accepts only whole minutes between 30 and 240', () => {
    for (const n of [30, 60, 120, 240]) expect(isValidBusinessReminderLeadMinutes(n)).toBe(true);
    for (const n of [0, 15, 29, 241, 30.5]) expect(isValidBusinessReminderLeadMinutes(n)).toBe(false);
  });
  it('allows up to half the lead time late, including the boundary', () => {
    const window = (time: string) => appointmentReminderDispatchWindow({ startAt, now: at(time), leadMinutes: 120 });
    expect(window('12:59')).toBe('early');
    expect(window('13:00')).toBe('eligible');
    expect(window('14:00')).toBe('eligible');
    expect(window('14:01')).toBe('expired');
    expect(appointmentReminderDispatchWindow({ startAt, now: at('14:46'), leadMinutes: 30 })).toBe('expired');
  });
});
