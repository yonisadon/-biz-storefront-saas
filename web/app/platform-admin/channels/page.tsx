'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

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
  whatsapp_plan_enabled: boolean;
  whatsapp_monthly_limit: number | null;
};
type UsageChannel = {
  channel: 'sms' | 'whatsapp';
  blocked_count: number;
  created_count?: number;
  unknown_count?: number;
  failed_count?: number;
  cancelled_count?: number;
  provider_failed_count?: number;
  ready_for_provider_count?: number;
  provider_accepted_count?: number;
  provider_delivered_count?: number;
  retry_attempt_count?: number;
  pending_count?: number;
  provider_units_reserved?: number;
  provider_units_consumed?: number;
  provider_units_billed?: number;
  provider_units_refunded?: number;
  net_provider_units_billed?: number;
  provider_quota_units_reserved?: number;
  provider_quota_units_consumed?: number;
  queue_pending_count?: number;
  queue_processing_count?: number;
  queue_failed_count?: number;
  queue_completed_count?: number;
  queue_blocked_count?: number;
  queue_cancelled_count?: number;
  max_failed_attempts?: number;
  failed_error_codes?: string[];
};
type CommunicationUsage = {
  available?: boolean;
  reason?: string;
  period_start?: string;
  period_end?: string;
  timezone?: string;
  mode?: 'provider_pending';
  ready_for_provider_count?: number;
  pending_count?: number;
  queue_pending_count?: number;
  queue_processing_count?: number;
  queue_failed_count?: number;
  queue_completed_count?: number;
  queue_blocked_count?: number;
  queue_cancelled_count?: number;
  provider_delivery_available?: boolean;
  provider_accepted_count?: number;
  provider_delivered_count?: number;
  provider_billed_units?: number;
  provider_units_refunded?: number;
  net_provider_units_billed?: number;
  provider_quota_units_reserved?: number;
  provider_quota_units_consumed?: number;
  channels?: UsageChannel[];
};

