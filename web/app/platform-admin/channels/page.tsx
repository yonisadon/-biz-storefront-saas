'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type Channel = 'push' | 'sms' | 'whatsapp';
type PlanCode = 'standard' | 'plus';
type PlanLimit = {
  plan_code: PlanCode;
  channel: 'sms' | 'whatsapp';
  enabled: boolean;
  monthly_limit: number | null;
  updated_at: string | null;
};
type BusinessEntitlement = {
  id: string;
  name: string;
  slug: string;
  status: string;
  plan_code: PlanCode;
  communication_accessible: boolean;
  push_enabled: boolean;
  sms_enabled: boolean;
  whatsapp_enabled: boolean;
  sms_plan_enabled: boolean;
  sms_monthly_limit: number | null;
  sms_base_monthly_limit: number | null;
  sms_adjustments: number | null;
  whatsapp_plan_enabled: boolean;
  whatsapp_monthly_limit: number | null;
};
type UsageChannel = {
  channel: 'sms' | 'whatsapp';
  preview_count: number;
  blocked_count: number;
  preview_sms_units: number;
};
type CommunicationUsage = {
  available?: boolean;
  reason?: string;
  period_start?: string;
  period_end?: string;
  timezone?: string;
  mode?: 'dry_run';
  provider_delivery_available?: boolean;
  provider_delivered_count?: number;
  provider_billed_units?: number;
  channels?: UsageChannel[];
};

const channelLabels: Record<Channel, string> = { push: 'Push', sms: 'SMS', whatsapp: 'WhatsApp' };
const planLabels: Record<PlanCode, string> = { standard: 'Standard', plus: 'Plus' };

