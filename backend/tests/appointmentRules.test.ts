import test from 'node:test';
import assert from 'node:assert/strict';
import { hasConfiguredOpeningHours, isServiceDurationStartAllowed, serviceDurationStartMinutes, validateAppointmentSelection, validateCalendarDateRange } from '../src/appointmentRules';

const mondayHours = { mon: [{ open: '12:00', close: '16:00' }] };
const futureNow = new Date('2026-10-18T00:00:00.000Z');

test('no configured opening hours allow a request without a selected time', () => {
  assert.equal(hasConfiguredOpeningHours({ sun: [], mon: [], tue: [] }), false);
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    durationMinutes: 60,
    openingHoursDays: { sun: [], mon: [], tue: [] },
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), null);
});

test('configured opening hours require a selected appointment time', () => {
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    durationMinutes: 60,
    openingHoursDays: mondayHours,
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), 'appointment_required');
});

test('a business with hours on some days still requires a time when the selected day is closed', () => {
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    durationMinutes: 60,
    openingHoursDays: { sun: [], mon: [{ open: '12:00', close: '16:00' }] },
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), 'appointment_required');
});

test('a valid appointment within the opening range is accepted', () => {
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: '2026-10-19T12:00',
    durationMinutes: 60,
    openingHoursDays: mondayHours,
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), null);
});

test('an appointment that ends after closing is rejected', () => {
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: '2026-10-19T15:30',
    durationMinutes: 60,
    openingHoursDays: mondayHours,
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), 'invalid_appointment_time');
});

test('buffer time is included when checking closing time without changing treatment duration', () => {
  const hours = { mon: [{ open: '12:00', close: '17:05' }] };
  assert.equal(validateAppointmentSelection({ needsAppointment: true, appointmentAt: '2026-10-19T16:00', durationMinutes: 60, bufferMinutes: 5, openingHoursDays: hours, timezone: 'Asia/Jerusalem', now: futureNow }), null);
  assert.equal(validateAppointmentSelection({ needsAppointment: true, appointmentAt: '2026-10-19T16:05', durationMinutes: 60, bufferMinutes: 5, openingHoursDays: hours, timezone: 'Asia/Jerusalem', now: futureNow }), 'invalid_appointment_time');
  assert.deepEqual(serviceDurationStartMinutes(16 * 60, 17 * 60 + 5, 60, 5), [16 * 60]);
});

test('past appointment requests are rejected', () => {
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: '2026-10-18T12:00',
    durationMinutes: 60,
    openingHoursDays: { sun: [{ open: '09:00', close: '17:00' }] },
    timezone: 'Asia/Jerusalem',
    now: new Date('2026-10-18T12:00:00.000Z'),
  }), 'invalid_appointment_time');
});


test('customer slots advance by service duration and buffer, not fixed five-minute steps', () => {
  assert.deepEqual(serviceDurationStartMinutes(13 * 60, 17 * 60, 60), [13 * 60, 14 * 60, 15 * 60, 16 * 60]);
  assert.deepEqual(serviceDurationStartMinutes(13 * 60, 17 * 60 + 5, 60, 5), [13 * 60, 14 * 60 + 5, 15 * 60 + 10, 16 * 60 + 15]);
  assert.deepEqual(serviceDurationStartMinutes(13 * 60, 16 * 60, 30), [13 * 60, 13 * 60 + 30, 14 * 60, 14 * 60 + 30, 15 * 60, 15 * 60 + 30]);
  assert.deepEqual(serviceDurationStartMinutes(13 * 60, 16 * 60, 85, 5), [13 * 60, 14 * 60 + 30]);
  assert.deepEqual(serviceDurationStartMinutes(9 * 60, 10 * 60, 61), []);
});

