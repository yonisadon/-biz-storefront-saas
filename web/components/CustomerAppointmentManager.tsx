'use client';

import { useEffect, useMemo, useState } from 'react';

type ServiceItem = { product_id: string; quantity: number };
type Appointment = {
  business_name: string;
  business_slug: string;
  language: 'he' | 'en' | 'ru';
  timezone: string;
  service_id: string | null;
  service_items: ServiceItem[];
  service_name: string;
  start_at: string;
  end_at: string;
};

const copy = {
  he: {
    title: 'התור שלך', service: 'שירות', current: 'מועד התור הנוכחי', change: 'שינוי מועד התור',
    cancel: 'ביטול התור', loading: 'טוען את פרטי התור…', unavailable: 'הקישור אינו זמין. ייתכן שהתור בוטל, עודכן או כבר עבר.',
    updated: 'מועד התור עודכן.', cancelled: 'התור בוטל.', error: 'לא ניתן להשלים את הפעולה כרגע. נסו שוב.',
    conflict: 'המועד כבר אינו פנוי. בחרו מועד אחר.', noSlots: 'אין מועדים פנויים ביום הזה.',
    chooseDay: 'בחרו יום שבו מוצגת זמינות.', noReschedule: 'לא ניתן להציג זמינות לשינוי התור. ניתן לפנות לעסק.',
    save: 'שמירת המועד החדש', morning: 'בוקר', afternoon: 'צהריים', evening: 'ערב',
    checking: 'בודק זמינות…', monthError: 'לא ניתן לטעון את זמינות החודש.',
    weekdays: ['א׳','ב׳','ג׳','ד׳','ה׳','ו׳','ש׳'], previous: 'חודש קודם', next: 'חודש הבא',
  },
  en: {
    title: 'Your appointment', service: 'Service', current: 'Current appointment', change: 'Change appointment time',
    cancel: 'Cancel appointment', loading: 'Loading appointment…', unavailable: 'This link is no longer available. The appointment may have been cancelled, changed or passed.',
    updated: 'Your appointment time was updated.', cancelled: 'Your appointment was cancelled.', error: 'The action could not be completed. Please try again.',
    conflict: 'That time is no longer available. Choose another time.', noSlots: 'No available times on this day.',
    chooseDay: 'Choose a day with availability.', noReschedule: 'Availability cannot be loaded for this appointment. Please contact the business.',
    save: 'Save new time', morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening',
    checking: 'Checking availability…', monthError: 'Could not load this month’s availability.',
    weekdays: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], previous: 'Previous month', next: 'Next month',
  },
  ru: {
    title: 'Ваша запись', service: 'Услуга', current: 'Текущая запись', change: 'Изменить время записи',
    cancel: 'Отменить запись', loading: 'Загрузка записи…', unavailable: 'Ссылка больше недоступна. Запись могла быть отменена, изменена или время уже прошло.',
    updated: 'Время записи изменено.', cancelled: 'Запись отменена.', error: 'Не удалось выполнить действие. Попробуйте ещё раз.',
    conflict: 'Это время больше недоступно. Выберите другое.', noSlots: 'В этот день нет свободного времени.',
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

export default function CustomerAppointmentManager({ apiBase, token }: { apiBase: string; token: string }) {
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [language, setLanguage] = useState<'he' | 'en' | 'ru'>('he');
  const [month, setMonth] = useState('');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');
  const [slots, setSlots] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [busy, setBusy] = useState(false);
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
        if (!response.ok || !data || !('business_name' in data)) throw new Error('unavailable');
        if (!active) return;
        setLanguage(data.language);
        setAppointment(data);
        setMonth(data.start_at.slice(0, 7));
      })
      .catch(() => { if (active) setError(copy.he.unavailable); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [endpoint]);

  useEffect(() => {
    if (!appointment || !itemsSignature || !month) return;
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
    if (!appointment || !selectedDate || !itemsSignature) { setSlots([]); return; }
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

  async function updateAppointment() {
    if (!selectedDate || !selectedTime) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(endpoint + '/update', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ start_at: selectedDate + 'T' + selectedTime }), referrerPolicy: 'no-referrer',
      });
      const data = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(data?.error === 'slot_taken' ? 'conflict' : 'request');
      setAppointment(null); setMessage(t.updated);
    } catch (e) {
      setError(e instanceof Error && e.message === 'conflict' ? t.conflict : t.error);
    } finally { setBusy(false); }
  }

  async function cancelAppointment() {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(endpoint + '/cancel', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: '{}', referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw new Error('request');
      setAppointment(null); setMessage(t.cancelled);
    } catch { setError(t.error); }
    finally { setBusy(false); }
  }

  function moveMonth(delta: number) {
    const parts = month.split('-').map(Number);
    const next = new Date(Date.UTC(parts[0], parts[1] - 1 + delta, 1, 12));
    setMonth(next.getUTCFullYear() + '-' + String(next.getUTCMonth() + 1).padStart(2, '0'));
    setSelectedDate(''); setSelectedTime(''); setSlots([]);
  }

  return (
    <main dir={language === 'he' ? 'rtl' : 'ltr'} className="mx-auto min-h-screen max-w-2xl bg-slate-50 px-4 py-8 text-slate-900">
      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <p className="text-sm font-semibold text-blue-700">BTime</p>
        <h1 className="mt-2 text-2xl font-bold">{t.title}</h1>
        {loading && <p role="status" className="mt-5 text-sm text-slate-600">{t.loading}</p>}
        {!loading && error && !appointment && <p role="alert" className="mt-5 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
        {appointment && <>
          <div className="mt-5 rounded-2xl bg-slate-50 p-4">
            <p className="font-semibold">{appointment.business_name}</p>
            <p className="mt-1 text-sm text-slate-600">{t.service}: {appointment.service_name}</p>
            <p className="mt-2 text-sm font-medium">{t.current}: {appointment.start_at.replace('T', ' ')}</p>
          </div>
          <h2 className="mt-6 font-semibold">{t.change}</h2>
          {!itemsSignature ? <p className="mt-2 text-sm text-slate-600">{t.noReschedule}</p> : <>
            <div className="mt-3 rounded-2xl border border-slate-200 p-3">
              <div className="mb-3 flex items-center justify-between gap-3">
                <button type="button" onClick={() => moveMonth(-1)} aria-label={t.previous} className="rounded-full border px-3 py-2">‹</button>
                <p className="font-semibold">{new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-01T12:00:00Z'))}</p>
                <button type="button" onClick={() => moveMonth(1)} aria-label={t.next} className="rounded-full border px-3 py-2">›</button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-slate-500">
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
                    className={'min-h-11 rounded-xl text-sm disabled:opacity-25 ' + (selected ? 'bg-blue-100 text-blue-800 ring-1 ring-blue-300' : available ? 'bg-slate-50 hover:bg-blue-50' : 'text-slate-300')}>
                    {Number(day.slice(-2))}
                  </button>;
                })}
              </div>
              {calendarLoading && <p role="status" className="mt-2 text-xs text-slate-500">{t.checking}</p>}
              {monthError && <p role="alert" className="mt-2 text-xs text-red-700">{t.monthError}</p>}
              <div className="mt-4 space-y-3">
                {!selectedDate && <p className="text-sm text-slate-500">{t.chooseDay}</p>}
                {selectedDate && slotsLoading && <p role="status" className="text-sm text-slate-500">{t.checking}</p>}
                {selectedDate && !slotsLoading && slots.length === 0 && <p className="text-sm text-slate-500">{t.noSlots}</p>}
                {groups.map((group) => group.values.length > 0 && <div key={group.label}>
                  <p className="mb-2 text-xs font-medium text-slate-500">{group.label}</p>
                  <div className="flex flex-wrap gap-2">{group.values.map((slot) => <button key={slot} type="button" aria-pressed={selectedTime === slot}
                    onClick={() => setSelectedTime((current) => current === slot ? '' : slot)}
                    className={'min-h-10 min-w-16 rounded-full px-4 text-sm ' + (selectedTime === slot ? 'bg-blue-100 text-blue-800 ring-1 ring-blue-300' : 'hover:bg-slate-100')}>{slot}</button>)}</div>
                </div>)}
              </div>
            </div>
            <button type="button" disabled={busy || !selectedDate || !selectedTime} onClick={() => void updateAppointment()}
              className="mt-4 min-h-12 w-full rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{t.save}</button>
          </>}
          <button type="button" disabled={busy} onClick={() => void cancelAppointment()}
            className="mt-4 min-h-12 w-full rounded-xl border border-red-200 px-4 py-3 font-semibold text-red-700 disabled:opacity-50">{t.cancel}</button>
        </>}
        {message && <p role="status" className="mt-5 rounded-xl bg-green-50 p-4 text-sm text-green-900">{message}</p>}
      </section>
    </main>
  );
}
