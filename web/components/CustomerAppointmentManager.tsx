'use client';

import { useEffect, useMemo, useState } from 'react';
import { useStorefrontLanguage } from '@/components/StorefrontLanguageProvider';
import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

type ServiceItem = { product_id: string; quantity: number };
type Appointment = {
  business_name: string;
  business_slug: string;
  language: 'he' | 'en' | 'ru';
  status: 'reserved' | 'cancelled' | string;
  source?: 'website' | 'manual' | string;
  cancelled_by?: 'customer' | 'seller' | 'system' | 'unknown' | null;
  is_past: boolean;
  timezone?: string | null;
  service_id?: string | null;
  service_items?: ServiceItem[] | null;
  service_name?: string | null;
  start_at?: string | null;
  end_at?: string | null;
};

const copy = {
  he: {
    title: 'פרטי התור שלך', service: 'שירות', current: 'מועד התור', change: 'שינוי מועד התור', hideReschedule: 'סגירת אפשרות שינוי המועד', endedStatus: 'התור הסתיים', newBooking: 'לקביעת תור חדש', createdByBusiness: 'התור נקבע על ידי העסק. אפשר לנהל אותו דרך הקישור הזה.',
    cancel: 'ביטול התור', confirmCancel: 'האם לבטל את התור? לאחר הביטול לא ניתן יהיה לשנות אותו.', confirmCancelAction: 'כן, לבטל את התור', keepAppointment: 'להשאיר את התור', cancelling: 'מבטל את התור…', saving: 'שומר את המועד…', loading: 'טוען את פרטי התור…', unavailable: 'לא ניתן להציג את התור. ייתכן שהוא בוטל או שאינו זמין יותר.',
    updated: 'מועד התור עודכן.', error: 'לא ניתן להשלים את הפעולה כרגע. נסו שוב.',
    conflict: 'המועד כבר אינו פנוי. בחרו מועד אחר.', serviceUnavailable: 'השירות כבר אינו זמין לשינוי תור. יש לפנות לעסק.', missingService: 'לא נמצא שירות משויך לתור ולכן לא ניתן לשנות את המועד. יש לפנות לעסק.', calendarDisabled: 'העסק אינו מאפשר כרגע שינוי מועד דרך האתר. יש לפנות לעסק.', noSlots: 'אין מועדים פנויים ביום הזה.',
    chooseDay: 'בחרו יום שבו מוצגת זמינות.', noReschedule: 'לא ניתן להציג זמינות לשינוי התור. ניתן לפנות לעסק.',
    save: 'שמירת המועד החדש', morning: 'בוקר', afternoon: 'צהריים', evening: 'ערב',
    checking: 'בודק זמינות…', monthError: 'לא ניתן לטעון את זמינות החודש.',
    weekdays: ['א׳','ב׳','ג׳','ד׳','ה׳','ו׳','ש׳'], previous: 'חודש קודם', next: 'חודש הבא',
  },
  en: {
    title: 'Your appointment details', service: 'Service', current: 'Appointment time', change: 'Change appointment time', hideReschedule: 'Close rescheduling', endedStatus: 'This appointment has ended', newBooking: 'Book a new appointment', createdByBusiness: 'This appointment was created by the business. You can manage it using this link.',
    cancel: 'Cancel appointment', confirmCancel: 'Are you sure you want to cancel this appointment? It cannot be changed after cancellation.', confirmCancelAction: 'Yes, cancel appointment', keepAppointment: 'Keep appointment', cancelling: 'Cancelling appointment…', saving: 'Saving new time…', loading: 'Loading appointment…', unavailable: 'This appointment cannot be displayed. It may have been cancelled or is no longer available.',
    updated: 'Your appointment time was updated.', error: 'The action could not be completed. Please try again.',
    conflict: 'That time is no longer available. Choose another time.', serviceUnavailable: 'This service is no longer available for rescheduling. Please contact the business.', missingService: 'This appointment is missing its service details, so it cannot be rescheduled online. Please contact the business.', calendarDisabled: 'The business has disabled online rescheduling. Please contact the business.', noSlots: 'No available times on this day.',
    chooseDay: 'Choose a day with availability.', noReschedule: 'Availability cannot be loaded for this appointment. Please contact the business.',
    save: 'Save new time', morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening',
    checking: 'Checking availability…', monthError: 'Could not load this month’s availability.',
    weekdays: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], previous: 'Previous month', next: 'Next month',
  },
  ru: {
    title: 'Информация о записи', service: 'Услуга', current: 'Время записи', change: 'Изменить время записи', hideReschedule: 'Скрыть изменение времени', endedStatus: 'Запись завершена', newBooking: 'Записаться снова', createdByBusiness: 'Запись создана бизнесом. Вы можете управлять ею по этой ссылке.',
    cancel: 'Отменить запись', confirmCancel: 'Вы уверены, что хотите отменить запись? После отмены её нельзя будет изменить.', confirmCancelAction: 'Да, отменить запись', keepAppointment: 'Оставить запись', cancelling: 'Отмена записи…', saving: 'Сохранение нового времени…', loading: 'Загрузка записи…', unavailable: 'Не удалось показать запись. Возможно, она отменена или больше недоступна.',
    updated: 'Время записи изменено.', error: 'Не удалось выполнить действие. Попробуйте ещё раз.',
    conflict: 'Это время больше недоступно. Выберите другое.', serviceUnavailable: 'Эта услуга больше недоступна для переноса записи. Свяжитесь с бизнесом.', missingService: 'Для записи не найдена связанная услуга, поэтому изменить время онлайн нельзя. Свяжитесь с бизнесом.', calendarDisabled: 'Бизнес временно отключил изменение времени онлайн. Свяжитесь с бизнесом.', noSlots: 'В этот день нет свободного времени.',
    chooseDay: 'Выберите день со свободным временем.', noReschedule: 'Не удалось загрузить доступность для этой записи. Свяжитесь с бизнесом.',
    save: 'Сохранить новое время', morning: 'Утро', afternoon: 'День', evening: 'Вечер',
    checking: 'Проверка доступности…', monthError: 'Не удалось загрузить доступность месяца.',
    weekdays: ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'], previous: 'Предыдущий месяц', next: 'Следующий месяц',
  },
};

