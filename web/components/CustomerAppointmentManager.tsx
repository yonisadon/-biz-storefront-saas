'use client';

import { useEffect, useState } from 'react';

type Appointment = {
  business_name: string;
  language: 'he' | 'en' | 'ru';
  service_name: string;
  start_at: string;
  end_at: string;
};

const copy = {
  he: {
    title: 'ניהול התור שלך', service: 'שירות', date: 'תאריך חדש', time: 'שעה חדשה',
    update: 'עדכון התור', cancel: 'ביטול התור', loading: 'טוען את פרטי התור…',
    unavailable: 'הקישור אינו זמין. ייתכן שהתור בוטל, עודכן או כבר עבר.',
    updated: 'התור עודכן בהצלחה. נוצרה הודעת עדכון מדומה.', cancelled: 'התור בוטל בהצלחה. נוצרה הודעת ביטול מדומה.',
    error: 'לא ניתן להשלים את הפעולה כרגע. בדקו את המועד ונסו שוב.',
    conflict: 'המועד שבחרתם אינו פנוי. בחרו מועד אחר.', confirmCancel: 'לבטל את התור?',
  },
  en: {
    title: 'Manage your appointment', service: 'Service', date: 'New date', time: 'New time',
    update: 'Update appointment', cancel: 'Cancel appointment', loading: 'Loading appointment…',
    unavailable: 'This link is no longer available. The appointment may have been cancelled, changed or passed.',
    updated: 'Your appointment was updated. A simulated update message was recorded.',
    cancelled: 'Your appointment was cancelled. A simulated cancellation message was recorded.',
    error: 'The action could not be completed. Check the selected time and try again.',
    conflict: 'That time is unavailable. Please choose another time.', confirmCancel: 'Cancel this appointment?',
  },
  ru: {
    title: 'Управление записью', service: 'Услуга', date: 'Новая дата', time: 'Новое время',
    update: 'Изменить запись', cancel: 'Отменить запись', loading: 'Загрузка записи…',
    unavailable: 'Ссылка больше недоступна. Запись могла быть отменена, изменена или время уже прошло.',
    updated: 'Запись обновлена. Сохранено тестовое сообщение об изменении.',
    cancelled: 'Запись отменена. Сохранено тестовое сообщение об отмене.',
    error: 'Не удалось выполнить действие. Проверьте выбранное время и попробуйте снова.',
    conflict: 'Это время недоступно. Выберите другое время.', confirmCancel: 'Отменить эту запись?',
  },
};

export default function CustomerAppointmentManager({ apiBase, token }: { apiBase: string; token: string }) {
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [language, setLanguage] = useState<'he' | 'en' | 'ru'>('he');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const t = copy[language];
  const endpoint = `${apiBase}/customer-appointments/${encodeURIComponent(token)}`;

  useEffect(() => {
    let active = true;
    fetch(endpoint, { cache: 'no-store', referrerPolicy: 'no-referrer' })
      .then(async (response) => {
        const data = await response.json().catch(() => null) as Appointment | null;
        if (!response.ok || !data || !('business_name' in data)) throw new Error('unavailable');
        if (!active) return;
        setLanguage(data.language);
        setAppointment(data);
        setDate(data.start_at.slice(0, 10));
        setTime(data.start_at.slice(11, 16));
      })
      .catch(() => { if (active) setError(copy.he.unavailable); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [endpoint]);

  async function updateAppointment() {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(`${endpoint}/update`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ start_at: `${date}T${time}` }), referrerPolicy: 'no-referrer',
      });
      const data = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(data?.error === 'slot_taken' ? 'conflict' : 'request');
      setAppointment(null); setMessage(t.updated);
    } catch (e) {
      setError(e instanceof Error && e.message === 'conflict' ? t.conflict : t.error);
    } finally { setBusy(false); }
  }

  async function cancelAppointment() {
    if (!window.confirm(t.confirmCancel)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(`${endpoint}/cancel`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: '{}', referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw new Error('request');
      setAppointment(null); setMessage(t.cancelled);
    } catch { setError(t.error); }
    finally { setBusy(false); }
  }

  return (
    <main dir={language === 'he' ? 'rtl' : 'ltr'} className="mx-auto min-h-screen max-w-xl px-4 py-10 text-slate-900">
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-sm font-semibold text-blue-700">BTime</p>
        <h1 className="mt-2 text-2xl font-bold">{t.title}</h1>
        {loading && <p role="status" className="mt-5 text-sm text-slate-600">{t.loading}</p>}
        {!loading && error && !appointment && <p role="alert" className="mt-5 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
        {appointment && <>
          <div className="mt-5 space-y-2 rounded-2xl bg-slate-50 p-4">
            <p className="font-semibold">{appointment.business_name}</p>
            <p className="text-sm text-slate-600">{t.service}: {appointment.service_name}</p>
            <p className="text-sm text-slate-600">{appointment.start_at.replace('T', ' ')}</p>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-medium">{t.date}
              <input type="date" min={new Date().toISOString().slice(0, 10)} value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3" />
            </label>
            <label className="text-sm font-medium">{t.time}
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3" />
            </label>
          </div>
          {error && <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <button type="button" disabled={busy || !date || !time} onClick={() => void updateAppointment()} className="min-h-12 rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{t.update}</button>
            <button type="button" disabled={busy} onClick={() => void cancelAppointment()} className="min-h-12 rounded-xl border border-red-300 px-4 py-3 font-semibold text-red-700 disabled:opacity-50">{t.cancel}</button>
          </div>
        </>}
        {message && <p role="status" className="mt-5 rounded-xl bg-green-50 p-4 text-sm text-green-900">{message}</p>}
      </section>
    </main>
  );
}
