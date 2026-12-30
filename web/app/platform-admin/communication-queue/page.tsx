'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

type QueueRow = {
  id: string;
  source: 'central' | 'tenant_outbox' | 'orphan_inventory';
  tenant_id: string;
  business_exists: boolean;
  business_name: string;
  business_slug: string;
  communication_id: string;
  channel: 'sms' | 'whatsapp';
  event_type: string;
  status: string;
  attempt_count: number;
  capacity_attempt_count: number;
  available_at: string;
  locked_until: string | null;
  locked_by: string | null;
  last_error_code: string | null;
  provider_name: string | null;
  provider_message_id: string | null;
  provider_run_id: string | null;
  provider_status: string | null;
  provider_response_code: string | null;
  provider_response_at: string | null;
  provider_status_source: string | null;
  provider_account_id: string | null;
  provider_account_label: string | null;
  provider_inventory_reserved_units: number;
  btime_quota_units_reserved?: number;
  tenant_provider_reserved_units?: number;
  provider_inventory_settlement_state: string;
  provider_inventory_settlement_last_attempt_at: string | null;
  provider_inventory_settlement_last_error_code: string | null;
  provider_reconcile_attempt_count: number;
  provider_reconcile_after_at: string | null;
  provider_reconcile_last_error_code: string | null;
  provider_reconcile_manual_review_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};
type SearchResult = { rows: QueueRow[]; outbox_only_rows: QueueRow[]; outbox_only_total: number; orphan_inventory_rows: QueueRow[]; orphan_inventory_total: number; page: number; page_size: number; total: number; total_pages: number };
type QueueDetail = {
  central: Record<string, unknown>;
  outbox: (Record<string, unknown> & { recipient_phone: string | null; message_text: string | null; pii_error: string | null }) | null;
  inventory_events: Array<Record<string, unknown>>;
};

const queueStatusLabels: Record<string, string> = {
  pending: 'ממתינה', processing: 'בעיבוד', completed: 'הושלמה הכנה',
  waiting_for_capacity: 'ממתינה למלאי', blocked: 'נחסמה', central_queue_missing: 'אין רשומה תואמת בתור המרכזי',
  manual_review: 'נדרשת בדיקה ידנית', failed: 'נכשלה', cancelled: 'בוטלה',
};
const outboxStatusLabels: Record<string, string> = {
  pending_dispatch: 'ממתינה להעברה לתור', queued: 'בתור המרכזי', processing: 'בעיבוד',
  waiting_for_capacity: 'ממתינה למכסה או למלאי', ready_for_provider: 'מוכנה לשליחה לספק',
  failed: 'נכשלה', blocked: 'נחסמה', cancelled: 'בוטלה', expired: 'פג תוקף',
};
const eventTypeLabels: Record<string, string> = {
  appointment_confirmation: 'אישור תור', appointment_reminder: 'תזכורת לתור',
  appointment_updated: 'עדכון תור', appointment_updated_by_business: 'עדכון תור מצד העסק',
  appointment_cancelled: 'ביטול תור', waitlist_rejected: 'דחיית בקשת המתנה',
  orphan_inventory_reservation: 'שריון מלאי ללא רשומת תור',
};
const inventorySettlementLabels: Record<string, string> = {
  not_reserved: 'לא שוריין', reserved: 'משוריין', settlement_pending: 'הסדרת שריון ממתינה',
  settled_consumed: 'נצרך', settled_released: 'שוחרר', manual_review: 'נדרשת בדיקה ידנית',
};
const providerStatusLabels: Record<string, string> = {
  submitted: 'נשלחה לספק', unknown: 'תוצאה לא ידועה', accepted: 'התקבלה אצל הספק',
  sent: 'נשלחה', delivered: 'נמסרה', failed: 'נכשלה אצל הספק', rejected: 'נדחתה',
};

function dateLabel(value: unknown) {
  if (!value) return '—';
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('he-IL');
}
function statusLabel(value: unknown, labels: Record<string, string>) {
  const key = String(value ?? '');
  return labels[key] ?? (key || '—');
}