test('a free window after a reservation begins at its exact end or buffer-rounded boundary', () => {
  assert.deepEqual(serviceDurationStartMinutes(13 * 60, 17 * 60, 60, 0, [{ start: 13 * 60, end: 14 * 60 }]), [14 * 60, 15 * 60, 16 * 60]);
  assert.deepEqual(serviceDurationStartMinutes(13 * 60, 17 * 60 + 5, 60, 5, [{ start: 13 * 60, end: 14 * 60 + 5 }]), [14 * 60 + 5, 15 * 60 + 10, 16 * 60 + 15]);
  assert.deepEqual(serviceDurationStartMinutes(13 * 60, 17 * 60, 30, 0, [{ start: 13 * 60, end: 13 * 60 + 37 }]), [13 * 60 + 40, 14 * 60 + 10, 14 * 60 + 40, 15 * 60 + 10, 15 * 60 + 40, 16 * 60 + 10]);
  assert.deepEqual(serviceDurationStartMinutes(13 * 60 + 2, 15 * 60, 30), [13 * 60 + 2, 13 * 60 + 35, 14 * 60 + 5, 14 * 60 + 35]);
});

test('appointment starts use a fixed five-minute grid independent of service duration', () => {
  const hours = { mon: [{ open: '09:00', close: '12:00' }] };
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: '2026-10-19T09:45',
    durationMinutes: 45,
    openingHoursDays: hours,
    timezone: 'Asia/Jerusalem',
    now: new Date('2026-10-19T06:39:00.000Z'),
  }), null);
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: '2026-10-19T09:43',
    durationMinutes: 45,
    openingHoursDays: hours,
    timezone: 'Asia/Jerusalem',
    now: new Date('2026-10-19T06:39:00.000Z'),
  }), 'invalid_appointment_time');
});

test('a combined reserved duration may end exactly at closing but not exceed it', () => {
  const hours = { mon: [{ open: '12:00', close: '16:00' }] };
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: '2026-10-19T14:15',
    durationMinutes: 105,
    openingHoursDays: hours,
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), null);
  assert.equal(validateAppointmentSelection({
    needsAppointment: true,
    appointmentAt: '2026-10-19T14:30',
    durationMinutes: 105,
    openingHoursDays: hours,
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), 'invalid_appointment_time');
});

test('generated-start validation permits exact opening time and only duration-based starts', () => {
  const hours = { mon: [{ open: '13:02', close: '16:00' }] };
  assert.equal(isServiceDurationStartAllowed('2026-10-19T13:02', hours, 30), true);
  assert.equal(isServiceDurationStartAllowed('2026-10-19T13:05', hours, 30), false);
  assert.equal(isServiceDurationStartAllowed('2026-10-19T13:35', hours, 30), true);
  assert.equal(isServiceDurationStartAllowed('2026-10-19T13:40', hours, 30), false);
  assert.equal(isServiceDurationStartAllowed('2026-10-19T13:40', hours, 30, 5, [{ start: 13 * 60 + 2, end: 13 * 60 + 37 }]), true);
});

test('a combined duration above the supported eight-hour limit has no valid slots', () => {
  assert.deepEqual(serviceDurationStartMinutes(9 * 60, 18 * 60, 481), []);
});

test('a selected appointment time is rejected for items that do not require appointments', () => {
  assert.equal(validateAppointmentSelection({
    needsAppointment: false,
    appointmentAt: '2026-10-19T12:00',
    durationMinutes: 0,
    openingHoursDays: mondayHours,
    timezone: 'Asia/Jerusalem',
    now: futureNow,
  }), 'appointment_not_applicable');
});


test('seller waitlist scheduling accepts an exact minute inside opening hours without changing the public five-minute grid', () => {
  const args = {
    needsAppointment: true,
    appointmentAt: '2026-10-19T17:13',
    durationMinutes: 30,
    openingHoursDays: { mon: [{ open: '09:00', close: '18:00' }] },
    timezone: 'Asia/Jerusalem',
    now: new Date('2026-10-19T06:00:00.000Z'),
  };
  assert.equal(validateAppointmentSelection(args), 'invalid_appointment_time');
  assert.equal(validateAppointmentSelection({ ...args, requireFiveMinute: false, allowOutsideOpeningHours: false }), null);
});