const channelLabels: Record<Channel, string> = { push: 'Push', sms: 'SMS', whatsapp: 'WhatsApp' };
const planLabels: Record<PlanCode, string> = { standard: 'Standard', plus: 'Plus' };
const retryableQueueErrors = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', '57P03', '08001', '08006', 'tenant_database_unavailable', '40001', '40P01', '55P03']);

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
  const [queueRetryingId, setQueueRetryingId] = useState<string | null>(null);
  const [allowanceBusinessId, setAllowanceBusinessId] = useState<string | null>(null);
  const [allowanceDraft, setAllowanceDraft] = useState({ channel: 'sms' as 'sms' | 'whatsapp', action: 'add' as 'add' | 'subtract', quantity: '' });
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
    setAllowanceDraft({ channel: 'sms', action: 'add', quantity: '' });
    setError('');
    void loadUsage(business);
  }

  async function saveAllowance(business: BusinessEntitlement) {
    const quantity = Number(allowanceDraft.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000000) {
      setError('יש להזין כמות שלמה בין 1 ל־1,000,000.');
      return;
    }
    setAllowanceSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/businesses/' + business.id + '/communication-allowances', {
        method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ channel: allowanceDraft.channel, action: allowanceDraft.action, quantity }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'שמירת המכסה נכשלה.');
      setMessage(data?.unchanged
        ? 'המכסה של ' + business.name + ' כבר מוגדרת לערך הזה.'
        : 'המכסה החודשית עודכנה עבור ' + business.name + '.');
      setAllowanceDraft((current) => ({ ...current, quantity: '' }));
      await load(page);
      void loadUsage(business);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירת המכסה נכשלה.');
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

  async function retryFailedQueue(business: BusinessEntitlement) {
    setQueueRetryingId(business.id);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/businesses/' + business.id + '/communication-queue/retry', {
        method: 'POST', credentials: 'same-origin',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן להחזיר הודעות לתור.');
      const count = Number(data?.requeued_count ?? 0);
      setMessage(count
        ? 'הוחזרו ' + count + ' הודעות שנכשלו זמנית לתור של ' + business.name + '.'
        : 'לא נמצאו הודעות שניתן לנסות שוב עבור ' + business.name + '.');
      await loadUsage(business);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ניסיון החזרת ההודעות נכשל.');
    } finally {
      setQueueRetryingId(null);
    }
  }

  function usageSummary(business: BusinessEntitlement, channel: 'sms' | 'whatsapp') {
    const current = usage[business.id];
    const limit = channel === 'sms' ? business.sms_monthly_limit : business.whatsapp_monthly_limit;
    const planEnabled = channel === 'sms' ? business.sms_plan_enabled : business.whatsapp_plan_enabled;
    if (!current?.available && current?.reason) return (
      <div className="mt-3 space-y-2 text-xs">
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <span className="block text-slate-500">יחידות במכסה החודשית</span>
          <strong className="text-base">{planEnabled && limit != null ? limit.toLocaleString('he-IL') : 'לא מוגדרת'}</strong>
        </div>
        <p className="text-amber-800">סכימת התקשורת המרכזית עדיין לא זמינה. המכסה המוגדרת מוצגת, אך נתוני מחזור החיים לא נטענו ולכן אינם מוצגים כאפס.</p>
      </div>
    );
    const item = current?.channels?.find((row) => row.channel === channel);
    const createdCount = item?.created_count ?? 0;
    const unknownCount = item?.unknown_count ?? 0;
    const outboxFailed = item?.failed_count ?? 0;
    const cancelledCount = item?.cancelled_count ?? 0;
    const providerFailed = item?.provider_failed_count ?? 0;
    const readyForProviderCount = item?.ready_for_provider_count ?? 0;
    const providerAccepted = item?.provider_accepted_count ?? 0;
    const providerDelivered = item?.provider_delivered_count ?? 0;
    const providerQuotaReserved = item?.provider_quota_units_reserved ?? 0;
    const providerQuotaUsed = item?.provider_quota_units_consumed ?? 0;
    const retryAttempts = item?.retry_attempt_count ?? 0;
    const providerUnitsReserved = item?.provider_units_reserved ?? 0;
    const providerUnitsConsumed = item?.provider_units_consumed ?? 0;
    const providerUnitsBilled = item?.provider_units_billed ?? 0;
    const providerUnitsRefunded = item?.provider_units_refunded ?? 0;
    const netProviderUnitsBilled = item?.net_provider_units_billed ?? Math.max(0, providerUnitsBilled - providerUnitsRefunded);
    const pending = item?.pending_count ?? 0;
    const queuePending = item?.queue_pending_count ?? 0;
    const queueProcessing = item?.queue_processing_count ?? 0;
    const queueFailed = item?.queue_failed_count ?? 0;
    const queueCompleted = item?.queue_completed_count ?? 0;
    const queueBlocked = item?.queue_blocked_count ?? 0;
    const queueCancelled = item?.queue_cancelled_count ?? 0;
    const failedCodes = item?.failed_error_codes ?? [];
    const blocked = item?.blocked_count ?? 0;
    const remaining = limit == null ? null : Math.max(0, limit - providerQuotaReserved - providerQuotaUsed);
    return (
      <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-3"><span className="block text-slate-500">יחידות במכסה החודשית</span><strong className="text-base">{planEnabled && limit != null ? limit.toLocaleString('he-IL') : 'לא מוגדרת'}</strong></div>
        <div className="rounded-lg border border-slate-200 bg-white p-3"><span className="block text-slate-500">יחידות מכסת BTime ששוריינו וממתינות לספק</span><strong className="text-base">{providerQuotaReserved.toLocaleString('he-IL')}</strong></div>
        <div className="rounded-lg border border-slate-200 bg-white p-3"><span className="block text-slate-500">יחידות מכסת BTime שנצרכו</span><strong className="text-base">{providerQuotaUsed.toLocaleString('he-IL')}</strong></div>
        <div className="rounded-lg border border-slate-200 bg-white p-3"><span className="block text-slate-500">יתרת יחידות מכסה</span><strong className="text-base">{planEnabled && remaining != null ? remaining.toLocaleString('he-IL') : '—'}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">נוצרו ב-Outbox</span><strong>{createdCount}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">תוצאה לא ידועה — דורשת בירור</span><strong>{unknownCount}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">הודעות שההכנה הפנימית שלהן הושלמה</span><strong>{readyForProviderCount}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">התקבלו אצל הספק</span><strong>{providerAccepted}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">אושרו כנמסרות</span><strong>{providerDelivered}</strong></div>
        
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">יחידות ספק ששוריינו</span><strong>{providerUnitsReserved}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">יחידות מלאי ספק שנצרכו</span><strong>{providerUnitsConsumed}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">יחידות שחויבו ברוטו על ידי הספק</span><strong>{providerUnitsBilled}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">יחידות שזוכו על ידי הספק</span><strong>{providerUnitsRefunded}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">חיוב ספק נטו</span><strong>{netProviderUnitsBilled}</strong></div>
        <p className="text-slate-500 sm:col-span-2">מכסת BTime ומלאי הספק משוריינים בשלב Worker לאחר בדיקות הזמינות. צריכת מכסת BTime, צריכת מלאי פנימי וחיוב הספק מוצגים בנפרד.</p>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">ממתינות או בטיפול בתור המרכזי</span><strong>{pending}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">ממתינות בתור המרכזי</span><strong>{queuePending}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">בטיפול Worker</span><strong>{queueProcessing}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">נכשלו בתור המרכזי</span><strong>{queueFailed}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">ניסיונות Retry אוטומטיים</span><strong>{retryAttempts}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">הושלמו בתור המרכזי</span><strong>{queueCompleted}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">נחסמו בתור המרכזי</span><strong>{queueBlocked}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">בוטלו בתור המרכזי</span><strong>{queueCancelled}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">נחסמו</span><strong>{blocked}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">כשלי Outbox</span><strong>{outboxFailed}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">כשלי ספק</span><strong>{providerFailed}</strong></div>
        <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">בוטלו או הוחלפו</span><strong>{cancelledCount}</strong></div>
        {failedCodes.length > 0 && <p className="text-rose-700 sm:col-span-2">קודי שגיאה בתור: {failedCodes.join(', ')} · ניסיונות מקסימליים: {item?.max_failed_attempts ?? 0}</p>}
        {queueFailed > 0 && failedCodes.some((code) => retryableQueueErrors.has(code)) && (
          <div className="sm:col-span-2">
            <button type="button" onClick={() => void retryFailedQueue(business)} disabled={queueRetryingId === business.id}
              className="rounded-lg border border-amber-300 px-3 py-2 text-xs font-semibold text-amber-900 disabled:opacity-50">
              {queueRetryingId === business.id ? 'מחזיר לתור…' : 'נסה שוב הודעות שנכשלו זמנית'}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <main dir="rtl" data-platform-admin-channels="true" className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-blue-700">ניהול פלטפורמה</p>
            <h1 className="mt-1 text-2xl font-bold">ערוצי תקשורת, מכסות ושימוש</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">מגדירים אילו ערוצים כל חבילה כוללת, מה המכסה החודשית, ולאילו עסקים ניתנה הרשאה. העדפת המוכר בתוך העסק אינה יכולה לעקוף הרשאת פלטפורמה.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/platform-admin/communication-inventory" className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">ניהול מלאי תקשורת</Link>
            <Link href="/platform-admin" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">חזרה לניהול הפלטפורמה</Link>
          </div>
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
          <strong>הכנה פנימית בלבד.</strong> אין עדיין שליחה לספק. ההודעות שעברו הכנה ממתינות לספק, והמכסה נשארת משוריינת עד לתשובת ספק או לכשל סופי.
        </section>

        {error ? <BTimeFeedbackToast message={error} variant="error" dismissLabel="סגירת הודעה" onDismiss={() => { setError(''); setMessage(''); }} /> : message ? <BTimeFeedbackToast message={message} variant="success" dismissLabel="סגירת הודעה" onDismiss={() => setMessage('')} /> : null}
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
                    {allowanceBusinessId === business.id ? 'סגירת התאמת מכסה' : 'התאמת מכסה'}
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
                    <h3 className="text-sm font-bold">התאמת מכסה חודשית לעסק</h3>
                    <p className="mt-1 text-xs leading-5 text-slate-600">בחרו ערוץ, בחרו אם להוסיף או להפחית, הזינו את הכמות ושמרו. לא ניתן להפחית מתחת לשימוש בפועל.</p>
                    <div className="mt-3 grid gap-2 sm:grid-cols-3">
                      <label className="text-xs">ערוץ
                        <select value={allowanceDraft.channel} onChange={(e) => setAllowanceDraft((v) => ({ ...v, channel: e.target.value as 'sms' | 'whatsapp' }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm">
                          <option value="sms">SMS</option><option value="whatsapp">WhatsApp</option>
                        </select>
                      </label>
                      <label className="text-xs">סוג התאמה
                        <select value={allowanceDraft.action} onChange={(e) => setAllowanceDraft((v) => ({ ...v, action: e.target.value as 'add' | 'subtract' }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm">
                          <option value="add">הוספה</option><option value="subtract">הפחתה</option>
                        </select>
                      </label>
                      <label className="text-xs">כמות יחידות
                        <input type="number" required min="1" max="1000000" step="1" inputMode="numeric" value={allowanceDraft.quantity}
                          onChange={(e) => setAllowanceDraft((v) => ({ ...v, quantity: e.target.value }))}
                          className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                    </div>
                    <button type="button" disabled={allowanceSaving} onClick={() => void saveAllowance(business)} className="mt-3 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{allowanceSaving ? 'שומר…' : 'שמירה'}</button>
                  </div>
                )}
                {usage[business.id] && (
                  <div className="mt-4 border-t border-slate-100 pt-3">
                    {usage[business.id].available === false ? (
                      <>
                        <p className="text-xs text-amber-800">לא ניתן להציג את מחזור החיים המלא: {usage[business.id].reason === 'tenant_schema_not_migrated' ? 'מיגרציית התקשורת עדיין לא הוחלה בעסק.' : usage[business.id].reason === 'central_summary_schema_not_migrated' ? 'סיכום התקשורת המרכזי עדיין לא הוחל.' : 'הנתונים אינם זמינים.'}</p>
                        <div className="mt-3 grid gap-4 md:grid-cols-2">
                          <div><h3 className="text-sm font-semibold">SMS</h3>{usageSummary(business, 'sms')}</div>
                          <div><h3 className="text-sm font-semibold">WhatsApp</h3>{usageSummary(business, 'whatsapp')}</div>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="text-xs font-semibold text-slate-700">תקופה: {usage[business.id].period_start?.slice(0, 10)} עד (לא כולל) {usage[business.id].period_end?.slice(0, 10)} (UTC)</p>
                        <div className="mt-3 grid gap-4 md:grid-cols-2">
                          <div><h3 className="text-sm font-semibold">SMS</h3>{usageSummary(business, 'sms')}</div>
                          <div><h3 className="text-sm font-semibold">WhatsApp</h3>{usageSummary(business, 'whatsapp')}</div>
                        </div>
                        <p className="mt-3 text-xs text-slate-500">הכנה פנימית הושלמה: {usage[business.id].ready_for_provider_count ?? 0} · התקבלו אצל הספק: {usage[business.id].provider_accepted_count ?? 0} · אושרו כנמסרות: {usage[business.id].provider_delivered_count ?? 0}</p>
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
