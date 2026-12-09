'use client';

import { useCallback, useEffect, useState } from 'react';
import { mcall } from '@/lib/manageApi';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

type SmsUsage = { period_start: string; period_end: string; monthly_quota: number; simulated_units_used: number; created_count?: number; unknown_count?: number; simulated_count?: number; pending_count?: number; blocked_count?: number; failed_count?: number; provider_failed_count?: number; provider_accepted_count?: number; delivered_count?: number; cancelled_count?: number; provider_quota_units_reserved?: number; provider_quota_units_used?: number; provider_units_reserved?: number; provider_units_billed?: number; total_quota_units_used?: number; remaining_units: number; };

type SmsSettings = {
  appointment_confirmation: boolean;
  appointment_reminder: boolean;
  appointment_updated: boolean;
  appointment_cancelled: boolean;
  waitlist_rejected: boolean;
};

// Reminders stay hidden until a real scheduling + delivery workflow exists.
// Keep the API/schema field for compatibility, but do not expose an inactive control.
const VISIBLE_SMS_EVENTS = ['appointment_confirmation', 'appointment_updated', 'appointment_cancelled', 'waitlist_rejected'] as const;

const LABELS = {
  he: {
    title: 'הודעות SMS ללקוחות',
    description: 'בחרו אילו הודעות תפעוליות יוכנו ללקוחות בעקבות פעילות ביומן. כרגע כל הודעה עוברת סימולציה בלבד ואינה נשלחת ללקוח בפועל.',
    appointment_confirmation: 'אישור קביעת תור',
    appointment_reminder: 'תזכורת לתור',
    appointment_updated: 'עדכון תור על ידי העסק',
    appointment_cancelled: 'ביטול תור',
    waitlist_rejected: 'דחיית בקשה ברשימת המתנה',
    saved: 'ההגדרות נשמרו',
    failed: 'לא ניתן לשמור את ההגדרות',
    loadFailed: 'לא ניתן לטעון את הגדרות ה-SMS',
  },
  en: {
    title: 'Customer SMS messages',
    description: 'Choose which operational appointment messages are prepared for customers. Messages currently pass through simulation only and are not actually sent.',
    appointment_confirmation: 'Appointment confirmation',
    appointment_reminder: 'Appointment reminder',
    appointment_updated: 'Business-initiated appointment update',
    appointment_cancelled: 'Appointment cancellation',
    waitlist_rejected: 'Waitlist request rejection',
    saved: 'Settings saved',
    failed: 'Could not save settings',
    loadFailed: 'Could not load SMS settings',
  },
  ru: {
    title: 'SMS-сообщения клиентам',
    description: 'Выберите, какие служебные сообщения о записи будут готовиться для клиентов. Сейчас сообщения проходят только симуляцию и фактически не отправляются.',
    appointment_confirmation: 'Подтверждение записи',
    appointment_reminder: 'Напоминание о записи',
    appointment_updated: 'Изменение записи со стороны бизнеса',
    appointment_cancelled: 'Отмена записи',
    waitlist_rejected: 'Отклонение заявки из списка ожидания',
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
          <h3 className="text-sm font-bold">{language === 'he' ? 'שימוש ומכסת יחידות SMS החודשית' : language === 'ru' ? 'Месячный лимит и использование SMS' : 'Monthly SMS quota and usage'}</h3>
          <p className="mt-1 text-xs text-ink/60">{usage.period_start.slice(0, 10)} – {usage.period_end.slice(0, 10)} (UTC)</p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'יחידות במכסה החודשית' : language === 'ru' ? 'Месячный лимит' : 'Monthly quota'}</span><strong>{usage.monthly_quota.toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'יחידות מכסה בסימולציה (כולל ממתינות)' : language === 'ru' ? 'Резерв симуляции, включая ожидающие' : 'Simulation quota held, including pending'}</span><strong>{usage.simulated_units_used.toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'יתרת יחידות' : language === 'ru' ? 'Остаток' : 'Remaining'}</span><strong>{usage.remaining_units.toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'מכסת BTime ששוריינה לספק' : language === 'ru' ? 'Резерв квоты BTime' : 'BTime quota reserved'}</span><strong>{(usage.provider_quota_units_reserved ?? 0).toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'מכסת BTime שנצרכה מול ספק' : language === 'ru' ? 'Квота BTime использована' : 'BTime quota consumed'}</span><strong>{(usage.provider_quota_units_used ?? 0).toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'יחידות ספק שחויבו' : language === 'ru' ? 'Единицы тарификации провайдера' : 'Provider billed units'}</span><strong>{(usage.provider_units_billed ?? 0).toLocaleString()}</strong></div>
            <div><span className="block text-xs text-ink/55">{language === 'he' ? 'יחידות ספק ששוריינו' : language === 'ru' ? 'Зарезервированные единицы провайдера' : 'Provider units reserved'}</span><strong>{(usage.provider_units_reserved ?? 0).toLocaleString()}</strong></div>
          </div>
          <div className="mt-3 border-t border-ink/10 pt-3">
            <h4 className="text-xs font-bold text-ink/70">{language === 'he' ? 'מצב ההודעות החודש' : language === 'ru' ? 'Статус сообщений за месяц' : 'Message status this month'}</h4>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div><span className="block text-ink/55">{language === 'he' ? 'נוצרו' : language === 'ru' ? 'Создано' : 'Created'}</span><strong>{(usage.created_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'ממתינות לעיבוד' : language === 'ru' ? 'Ожидают обработки' : 'Pending'}</span><strong>{(usage.pending_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'תוצאה לא ידועה — דורשת בירור' : language === 'ru' ? 'Неизвестный результат — требуется проверка' : 'Unknown outcome — requires review'}</span><strong>{(usage.unknown_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'הושלמו בסימולציה' : language === 'ru' ? 'Симуляция завершена' : 'Simulated'}</span><strong>{(usage.simulated_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'נחסמו' : language === 'ru' ? 'Заблокировано' : 'Blocked'}</span><strong>{(usage.blocked_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'נכשלו' : language === 'ru' ? 'Ошибки' : 'Failed'}</span><strong>{(usage.failed_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'בוטלו/הוחלפו' : language === 'ru' ? 'Отменено/заменено' : 'Cancelled/superseded'}</span><strong>{(usage.cancelled_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'התקבלו אצל ספק' : language === 'ru' ? 'Принято провайдером' : 'Provider accepted'}</span><strong>{(usage.provider_accepted_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'אושרו כנמסרות' : language === 'ru' ? 'Подтверждена доставка' : 'Delivered'}</span><strong>{(usage.delivered_count ?? 0).toLocaleString()}</strong></div>
              <div><span className="block text-ink/55">{language === 'he' ? 'נדחו/נכשלו אצל ספק' : language === 'ru' ? 'Отклонено провайдером' : 'Provider failed/rejected'}</span><strong>{(usage.provider_failed_count ?? 0).toLocaleString()}</strong></div>
            </div>
          </div>
          <p className="mt-2 text-xs leading-5 text-ink/60">
            {language === 'he' ? 'יחידות הסימולציה משוריינות בעת יצירת ההודעה ונספרות במכסה כל עוד היא ממתינה; אם ההודעה נחסמת או נכשלת, היחידות משתחררות. לאחר השלמת הסימולציה הן נשארות בשימוש המדומה. אין כאן שליחה בפועל או חיוב ספק.' : language === 'ru' ? 'Симуляции расходуют тестовый лимит, но не отправляются клиентам и не тарифицируются провайдером.' : 'Simulations consume the simulated quota, but are not sent to customers or billed by a provider.'}
          </p>
          <p className="mt-1 text-xs text-ink/60">{language === 'he' ? 'מצב סימולציה פעיל — אין חיבור לספק SMS.' : language === 'ru' ? 'Активен режим симуляции — SMS-провайдер не подключен.' : 'Simulation mode is active — no SMS provider is connected.'}</p>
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
