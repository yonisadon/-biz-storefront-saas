'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

type Channel = 'sms' | 'whatsapp';
type UnitPolicy = 'btime_sms_segments' | 'vibrate_256_chars' | 'single_message';
type Provider = {
  provider_code: string;
  display_name: string;
  adapter_key: string;
  supported_channels: Channel[];
  enabled: boolean;
};
type Account = {
  id: string;
  provider_code: string;
  provider_name: string;
  adapter_key: string;
  channel: Channel;
  account_label: string;
  external_account_ref: string;
  credential_reference: string | null;
  sender_identity: string | null;
  enabled: boolean;
  currency: string;
  inventory_unit_policy: UnitPolicy;
  available_units: number;
  reserved_units: number;
  consumed_units: number;
  purchased_units: number;
  ledger_available_units?: number;
  ledger_reserved_units?: number;
  ledger_consumed_units?: number;
  ledger_purchased_units?: number;
  inventory_ledger_matches?: boolean;
  provider_reported_balance_units: number | null;
  provider_balance_checked_at: string | null;
  provider_balance_error_code: string | null;
  provider_balance_source: string | null;
  low_inventory_threshold: number;
  route_selected: boolean;
  route_enabled: boolean;
};
type InventoryEvent = {
  id: string;
  provider_code: string;
  account_label: string;
  tenant_id: string | null;
  business_name: string | null;
  communication_id: string | null;
  event_type: string;
  units: number;
  available_delta: number;
  reserved_delta: number;
  consumed_delta: number;
  purchased_delta: number;
  external_reference: string | null;
  invoice_reference: string | null;
  amount_minor: number | null;
  vat_amount_minor: number | null;
  currency: string;
  reason: string;
  actor_platform_account_id: string | null;
  actor_email: string | null;
  created_at: string;
};
type TenantRoute = {
  tenant_id: string;
  business_name: string;
  channel: Channel;
  account_id: string;
  account_label: string;
  provider_code: string;
  enabled: boolean;
};
type Business = { id: string; name: string };
type Monitoring = { manual_review_count: number; unknown_due_count: number; provider_status_due_count: number };
type InventoryData = { providers: Provider[]; accounts: Account[]; recent_events: InventoryEvent[]; tenant_routes: TenantRoute[]; businesses: Business[]; monitoring: Monitoring };

const channelLabel: Record<Channel, string> = { sms: 'SMS', whatsapp: 'WhatsApp' };
const policyLabel: Record<UnitPolicy, string> = {
  btime_sms_segments: 'יחידות BTime (מקטעי SMS)',
  vibrate_256_chars: 'Vibrate – עד 256 תווים',
  single_message: 'הודעה אחת = יחידה אחת',
};
const movementLabel: Record<string, string> = {
  purchase: 'רכישה', opening_balance: 'יתרת פתיחה', credit: 'זיכוי', refund: 'החזר',
  debit: 'חיוב ידני', purchase_reversal: 'ביטול רכישה', consumption_adjustment: 'התאמת צריכה',
  reserve: 'שריון להודעה', consume: 'צריכת ספק', release: 'שחרור שריון',
};