export default function ChannelEntitlementsPage() {
  const [businesses, setBusinesses] = useState<BusinessEntitlement[]>([]);
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const pageSize = 50;
  const [limitDrafts, setLimitDrafts] = useState<Record<string, { enabled: boolean; monthlyLimit: string }>>({});
  const [usage, setUsage] = useState<Record<string, CommunicationUsage>>({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savingPlanKey, setSavingPlanKey] = useState<string | null>(null);
  const [usageLoadingId, setUsageLoadingId] = useState<string | null>(null);
  const [allowanceBusinessId, setAllowanceBusinessId] = useState<string | null>(null);
  const [allowanceDraft, setAllowanceDraft] = useState({ channel: 'sms' as 'sms' | 'whatsapp', entry_type: 'complimentary_grant' as 'complimentary_grant' | 'paid_addon' | 'adjustment', quantity_delta: '', note: '', reference: '' });
  const [allowanceEntries, setAllowanceEntries] = useState<Record<string, Array<{ channel: string; entry_type: string; quantity_delta: number; note: string | null; reference: string | null }>>>({});
  const [allowanceSaving, setAllowanceSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const planKey = (plan: PlanCode, channel: 'sms' | 'whatsapp') => plan + ':' + channel;

  const load = useCallback(async (pageNumber: number) => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/channel-entitlements?page=' + pageNumber, { cache: 'no-store', credentials: 'same-origin' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לטעון את הרשאות הערוצים.');
      const limits = (data?.plan_limits ?? []) as PlanLimit[];
      setBusinesses((data?.businesses ?? []) as BusinessEntitlement[]);
      setTotalCount(Number(data?.total_count ?? 0));
      setLimitDrafts(Object.fromEntries(limits.map((item) => [
        planKey(item.plan_code, item.channel),
        { enabled: item.enabled, monthlyLimit: item.monthly_limit == null ? '' : String(item.monthly_limit) },
      ])));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינת הרשאות הערוצים נכשלה.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(page); }, [load, page]);

  async function setEntitlement(business: BusinessEntitlement, channel: Channel, enabled: boolean) {
    setSavingId(business.id + ':' + channel);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/businesses/' + business.id + '/channel-entitlements', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ channel, enabled }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'עדכון הרשאת ' + channelLabels[channel] + ' נכשל.');
      setBusinesses((current) => current.map((item) => item.id !== business.id ? item : {
        ...item,
        push_enabled: channel === 'push' ? enabled : item.push_enabled,
        sms_enabled: channel === 'sms' ? enabled : item.sms_enabled,
        whatsapp_enabled: channel === 'whatsapp' ? enabled : item.whatsapp_enabled,
      }));
      setMessage('הרשאת ' + channelLabels[channel] + ' עודכנה עבור ' + business.name + '.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'עדכון ההרשאה נכשל.');
    } finally {
      setSavingId(null);
    }
  }

  async function savePlanLimit(plan: PlanCode, channel: 'sms' | 'whatsapp') {
    const key = planKey(plan, channel);
    const draft = limitDrafts[key] ?? { enabled: false, monthlyLimit: '' };
    const limit = draft.monthlyLimit.trim() === '' ? null : Number(draft.monthlyLimit);
    if ((limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 1000000)) || (draft.enabled && limit === null)) {
      setError('מכסה, אם הוזנה, חייבת להיות מספר שלם בין 1 ל־1,000,000; ערוץ פעיל מחייב מכסה.');
      return;
    }
    setSavingPlanKey(key);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-plan-limits', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ plan_code: plan, channel, enabled: draft.enabled, monthly_limit: limit }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'שמירת המכסה נכשלה.');
      setMessage('המכסה עודכנה לחבילת ' + planLabels[plan] + ' — ' + channelLabels[channel] + '.');
      await load(page);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירת המכסה נכשלה.');
    } finally {
      setSavingPlanKey(null);
    }
  }

  async function loadAllowances(business: BusinessEntitlement) {
    setAllowanceBusinessId(business.id);
    // Open the allowance ledger and its usage/balance together for one business view.
    void loadUsage(business);
    setError('');
    try {
      const response = await fetch('/api/admin/businesses/' + business.id + '/communication-allowances', { cache: 'no-store', credentials: 'same-origin' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לטעון התאמות מכסה.');
      setAllowanceEntries((current) => ({ ...current, [business.id]: data?.entries ?? [] }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינת התאמות המכסה נכשלה.');
    }
  }

  async function saveAllowance(business: BusinessEntitlement) {
    const quantity = Number(allowanceDraft.quantity_delta);
    if (!Number.isInteger(quantity) || quantity === 0 || Math.abs(quantity) > 1000000 ||
        (allowanceDraft.entry_type !== 'adjustment' && quantity < 1)) {
      setError('יש להזין כמות שלמה תקינה. מענק ותוספת בתשלום חייבים להיות חיוביים.');
      return;
    }
    if (allowanceDraft.entry_type === 'adjustment' && !allowanceDraft.note.trim()) {
      setError('יש להזין סיבה להתאמה ידנית.');
      return;
    }
    setAllowanceSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/businesses/' + business.id + '/communication-allowances', {
        method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ ...allowanceDraft, quantity_delta: quantity }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'שמירת התאמת המכסה נכשלה.');
      setMessage('התאמת המכסה נשמרה עבור ' + business.name + '.');
      setAllowanceDraft((current) => ({ ...current, quantity_delta: '', note: '', reference: '' }));
      await loadAllowances(business);
      await load(page);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירת התאמת המכסה נכשלה.');
    } finally {
      setAllowanceSaving(false);
    }
  }

  async function loadUsage(business: BusinessEntitlement) {
    setUsageLoadingId(business.id);
    setError('');
    try {
      const response = await fetch('/api/admin/businesses/' + business.id + '/communication-usage', {
        cache: 'no-store', credentials: 'same-origin',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לטעון נתוני שימוש.');
      setUsage((current) => ({ ...current, [business.id]: data as CommunicationUsage }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינת נתוני השימוש נכשלה.');
    } finally {
      setUsageLoadingId(null);
    }
  }

  function usageSummary(business: BusinessEntitlement, channel: 'sms' | 'whatsapp') {
    const current = usage[business.id];
    if (!current?.available && current?.reason) return <p className="mt-2 text-xs text-amber-800">סכימת התקשורת עדיין לא הוחלה בעסק הזה.</p>;
    const item = current?.channels?.find((row) => row.channel === channel);
    const previews = item?.preview_count ?? 0;
    const blocked = item?.blocked_count ?? 0;
    const limit = channel === 'sms' ? business.sms_monthly_limit : business.whatsapp_monthly_limit;
    const planEnabled = channel === 'sms' ? business.sms_plan_enabled : business.whatsapp_plan_enabled;
    const consumed = channel === 'sms' ? (current?.provider_billed_units ?? 0) : (current?.provider_delivered_count ?? 0);
    const remaining = limit == null ? null : Math.max(0, limit - consumed);
    return (
      <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-3"><span className="block text-slate-500">מכסה חודשית זמינה</span><strong className="text-base">{planEnabled && limit != null ? limit.toLocaleString('he-IL') : 'לא מוגדרת'}</strong></div>
        {channel === 'sms' && <div className="rounded-lg bg-slate-50 p-3"><span className="block text-slate-500">מכסת חבילה</span><strong>{(business.sms_base_monthly_limit ?? 0).toLocaleString('he-IL')}</strong><span className="mt-1 block text-slate-500">התאמות עסקיות: {(business.sms_adjustments ?? 0) > 0 ? '+' : ''}{(business.sms_adjustments ?? 0).toLocaleString('he-IL')}</span></div>}
        <div className="rounded-lg border border-slate-200 bg-white p-3"><span className="block text-slate-500">נוצל בפועל אצל הספק</span><strong className="text-base">{consumed.toLocaleString('he-IL')}</strong></div>
        <div className="rounded-lg border border-slate-200 bg-white p-3"><span className="block text-slate-500">יתרה זמינה</span><strong className="text-base">{planEnabled && remaining != null ? remaining.toLocaleString('he-IL') : '—'}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">תצוגות Dry Run — לא נשלחו</span><strong>{previews}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">נחסמו בגלל אורך</span><strong>{blocked}</strong></div>
        {channel === 'sms' && <p className="text-slate-500 sm:col-span-2">יחידות SMS משוערות בתצוגות: {item?.preview_sms_units ?? 0}. הן אינן נחשבות לניצול מכסה ולא נשלחו בפועל.</p>}
      </div>
    );
  }

  return (
    <main dir="rtl" className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-blue-700">ניהול פלטפורמה</p>
            <h1 className="mt-1 text-2xl font-bold">ערוצי תקשורת, מכסות ושימוש</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">מגדירים אילו ערוצים כל חבילה כוללת, מה המכסה החודשית, ולאילו עסקים ניתנה הרשאה. העדפת המוכר בתוך העסק אינה יכולה לעקוף הרשאת פלטפורמה.</p>
          </div>
          <Link href="/platform-admin" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">חזרה לניהול הפלטפורמה</Link>
        </div>

        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-bold">מכסות לפי חבילה</h2>
          <p className="mt-1 text-xs leading-5 text-slate-600">אין ערכי ברירת מחדל מסחריים. ערוץ נשאר חסום עד שמגדירים לו מכסה ומפעילים אותו. המכסה היא יחידות חודשיות לעסק.</p>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {(['standard', 'plus'] as const).map((plan) => (
              <div key={plan} className="rounded-xl border border-slate-200 p-3">
                <h3 className="font-semibold">חבילת {planLabels[plan]}</h3>
                {(['sms', 'whatsapp'] as const).map((channel) => {
                  const key = planKey(plan, channel);
                  const draft = limitDrafts[key] ?? { enabled: false, monthlyLimit: '' };
                  return (
                    <div key={channel} className="mt-3 rounded-lg bg-slate-50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">{channelLabels[channel]}</span>
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={draft.enabled}
                            onChange={(event) => setLimitDrafts((current) => ({ ...current, [key]: { ...draft, enabled: event.target.checked } }))} />
                          זמין בחבילה
                        </label>
                      </div>
                      <label className="mt-2 block text-xs text-slate-600">מכסה חודשית (יחידות)
                        <input type="number" min="1" max="1000000" step="1" value={draft.monthlyLimit}
                          onChange={(event) => setLimitDrafts((current) => ({ ...current, [key]: { ...draft, monthlyLimit: event.target.value } }))}
                          className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                      <button type="button" disabled={savingPlanKey === key} onClick={() => void savePlanLimit(plan, channel)}
                        className="mt-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                        {savingPlanKey === key ? 'שומר…' : 'שמירת הגדרה'}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </section>

        <section className="mb-6 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-950">
          <strong>מצב נוכחי: Dry Run בלבד.</strong> אין שליחה לספק ואין חיוב אמיתי. נתוני השימוש להלן מציגים יצירת תצוגות והודעות שנחסמו בלבד; שליחות וחיובי ספק בפועל הם 0 עד לחיבור ואישור ספק.
        </section>

        {error && <p role="alert" className="mb-3 rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {message && <p role="status" className="mb-3 rounded-xl bg-green-50 p-3 text-sm text-green-900">{message}</p>}
        {loading ? <p role="status" className="rounded-xl bg-white p-5 text-sm text-slate-600">טוען עסקים…</p> : (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-bold">הרשאות ושימוש לפי עסק ({totalCount})</h2>
              <button type="button" onClick={() => void load(page)} className="text-sm font-semibold text-blue-700 underline">רענון</button>
            </div>
            {businesses.map((business) => (
              <article key={business.id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold">{business.name}</p>
                    <p className="mt-1 text-xs text-slate-500" dir="ltr">/{business.slug} · {business.status} · {planLabels[business.plan_code] ?? business.plan_code}</p>
                  </div>
                  <button type="button" onClick={() => void loadAllowances(business)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">
                    {allowanceBusinessId === business.id ? 'רענון תוספות מכסה' : 'ניהול תוספות מכסה'}
                  </button>
                  <button type="button" onClick={() => void loadUsage(business)} disabled={usageLoadingId === business.id}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50">
                    {usageLoadingId === business.id ? 'טוען שימוש…' : usage[business.id] ? 'רענון שימוש' : 'הצגת שימוש חודשי'}
                  </button>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  {(['push', 'sms', 'whatsapp'] as const).map((channel) => {
                    const enabled = channel === 'push' ? business.push_enabled : channel === 'sms' ? business.sms_enabled : business.whatsapp_enabled;
                    const planEnabled = channel === 'push' || (channel === 'sms' ? business.sms_plan_enabled : business.whatsapp_plan_enabled);
                    const saving = savingId === business.id + ':' + channel;
                    const channelUnavailable = channel !== 'push' && !business.communication_accessible;
                    return (
                      <label key={channel} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 p-3 text-sm">
                        <span><strong>{channelLabels[channel]}</strong><span className="mt-1 block text-xs text-slate-500">{channel === 'push' ? 'הרשאת עסק' : !business.communication_accessible ? 'העסק או המנוי אינם פעילים' : planEnabled ? 'קיימת מכסה (חבילה או תוספת)' : 'לא הוגדרה מכסה'}</span></span>
                        <input type="checkbox" checked={enabled} disabled={saving || !planEnabled || channelUnavailable}
                          onChange={(event) => void setEntitlement(business, channel, event.target.checked)} className="h-5 w-5 accent-blue-700" />
                      </label>
                    );
                  })}
                </div>
                {allowanceBusinessId === business.id && (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <h3 className="text-sm font-bold">תוספות והתאמות מכסה — החודש הנוכחי (UTC)</h3>
                    <p className="mt-1 text-xs text-slate-600">המכסה הכוללת מורכבת ממכסת החבילה ומתוספות/התאמות שמופיעות בהיסטוריה למטה. כל שורה היא שינוי נוסף ונצברת למכסה החודשית; אין כאן גבייה בפועל.</p>
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      <label className="text-xs">ערוץ
                        <select value={allowanceDraft.channel} onChange={(e) => setAllowanceDraft((v) => ({ ...v, channel: e.target.value as 'sms' | 'whatsapp' }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm">
                          <option value="sms">SMS</option><option value="whatsapp">WhatsApp</option>
                        </select>
                      </label>
                      <label className="text-xs">סוג התאמה
                        <select value={allowanceDraft.entry_type} onChange={(e) => setAllowanceDraft((v) => ({ ...v, entry_type: e.target.value as typeof v.entry_type }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm">
                          <option value="complimentary_grant">מכסה ללא תשלום</option><option value="paid_addon">תוספת בתשלום (רישום בלבד)</option><option value="adjustment">התאמה ידנית (+/-)</option>
                        </select>
                      </label>
                      <label className="text-xs">כמות יחידות (בהתאמה ידנית אפשר + או -)
                        <input type="number" required min={allowanceDraft.entry_type === 'adjustment' ? -1000000 : 1} max="1000000" step="1" placeholder="למשל 10 או -10" value={allowanceDraft.quantity_delta} onChange={(e) => setAllowanceDraft((v) => ({ ...v, quantity_delta: e.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                      <label className="text-xs">הערה / סיבת שינוי
                        <input value={allowanceDraft.note} required={allowanceDraft.entry_type === 'adjustment'} maxLength={500} onChange={(e) => setAllowanceDraft((v) => ({ ...v, note: e.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                      <label className="text-xs sm:col-span-2">אסמכתה (אופציונלי)
                        <input value={allowanceDraft.reference} maxLength={120} onChange={(e) => setAllowanceDraft((v) => ({ ...v, reference: e.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                    </div>
                    <button type="button" disabled={allowanceSaving} onClick={() => void saveAllowance(business)} className="mt-3 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{allowanceSaving ? 'שומר…' : 'שמירת התאמה'}</button>
                    <div className="mt-3 space-y-1">
                      {(allowanceEntries[business.id] ?? []).map((entry, index) => (
                        <p key={business.id + ':' + index} className="text-xs text-slate-600">{entry.channel.toUpperCase()} · {entry.entry_type === 'complimentary_grant' ? 'מענק ללא תשלום' : entry.entry_type === 'paid_addon' ? 'תוספת בתשלום' : 'התאמה ידנית'} · {entry.quantity_delta > 0 ? '+' : ''}{entry.quantity_delta} יח׳{entry.note ? ' · ' + entry.note : ''}</p>
                      ))}
                      {(allowanceEntries[business.id] ?? []).length === 0 && <p className="text-xs text-slate-500">אין התאמות מכסה לחודש הנוכחי.</p>}
                    </div>
                  </div>
                )}
                {usage[business.id] && (
                  <div className="mt-4 border-t border-slate-100 pt-3">
                    {usage[business.id].available === false ? (
                      <p className="text-xs text-amber-800">לא ניתן להציג שימוש: {usage[business.id].reason === 'tenant_schema_not_migrated' ? 'מיגרציית התקשורת עדיין לא הוחלה בעסק.' : 'הנתונים אינם זמינים.'}</p>
                    ) : (
                      <>
                        <p className="text-xs font-semibold text-slate-700">תקופה: {usage[business.id].period_start?.slice(0, 10)} עד (לא כולל) {usage[business.id].period_end?.slice(0, 10)} (UTC)</p>
                        <div className="mt-3 grid gap-4 md:grid-cols-2">
                          <div><h3 className="text-sm font-semibold">SMS</h3>{usageSummary(business, 'sms')}</div>
                          <div><h3 className="text-sm font-semibold">WhatsApp</h3>{usageSummary(business, 'whatsapp')}</div>
                        </div>
                        <p className="mt-3 text-xs text-slate-500">נשלחו בפועל: {usage[business.id].provider_delivered_count ?? 0} · יחידות שחויבו אצל ספק: {usage[business.id].provider_billed_units ?? 0}</p>
                      </>
                    )}
                  </div>
                )}
              </article>
            ))}
            {businesses.length === 0 && <p className="rounded-xl bg-white p-5 text-sm text-slate-600">לא נמצאו עסקים.</p>}
            {totalCount > pageSize && <div className="flex items-center justify-between rounded-xl bg-white p-3 text-sm">
              <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((current) => Math.max(1, current - 1))} className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-40">הקודם</button>
              <span>עמוד {page} מתוך {Math.ceil(totalCount / pageSize)}</span>
              <button type="button" disabled={page >= Math.ceil(totalCount / pageSize) || loading} onClick={() => setPage((current) => current + 1)} className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-40">הבא</button>
            </div>}
          </section>
        )}
      </div>
    </main>
  );
}
