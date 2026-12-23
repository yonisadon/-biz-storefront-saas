'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, mcallWithTimeout } from '@/lib/manageApi';
import CalendarTimeline from '@/components/manage/CalendarTimeline';
import type { ManageBusiness, MProduct, MProductsResponse } from '@/lib/types';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

type Appointment = {
  id: string; service_id: string | null; service_name: string;
  customer_name: string | null; customer_phone: string | null; start_at: string; end_at: string; source: 'website' | 'manual';
  status: 'reserved' | 'cancelled'; appointment_buffer_minutes_snapshot?: number | null; cancelled_by?: 'customer' | 'seller' | 'system' | 'unknown' | null; created_at?: string;
};
type TimeBlock = { id: string; start_at: string; end_at: string; reason: string | null; conflicting_appointments?: number };
type CalendarResponse = { date: string; timezone: string; appointments: Appointment[]; blocks: TimeBlock[] };
type OpeningRange = { open: string; close: string };

function dateTimeInTimezone(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}
function todayInTimezone(timezone: string) {
  return dateTimeInTimezone(timezone).slice(0, 10);
}
function localLabel(value: string) { return value.slice(11, 16); }
function overlaps(aStart: string, aEnd: string, bStart: string, bEnd: string) {
  return aStart < bEnd && bStart < aEnd;
}
function addMinutes(value: string, minutes: number) {
  const datePart = value.slice(0, 10);
  const timePart = value.slice(11, 16);
  const total = Number(timePart.slice(0, 2)) * 60 + Number(timePart.slice(3, 5)) + minutes;
  const dayOffset = Math.floor(total / (24 * 60));
  const minuteOfDay = ((total % (24 * 60)) + (24 * 60)) % (24 * 60);
  const date = new Date(datePart + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date.toISOString().slice(0, 10) + 'T' + String(Math.floor(minuteOfDay / 60)).padStart(2, '0') + ':' + String(minuteOfDay % 60).padStart(2, '0');
}
function slotsFor(date: string, duration: number, bufferMinutes: number, ranges: OpeningRange[], appointments: Appointment[], blocks: TimeBlock[], localNow: string) {
  const result: string[] = [];
  const mins = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const eventMinute = (value: string) => {
    const eventDate = value.slice(0, 10);
    if (eventDate < date) return 0;
    if (eventDate > date) return 24 * 60;
    return mins(value.slice(11, 16));
  };
  const blockers = [
    ...appointments.filter((item) => item.status === 'reserved').map((item) => ({
      start: eventMinute(item.start_at), end: eventMinute(addMinutes(item.end_at, item.appointment_buffer_minutes_snapshot ?? 0)),
    })),
    ...blocks.map((item) => ({ start: eventMinute(item.start_at), end: eventMinute(item.end_at) })),
  ].filter((item) => item.end > item.start).sort((a, b) => a.start - b.start);

  for (const range of ranges) {
    const open = mins(range.open), close = mins(range.close);
    if (!Number.isFinite(open) || !Number.isFinite(close) || close <= open || duration <= 0) continue;
    const freeWindows: { start: number; end: number }[] = [];
    let cursor = open;
    for (const blocker of blockers) {
      const blockedStart = Math.max(open, blocker.start);
      const blockedEnd = Math.min(close, blocker.end);
      if (blockedEnd <= cursor || blockedStart >= close) continue;
      if (blockedStart > cursor) freeWindows.push({ start: cursor, end: blockedStart });
      cursor = Math.max(cursor, blockedEnd);
      if (cursor >= close) break;
    }
    if (cursor < close) freeWindows.push({ start: cursor, end: close });

    for (const window of freeWindows) {
      let start = window.start === open ? window.start : Math.ceil(window.start / 5) * 5;
      if (date === localNow.slice(0, 10) && start <= mins(localNow.slice(11, 16))) {
        start = Math.ceil((mins(localNow.slice(11, 16)) + 1) / 5) * 5;
      }
      while (start + duration + bufferMinutes <= window.end) {
        result.push(date + 'T' + String(Math.floor(start / 60)).padStart(2, '0') + ':' + String(start % 60).padStart(2, '0'));
        start = Math.ceil((start + duration + bufferMinutes) / 5) * 5;
      }
    }
  }
  return [...new Set(result)].sort();
}

type AvailableWindow = { start: string; end: string };

function openingRangesForDate(openingDays: Record<string, unknown> | null | undefined, date: string): OpeningRange[] {
  if (!openingDays) return [];
  const weekday = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(date + 'T12:00:00Z').getUTCDay()];
  const value = openingDays[weekday];
  return Array.isArray(value)
    ? value.filter((range): range is OpeningRange => !!range && typeof range === 'object'
      && typeof (range as OpeningRange).open === 'string' && typeof (range as OpeningRange).close === 'string')
    : [];
}