export default function CommunicationInventoryPage() {
  const [data, setData] = useState<InventoryData>({ providers: [], accounts: [], recent_events: [], tenant_routes: [], businesses: [], monitoring: { manual_review_count: 0, unknown_due_count: 0, provider_status_due_count: 0 } });
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [movementSaving, setMovementSaving] = useState(false);
  const [movementIdempotencyKey, setMovementIdempotencyKey] = useState('');
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [tenantRouteForm, setTenantRouteForm] = useState({ tenant_id: '', channel: 'sms' as Channel, account_id: '', enabled: true });
  const [accountEditForm, setAccountEditForm] = useState({ account_label: '', credential_reference: '', sender_identity: '', low_inventory_threshold: '0' });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [accountForm, setAccountForm] = useState({
    provider_code: 'vibrate',
    channel: 'sms' as Channel,
    account_label: '',
    external_account_ref: 'main',
    credential_reference: '',
    sender_identity: '',
    currency: 'ILS',
    inventory_unit_policy: 'vibrate_256_chars' as UnitPolicy,
    low_inventory_threshold: '0',
    enabled: false,
  });
  const [movementForm, setMovementForm] = useState({
    account_id: '',
    event_type: 'purchase' as 'purchase' | 'opening_balance' | 'credit' | 'refund' | 'debit' | 'purchase_reversal' | 'consumption_adjustment',
    units: '100',
    amount_minor: '',
    vat_amount_minor: '',
    external_reference: '',
    invoice_reference: '',
    reason: '',
    consumed_delta: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/communication-inventory', {
        cache: 'no-store', credentials: 'same-origin',
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'טעינת מלאי התקשורת נכשלה.');
      const next = result as InventoryData;
      setData(next);
      setLastRefreshedAt(new Date().toISOString());
      setTenantRouteForm((current) => ({
        ...current,
        tenant_id: current.tenant_id || next.businesses[0]?.id || '',
        account_id: current.account_id || next.accounts.find((account) => account.channel === current.channel)?.id || '',
      }));
      setMovementForm((current) => ({
        ...current,
        account_id: current.account_id || next.accounts[0]?.id || '',
      }));
      if (next.providers.length && !next.providers.some((provider) => provider.provider_code === accountForm.provider_code)) {
        setAccountForm((current) => ({ ...current, provider_code: next.providers[0].provider_code }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינת מלאי התקשורת נכשלה.');
    } finally {
      setLoading(false);
    }
  }, [accountForm.provider_code]);

  useEffect(() => { void load(); }, [load]);

  const selectedProvider = data.providers.find((provider) => provider.provider_code === accountForm.provider_code);
  const availableChannels = selectedProvider?.supported_channels ?? ['sms'];
  const selectedAccount = data.accounts.find((account) => account.id === movementForm.account_id);

  function changeProvider(providerCode: string) {
    const provider = data.providers.find((item) => item.provider_code === providerCode);
    const channel = provider?.supported_channels[0] ?? 'sms';
    const policy: UnitPolicy = providerCode === 'vibrate' && channel === 'sms'
      ? 'vibrate_256_chars'
      : channel === 'whatsapp' ? 'single_message' : 'btime_sms_segments';
    setAccountForm((current) => ({ ...current, provider_code: providerCode, channel, inventory_unit_policy: policy }));
  }

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          ...accountForm,
          credential_reference: accountForm.credential_reference.trim() || null,
          sender_identity: accountForm.sender_identity.trim() || null,
          low_inventory_threshold: Number(accountForm.low_inventory_threshold),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'יצירת חשבון הספק נכשלה.');
      setMessage('חשבון הספק נוצר כשהוא מושבת. יצירת החשבון אינה מחברת או מפעילה שליחה; לאחר הגדרת פרטי הספק והפעלתו אפשר להפעיל את החשבון, לרשום רכישה ולהגדיר לאיזה עסק הוא שייך.');
      setMovementForm((current) => ({ ...current, account_id: result.id }));
      setAccountForm((current) => ({ ...current, account_label: '', external_account_ref: 'main', credential_reference: '', sender_identity: '' }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'יצירת חשבון הספק נכשלה.');
    } finally {
      setSaving(false);
    }
  }

  function startEditAccount(account: Account) {
    setEditingAccountId(account.id);
    setAccountEditForm({
      account_label: account.account_label,
      credential_reference: account.credential_reference ?? '',
      sender_identity: account.sender_identity ?? '',
      low_inventory_threshold: String(account.low_inventory_threshold),
    });
  }

  async function saveAccountEdit(account: Account) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/accounts/' + account.id, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          ...accountEditForm,
          credential_reference: accountEditForm.credential_reference.trim() || null,
          sender_identity: accountEditForm.sender_identity.trim() || null,
          low_inventory_threshold: Number(accountEditForm.low_inventory_threshold),
          enabled: account.enabled,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'שמירת פרטי החשבון נכשלה.');
      setEditingAccountId(null);
      setMessage('פרטי חשבון המלאי עודכנו.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שמירת פרטי החשבון נכשלה.');
    } finally {
      setSaving(false);
    }
  }

  async function setProviderEnabled(provider: Provider, enabled: boolean) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/providers/' + provider.provider_code, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ enabled }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'עדכון הספק נכשל.');
      setMessage(enabled ? 'הספק הופעל.' : 'הספק הושבת וכל נתיבי הערוצים שלו כובו.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'עדכון הספק נכשל.');
    } finally {
      setSaving(false);
    }
  }

  async function setAccountEnabled(account: Account, enabled: boolean) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/accounts/' + account.id, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          account_label: account.account_label,
          credential_reference: account.credential_reference,
          sender_identity: account.sender_identity,
          enabled,
          low_inventory_threshold: Number(account.low_inventory_threshold),
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'עדכון חשבון המלאי נכשל.');
      setMessage(enabled ? 'חשבון המלאי הופעל. יש להגדיר נתיב אם רוצים להשתמש בו.' : 'חשבון המלאי הושבת והנתיב שלו כובה.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'עדכון חשבון המלאי נכשל.');
    } finally {
      setSaving(false);
    }
  }

  async function setRoute(account: Account, enabled: boolean) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/routes/' + account.channel, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ account_id: account.id, enabled }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'הגדרת נתיב הספק נכשלה.');
      setMessage(enabled
        ? 'נתיב ' + channelLabel[account.channel] + ' עודכן. הודעות חדשות יישמרו עם החשבון הזה; הודעות שכבר שוריינו לא ינותבו מחדש.'
        : 'נתיב ' + channelLabel[account.channel] + ' הושבת. הודעות חדשות לא ישתמשו בו.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'הגדרת נתיב הספק נכשלה.');
    } finally {
      setSaving(false);
    }
  }

  async function saveTenantRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const account = data.accounts.find((item) => item.id === tenantRouteForm.account_id);
    if (!tenantRouteForm.tenant_id || !account || account.channel !== tenantRouteForm.channel) {
      setError('יש לבחור עסק וחשבון ספק מאותו ערוץ.');
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/tenant-routes/' +
        tenantRouteForm.tenant_id + '/' + tenantRouteForm.channel, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ account_id: tenantRouteForm.account_id, enabled: tenantRouteForm.enabled }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'שיוך חשבון המשנה לעסק נכשל.');
      setMessage(tenantRouteForm.enabled
        ? 'חשבון הספק שויך לעסק. הודעות חדשות של העסק בערוץ זה ישתמשו בחשבון המשויך.'
        : 'שיוך העסק הושבת. לא תתבצע נפילה לחשבון ברירת המחדל עבור עסק זה.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שיוך חשבון המשנה לעסק נכשל.');
    } finally {
      setSaving(false);
    }
  }

  async function removeTenantRoute(route: TenantRoute) {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/tenant-routes/' +
        route.tenant_id + '/' + route.channel, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'הסרת שיוך חשבון הספק נכשלה.');
      setMessage('השיוך הוסר. העסק יחזור להשתמש בנתיב ברירת המחדל של הערוץ, אם הוגדר כזה.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'הסרת שיוך חשבון הספק נכשלה.');
    } finally {
      setSaving(false);
    }
  }

  async function saveMovement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const units = Number(movementForm.units);
    const amount = movementForm.amount_minor.trim() === '' ? null : Number(movementForm.amount_minor);
    const vat = movementForm.vat_amount_minor.trim() === '' ? null : Number(movementForm.vat_amount_minor);
    const consumedDelta = movementForm.consumed_delta.trim() === '' ? null : Number(movementForm.consumed_delta);
    if (!movementForm.account_id || !Number.isSafeInteger(units) || units < 1 ||
        (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) ||
        (vat !== null && (!Number.isSafeInteger(vat) || vat < 0)) ||
        (movementForm.event_type === 'consumption_adjustment' &&
          (consumedDelta === null || !Number.isSafeInteger(consumedDelta) || consumedDelta === 0 || Math.abs(consumedDelta) !== units)) ||
        (movementForm.event_type !== 'consumption_adjustment' && consumedDelta !== null) ||
        movementForm.reason.trim().length < 3) {
      setError('יש לבחור חשבון, להזין יחידות חיוביות וסיבה. סכום ומע״מ, אם הוזנו, חייבים להיות מספרים שלמים באגורות.');
      return;
    }
    setMovementSaving(true);
    const idempotencyKey = movementIdempotencyKey || ('admin-inventory:' + movementForm.account_id + ':' + crypto.randomUUID());
    setMovementIdempotencyKey(idempotencyKey);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/communication-inventory/accounts/' + movementForm.account_id + '/movements', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          event_type: movementForm.event_type,
          idempotency_key: idempotencyKey,
          units,
          amount_minor: amount,
          vat_amount_minor: vat,
          external_reference: movementForm.external_reference.trim() || null,
          invoice_reference: movementForm.invoice_reference.trim() || null,
          currency: selectedAccount?.currency ?? 'ILS',
          reason: movementForm.reason.trim(),
          consumed_delta: consumedDelta ?? undefined,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.message ?? 'רישום תנועת המלאי נכשל.');
      setMessage(result?.applied ? 'תנועת המלאי נשמרה ועודכנה ביתרה.' : 'התנועה כבר נרשמה בעבר; לא בוצע חיוב כפול.');
      setMovementIdempotencyKey('');
      setMovementForm((current) => ({ ...current, amount_minor: '', vat_amount_minor: '', external_reference: '', invoice_reference: '', reason: '', consumed_delta: '' }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'רישום תנועת המלאי נכשל.');
    } finally {
      setMovementSaving(false);
    }
  }

  return (
    <main dir="rtl" className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-blue-700">ניהול פלטפורמה</p>
            <h1 className="mt-1 text-2xl font-bold">ניהול מלאי תקשורת</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
              ניהול חשבונות ספק חיצוני, יתרות של הספק, שיוך חשבונות לעסקים ותנועות מלאי. מכסות BTime של העסקים מנוהלות במסך נפרד.
            </p>
            <p className="mt-2 max-w-3xl text-xs leading-5 text-slate-500">
              מכסת BTime לעסקים מנוהלת בנפרד במסך המכסות. כאן מנהלים רק חשבונות אצל ספק חיצוני, למשל חשבון Vibrate של BTime או חשבון Vibrate נפרד של עסק.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/platform-admin/communication-queue" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">תור התקשורת</Link>
            <Link href="/platform-admin/channels" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">מכסות והרשאות ערוצים</Link>
            <Link href="/platform-admin" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">חזרה לניהול הפלטפורמה</Link>
          </div>
        </div>

        {error ? <BTimeFeedbackToast message={error} variant="error" dismissLabel="סגירת הודעה" onDismiss={() => { setError(''); setMessage(''); }} /> : message ? <BTimeFeedbackToast message={message} variant="success" dismissLabel="סגירת הודעה" onDismiss={() => setMessage('')} /> : null}

        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-bold">בקרה תפעולית</h2>
              <p className="mt-1 text-xs text-slate-600">סיכום חריגים ממוקד. הנתונים נטענים בכניסה למסך או ברענון ידני בלבד; אין סריקה מחזורית של עסקים ואין רענון אוטומטי.</p>
            </div>
            <p className="text-xs text-slate-500">{lastRefreshedAt ? 'עודכן: ' + new Date(lastRefreshedAt).toLocaleString('he-IL') : 'טרם נטענו נתונים'}</p>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div><strong className="block text-2xl tabular-nums">{data.monitoring.manual_review_count.toLocaleString('he-IL')}</strong><span className="block text-xs text-slate-600">פריטים לבדיקה ידנית</span><Link href="/platform-admin/communication-queue?manual_review_only=true" className="mt-1 inline-block text-xs font-semibold text-blue-900 underline">פתיחת הרשימה</Link></div>
            <div><strong className="block text-2xl tabular-nums">{data.monitoring.provider_status_due_count.toLocaleString('he-IL')}</strong><span className="block text-xs text-slate-600">בדיקות סטטוס ספק שמועדן הגיע</span></div>
            <div><strong className="block text-2xl tabular-nums">{data.monitoring.unknown_due_count.toLocaleString('he-IL')}</strong><span className="block text-xs text-slate-600">תוצאות לא ידועות שממתינות</span></div>
            <div><strong className="block text-2xl tabular-nums">{data.accounts.filter((account) => Number(account.low_inventory_threshold) > 0 && Number(account.available_units) <= Number(account.low_inventory_threshold)).length.toLocaleString('he-IL')}</strong><span className="block text-xs text-slate-600">חשבונות עם מלאי נמוך</span></div>
            <div><strong className="block text-2xl tabular-nums">{data.accounts.filter((account) => Boolean(account.provider_balance_error_code)).length.toLocaleString('he-IL')}</strong><span className="block text-xs text-slate-600">שגיאות בבדיקת יתרת ספק</span></div>
            <div><strong className="block text-2xl tabular-nums">{data.accounts.filter((account) => account.inventory_ledger_matches === false).length.toLocaleString('he-IL')}</strong><span className="block text-xs text-slate-600">אי־התאמות ביומן הפנימי</span></div>
          </div>
        </section>

        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-bold">ספק תקשורת חיצוני</h2>
          <p className="mt-1 text-xs leading-5 text-slate-600">הספק המיועד לחיבור הוא Vibrate. BTime מנהלת בנפרד את התור, ההרשאות והמכסות של העסקים; כאן מנהלים רק חשבונות אמיתיים אצל ספק התקשורת. כרגע אין חיבור פעיל ואין שליחה אמיתית.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {data.providers.filter((provider) => provider.adapter_key !== 'inventory_only').map((provider) => (
              <div key={provider.provider_code} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3">
                <div>
                  <p className="text-sm font-semibold">{provider.display_name}</p>
                  <p className="text-xs text-slate-500">{provider.supported_channels.filter((channel) => channel === 'sms').map((channel) => channelLabel[channel]).join(' · ')} · מתאם SMS קיים בקוד</p>
                  <p className="mt-1 text-xs">{provider.enabled ? 'הספק מופעל במערכת' : 'ממתין להגדרת חשבון, מפתח וזהות שולח'}</p>
                </div>
                {provider.provider_code === 'vibrate' ? (
                  <button type="button" onClick={() => void setProviderEnabled(provider, !provider.enabled)} disabled={saving || (!provider.enabled && !data.accounts.some((account) => account.provider_code === provider.provider_code && account.credential_reference?.trim() && account.sender_identity?.trim()))} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold disabled:opacity-50">
                    {provider.enabled ? 'השבת ספק' : 'הפעל לאחר הגדרת חשבון'}
                  </button>
                ) : <span className="text-xs text-slate-500">לא זמין כרגע</span>}
              </div>
            ))}
          </div>
        </section>

        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-bold">חשבונות אצל Vibrate</h2>
              <p className="mt-1 text-xs leading-5 text-slate-600">כל רשומה כאן היא חשבון אמיתי אצל ספק התקשורת. לדוגמה: חשבון BTime המרכזי, או חשבון נפרד של עסק שמתחבר ומשלם ישירות לספק. שיוך החשבון לעסק נעשה באזור הנתיבים.</p>
            </div>
            <button type="button" onClick={() => void load()} disabled={loading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50">רענון נתונים</button>
          </div>
          {loading ? <p className="text-sm text-slate-500">טוען נתוני מלאי…</p> : data.accounts.length === 0 ? (
            <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-600">עדיין לא הוגדר חשבון אצל Vibrate. אין צורך ליצור חשבון פנימי של BTime.</p>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {data.accounts.map((account) => (
                <article key={account.id} className="rounded-xl border border-slate-200 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold">{account.account_label}</h3>
                      <p className="mt-1 text-xs text-slate-500">{account.provider_name} · {channelLabel[account.channel]} · {account.external_account_ref}</p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <span className={'rounded-full px-2 py-1 text-[11px] ' + (account.enabled && data.providers.find((p) => p.provider_code === account.provider_code)?.enabled ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-600')}>
                        {account.enabled && data.providers.find((p) => p.provider_code === account.provider_code)?.enabled ? 'פעיל' : 'מושבת'}
                      </span>
                      {account.route_enabled && <span className="rounded-full bg-blue-50 px-2 py-1 text-[11px] text-blue-800">נתיב פעיל</span>}
                      {Number(account.low_inventory_threshold) > 0 && Number(account.available_units) <= Number(account.low_inventory_threshold) && (
                        <span className="rounded-full bg-amber-50 px-2 py-1 text-[11px] text-amber-800">מלאי נמוך</span>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                    <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">זמין</span><strong className="text-base tabular-nums">{Number(account.available_units).toLocaleString('he-IL')}</strong></div>
                    <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">שמורים</span><strong className="text-base tabular-nums">{Number(account.reserved_units).toLocaleString('he-IL')}</strong></div>
                    <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">נצרכו</span><strong className="text-base tabular-nums">{Number(account.consumed_units).toLocaleString('he-IL')}</strong></div>
                    <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">נרכשו</span><strong className="text-base tabular-nums">{Number(account.purchased_units).toLocaleString('he-IL')}</strong></div>
                    <div className="rounded-lg bg-slate-50 p-2"><span className="block text-slate-500">התאמת יומן פנימי</span><strong className="text-base">{account.inventory_ledger_matches === true ? 'תואם' : account.inventory_ledger_matches === false ? 'נדרשת בדיקה' : 'לא נבדק'}</strong></div>
                  </div>
                  {account.inventory_ledger_matches === false && (
                    <div className="mt-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                      <strong>נמצאה אי־התאמה בין המונים ליומן התנועות.</strong>
                      <p>לפי היומן — זמין: {Number(account.ledger_available_units ?? 0).toLocaleString('he-IL')}, שמור: {Number(account.ledger_reserved_units ?? 0).toLocaleString('he-IL')}, נצרך: {Number(account.ledger_consumed_units ?? 0).toLocaleString('he-IL')}, נרכש: {Number(account.ledger_purchased_units ?? 0).toLocaleString('he-IL')}.</p>
                    </div>
                  )}
                  {account.provider_reported_balance_units != null && (
                    <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                      <p>יתרת ספק מדווחת: <strong className="tabular-nums">{Number(account.provider_reported_balance_units).toLocaleString('he-IL')}</strong></p>
                      <p>צפי פנימי להשוואה (זמין + שמור): <strong className="tabular-nums">{(Number(account.available_units) + Number(account.reserved_units)).toLocaleString('he-IL')}</strong></p>
                      <p>פער: <strong className="tabular-nums">{(Number(account.provider_reported_balance_units) - Number(account.available_units) - Number(account.reserved_units)).toLocaleString('he-IL')}</strong></p>
                      {account.provider_balance_checked_at && <p className="mt-1 text-slate-500">נבדק: {new Date(account.provider_balance_checked_at).toLocaleString('he-IL')}</p>}
                    </div>
                  )}
                  {account.provider_balance_error_code && <p className="mt-2 text-xs text-amber-700">בדיקת יתרת ספק נכשלה: {account.provider_balance_error_code}</p>}
                  <div className="mt-3 space-y-1 text-xs text-slate-600">
                    <p>מדיניות יחידות: {policyLabel[account.inventory_unit_policy]}</p>
                    <p>סף התראה: {Number(account.low_inventory_threshold).toLocaleString('he-IL')} · מטבע: {account.currency}</p>
                    {account.credential_reference && <p>הפניה לסוד: {account.credential_reference}</p>}
                    {account.sender_identity && <p>זהות שולח: {account.sender_identity}</p>}
                  </div>
                  {editingAccountId === account.id && (
                    <div className="mt-3 grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
                      <label className="text-xs font-medium text-slate-700">שם החשבון
                        <input value={accountEditForm.account_label} onChange={(event) => setAccountEditForm((current) => ({ ...current, account_label: event.target.value }))} maxLength={120} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                      <label className="text-xs font-medium text-slate-700">הפניה לשם הסוד
                        <input value={accountEditForm.credential_reference} onChange={(event) => setAccountEditForm((current) => ({ ...current, credential_reference: event.target.value }))} maxLength={128} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                      <label className="text-xs font-medium text-slate-700">זהות שולח
                        <input value={accountEditForm.sender_identity} onChange={(event) => setAccountEditForm((current) => ({ ...current, sender_identity: event.target.value }))} maxLength={120} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                      <label className="text-xs font-medium text-slate-700">סף התראה על יתרת ספק נמוכה נמוך
                        <input type="number" min="0" max="1000000000" step="1" value={accountEditForm.low_inventory_threshold} onChange={(event) => setAccountEditForm((current) => ({ ...current, low_inventory_threshold: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm" />
                      </label>
                      <p className="text-xs leading-5 text-slate-500 sm:col-span-2">מזהה החשבון אצל הספק, הערוץ ומדיניות היחידות נשארים קבועים כדי לשמור על רציפות היסטוריית המלאי.</p>
                      <div className="flex gap-2 sm:col-span-2">
                        <button type="button" onClick={() => void saveAccountEdit(account)} disabled={saving || !accountEditForm.account_label.trim() || !/^\d+$/.test(accountEditForm.low_inventory_threshold)} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">שמור פרטים</button>
                        <button type="button" onClick={() => setEditingAccountId(null)} disabled={saving} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">ביטול</button>
                      </div>
                    </div>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => startEditAccount(account)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">עריכת פרטי חשבון</button>
                    <button type="button" onClick={() => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, account_id: account.id })); }} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">רישום תנועה לחשבון</button>
                    {account.enabled ? (
                      <button type="button" onClick={() => void setAccountEnabled(account, false)} disabled={saving} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50">השבת חשבון</button>
                    ) : data.providers.find((p) => p.provider_code === account.provider_code)?.enabled ? (
                      <button type="button" onClick={() => void setAccountEnabled(account, true)} disabled={saving} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50">הפעל חשבון</button>
                    ) : null}
                    {!account.route_enabled && account.enabled && data.providers.find((p) => p.provider_code === account.provider_code)?.enabled && (
                      <button type="button" onClick={() => void setRoute(account, true)} disabled={saving} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">הגדר כנתיב {channelLabel[account.channel]}</button>
                    )}
                    {account.route_enabled && (
                      <button type="button" onClick={() => void setRoute(account, false)} disabled={saving} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50">השבת נתיב {channelLabel[account.channel]}</button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-bold">שיוך חשבון ספק לעסק</h2>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            Vibrate מאפשרת תת־חשבון לכל עסק עם יתרה, מפתח API וזהות שולח משלו. כאן משייכים חשבון קיים לעסק ולערוץ; השיוך העסקי גובר על נתיב ברירת המחדל. שיוך מושבת חוסם שליחה לעסק ואינו מעביר אותה לחשבון של עסק אחר.
          </p>
          <form onSubmit={saveTenantRoute} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-medium text-slate-700">עסק
              <select required value={tenantRouteForm.tenant_id} onChange={(event) => setTenantRouteForm((current) => ({ ...current, tenant_id: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                <option value="">בחר עסק</option>
                {data.businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">ערוץ
              <select value={tenantRouteForm.channel} onChange={(event) => {
                const channel = event.target.value as Channel;
                setTenantRouteForm((current) => ({ ...current, channel, account_id: data.accounts.find((account) => account.channel === channel)?.id ?? '' }));
              }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                <option value="sms">SMS</option><option value="whatsapp">WhatsApp</option>
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">חשבון ספק / תת־חשבון
              <select required value={tenantRouteForm.account_id} onChange={(event) => setTenantRouteForm((current) => ({ ...current, account_id: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                <option value="">בחר חשבון</option>
                {data.accounts.filter((account) => account.channel === tenantRouteForm.channel).map((account) => <option key={account.id} value={account.id}>{account.account_label} · {account.provider_name} · {account.enabled ? 'פעיל' : 'מושבת'}</option>)}
              </select>
            </label>
            <div className="flex flex-col justify-end gap-2">
              <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={tenantRouteForm.enabled} onChange={(event) => setTenantRouteForm((current) => ({ ...current, enabled: event.target.checked }))} />שיוך פעיל</label>
              <button type="submit" disabled={saving || !tenantRouteForm.tenant_id || !tenantRouteForm.account_id} className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">שמירת שיוך לעסק</button>
            </div>
          </form>
          <div className="mt-4 overflow-x-auto">
            {data.tenant_routes.length === 0 ? <p className="text-xs text-slate-500">אין עדיין שיוכים ייעודיים לעסקים. עסקים ללא שיוך משתמשים בנתיב ברירת המחדל של הערוץ.</p> : (
              <table className="w-full min-w-[620px] text-right text-xs">
                <thead><tr className="border-b border-slate-200 text-slate-500"><th className="p-2">עסק</th><th className="p-2">ערוץ</th><th className="p-2">חשבון</th><th className="p-2">סטטוס</th><th className="p-2">פעולה</th></tr></thead>
                <tbody>{data.tenant_routes.map((route) => <tr key={route.tenant_id + route.channel} className="border-b border-slate-100"><td className="p-2">{route.business_name}</td><td className="p-2">{channelLabel[route.channel]}</td><td className="p-2">{route.account_label} · {route.provider_code}</td><td className="p-2">{route.enabled ? 'פעיל' : 'מושבת (חוסם שליחה)'}</td><td className="p-2"><button type="button" onClick={() => void removeTenantRoute(route)} disabled={saving} className="rounded-lg border border-slate-300 px-2 py-1 text-xs disabled:opacity-50">הסר שיוך</button></td></tr>)}</tbody>
              </table>
            )}
          </div>
        </section>

        <div className="mb-6 grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <h2 className="font-bold">הוספת חשבון אצל Vibrate</h2>
            <p className="mt-1 text-xs leading-5 text-slate-600">יוצרים כאן רשומה שמייצגת חשבון קיים אצל Vibrate. זה לא פותח חשבון אצל הספק ולא מבצע רכישה. אפשר ליצור חשבון מרכזי של BTime או חשבון נפרד של עסק. לא מזינים כאן סיסמה או מפתח API עצמו.</p>
            <form onSubmit={createAccount} className="mt-4 space-y-3">
              <label className="block text-xs font-medium text-slate-700">ספק
                <select value={accountForm.provider_code} onChange={(event) => changeProvider(event.target.value)} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                  {data.providers.map((provider) => <option key={provider.provider_code} value={provider.provider_code}>{provider.display_name} {provider.enabled ? '' : '(מושבת)'}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-700">ערוץ
                <select value={accountForm.channel} onChange={(event) => setAccountForm((current) => ({ ...current, channel: event.target.value as Channel,
                  inventory_unit_policy: event.target.value === 'whatsapp' ? 'single_message' : (current.provider_code === 'vibrate' ? 'vibrate_256_chars' : 'btime_sms_segments') }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                  {availableChannels.map((channel) => <option key={channel} value={channel}>{channelLabel[channel]}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-700">שם לזיהוי אצלנו
                <input required maxLength={120} value={accountForm.account_label} onChange={(event) => setAccountForm((current) => ({ ...current, account_label: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" placeholder="לדוגמה: חשבון SMS מרכזי של BTime" />
                <span className="mt-1 block font-normal text-slate-500">שם פנימי בלבד, כדי שנזהה את החשבון ברשימה.</span>
              </label>
              <label className="block text-xs font-medium text-slate-700">מזהה החשבון אצל Vibrate
                <input required maxLength={255} value={accountForm.external_account_ref} onChange={(event) => setAccountForm((current) => ({ ...current, external_account_ref: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" placeholder="אם אין מזהה נפרד, השאר main" />
                <span className="mt-1 block font-normal text-slate-500">מזהה שקיבלת מהספק. אם מדובר בחשבון API יחיד, main הוא מזהה פנימי לצורך זיהוי החשבון אצלנו.</span>
              </label>
              <label className="block text-xs font-medium text-slate-700">שם הסוד ב-Railway (רק שם, לא הערך)
                <input maxLength={128} value={accountForm.credential_reference} onChange={(event) => setAccountForm((current) => ({ ...current, credential_reference: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" placeholder="למשל: VIBRATE_API_TOKEN" />
                <span className="mt-1 block font-normal text-slate-500">השם המדויק של משתנה הסביבה שבו יישמר מפתח ה-API. את המפתח עצמו מגדירים ב-Railway.</span>
              </label>
              <label className="block text-xs font-medium text-slate-700">זהות שולח שאושרה אצל Vibrate
                <input maxLength={120} value={accountForm.sender_identity} onChange={(event) => setAccountForm((current) => ({ ...current, sender_identity: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" placeholder="שם/מזהה השולח המאושר" />
                <span className="mt-1 block font-normal text-slate-500">ממלאים רק לאחר שהספק אישר את זהות השולח.</span>
              </label>
              <label className="block text-xs font-medium text-slate-700">איך Vibrate מחשבת יחידות SMS
                <select value={accountForm.inventory_unit_policy} onChange={(event) => setAccountForm((current) => ({ ...current, inventory_unit_policy: event.target.value as UnitPolicy }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                  {(accountForm.provider_code === 'vibrate'
                    ? ['vibrate_256_chars']
                    : accountForm.channel === 'whatsapp'
                      ? ['single_message']
                      : ['btime_sms_segments', 'single_message']).map((policy) => (
                    <option key={policy} value={policy}>{policyLabel[policy as UnitPolicy]}</option>
                  ))}
                </select>
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium text-slate-700">מטבע
                  <input required maxLength={3} value={accountForm.currency} onChange={(event) => setAccountForm((current) => ({ ...current, currency: event.target.value.toUpperCase() }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
                </label>
                <label className="block text-xs font-medium text-slate-700">התרעה כשנותרו פחות מ־(יחידות)
                  <input type="number" min="0" max="1000000000" step="1" value={accountForm.low_inventory_threshold} onChange={(event) => setAccountForm((current) => ({ ...current, low_inventory_threshold: event.target.value }))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
                </label>
              </div>
              <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">החשבון ייווצר במצב מושבת. יצירת הרשומה לא פותחת חשבון אצל Vibrate, לא רוכשת יחידות ולא מפעילה שליחה.</p>
              <button type="submit" disabled={saving} className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'שומר…' : 'יצירת חשבון ספק'}</button>
            </form>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <h2 className="font-bold">רישום רכישה או תיקון יתרה אצל Vibrate</h2>
            <p className="mt-1 text-xs leading-5 text-slate-600">רושמים רק רכישה שבוצעה בפועל או תיקון שאומת מול הספק. כל פעולה מתועדת ביומן ולא ניתן לערוך או למחוק את ההיסטוריה.</p>
            <form onSubmit={saveMovement} className="mt-4 space-y-3">
              <label className="block text-xs font-medium text-slate-700">חשבון
                <select required value={movementForm.account_id} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, account_id: event.target.value })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                  <option value="">בחר חשבון</option>
                  {data.accounts.map((account) => <option key={account.id} value={account.id}>{account.account_label} · {account.provider_name} · {channelLabel[account.channel]}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-700">סוג תנועה
                <select value={movementForm.event_type} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, event_type: event.target.value as typeof current.event_type, consumed_delta: '' })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
                  {Object.entries(movementLabel).filter(([key]) => !['reserve', 'consume', 'release'].includes(key)).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-700">יחידות
                <input required type="number" min="1" max="1000000000" step="1" value={movementForm.units} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, units: event.target.value })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium text-slate-700">סכום (אגורות)
                  <input type="number" min="0" step="1" value={movementForm.amount_minor} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, amount_minor: event.target.value })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
                </label>
                <label className="block text-xs font-medium text-slate-700">מע״מ (אגורות)
                  <input type="number" min="0" step="1" value={movementForm.vat_amount_minor} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, vat_amount_minor: event.target.value })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
                </label>
              </div>
              <label className="block text-xs font-medium text-slate-700">אסמכתת רכישה / ספק
                <input maxLength={255} value={movementForm.external_reference} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, external_reference: event.target.value })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
              </label>
              <label className="block text-xs font-medium text-slate-700">מספר חשבונית
                <input maxLength={255} value={movementForm.invoice_reference} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, invoice_reference: event.target.value })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" />
              </label>
              {movementForm.event_type === 'consumption_adjustment' && (
                <label className="block text-xs font-medium text-slate-700">שינוי בצריכה (מספר חתום)
                  <input required type="number" step="1" value={movementForm.consumed_delta} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, consumed_delta: event.target.value })); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" placeholder="חיובי להגדלת צריכה, שלילי להפחתתה" />
                </label>
              )}
              <label className="block text-xs font-medium text-slate-700">סיבה / הערה (חובה)
                <textarea required minLength={3} maxLength={500} rows={3} value={movementForm.reason} onChange={(event) => { setMovementIdempotencyKey(''); setMovementForm((current) => ({ ...current, reason: event.target.value })); }} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
              <button type="submit" disabled={movementSaving || !data.accounts.length} className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{movementSaving ? 'שומר…' : 'רישום תנועת מלאי'}</button>
            </form>
          </section>
        </div>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <h2 className="font-bold">היסטוריית רכישות ותנועות אצל הספק</h2>
          <p className="mt-1 text-xs text-slate-600">רישום מרכזי של רכישות, התאמות, שריונים, צריכות וזיכויים. ההיסטוריה נשמרת גם אם עסק נמחק. מוצגות עד 100 התנועות האחרונות.</p>
          {data.recent_events.length === 0 ? <p className="mt-3 text-sm text-slate-500">עדיין אין תנועות מלאי.</p> : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[900px] text-right text-xs">
                <thead><tr className="border-b border-slate-200 text-slate-500">
                  <th className="p-2">תאריך</th><th className="p-2">חשבון / ספק</th><th className="p-2">תנועה</th><th className="p-2">יחידות</th><th className="p-2">זמין / שמור / נצרך</th><th className="p-2">סכום / מע״מ</th><th className="p-2">אסמכתאות</th><th className="p-2">סיבה</th><th className="p-2">עסק</th>
                </tr></thead>
                <tbody>
                  {data.recent_events.map((event) => (
                    <tr key={event.id} className="border-b border-slate-100 align-top">
                      <td className="whitespace-nowrap p-2">{new Date(event.created_at).toLocaleString('he-IL')}</td>
                      <td className="p-2">{event.account_label}<span className="block text-slate-500">{event.provider_code}</span></td>
                      <td className="p-2">{movementLabel[event.event_type] ?? event.event_type}</td>
                      <td className="p-2 tabular-nums">{Number(event.units).toLocaleString('he-IL')}</td>
                      <td className="p-2 tabular-nums">{event.available_delta} / {event.reserved_delta} / {event.consumed_delta}</td>
                      <td className="p-2 tabular-nums">{event.amount_minor == null ? '—' : (Number(event.amount_minor) / 100).toLocaleString('he-IL', { style: 'currency', currency: event.currency })}<span className="block text-slate-500">{event.vat_amount_minor == null ? '' : 'מע״מ ' + (Number(event.vat_amount_minor) / 100).toLocaleString('he-IL', { style: 'currency', currency: event.currency })}</span></td>
                      <td className="p-2">{event.invoice_reference || event.external_reference || '—'}</td>
                      <td className="max-w-48 whitespace-normal p-2">{event.reason}</td>
                      <td className="p-2">{event.business_name || event.tenant_id || '—'}<span className="block text-slate-500">{event.actor_email || event.actor_platform_account_id || ''}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <p className="mt-4 text-xs leading-5 text-slate-500">
          היתרה שמדווחת על ידי Vibrate משמשת להשוואה בלבד ואינה מתקנת אוטומטית את הרישום הפנימי. כל חשבון ספק מנהל יתרה נפרדת.
        </p>
      </div>
    </main>
  );
}
