'use client';

import { useEffect, useState } from 'react';
import { mcall } from '@/lib/manageApi';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

type Channel = 'sms';
type EventType = 'appointment_reminder' | 'appointment_confirmation' | 'appointment_updated' | 'appointment_cancelled' | 'waitlist_rejected';
type ChannelUsage = {
  entitled: boolean;
  available: boolean;
  subscription_accessible: boolean;
  monthly_quota: number;
  provider_accepted_count: number;
  provider_quota_units_used: number;
  remaining_units: number;
  period_start: string;
  period_end: string;
};
type CommunicationSettings = {
  channels: { sms: ChannelUsage };
  reminder_lead_minutes: number;
  preferences: Record<EventType, Channel | null>;
  usage_available?: boolean;
  provider_delivery_available?: boolean;
};

const EVENTS: EventType[] = [
  'appointment_confirmation',
  'appointment_reminder',
  'appointment_updated',
  'appointment_cancelled',
  'waitlist_rejected',
];

const LABELS = {
  he: {
    title: 'הודעות ללקוחות',
    description: 'בחרו אם להפעיל הודעות SMS לכל סוג הודעה. הזמינות והמכסה נקבעות על ידי מנהל הפלטפורמה.',
    appointment_reminder: 'תזכורת לפני התור',
    reminderLead: 'זמן לפני התור (בדקות)',
    saveLead: 'שמירת זמן התזכורת',
    appointment_confirmation: 'אישור קביעת תור',
    appointment_updated: 'עדכון תור על ידי העסק',
    appointment_cancelled: 'ביטול תור',
    waitlist_rejected: 'דחיית בקשה ברשימת המתנה',
    off: 'כבוי',
    sms: 'SMS',
    unavailable: 'ממתין להפעלה ולהקצאת מכסה על ידי מנהל הפלטפורמה',
    noQuota: 'אין מכסה זמינה לערוץ זה',
    noSubscription: 'הערוץ אינו זמין כרגע במסגרת המנוי',
    usageTitle: 'מכסה ושימוש חודשי',
    period: 'תקופת דיווח',
    quota: 'מכסה חודשית',
    accepted: 'הודעות שהתקבלו אצל הספק',
    used: 'יחידות שנצרכו מהמכסה',
    remaining: 'יתרה זמינה',
    reportNote: 'הנתונים כוללים רק הודעות שאושרו על ידי ספק התקשורת ויחידות מכסה שנצרכו בפועל. הודעות שנחסמו או שפג תוקפן, וניסיונות שלא אושרו, אינן נכללות.',
    noProvider: 'אין כרגע ספק תקשורת מחובר. לכן לא נשלחות הודעות SMS בפועל; ההגדרות נשמרות והבדיקות הפנימיות אינן מגיעות ללקוחות.',
    usageUnavailable: 'נתוני השימוש החודשי אינם זמינים כרגע.',
    saved: 'ההגדרות נשמרו',
    saveFailed: 'לא ניתן לשמור את ההגדרות',
    loadFailed: 'לא ניתן לטעון את הגדרות ההודעות',
    loading: 'טוען הגדרות…',
  },
  en: {
    title: 'Customer messages',
    description: 'Choose whether to enable SMS for each message type. SMS availability and quota are assigned to the business.',
    appointment_reminder: 'Appointment reminder',
    reminderLead: 'Time before appointment (minutes)',
    saveLead: 'Save reminder time',
    appointment_confirmation: 'Appointment confirmation',
    appointment_updated: 'Business-initiated appointment update',
    appointment_cancelled: 'Appointment cancellation',
    waitlist_rejected: 'Waitlist request rejection',
    off: 'Off',
    sms: 'SMS',
    unavailable: 'Waiting for platform administrator approval and quota allocation',
    noQuota: 'No quota is available for this channel',
    noSubscription: 'This channel is not currently available under the subscription',
    usageTitle: 'Monthly quota and usage',
    period: 'Reporting period',
    quota: 'Monthly quota',
    accepted: 'Messages accepted by provider',
    used: 'Quota units consumed',
    remaining: 'Available balance',
    reportNote: 'This report includes only messages accepted by the communications provider and quota units actually consumed. Blocked or expired messages and unaccepted attempts are excluded.',
    noProvider: 'No communications provider is connected yet. SMS messages are not sent to customers; settings are saved and internal tests do not reach customers.',
    usageUnavailable: 'Monthly usage data is currently unavailable.',
    saved: 'Settings saved',
    saveFailed: 'Could not save settings',
    loadFailed: 'Could not load message settings',
    loading: 'Loading settings…',
  },
  ru: {
    title: 'Сообщения клиентам',
    description: 'Выберите, включать ли SMS для каждого типа сообщения. Доступность и квоты назначаются бизнесу.',
    appointment_reminder: 'Напоминание о записи',
    reminderLead: 'Время до записи (в минутах)',
    saveLead: 'Сохранить время',
    appointment_confirmation: 'Подтверждение записи',
    appointment_updated: 'Изменение записи со стороны бизнеса',
    appointment_cancelled: 'Отмена записи',
    waitlist_rejected: 'Отклонение заявки из списка ожидания',
    off: 'Выключено',
    sms: 'SMS',
    unavailable: 'Ожидается разрешение администратора платформы и выделение квоты',
    noQuota: 'Для этого канала нет доступной квоты',
    noSubscription: 'Канал сейчас недоступен в рамках подписки',
    usageTitle: 'Месячная квота и использование',
    period: 'Отчётный период',
    quota: 'Месячная квота',
    accepted: 'Сообщения, принятые провайдером',
    used: 'Использовано единиц квоты',
    remaining: 'Доступный остаток',
    reportNote: 'В отчёте отображаются только сообщения, принятые провайдером, и фактически использованные единицы квоты. Заблокированные или просроченные сообщения и неподтверждённые попытки не учитываются.',
    noProvider: 'Поставщик сообщений пока не подключён. SMS клиентам фактически не отправляются; настройки сохраняются, внутренние тесты не доходят до клиентов.',
    usageUnavailable: 'Данные об использовании за месяц сейчас недоступны.',
    saved: 'Настройки сохранены',
    saveFailed: 'Не удалось сохранить настройки',
    loadFailed: 'Не удалось загрузить настройки сообщений',
    loading: 'Загрузка настроек…',
  },
} as const;