// Return contiguous free intervals, not suggested appointment start slots.
// A start at the exact opening time is preserved; starts after a blocker are rounded up to five minutes.
function availableWindowsFor(date: string, duration: number, bufferMinutes: number, ranges: OpeningRange[], appointments: Appointment[], blocks: TimeBlock[], localNow: string): AvailableWindow[] {
  if (duration <= 0 || date < localNow.slice(0, 10)) return [];
  const mins = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const eventMinute = (value: string) => {
    const eventDate = value.slice(0, 10);
    if (eventDate < date) return 0;
    if (eventDate > date) return 24 * 60;
    return mins(value.slice(11, 16));
  };
  const format = (minute: number) => date + 'T' + String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  const blockers = [
    ...appointments.filter((item) => item.status === 'reserved').map((item) => ({ start: eventMinute(item.start_at), end: eventMinute(addMinutes(item.end_at, item.appointment_buffer_minutes_snapshot ?? 0)) })),
    ...blocks.map((item) => ({ start: eventMinute(item.start_at), end: eventMinute(item.end_at) })),
  ].filter((item) => item.end > item.start).sort((a, b) => a.start - b.start);
  const result: AvailableWindow[] = [];
  for (const range of ranges) {
    const open = mins(range.open), close = mins(range.close);
    if (!Number.isFinite(open) || !Number.isFinite(close) || close <= open) continue;
    let cursor = date === localNow.slice(0, 10) ? Math.max(open, mins(localNow.slice(11, 16))) : open;
    for (const blocker of blockers) {
      const start = Math.max(open, blocker.start);
      const end = Math.min(close, blocker.end);
      if (end <= cursor || start >= close) continue;
      if (start > cursor) {
        const firstBookableStart = cursor === open && (date !== localNow.slice(0, 10) || mins(localNow.slice(11, 16)) <= open)
          ? cursor : Math.ceil(cursor / 5) * 5;
        if (firstBookableStart + duration + bufferMinutes <= start) result.push({ start: format(cursor), end: format(start) });
      }
      cursor = Math.max(cursor, end);
      if (cursor >= close) break;
    }
    if (close > cursor) {
      const firstBookableStart = cursor === open && (date !== localNow.slice(0, 10) || mins(localNow.slice(11, 16)) <= open)
        ? cursor : Math.ceil(cursor / 5) * 5;
      if (firstBookableStart + duration + bufferMinutes <= close) result.push({ start: format(cursor), end: format(close) });
    }
  }
  return result;
}
export default function CalendarPanel({ token, biz, attention }: { token: string; biz: ManageBusiness; attention?: { waitlist: number; pending_leads: number } | null }) {
  const [date, setDate] = useState(() => todayInTimezone(biz.timezone || 'Asia/Jerusalem'));
  const { language, t } = usePlatformLanguage();
  const locale = language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-US';
  const [viewMode, setViewMode] = useState<'day' | 'week' | 'month'>('day');
  const [calendar, setCalendar] = useState<CalendarResponse | null>(null);
  const [products, setProducts] = useState<MProduct[]>([]);
  const [serviceId, setServiceId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [smsAccess, setSmsAccess] = useState<{ entitled: boolean; available: boolean; remaining_units: number } | null>(null);
  const [notifyOnCreate, setNotifyOnCreate] = useState(false);
  const [notifyByAppointment, setNotifyByAppointment] = useState<Record<string, boolean>>({});
  const [startTime, setStartTime] = useState('');
  const [blockStart, setBlockStart] = useState('12:00');
  const [blockEnd, setBlockEnd] = useState('13:00');
  const [blockReason, setBlockReason] = useState('');
  const [allDayBlock, setAllDayBlock] = useState(false);
  const [editingTimes, setEditingTimes] = useState<Record<string, string>>({});
  const [editingServices, setEditingServices] = useState<Record<string, string>>({});
  const [activeAppointmentId, setActiveAppointmentId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ key: string; kind: 'success' | 'error'; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdAppointmentManagementUrl, setCreatedAppointmentManagementUrl] = useState<string | null>(null);
  const [createdAppointmentLinkFeedback, setCreatedAppointmentLinkFeedback] = useState<'copied' | 'shared' | null>(null);
  const [createdAppointmentLinkError, setCreatedAppointmentLinkError] = useState(false);

  const range = useMemo(() => {
    const d = new Date(date + 'T12:00:00Z');
    if (viewMode === 'day') return { from: date, to: date };
    if (viewMode === 'week') {
      const offset = d.getUTCDay();
      d.setUTCDate(d.getUTCDate() - offset);
      const from = d.toISOString().slice(0, 10);
      d.setUTCDate(d.getUTCDate() + 6);
      return { from, to: d.toISOString().slice(0, 10) };
    }
    d.setUTCDate(1);
    const offset = d.getUTCDay();
    d.setUTCDate(d.getUTCDate() - offset);
    const from = d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 41);
    return { from, to: d.toISOString().slice(0, 10) };
  }, [date, viewMode]);

  const load = useCallback(async () => {
    setBusy(true); setError(null);
    try {
      const query = range.from === range.to ? `appointments?date=${range.from}` : `appointments?from=${range.from}&to=${range.to}`;
      const [cal, list] = await Promise.all([
        mcallWithTimeout<CalendarResponse>(token, query),
        mcallWithTimeout<MProductsResponse>(token, 'products?limit=100&offset=0&status=active'),
      ]);
      setCalendar(cal);
      const services = list.items.filter((p) => p.kind === 'service' && p.is_active);
      setProducts(services);
      setServiceId((current) => services.some((p) => p.id === current) ? current : services[0]?.id ?? '');
    } catch {
      setError(t('calendarLoadFailed'));
    } finally { setBusy(false); }
  }, [token, range.from, range.to, t]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let active = true;
    void mcallWithTimeout<{ channels: { sms: { entitled: boolean; available: boolean; remaining_units: number } } }>(token, 'communication/settings')
      .then(result => { if (active) setSmsAccess(result.channels.sms); })
      .catch(() => { if (active) setSmsAccess(null); });
    return () => { active = false; };
  }, [token]);

  // Refresh the visible calendar when the seller returns to the tab.
  // No polling: keep form inputs and the selected date intact.
  useEffect(() => {
    let active = true;
    let pending = false;
    const refreshOnReturn = async () => {
      if (document.visibilityState !== 'visible' || pending) return;
      pending = true;
      try {
        const query = range.from === range.to ? `appointments?date=${range.from}` : `appointments?from=${range.from}&to=${range.to}`;
        const result = await mcallWithTimeout<CalendarResponse>(token, query);
        if (active) setCalendar(result);
      } catch {
        // The existing manual refresh button remains available on failure.
      } finally { pending = false; }
    };
    window.addEventListener('focus', refreshOnReturn);
    return () => { active = false; window.removeEventListener('focus', refreshOnReturn); };
  }, [token, range.from, range.to]);

  const moveDate = (delta: number) => {
    const next = new Date(date + 'T12:00:00Z');
    if (viewMode === 'month') { next.setUTCDate(1); next.setUTCMonth(next.getUTCMonth() + delta); }
    else next.setUTCDate(next.getUTCDate() + delta * (viewMode === 'week' ? 7 : 1));
    setDate(next.toISOString().slice(0, 10));
  };
  const selectedDateLabel = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));

  const service = products.find((p) => p.id === serviceId);
  const selectedAppointments = useMemo(() => (calendar?.appointments ?? []).filter((item) => item.start_at < date + 'T24:00' && addMinutes(item.end_at, item.appointment_buffer_minutes_snapshot ?? 0) > date + 'T00:00'), [calendar, date]);
  const selectedBlocks = useMemo(() => (calendar?.blocks ?? []).filter((item) => item.start_at < date + 'T24:00' && item.end_at > date + 'T00:00'), [calendar, date]);

  useEffect(() => {
    if (!activeAppointmentId) return;
    document.getElementById('appointment-details-' + activeAppointmentId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeAppointmentId, date, selectedAppointments]);
  const visibleDates = useMemo(() => {
    if (viewMode === 'day') return [];
    const from = new Date(range.from + 'T12:00:00Z');
    const count = viewMode === 'week' ? 7 : 42;
    return Array.from({ length: count }, (_, index) => { const d = new Date(from); d.setUTCDate(d.getUTCDate() + index); return d.toISOString().slice(0, 10); });
  }, [viewMode, range.from]);
  const timelineDates = useMemo(
    () => viewMode === 'day' ? [date] : viewMode === 'week' ? visibleDates : [],
    [viewMode, date, visibleDates],
  );
  const openingDays = biz.config?.opening_hours?.days as Record<string, unknown> | null | undefined;
  const ranges = useMemo(() => openingRangesForDate(openingDays, date), [openingDays, date]);
  const calendarTimezone = calendar?.timezone || biz.timezone || 'Asia/Jerusalem';
  const localNow = dateTimeInTimezone(calendarTimezone);
  const nextAppointment = useMemo(
    () => selectedAppointments
      .filter((item) => item.status === 'reserved' && item.start_at >= localNow)
      .sort((a, b) => a.start_at.localeCompare(b.start_at))[0] ?? null,
    [selectedAppointments, localNow],
  );
  const freeSlots = useMemo(() => service && calendar
    ? slotsFor(date, service.appointment_duration_minutes || 30, service.appointment_buffer_minutes || 0, ranges, selectedAppointments, selectedBlocks, localNow)
    : [], [service, calendar, selectedAppointments, selectedBlocks, date, ranges, localNow]);
  const availableRangesByDate = useMemo(() => {
    const result: Record<string, AvailableWindow[]> = {};
    if (!service || !calendar) return result;
    const duration = service.appointment_duration_minutes || 30;
    const bufferMinutes = service.appointment_buffer_minutes || 0;
    for (const day of timelineDates) {
      const dayAppointments = calendar.appointments.filter((item) => item.start_at.slice(0, 10) <= day && addMinutes(item.end_at, item.appointment_buffer_minutes_snapshot ?? 0).slice(0, 10) >= day);
      const dayBlocks = calendar.blocks.filter((item) => item.start_at.slice(0, 10) <= day && item.end_at.slice(0, 10) >= day);
      result[day] = availableWindowsFor(day, duration, bufferMinutes, openingRangesForDate(openingDays, day), dayAppointments, dayBlocks, localNow);
    }
    return result;
  }, [service, calendar, timelineDates, openingDays, localNow]);

  async function createAppointment() {
    if (!serviceId) return setError(t('chooseService'));
    if (!phone.trim()) return setError(t('requiredField'));
    if (!startTime) return setError(t('chooseAppointmentDateTime'));
    setBusy(true); setError(null); setActionFeedback(null);
    setCreatedAppointmentManagementUrl(null); setCreatedAppointmentLinkFeedback(null); setCreatedAppointmentLinkError(false);
    try {
      const result = await mcallWithTimeout<{ customer_management_url?: string }>(token, 'appointments', {
        method: 'POST',
        body: JSON.stringify({ service_id: serviceId, customer_name: customerName.trim() || undefined, customer_phone: phone.trim() || undefined, start_at: `${date}T${startTime}`, notify_customer: notifyOnCreate }),
      });
      setCreatedAppointmentManagementUrl(typeof result.customer_management_url === 'string' ? result.customer_management_url : null);
      setCustomerName(''); setPhone(''); setStartTime(''); setNotifyOnCreate(false);
      setActionFeedback({ key: 'manual-appointment', kind: 'success', text: t('appointmentSaved') });
      await load();
    } catch (err) {
      setActionFeedback({ key: 'manual-appointment', kind: 'error', text: err instanceof Error && err.name === 'AbortError'
        ? t('appointmentDelayed')
        : err instanceof Error && err.message.includes('409')
          ? t('appointmentConflict')
          : t('appointmentSaveFailed') });
    } finally { setBusy(false); }
  }

  function createdAppointmentShareText() {
    return language === 'he'
      ? 'קבעתי עבורך תור. בקישור אפשר לצפות בפרטי התור ולנהל אותו:'
      : language === 'ru'
        ? 'Я записал(а) вас на приём. По ссылке можно посмотреть детали и управлять записью:'
        : 'I booked an appointment for you. Use this link to view the details and manage it:';
  }

  async function copyCreatedAppointmentLink() {
    if (!createdAppointmentManagementUrl) return;
    setCreatedAppointmentLinkError(false);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
      await navigator.clipboard.writeText(createdAppointmentShareText() + '\n' + createdAppointmentManagementUrl);
      setCreatedAppointmentLinkFeedback('copied');
    } catch {
      setCreatedAppointmentLinkError(true);
    }
  }

  async function shareCreatedAppointmentLink() {
    if (!createdAppointmentManagementUrl) return;
    setCreatedAppointmentLinkError(false);
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({
          title: language === 'he' ? 'קישור לניהול התור' : language === 'ru' ? 'Ссылка для управления записью' : 'Appointment management link',
          text: createdAppointmentShareText(),
          url: createdAppointmentManagementUrl,
        });
        setCreatedAppointmentLinkFeedback('shared');
        return;
      }
      if (!navigator.clipboard?.writeText) throw new Error('share_unavailable');
      await navigator.clipboard.writeText(createdAppointmentShareText() + '\n' + createdAppointmentManagementUrl);
      setCreatedAppointmentLinkFeedback('copied');
    } catch (shareError) {
      if (shareError instanceof Error && shareError.name === 'AbortError') return;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
        await navigator.clipboard.writeText(createdAppointmentShareText() + '\n' + createdAppointmentManagementUrl);
        setCreatedAppointmentLinkFeedback('copied');
      } catch {
        setCreatedAppointmentLinkError(true);
      }
    }
  }

  async function changeStatus(item: Appointment, status: 'reserved' | 'cancelled') {
    setBusy(true); setError(null); setActionFeedback(null);
    try {
      await mcallWithTimeout(token, `appointments/${item.id}`, { method: 'PATCH', body: JSON.stringify({ status, notify_customer: notifyByAppointment[item.id] === true }) });
      setNotifyByAppointment((v) => ({ ...v, [item.id]: true }));
      setActionFeedback({ key: `appointment:${item.id}`, kind: 'success', text: status === 'cancelled' ? t('appointmentCanceled') : t('appointmentRestored') });
      await load();
    } catch (err) {
      const code = err instanceof ApiError ? err.body?.error : null;
      setActionFeedback({ key: `appointment:${item.id}`, kind: 'error', text: code === 'appointment_blocked'
        ? t('appointmentBlocked')
        : code === 'invalid_appointment_time'
          ? t('appointmentRestorePast')
          : code === 'slot_taken' || (err instanceof ApiError && err.status === 409)
            ? t('appointmentConflict')
            : t('updateAppointmentFailed') });
    } finally { setBusy(false); }
  }

  async function saveAppointment(item: Appointment) {
    const start_at = editingTimes[item.id] || undefined;
    const service_id = editingServices[item.id] || item.service_id || undefined;
    if (!start_at && !editingServices[item.id]) return;
    setBusy(true); setError(null); setActionFeedback(null);
    try {
      await mcallWithTimeout(token, `appointments/${item.id}`, { method: 'PATCH', body: JSON.stringify({ ...(start_at ? { start_at } : {}), ...(service_id ? { service_id } : {}), notify_customer: notifyByAppointment[item.id] === true }) });
      setNotifyByAppointment((v) => ({ ...v, [item.id]: true }));
      setActionFeedback({ key: `appointment:${item.id}`, kind: 'success', text: t('appointmentUpdated') });
      setEditingTimes((v) => { const n = { ...v }; delete n[item.id]; return n; });
      setEditingServices((v) => { const n = { ...v }; delete n[item.id]; return n; });
      await load();
    } catch { setActionFeedback({ key: `appointment:${item.id}`, kind: 'error', text: t('appointmentUpdateConflict') }); }
    finally { setBusy(false); }
  }

  async function deleteAppointment(item: Appointment) {
    if (!confirm(`${t('appointmentDeleteConfirm')} ${item.customer_name || item.customer_phone || ''}?`)) return;
    setBusy(true); setError(null); setActionFeedback(null);
    try { await mcallWithTimeout(token, `appointments/${item.id}`, { method: 'DELETE', body: JSON.stringify({ notify_customer: notifyByAppointment[item.id] === true }) }); setActionFeedback({ key: 'appointments-list', kind: 'success', text: t('appointmentDeleted') }); await load(); }
    catch { setActionFeedback({ key: 'appointments-list', kind: 'error', text: t('appointmentDeleteFailed') }); }
    finally { setBusy(false); }
  }

  async function createBlock() {
    if (!allDayBlock && (!blockStart || !blockEnd || blockEnd <= blockStart)) return setError(t('blockEndAfterStart'));
    setBusy(true); setError(null); setActionFeedback(null);
    try {
      const nextDateValue = new Date(`${date}T12:00:00Z`);
      nextDateValue.setUTCDate(nextDateValue.getUTCDate() + 1);
      const nextDate = `${nextDateValue.getUTCFullYear()}-${String(nextDateValue.getUTCMonth() + 1).padStart(2, '0')}-${String(nextDateValue.getUTCDate()).padStart(2, '0')}`;
      const result = await mcallWithTimeout<TimeBlock>(token, 'appointment-blocks', {
        method: 'POST',
        body: JSON.stringify({
          start_at: allDayBlock ? `${date}T00:00` : `${date}T${blockStart}`,
          end_at: allDayBlock ? `${nextDate}T00:00` : `${date}T${blockEnd}`,
          reason: blockReason,
        }),
      });
      setActionFeedback({ key: 'time-block', kind: 'success', text: result.conflicting_appointments
        ? `${t('blockSavedConflicts')} (${result.conflicting_appointments})`
        : t('blockSaved') });
      setBlockReason(''); setAllDayBlock(false);
      await load();
    } catch { setActionFeedback({ key: 'time-block', kind: 'error', text: t('blockSaveFailed') }); }
    finally { setBusy(false); }
  }

  async function deleteBlock(block: TimeBlock) {
    setBusy(true); setError(null); setActionFeedback(null);
    try { await mcallWithTimeout(token, `appointment-blocks/${block.id}`, { method: 'DELETE' }); setActionFeedback({ key: 'blocks-list', kind: 'success', text: t('blockRemoved') }); await load(); }
    catch { setActionFeedback({ key: 'blocks-list', kind: 'error', text: t('blockRemoveFailed') }); }
    finally { setBusy(false); }
  }

  const field = 'min-h-10 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm';
  const renderActionFeedback = (key: string) => actionFeedback?.key === key ? (
    <p role={actionFeedback.kind === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-lg border px-3 py-2 text-sm font-medium ${actionFeedback.kind === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`}>
      {actionFeedback.kind === 'error' ? '⚠ ' : '✓ '}{actionFeedback.text}
    </p>
  ) : null;
  return <section dir={language === "he" ? "rtl" : "ltr"} aria-label={t("tabCalendar")} className="space-y-4">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0"><h2 className="text-lg font-bold">{t('calendarTitle')}</h2><p className="mt-1 hidden text-sm text-gray-600 sm:block">{t('calendarSubtitle')}</p></div>
      <div className="grid w-full min-w-0 grid-cols-1 gap-2 sm:w-auto sm:min-w-[420px]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex min-w-[170px] flex-1 justify-center rounded-full border bg-gray-50 p-1 sm:justify-start" role="group" aria-label={t("calendarTitle")}>{([['day',t('calendarViewDay')],['week',t('calendarViewWeek')],['month',t('calendarViewMonth')]] as const).map(([mode,label]) => <button key={mode} type="button" aria-pressed={viewMode === mode} onClick={() => setViewMode(mode)} className={`flex-1 rounded-full px-2 py-2 text-xs sm:px-3 sm:text-sm sm:flex-none ${viewMode === mode ? 'bg-white font-bold shadow-sm' : 'text-gray-600'}`}>{label}</button>)}</div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={() => {setDate(todayInTimezone(calendarTimezone));setViewMode('day');}} className="min-h-10 rounded-full border border-gray-300 bg-white px-3 py-2 text-xs font-semibold sm:px-4 sm:text-sm">{t('today')}</button>
            <button type="button" onClick={() => void load()} disabled={busy} aria-label={t('refresh')} title={t('refresh')} className="grid h-10 w-10 place-items-center rounded-full border border-gray-300 bg-white text-sm disabled:opacity-50"><span aria-hidden="true">↻</span></button>
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-[40px_minmax(0,1fr)_40px] items-center gap-2">
          <button type="button" onClick={() => moveDate(-1)} aria-label={t('previous')} className="grid h-10 w-10 place-items-center rounded-full border border-gray-300 bg-white">‹</button>
          <div className="min-w-0 text-center"><p className="truncate text-sm font-semibold">{viewMode === 'month' ? new Intl.DateTimeFormat(locale,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(date.slice(0,7)+'-01T12:00:00Z')) : selectedDateLabel}</p><label className="sr-only" htmlFor="seller-calendar-date">{t('selectDate')}</label><input id="seller-calendar-date" type="date" lang={locale} dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} className={`${field} mt-1 w-full max-w-48`}/></div>
          <button type="button" onClick={() => moveDate(1)} aria-label={t('next')} className="grid h-10 w-10 place-items-center rounded-full border border-gray-300 bg-white">›</button>
        </div>
      </div>
    </div>
    {error && <p role="alert" className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-800"><span aria-hidden="true">⚠</span>{error}</p>}
    <section className="space-y-2 rounded-xl border border-primary/15 bg-primary/[0.045] px-3 py-3" aria-label={t('dailyScheduleSummary')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-ink/60">{t('dailyScheduleSummary')}</p>
          <p className="mt-0.5 text-sm font-bold text-ink">{selectedDateLabel}</p>
        </div>
        <p className="text-xs text-ink/65">{t('openingHoursLabel')}: {ranges.length ? ranges.map((item) => item.open + '–' + item.close).join(', ') : t('noOpeningHoursForDate')}</p>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: t('appointmentsCount'), value: selectedAppointments.filter((item) => item.status === 'reserved').length },
          { label: t('pendingInquiries'), value: attention?.pending_leads ?? 0 },
          { label: t('waitlistRequests'), value: attention?.waitlist ?? 0 },
        ].map((item) => <div key={item.label} className="rounded-lg bg-white px-3 py-2">
          <span className="block text-lg font-extrabold tabular-nums text-primary">{item.value}</span>
          <span className="block text-xs font-semibold text-ink/65">{item.label}</span>
        </div>)}
      </div>
      <p className="text-xs text-ink/70">{t('nextAppointment')}: <strong>{nextAppointment ? localLabel(nextAppointment.start_at) + ' · ' + nextAppointment.service_name : t('noUpcomingAppointments')}</strong></p>
    </section>
    {viewMode === 'month' && <div className="rounded-2xl border border-gray-200 bg-white p-3"><div className="mb-2 grid grid-cols-7 gap-1 text-center text-xs font-semibold text-gray-500">{[t('weekdaySun'),t('weekdayMon'),t('weekdayTue'),t('weekdayWed'),t('weekdayThu'),t('weekdayFri'),t('weekdaySat')].map((x) => <span key={x}>{x}</span>)}</div><div className="grid grid-cols-7 gap-1">{visibleDates.map((day) => { const events = (calendar?.appointments ?? []).filter((a) => a.start_at.slice(0,10) === day && a.status === 'reserved'); return <button key={day} type="button" onClick={() => {setDate(day);setViewMode('day');}} aria-pressed={date === day} className={`min-h-16 rounded-xl border p-1 text-center ${date === day ? 'border-gray-900 bg-primary text-primary-fg' : 'border-gray-100 bg-white'}`}><span className="text-sm font-semibold">{Number(day.slice(8,10))}</span><span className={`mt-1 block text-[10px] ${date === day ? 'text-primary-fg/75' : 'text-gray-500'}`}>{events.length ? `${events.length} ${t('appointmentsCount')}` : '—'}</span>{events.slice(0,2).map((event) => <span key={event.id} className={`mt-1 block truncate rounded px-1 text-[9px] ${date === day ? 'bg-white/15' : 'bg-blue-50 text-blue-800'}`}>{localLabel(event.start_at)} {event.service_name}</span>)}</button>;})}</div></div>}
    {timelineDates.length > 0 && (
      <CalendarTimeline
        mode={viewMode === 'week' ? 'week' : 'day'}
        dates={timelineDates}
        selectedDate={date}
        appointments={calendar?.appointments ?? []}
        blocks={calendar?.blocks ?? []}
        openingDays={openingDays ?? null}
        availableRanges={availableRangesByDate}
        onSelectDate={(day) => { setDate(day); setViewMode('day'); }}
        onSelectAppointment={(id, day) => {
          setDate(day);
          setViewMode('day');
          setActiveAppointmentId(id);
        }}
      />
    )}
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="rounded-2xl border border-gray-200 bg-white p-4">
        <h3 className="font-bold">{t('manualAppointment')}</h3>
        <p className="mt-1 text-xs text-gray-500">{t('manualAppointmentHint')}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-sm">{t('serviceLabel')}<select className={`${field} mt-1 w-full`} value={serviceId} onChange={(e) => { setServiceId(e.target.value); setStartTime(''); }}><option value="">{t('chooseService')}</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.appointment_duration_minutes} {t('minutesAbbr')}</option>)}</select></label>
          <label className="text-sm">{language === 'he' ? 'שם הלקוח (לא חובה)' : language === 'ru' ? 'Имя клиента (необязательно)' : 'Customer name (optional)'}<input className={`${field} mt-1 w-full`} value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={100}/></label>
          <label className="text-sm">{t('customerPhone')} *<input className={`${field} mt-1 w-full`} dir="ltr" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="05X-XXXXXXX"/></label>
          {smsAccess?.entitled && <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" disabled={!smsAccess.available || smsAccess.remaining_units <= 0} checked={notifyOnCreate} onChange={(e) => setNotifyOnCreate(e.target.checked)}/>{language === 'he' ? 'שלח SMS אישור ללקוח' : language === 'ru' ? 'Отправить клиенту SMS-подтверждение' : 'Send SMS confirmation to customer'}</label>}
          {smsAccess?.entitled && (!smsAccess.available || smsAccess.remaining_units <= 0) && <p role="status" className="text-sm text-amber-800">{language === 'he' ? 'אין כרגע מכסת SMS זמינה לשליחה.' : language === 'ru' ? 'Сейчас нет доступной квоты SMS.' : 'No SMS quota is currently available.'}</p>}
        </div>
        <div className="mt-3"><p className="text-sm font-medium">{t('availableHours')}</p>
          {!service && <p className="mt-2 text-sm text-gray-500">{t('chooseServiceHint')}</p>}
          {service && !freeSlots.length && <p className="mt-2 text-sm text-gray-500">{t('noAvailableHours')}</p>}
          <div className="mt-2 flex flex-wrap gap-2">{freeSlots.map((slot) => <button type="button" key={slot} onClick={() => setStartTime(localLabel(slot))} className={`rounded-full px-3 py-2 text-sm ring-1 ${startTime === localLabel(slot) ? 'bg-primary text-primary-fg ring-gray-900' : 'bg-white ring-gray-300'}`}>{localLabel(slot)}</button>)}</div>
        </div>
        <button type="button" onClick={() => void createAppointment()} disabled={busy || !service || !phone.trim() || !startTime} className="mt-4 min-h-11 w-full rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg disabled:opacity-50">{t('saveAppointment')}</button>
        {renderActionFeedback('manual-appointment')}
        {createdAppointmentManagementUrl && <div className="mt-3 rounded-xl border border-primary/20 bg-primary/5 p-3">
          <p className="text-sm font-semibold">{language === 'he' ? 'קישור אישי ללקוח לניהול התור' : language === 'ru' ? 'Личная ссылка клиента для управления записью' : "Customer's personal appointment management link"}</p>
          <p className="mt-1 break-all text-xs text-gray-600" dir="ltr">{createdAppointmentManagementUrl}</p>
          <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label={language === 'he' ? 'פעולות קישור ניהול התור' : language === 'ru' ? 'Действия со ссылкой записи' : 'Appointment link actions'}>
            <button type="button" onClick={() => void shareCreatedAppointmentLink()} title={language === 'he' ? 'שליחת הודעה ללקוח' : language === 'ru' ? 'Отправить клиенту' : 'Send to customer'} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-primary/30 bg-white px-2 text-xs font-semibold text-primary"><svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 fill-none stroke-current" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.7 10.7 6.6-4.4M8.7 13.3l6.6 4.4"/></svg><span>{language === 'he' ? 'שליחה' : language === 'ru' ? 'Отправить' : 'Share'}</span></button>
            <button type="button" onClick={() => void copyCreatedAppointmentLink()} title={language === 'he' ? 'העתקת הודעה וקישור' : language === 'ru' ? 'Скопировать текст и ссылку' : 'Copy message and link'} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-primary/30 bg-white px-2 text-xs font-semibold text-primary"><svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 fill-none stroke-current" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg><span>{createdAppointmentLinkFeedback === 'copied' ? (language === 'he' ? 'הועתק' : language === 'ru' ? 'Скопировано' : 'Copied') : (language === 'he' ? 'העתקה' : language === 'ru' ? 'Копировать' : 'Copy')}</span></button>
            <a href={createdAppointmentManagementUrl} target="_blank" rel="noopener noreferrer" title={language === 'he' ? 'פתיחת קישור ניהול התור' : language === 'ru' ? 'Открыть ссылку записи' : 'Open appointment link'} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-primary/30 bg-white px-2 text-xs font-semibold text-primary"><svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 fill-none stroke-current" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3h7v7M10 14 21 3"/><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6"/></svg><span>{language === 'he' ? 'פתיחה' : language === 'ru' ? 'Открыть' : 'Open'}</span></a>
          </div>
          {createdAppointmentLinkError && <p role="alert" className="mt-2 text-xs text-red-700">{language === 'he' ? 'לא ניתן לשתף או להעתיק את הקישור במכשיר הזה.' : language === 'ru' ? 'Не удалось поделиться ссылкой или скопировать её на этом устройстве.' : 'Could not share or copy the link on this device.'}</p>}
        </div>}
      </div>
      <div className="rounded-2xl border border-gray-200 bg-white p-4">
        <h3 className="font-bold">{t('timeBlock')}</h3><p className="mt-1 text-xs text-gray-500">{t('timeBlockHint')}</p>
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={allDayBlock} onChange={(e) => setAllDayBlock(e.target.checked)}/> {t('fullDayBlock')}</label>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="text-sm">{t('fromTime')}<input type="time" lang={locale} dir="ltr" disabled={allDayBlock} className={`${field} mt-1 w-full disabled:opacity-50`} value={blockStart} onChange={(e) => setBlockStart(e.target.value)}/></label>
          <label className="text-sm">{t('untilTime')}<input type="time" disabled={allDayBlock} className={`${field} mt-1 w-full disabled:opacity-50`} value={blockEnd} onChange={(e) => setBlockEnd(e.target.value)}/></label>
        </div>
        <label className="mt-3 block text-sm">{t('reasonOptional')}<input className={`${field} mt-1 w-full`} value={blockReason} onChange={(e) => setBlockReason(e.target.value)} maxLength={300} placeholder={t('reasonExample')}/></label>
        <button type="button" onClick={() => void createBlock()} disabled={busy} className="mt-3 min-h-11 w-full rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-semibold">{t('saveBlock')}</button>
        {renderActionFeedback('time-block')}
      </div>
    </div>
    <div className="rounded-2xl border border-gray-200 bg-white p-4">
      <h3 className="font-bold">{t('appointmentsForDate')}</h3>
      {renderActionFeedback('appointments-list')}
      {busy && !calendar && <p className="mt-3 text-sm text-gray-500">{t('loading')}</p>}
      {!selectedAppointments.length && <p className="mt-3 text-sm text-gray-500">{t('noAppointmentsForDate')}</p>}
      <div className="mt-3 space-y-3">{selectedAppointments.map((item) => <div id={'appointment-details-' + item.id} key={item.id} className={'rounded-xl border p-3 ' + (activeAppointmentId === item.id ? 'border-primary ring-2 ring-primary/20' : 'border-gray-200')}>
        <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">{localLabel(item.start_at)}–{localLabel(item.end_at)} · {item.service_name}</p><p className="mt-1 text-sm text-gray-600">{item.customer_name ? <strong>{item.customer_name}</strong> : null}{item.customer_name && item.customer_phone ? ' · ' : ''}{item.customer_phone ? <span dir="ltr">{item.customer_phone}</span> : null}{!item.customer_name && !item.customer_phone ? (language === 'he' ? 'ללא פרטי קשר' : language === 'ru' ? 'Без контактных данных' : 'No contact details') : null} · {item.source === 'manual' ? t('manualAppointmentTag') : t('fromWebsite')}</p><p className="mt-1 text-xs text-gray-500">{item.status === 'reserved' ? t('reserved') : item.cancelled_by === 'customer' ? (language === 'he' ? 'בוטל על ידי הלקוח' : language === 'ru' ? 'Отменено клиентом' : 'Cancelled by customer') : item.cancelled_by === 'seller' ? (language === 'he' ? 'בוטל על ידי העסק' : language === 'ru' ? 'Отменено бизнесом' : 'Cancelled by business') : (language === 'he' ? 'ביטול ישן – לא תועד מי ביטל' : language === 'ru' ? 'Старая отмена — причина не записана' : 'Legacy cancellation — actor not recorded')}</p></div>
          <div className="flex flex-wrap items-center gap-2">{smsAccess?.entitled && <label className="flex items-center gap-1 text-xs text-gray-600"><input type="checkbox" disabled={!smsAccess.available || smsAccess.remaining_units <= 0} checked={notifyByAppointment[item.id] === true} onChange={(e) => setNotifyByAppointment((v) => ({ ...v, [item.id]: e.target.checked }))}/>{language === 'he' ? 'שלח הודעה ללקוח' : language === 'ru' ? 'Отправить сообщение клиенту' : 'Send message to customer'}</label>}<button type="button" disabled={busy} onClick={() => void changeStatus(item, item.status === 'reserved' ? 'cancelled' : 'reserved')} className="rounded-full border border-gray-300 px-3 py-1.5 text-xs">{item.status === 'reserved' ? t('cancelRelease') : t('restoreToCalendar')}</button><button type="button" disabled={busy} onClick={() => void deleteAppointment(item)} className="rounded-full border border-red-200 px-3 py-1.5 text-xs text-red-700">{t('delete')}</button></div>
        </div>
        {item.status === 'reserved' && <div className="mt-3 flex flex-wrap gap-2">
          <label className="text-xs text-gray-600">{t('serviceLabel')}<select aria-label={t('newService')} className={field} value={editingServices[item.id] ?? item.service_id ?? ''} onChange={(e) => setEditingServices((v) => ({ ...v, [item.id]: e.target.value }))}><option value="">{t('serviceUnavailable')}</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.appointment_duration_minutes} {t('minutesAbbr')}</option>)}</select></label>
          <label className="text-xs text-gray-600">{t('newDateTime')}<input type="datetime-local" step={60} aria-label={t('newDateTime')} className={field} value={editingTimes[item.id] ?? ''} onChange={(e) => setEditingTimes((v) => ({ ...v, [item.id]: e.target.value }))}/></label>
          <button type="button" disabled={busy || (!editingTimes[item.id] && !editingServices[item.id])} onClick={() => void saveAppointment(item)} className="self-end rounded-full bg-primary px-3 py-2 text-xs font-semibold text-primary-fg disabled:opacity-50">{t('saveChanges')}</button>
        </div>}
        {renderActionFeedback(`appointment:${item.id}`)}
      </div>)}</div>
    </div>
    <div className="rounded-2xl border border-gray-200 bg-white p-4">
      <h3 className="font-bold">{t('blocksForDate')}</h3>
      {renderActionFeedback('blocks-list')}
      {!selectedBlocks.length && <p className="mt-2 text-sm text-gray-500">{t('noBlocks')}</p>}
      <div className="mt-2 space-y-2">{selectedBlocks.map((block) => <div key={block.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 p-3 text-sm"><span>{localLabel(block.start_at)}–{localLabel(block.end_at)}{block.reason ? ` · ${block.reason}` : ''}</span><button type="button" disabled={busy} onClick={() => void deleteBlock(block)} className="text-red-700 underline">{t('removeBlock')}</button></div>)}</div>
    </div>
  </section>;
}
