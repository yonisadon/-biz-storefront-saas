export type OpeningRange = { open: string; close: string };
export type OpeningDays = Record<string, unknown> | null | undefined;

/** Validate an inclusive ISO calendar-date range before querying seller calendar data. */
export function validateCalendarDateRange(from: string, to: string, maxDays = 42): string | null {
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toMs = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) ||
      new Date(fromMs).toISOString().slice(0, 10) !== from ||
      new Date(toMs).toISOString().slice(0, 10) !== to) {
    return 'invalid_date_range';
  }
  const rangeDays = Math.floor((toMs - fromMs) / 86_400_000) + 1;
  if (rangeDays < 1) return 'invalid_date_range';
  if (rangeDays > maxDays) return 'date_range_too_large';
  return null;
}

export function hasConfiguredOpeningHours(days: OpeningDays): boolean {
  if (!days || typeof days !== 'object') return false;
  return Object.values(days).some((ranges) => Array.isArray(ranges) && ranges.length > 0);
}

function toMinutes(value: string): number {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return Number.NaN;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function localNow(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

/** Candidate starts use a fixed five-minute wall-clock grid. */
export function fiveMinuteStartMinutes(openMinutes: number, closeMinutes: number, durationMinutes: number, bufferMinutes = 0): number[] {
  if (!Number.isFinite(openMinutes) || !Number.isFinite(closeMinutes)
    || !Number.isInteger(durationMinutes) || durationMinutes <= 0 || durationMinutes > 480
    || !Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 60) return [];
  const occupiedMinutes = durationMinutes + bufferMinutes;
  const slots: number[] = [];
  for (let minute = Math.ceil(openMinutes / 5) * 5; minute + occupiedMinutes <= closeMinutes; minute += 5) {
    slots.push(minute);
  }
  return slots;
}

export function validateAppointmentSelection(args: {
  needsAppointment: boolean;
  appointmentAt?: string;
  durationMinutes: number;
  openingHoursDays: OpeningDays;
  timezone: string;
  now?: Date;
  /** Seller-only flows may accept a manually confirmed time outside opening hours. */
  allowOutsideOpeningHours?: boolean;
  /** Seller-controlled waitlist scheduling ignores business opening hours entirely. */
  ignoreOpeningHours?: boolean;
  /** Public and manual bookings use a five-minute grid; seller waitlist scheduling may opt out. */
  requireFiveMinute?: boolean;
  /** Cleanup time after the service; it blocks availability but does not extend the displayed treatment duration. */
  bufferMinutes?: number;
}): string | null {
  const { needsAppointment, appointmentAt, durationMinutes, openingHoursDays, timezone } = args;
  if (!needsAppointment) return appointmentAt ? 'appointment_not_applicable' : null;

  const hasHours = hasConfiguredOpeningHours(openingHoursDays);
  if (!appointmentAt) return hasHours ? 'appointment_required' : null;

  const [datePart, timePart] = appointmentAt.split('T');
  const parsedDate = new Date(`${datePart}T12:00:00Z`);
  const validDate = Number.isFinite(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === datePart;
  const requestedMinutes = toMinutes(timePart ?? '');
  if (!validDate || !Number.isFinite(requestedMinutes)) return 'invalid_appointment_time';

  const dateForWeekday = new Date(`${datePart}T12:00:00Z`);
  const dayKey = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][dateForWeekday.getUTCDay()];
  const ranges = openingHoursDays && typeof openingHoursDays === 'object'
    ? openingHoursDays[dayKey]
    : undefined;
  const bufferMinutes = args.bufferMinutes ?? 0;
  const validDuration = Number.isInteger(durationMinutes) && durationMinutes > 0 && durationMinutes <= 480
    && Number.isInteger(bufferMinutes) && bufferMinutes >= 0 && bufferMinutes <= 60;
  const withinOpeningHours = hasHours && Array.isArray(ranges)
    && ranges.some((range) => {
      if (!range || typeof range !== 'object') return false;
      const open = toMinutes(String((range as OpeningRange).open ?? ''));
      const close = toMinutes(String((range as OpeningRange).close ?? ''));
      return Number.isFinite(open) && Number.isFinite(close)
        && requestedMinutes >= open
        && requestedMinutes + durationMinutes + bufferMinutes <= close;
    });
  const onFiveMinuteGrid = args.requireFiveMinute !== false ? requestedMinutes % 5 === 0 : true;
  if (!validDuration || !onFiveMinuteGrid) return 'invalid_appointment_time';

  // When the caller explicitly opts into seller-controlled validation, distinguish
  // an out-of-hours time from malformed/past input so the UI can ask for confirmation.
  if (!args.ignoreOpeningHours) {
    if (args.allowOutsideOpeningHours !== undefined) {
      if (!withinOpeningHours && !args.allowOutsideOpeningHours) return 'outside_business_hours';
    } else if (!withinOpeningHours) {
      return 'invalid_appointment_time';
    }
  }

  let nowLocal: string;
  try {
    nowLocal = localNow(args.now ?? new Date(), timezone);
  } catch {
    return 'invalid_appointment_time';
  }
  if (appointmentAt <= nowLocal) return 'invalid_appointment_time';
  return null;
}