function formatReportingDate(value: string, language: string): string {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return value.slice(0, 10);
  const locale = language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-GB';
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jerusalem' })
    .format(new Date(Date.UTC(year, month - 1, day, 12)));
}

export default function CommunicationSettingsPanel({ token }: { token: string }) {
  const { language } = usePlatformLanguage();
  const t = LABELS[language as keyof typeof LABELS] ?? LABELS.he;
  const [data, setData] = useState<CommunicationSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingEvent, setSavingEvent] = useState<EventType | null>(null);
  const [message, setMessage] = useState('');
  const [leadMinutes, setLeadMinutes] = useState('120');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    mcall<CommunicationSettings>(token, 'communication/settings')
      .then((result) => { if (!cancelled) { setData(result); setLeadMinutes(String(result.reminder_lead_minutes ?? 120)); } })
      .catch(() => { if (!cancelled) setMessage(t.loadFailed); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [token, t.loadFailed]);

  async function update(eventType: EventType, channel: Channel | null) {
    if (!data || savingEvent) return;
    if (channel && !data.channels[channel].available) return;
    const previous = data;
    setSavingEvent(eventType);
    setMessage('');
    setData({
      ...data,
      preferences: { ...data.preferences, [eventType]: channel },
    });
    try {
      await mcall(token, 'communication/settings', {
        method: 'PATCH',
        body: JSON.stringify({ event_type: eventType, channel }),
      });
      setMessage(t.saved);
    } catch {
      setData(previous);
      setMessage(t.saveFailed);
    } finally {
      setSavingEvent(null);
    }
  }

  async function saveReminderLead() {
    if (!data || savingEvent) return;
    const minutes = Number(leadMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
      setMessage(t.saveFailed);
      return;
    }
    setSavingEvent('appointment_reminder');
    setMessage('');
    try {
      await mcall(token, 'communication/settings', {
        method: 'PATCH',
        body: JSON.stringify({ event_type: 'appointment_reminder', channel: data.preferences.appointment_reminder, reminder_lead_minutes: minutes }),
      });
      setData({ ...data, reminder_lead_minutes: minutes });
      setMessage(t.saved);
    } catch { setMessage(t.saveFailed); }
    finally { setSavingEvent(null); }
  }


  return (
    <section className="space-y-4 rounded-2xl border border-ink/10 bg-white p-4 sm:p-5">
      <div>
        <p className="text-xs font-bold tracking-wide text-primary">SMS</p>
        <h2 className="mt-1 text-xl font-bold text-ink">{t.title}</h2>
        <p className="mt-2 text-sm leading-6 text-ink/60">{t.description}</p>
      </div>

      {data && data.channels.sms.entitled && data.channels.sms.monthly_quota > 0 && (
        <div className="rounded-xl border border-ink/10 bg-surface p-3">
          <h3 className="text-sm font-bold">{t.usageTitle}</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {(['sms'] as Channel[]).filter((channel) => data.channels[channel].entitled && data.channels[channel].monthly_quota > 0).map((channel) => {
              const usage = data.channels[channel];
              return (
                <div key={channel} className="rounded-lg border border-ink/10 bg-white p-3">
                  <p className="text-sm font-bold">{t[channel]}</p>
                  <p className="mt-1 text-xs text-ink/55">{t.period}: {formatReportingDate(usage.period_start, language)} – {formatReportingDate(usage.period_end, language)}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                    <div className="rounded-lg border border-ink/10 bg-surface p-3"><span className="block text-xs text-ink/55">{t.quota}</span><strong className="mt-1 block text-lg tabular-nums">{usage.monthly_quota.toLocaleString()}</strong></div>
                    <div className="rounded-lg border border-primary/25 bg-primary/5 p-3"><span className="block text-xs font-semibold text-primary">{t.remaining}</span><strong className="mt-1 block text-xl tabular-nums text-primary">{usage.remaining_units.toLocaleString()}</strong></div>
                    <div className="rounded-lg border border-ink/10 bg-surface p-3"><span className="block text-xs text-ink/55">{t.accepted}</span><strong className="mt-1 block text-lg tabular-nums">{usage.provider_accepted_count.toLocaleString()}</strong></div>
                    <div className="rounded-lg border border-ink/10 bg-surface p-3"><span className="block text-xs text-ink/55">{t.used}</span><strong className="mt-1 block text-lg tabular-nums">{usage.provider_quota_units_used.toLocaleString()}</strong></div>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs leading-5 text-ink/60">{t.reportNote}</p>
          {data.provider_delivery_available === false && <p className="mt-2 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-900">{t.noProvider}</p>}
          {data.usage_available === false && <p className="mt-2 text-xs leading-5 text-amber-800">{t.usageUnavailable}</p>}
        </div>
      )}

      {loading ? (
        <p role="status" className="text-sm text-ink/60">{t.loading}</p>
      ) : !data ? (
        <p role="alert" className="text-sm text-red-700">{message || t.loadFailed}</p>
      ) : (
        <div className="space-y-3">
          {EVENTS.map((eventType) => (
            <div key={eventType} className="rounded-xl border border-ink/10 p-3">
              <p className="text-sm font-semibold text-ink">{t[eventType]}</p>
              {eventType === 'appointment_reminder' && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="text-sm">{t.reminderLead} <input type="number" min={1} max={10080} step={1} value={leadMinutes} onChange={(e) => setLeadMinutes(e.target.value)} className="w-24 rounded border px-2 py-1" /></label>
                  <button type="button" disabled={savingEvent !== null} onClick={() => void saveReminderLead()} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">{t.saveLead}</button>
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={savingEvent !== null}
                  aria-pressed={data.preferences[eventType] === null}
                  onClick={() => void update(eventType, null)}
                  className={`min-h-10 rounded-lg border px-3 text-sm font-semibold transition ${data.preferences[eventType] === null ? 'border-primary/40 bg-primary/5 text-primary' : 'border-ink/15 bg-white text-ink/70'} disabled:opacity-50`}>
                  {t.off}
                </button>
                {(['sms'] as Channel[]).map((channel) => {
                  const available = data.channels[channel].available;
                  const selected = data.preferences[eventType] === channel;
                  return (
                    <button key={channel} type="button" disabled={!available || savingEvent !== null}
                      aria-pressed={selected && available}
                      title={!available ? (!data.channels[channel].subscription_accessible ? t.noSubscription : data.channels[channel].entitled ? t.noQuota : t.unavailable) : t[channel]}
                      onClick={() => void update(eventType, channel)}
                      className={`min-h-10 rounded-lg border px-3 text-sm font-semibold transition ${selected && available ? 'border-primary/40 bg-primary/5 text-primary' : available ? 'border-ink/15 bg-white text-ink/70 hover:bg-ink/5' : 'cursor-not-allowed border-ink/10 bg-surface text-ink/30'} disabled:opacity-100`}>
                      {t[channel]}
                    </button>
                  );
                })}
              </div>
              {availableChannels.length === 0 && (
                <p className="mt-2 text-xs leading-5 text-ink/45">{!data.channels.sms.subscription_accessible ? t.noSubscription : data.channels.sms.entitled ? t.noQuota : t.unavailable}</p>
              )}
            </div>
          ))}
        </div>
      )}
      {message && data && <p role="status" className="text-sm text-ink/70">{message}</p>}
    </section>
  );
}
