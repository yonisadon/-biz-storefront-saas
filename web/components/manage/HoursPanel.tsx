'use client';

import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

import { useState } from 'react';
import { DAYS } from '@/lib/labels';
import { mcallWithTimeout } from '@/lib/manageApi';
import type { ManageBusiness } from '@/lib/types';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

type Range = { open: string; close: string };
type Day = 'closed' | Range[];

const work: Day = [{ open: '09:00', close: '17:00' }];
const DEFAULT: Record<string, Day> = {
  sun: work, mon: work, tue: work, wed: work, thu: work, fri: 'closed', sat: 'closed',
};

export default function HoursPanel({ token, biz, onSaved }: {
  token: string; biz: ManageBusiness; onSaved: (b: ManageBusiness) => void;
}) {
  const { t, language } = usePlatformLanguage();
  const dayLabels: Record<string, string> = { sun: t('daySun'), mon: t('dayMon'), tue: t('dayTue'), wed: t('dayWed'), thu: t('dayThu'), fri: t('dayFri'), sat: t('daySat') };
  const oh = biz.config.opening_hours ?? {};
  const [days, setDays] = useState<Record<string, Day>>(oh.days ?? DEFAULT);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const setDay = (k: string, d: Day) => setDays((s) => ({ ...s, [k]: d }));
  const setRange = (k: string, i: number, patch: Partial<Range>) => {
    const d = days[k];
    if (d === 'closed') return;
    setDay(k, d.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  };

  function validate(): string | null {
    for (const [k] of DAYS) {
      const label = dayLabels[k] ?? k;
      const d = days[k];
      if (!d || d === 'closed') continue;
      const sorted = [...d].sort((a, b) => a.open.localeCompare(b.open));
      for (let i = 0; i < sorted.length; i++) {
        const r = sorted[i];
        if (!r.open || !r.close || r.open >= r.close) return `${label}: ${t('nightShiftUnsupported')}`;
        if (i > 0 && sorted[i - 1].close > r.open) return `${label}: ${t('timeRangesOverlap')}`;
      }
    }
    return null;
  }

  async function save() {
    const problem = validate();
    if (problem) return setMsg({ ok: false, text: problem });
    setBusy(true); setMsg(null);
    try {
      const saved = await mcallWithTimeout<Partial<ManageBusiness> & { warnings?: { future_reserved_appointments: number } }>(token, 'business', {
        method: 'PATCH',
        body: JSON.stringify({
          // Preserve other opening-hours settings while updating days.
          config: {
            opening_hours: {
              ...oh,
              days,
            },
          },
        }),
      });
      onSaved({ ...biz, ...saved });
      const count = saved.warnings?.future_reserved_appointments ?? 0;
      setMsg({ ok: true, text: count > 0
        ? `${t('hoursSavedWithBookings')} (${count})`
        : t('hoursSaved') });
    } catch { setMsg({ ok: false, text: t('businessSaveFailed') }); }
    finally { setBusy(false); }
  }

  const time = 'w-[108px] rounded-md border border-gray-300 bg-white px-1.5 py-1 text-sm';

  return (
    <section aria-label={t("hoursTitle")} className="rounded-xl border border-ink/15 bg-white p-3 sm:p-4">
      <h2 className="text-lg font-bold">{t("hoursTitle")}</h2>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {DAYS.map(([k]) => {
          const label = dayLabels[k] ?? k;
          const d = days[k] ?? 'closed';
          const open = d !== 'closed';
          return (
            <div key={k} className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border border-gray-100 px-3 py-2">
              <label className="flex w-24 shrink-0 items-center gap-2 font-medium">
                <input type="checkbox" checked={open}
                  onChange={(e) => setDay(k, e.target.checked ? [{ open: '09:00', close: '17:00' }] : 'closed')} />
                {label}
              </label>
              {open ? (
                <div className="min-w-0 flex-1 space-y-1.5">
                  {d.map((r, i) => (
                    <div key={i} className="flex items-center gap-2" dir="ltr">
                      <input type="time" lang={language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-GB'} dir="ltr" className={time} value={r.open} aria-label={`${label}: ${t("openingTime")}`}
                        onChange={(e) => setRange(k, i, { open: e.target.value })} />
                      <span>–</span>
                      <input type="time" lang={language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-GB'} dir="ltr" className={time} value={r.close} aria-label={`${label}: ${t("closingTime")}`}
                        onChange={(e) => setRange(k, i, { close: e.target.value })} />
                      {d.length > 1 && (
                        <button type="button" aria-label={t("removeRange")} className="px-2 text-lg text-red-700"
                          onClick={() => setDay(k, d.filter((_, idx) => idx !== i))}>×</button>
                      )}
                    </div>
                  ))}
                  {d.length < 3 && (
                    <button type="button" className="text-sm underline"
                      onClick={() => setDay(k, [...d, { open: '16:00', close: '20:00' }])}>+ {t("addTimeRange")}</button>
                  )}
                </div>
              ) : <span className="text-gray-500">{t("closed")}</span>}
            </div>
          );
        })}
      </div>

      {msg && <BTimeFeedbackToast message={msg.text} variant={msg.ok ? 'success' : 'error'} dismissLabel={language === 'he' ? 'סגירת הודעה' : language === 'ru' ? 'Закрыть сообщение' : 'Dismiss message'} onDismiss={() => setMsg(null)} />}
      <button type="button" onClick={save} disabled={busy}
        className="seller-sticky-save mt-3 rounded-full bg-gray-900 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
        {busy ? t('saving') : t('save')}
      </button>
    </section>
  );
}