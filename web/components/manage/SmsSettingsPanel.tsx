'use client';

import { useCallback, useEffect, useState } from 'react';
import { mcall } from '@/lib/manageApi';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

type SmsUsage = { period_start: string; period_end: string; monthly_quota: number; actual_units_used: number; remaining_units: number; preview_count: number; };

type SmsSettings = {
  appointment_confirmation: boolean;
  appointment_reminder: boolean;
  appointment_updated: boolean;
  appointment_cancelled: boolean;
};

// Reminders stay hidden until a real scheduling + delivery workflow exists.
// Keep the API/schema field for compatibility, but do not expose an inactive control.
const VISIBLE_SMS_EVENTS = ['appointment_confirmation', 'appointment_updated', 'appointment_cancelled'] as const;

const LABELS = {
  he: {
    title: 'הודעות SMS ללקוחות',
    description: 'בחרו אילו הודעות תפעוליות יוכנו ללקוחות בעקבות פעילות ביומן. בשלב זה ההודעות נשמרות לתצוגה בלבד ולא נשלחות בפועל.',
    appointment_confirmation: 'אישור קביעת תור',
    appointment_reminder: 'תזכורת לתור',
    appointment_updated: 'עדכון או שינוי תור',
    appointment_cancelled: 'ביטול תור',
    saved: 'ההגדרות נשמרו',
    failed: 'לא ניתן לשמור את ההגדרות',
    loadFailed: 'לא ניתן לטעון את הגדרות ה-SMS',
  },
  en: {
    title: 'Customer SMS messages',
    description: 'Choose which operational appointment messages are prepared for customers. Messages are currently stored as previews only and are not sent.',
    appointment_confirmation: 'Appointment confirmation',
    appointment_reminder: 'Appointment reminder',
    appointment_updated: 'Appointment update or change',
    appointment_cancelled: 'Appointment cancellation',
    saved: 'Settings saved',
    failed: 'Could not save settings',
    loadFailed: 'Could not load SMS settings',
  },
  ru: {
    title: 'SMS-сообщения клиентам',
    description: 'Выберите, какие служебные сообщения о записи будут готовиться для клиентов. Сейчас сообщения сохраняются только как предварительный просмотр и не отправляются.',
    appointment_confirmation: 'Подтверждение записи',
    appointment_reminder: 'Напоминание о записи',
    appointment_updated: 'Изменение записи',
    appointment_cancelled: 'Отмена записи',
    saved: 'Настройки сохранены',
    failed: 'Не удалось сохранить настройки',
    loadFailed: 'Не удалось загрузить настройки SMS',
  },
} as const;

export default function SmsSettingsPanel({ token }: { token: string }) {
  const { language } = usePlatformLanguage();
  const t = LABELS[language as keyof typeof LABELS] ?? LABELS.he;
  const [settings, setSettings] = useState<SmsSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [usage, setUsage] = useState<SmsUsage | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await mcall<{ settings: SmsSettings }>(token, 'sms/settings');
      setSettings(result.settings);
    } catch {
      setMessage(t.loadFailed);
    }
  }, [token, t.loadFailed]);

  useEffect(() => { void load(); mcall<SmsUsage>(token, 'sms/usage').then(setUsage).catch(() => setUsage(null)); }, [load, token]);

  async function update(field: keyof SmsSettings, checked: boolean) {
    if (!settings || saving) return;
    setSaving(true);
    setMessage('');
    const previous = settings;
    setSettings({ ...settings, [field]: checked });
    try {
      const result = await mcall<{ settings: SmsSettings }>(token, 'sms/settings', {
        method: 'PATCH',
        body: JSON.stringify({ [field]: checked }),
      });
      setSettings(result.settings);
      setMessage(t.saved);
    } catch {
      setSettings(previous);
      setMessage(t.failed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 rounded-2xl border border-ink/10 bg-white p-4 sm:p-5">
      <div>
        <p className="text-xs font-bold tracking-wide text-primary">SMS</p>
        <h2 className="mt-1 text-xl font-bold text-ink">{t.title}</h2>
        <p className="mt-2 text-sm leading-6 text-ink/60">{t.description}</p>
      </div>
      {usage && (
        <div className="rounded-xl border border-ink/10 bg-surface p-3">
          <h3 className="text-sm font-bold">{language === 'he' ? 'שימוש ומכסת SMS החודשית' : language === 'ru' ? 'Месячный лимит и использование SMS' : 'Monthly SMS quota and usage'}</h3>
          <p className="mt-1 text-xs text-ink/60">{usage.period_start.slice(0, 10)} – {usage.period_end.slice(0, 10)} (UTC)</p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'מכסה חודשית' : language === 'ru' ? 'Месячный лимит' : 'Monthly quota'}</span><strong>{usage.monthly_quota.toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'נוצל בפועל' : language === 'ru' ? 'Использовано' : 'Actually used'}</span><strong>{usage.actual_units_used.toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'יתרה' : language === 'ru' ? 'Остаток' : 'Remaining'}</span><strong>{usage.remaining_units.toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'תצוגות בלבד' : language === 'ru' ? 'Предпросмотры' : 'Previews only'}</span><strong>{usage.preview_count.toLocaleString()}</strong></div>
          </div>
          <p className="mt-2 text-xs leading-5 text-ink/60">
            {language === 'he' ? 'תצוגות אינן נשלחות ואינן צורכות מהמכסה.' : language === 'ru' ? 'Предпросмотры не отправляются и не расходуют лимит.' : 'Previews are not sent and do not use the quota.'}
          </p>
          <p className="mt-1 text-xs text-ink/60">{language === 'he' ? 'ההודעות עדיין במצב Dry Run ואינן נשלחות לספק.' : language === 'ru' ? 'Сообщения пока находятся в режиме Dry Run и не отправляются провайдеру.' : 'Messages are still in Dry Run and are not sent to a provider.'}</p>
        </div>
      )}
      {!settings ? (
        <p role="status" className="text-sm text-ink/60">{message || '…'}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {VISIBLE_SMS_EVENTS.map((field) => (
            <label key={field} className="flex items-start gap-3 rounded-xl border border-ink/10 p-3">
              <input type="checkbox" checked={settings[field]} disabled={saving}
                onChange={(event) => void update(field, event.target.checked)}
                className="mt-1 h-4 w-4 accent-primary" />
              <span className="text-sm font-semibold">{t[field]}</span>
            </label>
          ))}
        </div>
      )}
      {message && settings && <p role="status" className="text-sm text-ink/70">{message}</p>}
    </section>
  );
}