function dateInTimezone(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return part('year') + '-' + part('month') + '-' + part('day');
}

export default function CustomerAppointmentManager({ apiBase, token, businessSlug }: { apiBase: string; token: string; businessSlug: string }) {
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const { language } = useStorefrontLanguage();
  const [month, setMonth] = useState('');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');
  const [slots, setSlots] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [showReschedule, setShowReschedule] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [monthError, setMonthError] = useState(false);
  const t = copy[language];
  const endpoint = apiBase + '/customer-appointments/' + encodeURIComponent(token);
  const serviceItems = appointment?.service_items ?? [];
  const itemsSignature = useMemo(() => serviceItems.map((item) => item.product_id + ':' + item.quantity).join(','), [serviceItems]);
  const today = appointment ? dateInTimezone(appointment.timezone || 'Asia/Jerusalem') : '';
  const locale = language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-US';
  const monthCells = useMemo(() => {
    if (!month) return [];
    const parts = month.split('-').map(Number);
    const year = parts[0], monthNumber = parts[1];
    const offset = new Date(Date.UTC(year, monthNumber - 1, 1, 12)).getUTCDay();
    const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    return Array.from({ length: offset + days }, (_, index) => index < offset ? null :
      year + '-' + String(monthNumber).padStart(2, '0') + '-' + String(index - offset + 1).padStart(2, '0'));
  }, [month]);
  const groups = [
    { label: t.morning, values: slots.filter((slot) => Number(slot.slice(0, 2)) < 12) },
    { label: t.afternoon, values: slots.filter((slot) => Number(slot.slice(0, 2)) >= 12 && Number(slot.slice(0, 2)) < 17) },
    { label: t.evening, values: slots.filter((slot) => Number(slot.slice(0, 2)) >= 17) },
  ];

  useEffect(() => {
    let active = true;
    fetch(endpoint, { cache: 'no-store', referrerPolicy: 'no-referrer' })
      .then(async (response) => {
        const data = await response.json().catch(() => null) as Appointment | null;
        if (!response.ok || !data || !('business_name' in data) || !['reserved', 'cancelled'].includes(data.status)) throw new Error('unavailable');
        if (!active) return;
        setAppointment(data);
        setMonth(data.start_at?.slice(0, 7) ?? '');
      })
      .catch(() => { if (active) setError('unavailable'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [endpoint]);

  useEffect(() => {
    if (!appointment || appointment.status !== 'reserved' || appointment.is_past || !itemsSignature || !month) return;
    let active = true;
    const params = new URLSearchParams({ month, items: itemsSignature });
    setCalendarLoading(true); setMonthError(false);
    fetch(apiBase + '/availability/month?' + params.toString(), { cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => null) as { available_dates?: string[] } | null;
        if (!response.ok) throw new Error('availability_month_failed');
        if (active) setAvailableDates(Array.isArray(data?.available_dates) ? data.available_dates : []);
      })
      .catch(() => { if (active) { setMonthError(true); setAvailableDates([]); } })
      .finally(() => { if (active) setCalendarLoading(false); });
    return () => { active = false; };
  }, [apiBase, appointment, itemsSignature, month]);

  useEffect(() => {
    if (!appointment || appointment.status !== 'reserved' || appointment.is_past || !selectedDate || !itemsSignature) { setSlots([]); return; }
    let active = true;
    const params = new URLSearchParams({ date: selectedDate, items: itemsSignature });
    setSlots([]); setSlotsLoading(true);
    fetch(apiBase + '/availability?' + params.toString(), { cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => null) as { slots?: string[] } | null;
        if (!response.ok) throw new Error('availability_failed');
        if (active) setSlots(Array.isArray(data?.slots) ? data.slots : []);
      })
      .catch(() => { if (active) setSlots([]); })
      .finally(() => { if (active) setSlotsLoading(false); });
    return () => { active = false; };
  }, [apiBase, appointment, selectedDate, itemsSignature]);

  async function refreshAppointment(): Promise<boolean> {
    try {
      const response = await fetch(endpoint, { cache: 'no-store', referrerPolicy: 'no-referrer' });
      const data = await response.json().catch(() => null) as Appointment | null;
      if (!response.ok || !data || !('business_name' in data)) {
        setAppointment(null);
        setError('unavailable');
        return false;
      }
      setAppointment(data);
      setMonth(data.start_at?.slice(0, 7) ?? '');
      setSelectedDate('');
      setSelectedTime('');
      setError('');
      return true;
    } catch {
      setError('request');
      return false;
    }
  }

  async function updateAppointment() {
    if (!selectedDate || !selectedTime) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(endpoint + '/update', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ start_at: selectedDate + 'T' + selectedTime }), referrerPolicy: 'no-referrer',
      });
      const data = await response.json().catch(() => null) as { error?: string; start_at?: string; end_at?: string } | null;
      if (!response.ok && response.status === 404) { await refreshAppointment(); return; }
      if (!response.ok) {
        const errorKey = data?.error === 'slot_taken' ? 'conflict'
          : data?.error === 'appointment_service_unavailable' ? 'serviceUnavailable'
            : data?.error === 'appointment_reschedule_unavailable' ? 'missingService'
              : data?.error === 'calendar_booking_disabled' ? 'calendarDisabled' : 'request';
        throw new Error(errorKey);
      }
      setAppointment((current) => current ? { ...current, start_at: data?.start_at ?? (selectedDate + 'T' + selectedTime), end_at: data?.end_at ?? current.end_at, status: 'reserved', is_past: false } : current);
      setMonth(selectedDate.slice(0, 7)); setSelectedDate(''); setSelectedTime('');
      setShowReschedule(false);
      setMessage('updated');
    } catch (e) {
      setError(e instanceof Error && ['conflict', 'serviceUnavailable', 'missingService', 'calendarDisabled'].includes(e.message) ? e.message : 'request');
    } finally { setBusy(false); }
  }

  async function cancelAppointment() {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(endpoint + '/cancel', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: '{}', referrerPolicy: 'no-referrer',
      });
      if (!response.ok && response.status === 404) { await refreshAppointment(); return; }
      if (!response.ok) throw new Error('request');
      await refreshAppointment();
    } catch { setError('request'); }
    finally { setBusy(false); }
  }

  function moveMonth(delta: number) {
    const parts = month.split('-').map(Number);
    const next = new Date(Date.UTC(parts[0], parts[1] - 1 + delta, 1, 12));
    setMonth(next.getUTCFullYear() + '-' + String(next.getUTCMonth() + 1).padStart(2, '0'));
    setSelectedDate(''); setSelectedTime(''); setSlots([]);
  }

  return (
    <div dir={language === 'he' ? 'rtl' : 'ltr'} data-customer-appointment-manager="true" className="mx-auto max-w-2xl text-ink">
      <section data-appointment-card="true" className="rounded-2xl border border-ink/10 bg-surface p-4 shadow-sm sm:p-6">
        <p className="text-sm font-semibold text-primary">BTime</p>
        <h1 className="mt-2 text-2xl font-bold">{t.title}</h1>
        {loading && <p role="status" className="mt-5 text-sm text-ink/70">{t.loading}</p>}
        {!loading && error && <BTimeFeedbackToast message={error === 'unavailable' ? t.unavailable : error === 'conflict' ? t.conflict : error === 'serviceUnavailable' ? t.serviceUnavailable : error === 'missingService' ? t.missingService : error === 'calendarDisabled' ? t.calendarDisabled : t.error} variant="error" dismissLabel={language === 'he' ? 'סגירת הודעה' : language === 'ru' ? 'Закрыть сообщение' : 'Dismiss message'} onDismiss={() => { setError(''); setMessage(''); }} />}
        {!loading && error === 'unavailable' && !appointment && <a href={'/biz/' + encodeURIComponent(businessSlug)} className="mt-3 flex min-h-12 w-full items-center justify-center rounded-xl bg-primary px-4 py-3 text-center font-semibold text-white">{t.newBooking}</a>}

        {appointment && <>
          <div data-appointment-summary="true" className="mt-5 rounded-2xl bg-surface p-4">
            <p className="font-semibold">{appointment.business_name}</p>
            {appointment.status === 'reserved' && appointment.source === 'manual' && <p role="status" className="mt-2 rounded-lg border border-primary/15 bg-primary/5 p-3 text-sm text-ink/80">{t.createdByBusiness}</p>}
            {appointment.status === 'reserved' && appointment.start_at && <>
              <p className="mt-1 text-sm text-ink/70">{t.service}: {appointment.service_name}</p>
              <p className="mt-2 text-sm font-medium">{t.current}: {new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(appointment.start_at + ':00Z'))} · {appointment.start_at.slice(11, 16)}</p>
            </>}
            {appointment.status === 'cancelled' && <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{language === 'he' ? (appointment.cancelled_by === 'seller' ? 'התור בוטל על ידי העסק' : appointment.cancelled_by === 'customer' ? 'התור בוטל על ידך' : 'התור בוטל') : language === 'ru' ? (appointment.cancelled_by === 'seller' ? 'Запись отменена бизнесом' : appointment.cancelled_by === 'customer' ? 'Вы отменили запись' : 'Запись отменена') : (appointment.cancelled_by === 'seller' ? 'Appointment cancelled by the business' : appointment.cancelled_by === 'customer' ? 'You cancelled this appointment' : 'Appointment cancelled')}</p>}
            {appointment.is_past && <p className="mt-3 rounded-lg bg-surface p-3 text-sm text-ink/70">{t.endedStatus}</p>}
          </div>
          {appointment.status === 'reserved' && !appointment.is_past && <>
            <div data-appointment-actions="true" className="mt-5 grid gap-2 sm:grid-cols-2">
              <button type="button" data-appointment-reschedule-toggle="true" aria-expanded={showReschedule} aria-controls="customer-appointment-reschedule"
                onClick={() => setShowReschedule((visible) => !visible)}
                className="min-h-12 rounded-xl border border-ink/15 bg-surface px-4 py-3 text-sm font-semibold">
                {showReschedule ? t.hideReschedule : t.change}
              </button>
              {!confirmingCancel && <button type="button" data-appointment-cancel="true" disabled={busy} onClick={() => { setShowReschedule(false); setSelectedDate(''); setSelectedTime(''); setSlots([]); setConfirmingCancel(true); }}
                className="min-h-12 rounded-xl border border-ink/15 bg-surface px-4 py-3 text-sm font-semibold disabled:opacity-50">{t.cancel}</button>}
            </div>
            {showReschedule && <div id="customer-appointment-reschedule" data-appointment-reschedule="true" className="mt-4">
              {!itemsSignature ? <p className="mt-2 text-sm text-ink/70">{t.noReschedule}</p> : <>
                <div data-appointment-calendar="true" className="mt-3 rounded-2xl border border-ink/10 p-3">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <button type="button" onClick={() => moveMonth(-1)} aria-label={t.previous} className="rounded-full border px-3 py-2">‹</button>
                    <p className="font-semibold">{new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-01T12:00:00Z'))}</p>
                    <button type="button" onClick={() => moveMonth(1)} aria-label={t.next} className="rounded-full border px-3 py-2">›</button>
                  </div>
                  <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-ink/60">
                    {t.weekdays.map((day) => <span key={day} className="py-1">{day}</span>)}
                  </div>
                  <div className="mt-1 grid grid-cols-7 gap-1">
                    {monthCells.map((day, index) => {
                      if (!day) return <span key={'blank-' + index} />;
                      const available = availableDates.includes(day);
                      const selected = selectedDate === day;
                      const disabled = day < today || !available || calendarLoading || monthError;
                      return <button key={day} type="button" disabled={disabled} aria-pressed={selected}
                        onClick={() => { setSelectedDate(day); setSelectedTime(''); setSlots([]); }}
                        className={'min-h-11 rounded-xl text-sm disabled:opacity-25 ' + (selected ? 'bg-primary/10 text-primary ring-1 ring-primary/30' : available ? 'bg-surface hover:bg-blue-50' : 'text-ink/25')}>
                        {Number(day.slice(-2))}
                      </button>;
                    })}
                  </div>
                  {calendarLoading && <p role="status" className="mt-2 text-xs text-ink/60">{t.checking}</p>}
                  {monthError && <p role="alert" className="mt-2 text-xs text-red-700">{t.monthError}</p>}
                  <div className="mt-4 space-y-3">
                    {!selectedDate && <p className="text-sm text-ink/60">{t.chooseDay}</p>}
                    {selectedDate && slotsLoading && <p role="status" className="text-sm text-ink/60">{t.checking}</p>}
                    {selectedDate && !slotsLoading && slots.length === 0 && <p className="text-sm text-ink/60">{t.noSlots}</p>}
                    {groups.map((group) => group.values.length > 0 && <div key={group.label}>
                      <p className="mb-2 text-xs font-medium text-ink/60">{group.label}</p>
                      <div className="flex flex-wrap gap-2">{group.values.map((slot) => <button key={slot} type="button" aria-pressed={selectedTime === slot}
                        onClick={() => setSelectedTime((current) => current === slot ? '' : slot)}
                        className={'min-h-10 min-w-16 rounded-full px-4 text-sm ' + (selectedTime === slot ? 'bg-primary/10 text-primary ring-1 ring-primary/30' : 'hover:bg-slate-100')}>{slot}</button>)}</div>
                    </div>)}
                  </div>
                </div>
                <button type="button" data-appointment-save="true" disabled={busy || !selectedDate || !selectedTime} onClick={() => void updateAppointment()}
                  className="mt-4 min-h-12 w-full rounded-xl bg-primary px-4 py-3 font-semibold text-white disabled:opacity-50">{busy ? t.saving : t.save}</button>
              </>}
            </div>}
            {confirmingCancel && <div data-appointment-cancel-confirm="true" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3">
              <p className="text-sm text-red-900">{t.confirmCancel}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void cancelAppointment()} className="min-h-10 rounded-full bg-red-700 px-4 text-sm font-semibold text-white disabled:opacity-50">{busy ? t.cancelling : t.confirmCancelAction}</button>
                <button type="button" disabled={busy} onClick={() => setConfirmingCancel(false)} className="min-h-10 rounded-full border border-ink/20 px-4 text-sm font-semibold">{t.keepAppointment}</button>
              </div>
            </div>}
          </>}

          {(appointment.status === 'cancelled' || appointment.is_past) && <a href={'/biz/' + encodeURIComponent(appointment.business_slug)} data-appointment-new-booking="true" className="mt-4 flex min-h-12 w-full items-center justify-center rounded-xl bg-primary px-4 py-3 text-center font-semibold text-white">{t.newBooking}</a>}
        </>}
        {!error && message && <BTimeFeedbackToast message={message === 'updated' ? t.updated : message} variant="success" dismissLabel={language === 'he' ? 'סגירת הודעה' : language === 'ru' ? 'Закрыть сообщение' : 'Dismiss message'} onDismiss={() => setMessage('')} />}
      </section>
    </div>
  );
}