export default function CommunicationQueuePage() {
  const [access, setAccess] = useState<'checking' | 'allowed'>('checking');
  const [search, setSearch] = useState('');
  const [businessId, setBusinessId] = useState('');
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [providerStatus, setProviderStatus] = useState('');
  const [settlementState, setSettlementState] = useState('');
  const [manualReviewOnly, setManualReviewOnly] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [detail, setDetail] = useState<QueueDetail | null>(null);
  const [selected, setSelected] = useState<QueueRow | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function verify() {
      try {
        const response = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' });
        const data = await response.json().catch(() => null);
        if (!response.ok || data?.user?.role !== 'super_admin') {
          if (!cancelled) window.location.replace('/login?next=%2Fplatform-admin%2Fcommunication-queue');
          return;
        }
        if (!cancelled) setAccess('allowed');
      } catch {
        if (!cancelled) window.location.replace('/login?next=%2Fplatform-admin%2Fcommunication-queue');
      }
    }
    void verify();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('manual_review_only') === 'true') setManualReviewOnly(true);
  }, []);

  async function runSearch(event?: FormEvent<HTMLFormElement>, nextPage = 1) {
    event?.preventDefault();
    if (!search.trim() && !businessId && !status && !channel && !providerStatus && !settlementState && !from && !to && !manualReviewOnly) {
      setError('יש לבחור לפחות מסנן אחד לפני חיפוש. לא מתבצעת שליפה אוטומטית של התור.');
      return;
    }
    setLoading(true);
    setError('');
    setNotice('');
    setDetail(null);
    setSelected(null);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (businessId) params.set('tenant_id', businessId);
      if (status) params.set('status', status);
      if (channel) params.set('channel', channel);
      if (providerStatus) params.set('provider_status', providerStatus);
      if (settlementState) params.set('settlement_state', settlementState);
      if (manualReviewOnly) params.set('manual_review_only', 'true');
      if (from) params.set('from', new Date(from).toISOString());
      if (to) params.set('to', new Date(to).toISOString());
      params.set('page', String(nextPage));
      const response = await fetch('/api/admin/communication-queue?' + params.toString(), {
        cache: 'no-store', credentials: 'same-origin',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? data?.error ?? 'חיפוש התור נכשל.');
      setResult(data as SearchResult);
      setPage(nextPage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'חיפוש התור נכשל.');
    } finally {
      setLoading(false);
    }
  }

  async function openDetail(row: QueueRow) {
    setSelected(row);
    setDetail(null);
    setDetailLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/communication-queue/' + row.tenant_id + '/' + row.communication_id, {
        cache: 'no-store', credentials: 'same-origin',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? data?.error ?? 'טעינת פרטי ההודעה נכשלה.');
      setDetail(data as QueueDetail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינת פרטי ההודעה נכשלה.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function reconcile(row: QueueRow) {
    if (!window.confirm('לבקש בירור נוסף מול Vibrate? הפעולה לא תיצור שליחה חדשה אלא תברר את התוצאה הקיימת.')) return;
    setActionLoading(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/communication-queue/' + row.tenant_id + '/' + row.communication_id + '/reconcile', {
        method: 'POST', credentials: 'same-origin',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? data?.error ?? 'בקשת הבירור נכשלה.');
      setNotice(data?.message ?? 'בקשת בירור נרשמה.');
      await runSearch(undefined, page);
      await openDetail(row);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'בקשת הבירור נכשלה.');
    } finally {
      setActionLoading(false);
    }
  }

  async function retry(row: QueueRow) {
    if (!window.confirm('להחזיר את ההודעה לתור? היא תעבור מחדש את כל בדיקות ההרשאות והמלאי.')) return;
    setActionLoading(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/communication-queue/' + row.tenant_id + '/' + row.communication_id + '/retry', {
        method: 'POST', credentials: 'same-origin',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? data?.error ?? 'הניסיון החוזר נכשל.');
      setNotice(data?.message ?? 'ההודעה הוחזרה לתור.');
      await runSearch(undefined, page);
      await openDetail(row);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'הניסיון החוזר נכשל.');
    } finally {
      setActionLoading(false);
    }
  }

  if (access !== 'allowed') {
    return <main dir="rtl" className="min-h-screen bg-slate-50 p-8 text-slate-600">בודק הרשאות…</main>;
  }

  return (
    <main dir="rtl" className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-6">
      <div className="mx-auto max-w-7xl">
        <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-blue-700">ניהול פלטפורמה</p>
            <h1 className="mt-1 text-2xl font-bold">תור התקשורת המרכזי</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
              חיפוש ממוקד בהודעות של כל העסקים או של עסק מסוים. המסך אינו טוען את התור בכניסה; נתונים נשלפים רק לאחר חיפוש מפורש.
            </p>
          </div>
          <div className="flex gap-2">
            <Link href="/platform-admin/communication-inventory" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">מלאי ספק</Link>
            <Link href="/platform-admin" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">ניהול הפלטפורמה</Link>
          </div>
        </header>

        {error ? <BTimeFeedbackToast message={error} variant="error" dismissLabel="סגירת הודעה" onDismiss={() => { setError(''); setNotice(''); }} /> : notice ? <BTimeFeedbackToast message={notice} variant="success" dismissLabel="סגירת הודעה" onDismiss={() => setNotice('')} /> : null}

        <form onSubmit={(event) => void runSearch(event, 1)} className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-semibold text-slate-600">
              חיפוש חופשי
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="שם עסק, מזהה הודעה או קוד שגיאה" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
            </label>
            <label className="text-xs font-semibold text-slate-600">
              מזהה עסק
              <input value={businessId} onChange={(event) => setBusinessId(event.target.value)} placeholder="UUID של העסק" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
              <span className="mt-1 block font-normal text-slate-500">בחיפוש לפי עסק מוצגות גם רשומות Outbox שעדיין לא קיבלו רשומה בתור המרכזי.</span>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              סטטוס הודעה (תור / Outbox)
              <select value={status} onChange={(event) => setStatus(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal">
                <option value="">כל הסטטוסים</option>
                <option value="pending">ממתינה בתור המרכזי</option><option value="pending_dispatch">ממתינה להעברה לתור</option>
                <option value="queued">בתור Outbox</option><option value="processing">בעיבוד</option>
                <option value="waiting_for_capacity">ממתינה למכסה/מלאי</option><option value="ready_for_provider">מוכנה לספק</option>
                <option value="completed">הכנה הושלמה</option><option value="blocked">נחסמה</option>
                <option value="failed">נכשלה</option><option value="cancelled">בוטלה</option><option value="expired">פג תוקף</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              ערוץ
              <select value={channel} onChange={(event) => setChannel(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal">
                <option value="">כל הערוצים</option><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              סטטוס אצל הספק
              <select value={providerStatus} onChange={(event) => setProviderStatus(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal">
                <option value="">כל הסטטוסים</option><option value="unknown">תוצאה לא ידועה</option><option value="accepted">התקבלה</option><option value="sent">נשלחה</option><option value="delivered">נמסרה</option><option value="failed">נכשלה</option><option value="rejected">נדחתה</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              מצב שריון מלאי ספק
              <select value={settlementState} onChange={(event) => setSettlementState(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal">
                <option value="">כל מצבי השריון</option><option value="not_reserved">לא שוריין</option><option value="reserved">משוריין</option><option value="settlement_pending">הסדרה ממתינה</option><option value="settled_consumed">נצרך</option><option value="settled_released">שוחרר</option><option value="manual_review">בדיקה ידנית</option>
              </select>
            </label>
            <label className="flex items-center gap-2 self-end pb-2 text-xs font-semibold text-slate-600">
              <input type="checkbox" checked={manualReviewOnly} onChange={(event) => setManualReviewOnly(event.target.checked)} className="h-4 w-4" />
              רק פריטים לבדיקה ידנית
            </label>
            <label className="text-xs font-semibold text-slate-600">
              מתאריך
              <input type="datetime-local" value={from} onChange={(event) => setFrom(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
            </label>
            <label className="text-xs font-semibold text-slate-600">
              עד תאריך
              <input type="datetime-local" value={to} onChange={(event) => setTo(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
            </label>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="submit" disabled={loading} className="rounded-xl bg-blue-900 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{loading ? 'מחפש…' : 'חיפוש בתור'}</button>
            <button type="button" onClick={() => { setSearch(''); setBusinessId(''); setStatus(''); setChannel(''); setProviderStatus(''); setSettlementState(''); setManualReviewOnly(false); setFrom(''); setTo(''); setResult(null); setDetail(null); setSelected(null); setError(''); }} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold">ניקוי מסננים</button>
            {result && <span className="text-xs text-slate-500">נמצאו {result.total.toLocaleString('he-IL')} רשומות · עמוד {result.page} מתוך {Math.max(1, result.total_pages)}</span>}
          </div>
        </form>

        {result && (
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {result.rows.length === 0 ? <p className="p-5 text-sm text-slate-500">לא נמצאו הודעות לפי המסננים שנבחרו.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1050px] text-right text-xs">
                  <thead className="bg-slate-100 text-slate-600"><tr>
                    <th className="p-3">עסק</th><th className="p-3">ערוץ / אירוע</th><th className="p-3">תור פנימי</th><th className="p-3">ספק</th><th className="p-3">ניסיונות</th><th className="p-3">שריון ספק</th><th className="p-3">שגיאה אחרונה</th><th className="p-3">נוצרה</th><th className="p-3">פרטים</th>
                  </tr></thead>
                  <tbody>
                    {result.rows.map((row) => (
                      <tr key={row.id} className={'border-t border-slate-100 ' + (selected?.id === row.id ? 'bg-blue-50' : '')}>
                        <td className="p-3"><strong>{row.business_name}</strong><span className="block text-slate-500">{row.business_slug}</span></td>
                        <td className="p-3">{row.channel.toUpperCase()}<span className="block text-slate-500">{statusLabel(row.event_type, eventTypeLabels)}</span></td>
                        <td className="p-3">{statusLabel(row.status, row.source === 'tenant_outbox' ? outboxStatusLabels : queueStatusLabels)}<span className="block text-slate-500">{row.last_error_code ?? '—'}</span></td>
                        <td className="p-3">{statusLabel(row.provider_status, providerStatusLabels)}<span className="block text-slate-500">{row.provider_account_label ?? row.provider_name ?? '—'}</span></td>
                        <td className="p-3 tabular-nums">{row.attempt_count} / קיבולת {row.capacity_attempt_count}<span className="block text-slate-500">בירור ספק: {row.provider_reconcile_attempt_count ?? 0}/{row.provider_status === 'unknown' ? 2 : row.provider_status === 'accepted' || row.provider_status === 'sent' ? 3 : '—'}</span>{row.provider_reconcile_manual_review_at && <span className="mt-1 block font-semibold text-amber-800">נדרשת בדיקה ידנית</span>}{row.provider_reconcile_after_at && <span className="block text-slate-500">בדיקה הבאה: {dateLabel(row.provider_reconcile_after_at)}</span>}</td>
                        <td className="p-3">{statusLabel(row.provider_inventory_settlement_state, inventorySettlementLabels)}<span className="block tabular-nums text-slate-500">{Number(row.provider_inventory_reserved_units ?? 0).toLocaleString('he-IL')} יחידות שמורות</span>{row.provider_inventory_settlement_last_error_code && <span className="block text-amber-700">{row.provider_inventory_settlement_last_error_code}</span>}</td>
                        <td className="p-3">{row.provider_response_code ?? row.last_error_code ?? '—'}</td>
                        <td className="p-3">{dateLabel(row.created_at)}</td>
                        <td className="p-3"><button type="button" onClick={() => void openDetail(row)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold">פתיחה</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {result.outbox_only_rows?.length > 0 && (
              <section className="mt-4 overflow-hidden rounded-xl border border-amber-200 bg-amber-50/40">
                <div className="border-b border-amber-200 p-3">
                  <h3 className="font-semibold">רשומות Outbox ללא רשומה תואמת בתור המרכזי</h3>
                  <p className="mt-1 text-xs text-slate-600">
                    נמצאו {result.outbox_only_total} רשומות; מוצגות עד 100. מצב זה עוזר לזהות כשל Relay, פער סנכרון או מחיקה לא צפויה של רשומת תור.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[850px] text-right text-sm">
                    <thead className="bg-white text-xs text-slate-500">
                      <tr><th className="p-3">סוג אירוע</th><th className="p-3">מצב Outbox</th><th className="p-3">ספק</th><th className="p-3">שריון BTime</th><th className="p-3">שריון ספק בעסק</th><th className="p-3">הסדרת מלאי ספק</th><th className="p-3">יחידות ספק משוריינות</th><th className="p-3">שגיאה</th><th className="p-3">עודכן</th><th className="p-3">פרטים</th></tr>
                    </thead>
                    <tbody>
                      {result.outbox_only_rows.map((row) => (
                        <tr key={row.id} className="border-t border-amber-100">
                          <td className="p-3">{statusLabel(row.event_type, eventTypeLabels)}</td>
                          <td className="p-3">{statusLabel(row.status, outboxStatusLabels)}</td>
                          <td className="p-3">{statusLabel(row.provider_status, providerStatusLabels)}</td>
                          <td className="p-3 tabular-nums">{Number(row.btime_quota_units_reserved ?? 0).toLocaleString('he-IL')}</td>
                          <td className="p-3 tabular-nums">{Number(row.tenant_provider_reserved_units ?? 0).toLocaleString('he-IL')}</td>
                          <td className="p-3">{statusLabel(row.provider_inventory_settlement_state, inventorySettlementLabels)}</td>
                          <td className="p-3 tabular-nums">{Number(row.provider_inventory_reserved_units ?? 0).toLocaleString('he-IL')}</td>
                          <td className="p-3">{row.last_error_code ?? '—'}</td>
                          <td className="p-3">{dateLabel(row.updated_at)}</td>
                          <td className="p-3"><button type="button" onClick={() => void openDetail(row)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold">פתיחה</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {result.orphan_inventory_rows?.length > 0 && (
              <section className="mt-4 overflow-hidden rounded-xl border border-red-200 bg-red-50/40">
                <div className="border-b border-red-200 p-3">
                  <h3 className="font-semibold">שריונות ספק ללא רשומת תור מרכזי</h3>
                  <p className="mt-1 text-xs text-slate-600">
                    נמצאו {result.orphan_inventory_total} שריונות פתוחים; מוצגים עד 100. ייתכן שמדובר בעסק שנמחק או ברשומת תור שאבדה. המערכת אינה משחררת אותם אוטומטית ללא הוכחה שלא בוצע חיוב.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] text-right text-sm">
                    <thead className="bg-white text-xs text-slate-500">
                      <tr><th className="p-3">עסק</th><th className="p-3">מזהה הודעה</th><th className="p-3">ערוץ</th><th className="p-3">מצב</th><th className="p-3">יחידות שמורות</th><th className="p-3">עודכן</th><th className="p-3">פרטים</th></tr>
                    </thead>
                    <tbody>
                      {result.orphan_inventory_rows.map((row) => (
                        <tr key={row.id} className="border-t border-red-100">
                          <td className="p-3"><strong>{row.business_name}</strong><span className="block text-slate-500">{row.business_slug || row.tenant_id}</span></td>
                          <td className="p-3">{row.communication_id}</td>
                          <td className="p-3">{row.channel.toUpperCase()}</td>
                          <td className="p-3">{statusLabel(row.status, queueStatusLabels)}</td>
                          <td className="p-3 tabular-nums">{Number(row.provider_inventory_reserved_units ?? 0).toLocaleString('he-IL')}</td>
                          <td className="p-3">{dateLabel(row.updated_at)}</td>
                          <td className="p-3"><button type="button" onClick={() => void openDetail(row)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold">פתיחה</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {result.total_pages > 1 && <div className="flex items-center justify-between border-t border-slate-200 p-3 text-xs">
              <button type="button" disabled={page <= 1 || loading} onClick={() => void runSearch(undefined, page - 1)} className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-40">הקודם</button>
              <span>עמוד {page} מתוך {result.total_pages}</span>
              <button type="button" disabled={page >= result.total_pages || loading} onClick={() => void runSearch(undefined, page + 1)} className="rounded-lg border border-slate-300 px-3 py-2 disabled:opacity-40">הבא</button>
            </div>}
          </section>
        )}

        {selected && (
          <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h2 className="text-lg font-bold">פרטי הודעה</h2><p className="mt-1 text-xs text-slate-500">{selected.business_name} · {selected.communication_id}</p></div>
              <div className="flex flex-wrap gap-2">
                {selected.source === 'central' && selected.business_exists && ['unknown', 'accepted', 'sent'].includes(selected.provider_status ?? '') &&
                  (Boolean(selected.provider_run_id) || (selected.provider_status === 'unknown' && selected.provider_response_at !== null && selected.provider_response_at !== undefined && Date.now() - new Date(selected.provider_response_at).getTime() < 20 * 60 * 60 * 1000)) && (
                  <button type="button" disabled={actionLoading} onClick={() => void reconcile(selected)} className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 disabled:opacity-50">{selected.provider_status === 'unknown' && !selected.provider_run_id ? 'בירור בטוח מול הספק' : 'בדיקת סטטוס מול הספק'}</button>
                )}                {selected.source === 'central' && selected.business_exists && selected.status === 'failed' && !selected.provider_status && Number(selected.provider_inventory_reserved_units) === 0 && (
                  <button type="button" disabled={actionLoading} onClick={() => void retry(selected)} className="rounded-lg bg-blue-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">ניסיון חוזר בטוח</button>
                )}
                <button type="button" onClick={() => void openDetail(selected)} disabled={detailLoading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">רענון פרטים</button>
              </div>
            </div>
            {detailLoading ? <p className="mt-4 text-sm text-slate-500">טוען פרטים…</p> : detail && (
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                {detail.outbox ? <div className="space-y-3 text-sm">
                  <h3 className="font-semibold">נתוני ההודעה</h3>
                  <p><span className="text-slate-500">נמען:</span> {detail.outbox?.recipient_phone ?? 'לא זמין'}</p>
                  <p><span className="text-slate-500">טקסט:</span></p>
                  <pre className="whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-sm">{detail.outbox?.message_text ?? 'תוכן ההודעה אינו זמין לפענוח.'}</pre>
                  <p><span className="text-slate-500">סטטוס Outbox:</span> {statusLabel(detail.outbox?.status, outboxStatusLabels)}</p>
                  <p><span className="text-slate-500">מפתח Idempotency:</span> {String(detail.outbox?.idempotency_key ?? '—')}</p>
                  <p><span className="text-slate-500">זמן התור בעת יצירת ההודעה:</span> {dateLabel(detail.outbox?.appointment_start_at_snapshot ? String(detail.outbox.appointment_start_at_snapshot) : null)}</p>
                  <p><span className="text-slate-500">גרסת עדכון התור בעת יצירת ההודעה:</span> {dateLabel(detail.outbox?.appointment_updated_at_snapshot ? String(detail.outbox.appointment_updated_at_snapshot) : null)}</p>
                  <p><span className="text-slate-500">קוד שגיאה ב-Outbox:</span> {String(detail.outbox?.last_error_code ?? '—')}</p>
                  {detail.outbox?.pii_error && <p className="text-xs text-amber-700">לא ניתן לפענח פרטי לקוח כרגע.</p>}
                </div> : <div className="space-y-3 text-sm"><h3 className="font-semibold">נתוני ההודעה</h3><p className="text-amber-700">רשומת Outbox אינה זמינה. מוצגים נתוני התור המרכזי ויומן המלאי בלבד.</p></div>}
                <div className="space-y-3 text-sm">
                  <h3 className="font-semibold">מצב התור המרכזי</h3>
                  <p>סטטוס תור: {statusLabel(detail.central.status, queueStatusLabels)}</p>
                  <p>סוג אירוע: {statusLabel(detail.central.event_type, eventTypeLabels)}</p>
                  <p>ניסיונות טכניים: {String(detail.central.attempt_count ?? 0)}</p>
                  <p>ניסיונות המתנה למכסה/מלאי: {String(detail.central.capacity_attempt_count ?? 0)}</p>
                  <p>מועד ניסיון הבא: {dateLabel(detail.central.available_at ? String(detail.central.available_at) : null)}</p>
                  <p>Lease עד: {dateLabel(detail.central.locked_until ? String(detail.central.locked_until) : null)}</p>
                  <p>שגיאת תור מרכזי: {String(detail.central.last_error_code ?? '—')}</p>
                  <h3 className="pt-2 font-semibold">מחזור חיי הספק והמלאי</h3>
                  <p>סטטוס ספק: {statusLabel(detail.outbox?.provider_status ?? detail.central.provider_status, providerStatusLabels)}</p>
                  <p>קוד תשובת ספק: {String(detail.central.provider_response_code ?? '—')}</p>
                  <p>מקור סטטוס ספק: {String(detail.central.provider_status_source ?? '—')}</p>
                  <p>מועד תשובת ספק: {dateLabel(detail.central.provider_response_at ? String(detail.central.provider_response_at) : null)}</p>
                  <p>מזהה Run: {String(detail.outbox?.provider_run_id ?? detail.central.provider_run_id ?? '—')}</p>
                  <p>מזהה הודעת ספק: {String(detail.outbox?.provider_message_id ?? '—')}</p>
                  <p>יחידות מכסת BTime שמורות: {String(detail.outbox?.provider_quota_units_reserved ?? 0)}</p>
                  <p>מצב הסדרת מלאי ספק: {statusLabel(detail.central.provider_inventory_settlement_state, inventorySettlementLabels)}</p>
                  <p>ניסיון הסדרה אחרון: {dateLabel(detail.central.provider_inventory_settlement_last_attempt_at ? String(detail.central.provider_inventory_settlement_last_attempt_at) : null)}</p>
                  <p>שגיאת הסדרה אחרונה: {String(detail.central.provider_inventory_settlement_last_error_code ?? '—')}</p>
                  <p>יחידות ספק שמורות: {String(detail.outbox?.provider_units_reserved ?? detail.central.provider_inventory_reserved_units ?? 0)}</p>
                  <p>יחידות ספק שחויבו לפי דיווח: {String(detail.outbox?.provider_billed_units ?? 0)}</p>
                  <p>אישור חיוב: {detail.outbox?.provider_billing_confirmed ? 'כן' : 'לא'}</p>
                  <p>יתרה מדווחת אצל הספק: {String(detail.central.provider_reported_balance_units ?? 'לא נבדקה')}</p>
                  <p>מועד בדיקת סטטוס הבא: {dateLabel(selected.provider_reconcile_after_at)}</p>
                  <p>קוד בירור אחרון: {String(selected.provider_reconcile_last_error_code ?? '—')}</p>
                  <p>בדיקה ידנית: {dateLabel(selected.provider_reconcile_manual_review_at)}</p>
                  <h3 className="pt-2 font-semibold">יומן תנועות מלאי</h3>
                  {detail.inventory_events.length === 0 ? <p className="text-slate-500">לא נמצאו תנועות מקושרות.</p> : detail.inventory_events.map((event, index) => (
                    <div key={String(event.id ?? index)} className="rounded-lg bg-slate-50 p-3 text-xs">
                      <strong>{String(event.event_type)}</strong> · {String(event.units)} יחידות · {dateLabel(event.created_at)}
                      <p className="mt-1 text-slate-500">{String(event.reason ?? '')}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