test('seller waitlist scheduling ignores opening hours while retaining date/time validation', () => {
  const args = {
    needsAppointment: true,
    appointmentAt: '2026-10-19T18:13',
    durationMinutes: 30,
    openingHoursDays: { mon: [{ open: '09:00', close: '18:00' }] },
    timezone: 'Asia/Jerusalem',
    now: new Date('2026-10-19T06:00:00.000Z'),
    requireFiveMinute: false,
    ignoreOpeningHours: true,
  };
  assert.equal(validateAppointmentSelection(args), null);
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: '2026-10-19T05:00' }), 'invalid_appointment_time');
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: 'not-a-date' }), 'invalid_appointment_time');
});

test('seller waitlist scheduling requires confirmation for a time outside opening hours', () => {
  const args = {
    needsAppointment: true,
    appointmentAt: '2026-10-19T18:13',
    durationMinutes: 30,
    openingHoursDays: { mon: [{ open: '09:00', close: '18:00' }] },
    timezone: 'Asia/Jerusalem',
    now: new Date('2026-10-19T06:00:00.000Z'),
    requireFiveMinute: false,
  };
  assert.equal(validateAppointmentSelection({ ...args, allowOutsideOpeningHours: false }), 'outside_business_hours');
  assert.equal(validateAppointmentSelection({ ...args, allowOutsideOpeningHours: true }), null);
});

test('seller can explicitly confirm a manually chosen time when opening hours are not configured', () => {
  const args = {
    needsAppointment: true,
    appointmentAt: '2026-10-19T17:13',
    durationMinutes: 30,
    openingHoursDays: {},
    timezone: 'Asia/Jerusalem',
    now: new Date('2026-10-19T06:00:00.000Z'),
    requireFiveMinute: false,
  };
  assert.equal(validateAppointmentSelection({ ...args, allowOutsideOpeningHours: false }), 'outside_business_hours');
  assert.equal(validateAppointmentSelection({ ...args, allowOutsideOpeningHours: true }), null);
});

test('today future booking is accepted, while earlier today and yesterday are rejected', () => {
  const args = { needsAppointment: true, durationMinutes: 30, openingHoursDays: { mon: [{ open: '09:00', close: '17:00' }], sun: [{ open: '09:00', close: '17:00' }] }, timezone: 'Asia/Jerusalem', now: new Date('2026-10-19T06:00:00.000Z') };
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: '2026-10-19T10:00' }), null);
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: '2026-10-19T08:45' }), 'invalid_appointment_time');
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: '2026-10-18T10:00' }), 'invalid_appointment_time');
});

test('seller waitlist scheduling allows outside hours but still rejects past times', () => {
  const args = { needsAppointment: true, durationMinutes: 45, openingHoursDays: { mon: [{ open: '09:00', close: '17:00' }] }, timezone: 'Asia/Jerusalem', now: new Date('2026-10-19T06:00:00.000Z'), requireFiveMinute: false, ignoreOpeningHours: true };
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: '2026-10-19T22:13' }), null);
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: '2026-10-19T08:45' }), 'invalid_appointment_time');
  assert.equal(validateAppointmentSelection({ ...args, appointmentAt: '2026-10-18T22:13' }), 'invalid_appointment_time');
});

test('seller calendar date ranges are valid, inclusive and capped to the 42-day month grid', () => {
  assert.equal(validateCalendarDateRange('2026-11-26', '2026-11-26'), null);
  assert.equal(validateCalendarDateRange('2026-11-01', '2026-12-12'), null);
  assert.equal(validateCalendarDateRange('2026-11-01', '2026-12-13'), 'date_range_too_large');
  assert.equal(validateCalendarDateRange('2026-11-02', '2026-11-01'), 'invalid_date_range');
  assert.equal(validateCalendarDateRange('2026-02-31', '2026-03-01'), 'invalid_date_range');
});
