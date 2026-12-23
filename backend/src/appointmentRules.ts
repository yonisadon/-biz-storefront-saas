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

export type BusyMinuteRange = { start: number; end: number };

/**
 * Build customer-facing starts from each free window.
 * The first slot in an opening window respects the exact opening time. A slot
 * following an existing appointment/block is rounded up to the next five-minute
 * boundary. Subsequent slots advance by treatment + buffer, then round up.
 */
export function serviceDurationStartMinutes(
  openMinutes: number,
  closeMinutes: number,
  durationMinutes: number,
  bufferMinutes = 0,
  busyRanges: BusyMinuteRange[] = [],
): number[] {
  if (!Number.isFinite(openMinutes) || !Number.isFinite(closeMinutes) || closeMinutes <= openMinutes
    || !Number.isInteger(durationMinutes) || durationMinutes <= 0 || durationMinutes > 480
    || !Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 60) return [];

  const occupiedMinutes = durationMinutes + bufferMinutes;
  const ranges = busyRanges
    .filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start)
    .map((range) => ({ start: Math.max(openMinutes, range.start), end: Math.min(closeMinutes, range.end) }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  const merged: BusyMinuteRange[] = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }

  const freeWindows: BusyMinuteRange[] = [];
  let cursor = openMinutes;
  for (const range of merged) {
    if (range.start > cursor) freeWindows.push({ start: cursor, end: range.start });
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < closeMinutes) freeWindows.push({ start: cursor, end: closeMinutes });

  const slots: number[] = [];
  for (const window of freeWindows) {
    let minute = window.start === openMinutes
      ? window.start
      : Math.ceil(window.start / 5) * 5;
    while (minute + occupiedMinutes <= window.end) {
      slots.push(minute);
      minute = Math.ceil((minute + occupiedMinutes) / 5) * 5;
    }
  }
  return [...new Set(slots)].sort((a, b) => a - b);
}

/** Check that a requested local start is one of the generated starts for its free window. */
export function isServiceDurationStartAllowed(
  appointmentAt: string,
  openingHoursDays: OpeningDays,
  durationMinutes: number,
  bufferMinutes = 0,
  busyRanges: BusyMinuteRange[] = [],
): boolean {
  const match = /^(\\d{4}-\\d{2}-\\d{2})T((?:[01]\\d|2[0-3]):[0-5]\\d)$/.exec(appointmentAt);
  if (!match) return false;
  const date = new Date(`${match[1]}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) return false;
  const dayKey = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][date.getUTCDay()];
  const ranges = openingHoursDays && typeof openingHoursDays === 'object' ? openingHoursDays[dayKey] : undefined;
  if (!Array.isArray(ranges)) return false;
  const [hour, minute] = match[2].split(':').map(Number);
  const requested = hour * 60 + minute;
  const toMinutes = (value: unknown) => {
    if (typeof value !== 'string' || !/^([01]\\d|2[0-3]):[0-5]\\d$/.test(value)) return Number.NaN;
    return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  };
  return ranges.some((range) => {
    if (!range || typeof range !== 'object') return false;
    const open = toMinutes((range as OpeningRange).open);
    const close = toMinutes((range as OpeningRange).close);
    return Number.isFinite(open) && Number.isFinite(close)
      && serviceDurationStartMinutes(open, close, durationMinutes, bufferMinutes, busyRanges).includes(requested);
  });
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
