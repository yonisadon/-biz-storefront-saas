'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { FormEvent } from 'react';
import PalettePicker from '@/components/PalettePicker';
import StorefrontDesignPicker from '@/components/StorefrontDesignPicker';
import { BRAND_PALETTES, type PaletteId } from '@/lib/palettes';
import { translatePlatform, type PlatformLanguage } from '@/lib/platformI18n';
import './admin.css';

type CreatedBusiness = {
  id: string;
  name: string;
  slug: string;
  database: string;
  public_url: string;
  management_url: string;
  status: string;
  storage_mode?: 'shared' | 'dedicated';
  storage_server_id?: string;
};

type BusinessOption = { id: string; name: string; slug: string; status: string; storage_mode?: 'shared' | 'dedicated'; storage_server_id?: string; email?: string | null; phone?: string | null; owner_email?: string | null; owner_phone?: string | null; owner_email_verified?: boolean; created_at?: string; subscription_status?: string | null; plan_code?: 'standard' | 'plus' | null; trial_ends_at?: string | null; current_period_ends_at?: string | null; deletion_request_status?: string | null; domains: { domain: string; is_verified: boolean; is_primary: boolean }[] };
type AdminOverview = { total_businesses: number; active_businesses: number; suspended_businesses: number; trialing_subscriptions: number; paid_subscriptions: number; pending_deletion_requests: number };
type DeletionRequest = { id: string; tenant_id: string | null; reason: string | null; status: string; requested_at: string; reviewed_at?: string | null; review_note?: string | null; completed_at?: string | null; business_name: string; business_slug: string; owner_email?: string | null; owner_phone?: string | null; database_name?: string | null; storage_operation_id?: string | null; storage_operation_status?: string | null; storage_operation_last_error?: string | null; storage_mode?: 'shared' | 'dedicated' | null; storage_server_id?: string | null; storage_server_name?: string | null; storage_database_name?: string | null; storage_target_id?: string | null; media_manifest_count?: number | null; backup_verified_at?: string | null; backup_reference?: string | null; backup_verified_by?: string | null };
type BusinessSyncRecovery = { id: string; tenant_id: string; business_name?: string | null; slug?: string | null; operation_type: string; resource_key: string; status: string; attempts: number; last_error_code?: string | null; requested_by: string; created_at: string; updated_at: string; desired_action?: string | null };
type StorageMappingRecovery = { tenant_id: string; slug?: string | null; business_status?: string | null; database_name?: string | null; expected_database_name?: string | null; mapping_status: string; server_id?: string | null; target_id?: string | null; storage_mode?: 'shared' | 'dedicated' | null; target_state?: string | null; server_enabled?: boolean | null; mapping_source?: string | null };

type DomainSetup = { domain: string; verified: boolean; verification: { type: string; name: string; value: string }; next_step: string };
type ManagementLinkInfo = { available: boolean; requires_association: boolean; management_url?: string };
type StorageCreationServer = { server_id: string; display_name: string; provider: string | null; shared_target: { target_id: string; database_name: string } | null };
type StorageDefaultPolicy = { default_mode: 'shared' | 'dedicated'; default_server_id: string | null; default_shared_target_id: string | null; configured?: boolean };


export default function PlatformAdminPage() {
  const [accessState, setAccessState] = useState<'checking' | 'allowed'>('checking');
  const [checkingLanguage, setCheckingLanguage] = useState<PlatformLanguage | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [phone, setPhone] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [email, setEmail] = useState('');
  const [palette, setPalette] = useState<PaletteId>('natural');
  const [storefrontTheme, setStorefrontTheme] = useState<'soft' | 'flat' | 'editorial' | 'creative'>('soft');
  const [galleryLayout, setGalleryLayout] = useState<'slider' | 'thumbnails'>('slider');
  const [productLayout, setProductLayout] = useState<'cards' | 'list' | 'carousel' | 'luxury_catalog'>('cards');
  const [serviceLayout, setServiceLayout] = useState<'cards' | 'list' | 'carousel' | 'luxury_catalog'>('cards');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<CreatedBusiness | null>(null);
  const [domain, setDomain] = useState('');
  const [domainSetup, setDomainSetup] = useState<DomainSetup | null>(null);
  const [domainMessage, setDomainMessage] = useState('');
  const [domainLoading, setDomainLoading] = useState(false);
  const [businesses, setBusinesses] = useState<BusinessOption[]>([]);
  const [selectedBusinessId, setSelectedBusinessId] = useState('');
  const [businessesMessage, setBusinessesMessage] = useState('');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [deletionRequests, setDeletionRequests] = useState<DeletionRequest[]>([]);
  const [businessSyncRecovery, setBusinessSyncRecovery] = useState<BusinessSyncRecovery[]>([]);
  const [storageMappingRecovery, setStorageMappingRecovery] = useState<StorageMappingRecovery[]>([]);
  const [syncRetryingId, setSyncRetryingId] = useState<string | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminMessage, setAdminMessage] = useState('');
  const [businessSearch, setBusinessSearch] = useState('');
  const [businessStatusFilter, setBusinessStatusFilter] = useState('all');
  const [subscriptionFilter, setSubscriptionFilter] = useState('all');
  const [emailVerificationFilter, setEmailVerificationFilter] = useState('all');
  const [managementLinks, setManagementLinks] = useState<Record<string, ManagementLinkInfo>>({});
  const [legacyLinkInputs, setLegacyLinkInputs] = useState<Record<string, string>>({});
  const [managementLinkLoading, setManagementLinkLoading] = useState<string | null>(null);
  const [platformManagementOpen, setPlatformManagementOpen] = useState(false);
  const [storageServers, setStorageServers] = useState<StorageCreationServer[]>([]);
  const [storageDefaultMode, setStorageDefaultMode] = useState<'shared' | 'dedicated'>('shared');
  const [storageDefaultServerId, setStorageDefaultServerId] = useState('');
  const [storageDefaultSharedTargetId, setStorageDefaultSharedTargetId] = useState('');
  const [storagePolicyConfigured, setStoragePolicyConfigured] = useState(false);
  const [createStorageMode, setCreateStorageMode] = useState<'shared' | 'dedicated'>('shared');
  const [createStorageServerId, setCreateStorageServerId] = useState('');
  const [storagePolicySaving, setStoragePolicySaving] = useState(false);
  const [newStorageServerId, setNewStorageServerId] = useState('');
  const [newStorageServerName, setNewStorageServerName] = useState('');
  const [newStorageProvider, setNewStorageProvider] = useState('railway');
  const [storageServerSaving, setStorageServerSaving] = useState(false);
  const [sharedTargetCreatingId, setSharedTargetCreatingId] = useState<string | null>(null);
  const [storageSetupMessage, setStorageSetupMessage] = useState('');


  useEffect(() => {
    let cancelled = false;
    let verifying = false;
    const clearProtectedState = () => {
      setBusinesses([]);
      setStorageServers([]);
      setStorageDefaultServerId('');
      setStorageDefaultSharedTargetId('');
      setStoragePolicyConfigured(false);
      setOverview(null);
      setDeletionRequests([]);
      setBusinessSyncRecovery([]);
      setStorageMappingRecovery([]);
      setSyncRetryingId(null);
      setCreated(null);
      setSelectedBusinessId('');
      setDomainSetup(null);
      setName('');
      setSlug('');
      setPhone('');
      setWhatsappNumber('');
      setEmail('');
      setDomain('');
      setDomainMessage('');
      setBusinessSearch('');
      setBusinessStatusFilter('all');
      setSubscriptionFilter('all');
      setEmailVerificationFilter('all');
      setManagementLinks({});
      setLegacyLinkInputs({});
      setManagementLinkLoading(null);
      setError('');
      setAdminMessage('');
      setBusinessesMessage('');
    };
    async function verifyPlatformAdmin() {
      if (verifying || cancelled) return;
      verifying = true;
      setAccessState('checking');
      try {
        const response = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin', headers: { 'Cache-Control': 'no-cache' } });
        if (!response.ok) {
          clearProtectedState();
          if (!cancelled) window.location.replace('/login?next=%2Fplatform-admin');
          return;
        }
        const data = await response.json().catch(() => null);
        const preferredLanguage = data?.user?.preferred_language;
        if (!cancelled) setCheckingLanguage(preferredLanguage === 'en' || preferredLanguage === 'ru' ? preferredLanguage : 'he');
        if (data?.user?.role !== 'super_admin') {
          clearProtectedState();
          if (!cancelled) window.location.replace('/account');
          return;
        }
        if (!cancelled) setAccessState('allowed');
      } catch {
        clearProtectedState();
        if (!cancelled) window.location.replace('/login?next=%2Fplatform-admin');
      } finally {
        verifying = false;
      }
    }
    const endSession = () => {
      setAccessState('checking');
      clearProtectedState();
      window.location.replace('/login');
    };
    const handlePageShow = () => { void verifyPlatformAdmin(); };
    const handleStorage = (event: StorageEvent) => { if (event.key === 'btime-session-ended') endSession(); };
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('btime-auth') : null;
    const handleBroadcast = (event: MessageEvent) => { if (event.data === 'session-ended') endSession(); };
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('storage', handleStorage);
    channel?.addEventListener('message', handleBroadcast);
    void verifyPlatformAdmin();
    return () => {
      cancelled = true;
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('storage', handleStorage);
      channel?.removeEventListener('message', handleBroadcast);
      channel?.close();
    };
  }, []);
  const targetBusinessId = selectedBusinessId || created?.id;
  const targetBusiness = businesses.find((business) => business.id === targetBusinessId);
  const filteredBusinesses = businesses.filter((business) => {
    const term = businessSearch.trim().toLocaleLowerCase('he-IL');
    const matchesSearch = !term || [business.name, business.slug, business.owner_email, business.owner_phone, business.email, business.phone].some((value) => value?.toLocaleLowerCase('he-IL').includes(term));
    const matchesStatus = businessStatusFilter === 'all' || business.status === businessStatusFilter;
    const matchesSubscription = subscriptionFilter === 'all' || (subscriptionFilter === 'none' ? !business.subscription_status : business.subscription_status === subscriptionFilter);
    const matchesVerification = emailVerificationFilter === 'all' || (emailVerificationFilter === 'verified' ? Boolean(business.owner_email) && business.owner_email_verified === true : emailVerificationFilter === 'unverified' ? Boolean(business.owner_email) && business.owner_email_verified !== true : emailVerificationFilter === 'no_owner' ? !business.owner_email : false);
    return matchesSearch && matchesStatus && matchesSubscription && matchesVerification;
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError('');
    setCreated(null);
    setDomainSetup(null);
    setDomainMessage('');
    try {
      const response = await fetch('/api/admin/businesses', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          name,
          slug,
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(whatsappNumber.trim() ? { whatsapp_number: whatsappNumber.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          storage_mode: createStorageMode,
          storage_server_id: createStorageServerId,
          branding: { colors: BRAND_PALETTES[palette].colors, storefront_theme: storefrontTheme, hero_gallery_layout: galleryLayout, product_layout: productLayout, service_layout: serviceLayout },
        }),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const messages: Record<string, string> = {
          unauthorized: 'נדרשת התחברות לחשבון סופר אדמין מורשה.',
          admin_not_configured: 'שירות ניהול הפלטפורמה אינו מוגדר בשרת.',
          provisioning_not_configured: 'חסרות הגדרות מסד הנתונים או כתובת האתר בשרת.',
          slug_already_exists: 'כתובת האתר הזו כבר תפוסה.',
          invalid_il_phone: 'יש להזין מספר טלפון ישראלי תקין.',
          business_provisioning_failed: 'יצירת העסק נכשלה. בדוק את לוג השרת לפני ניסיון חוזר.',
        };
        throw new Error(messages[data?.error] ?? data?.message ?? 'לא ניתן ליצור את העסק כרגע.');
      }
      setCreated(data as CreatedBusiness);
      setSelectedBusinessId((data as CreatedBusiness).id);
      setBusinesses((current) => {
        const item = data as CreatedBusiness;
        const existing = current.find((business) => business.id === item.id);
        const option: BusinessOption = { id: item.id, name: item.name, slug: item.slug, status: item.status, storage_mode: item.storage_mode, storage_server_id: item.storage_server_id, domains: existing?.domains ?? [] };
        return existing ? current.map((business) => business.id === item.id ? option : business) : [option, ...current];
      });
      setName('');
      setSlug('');
      setPhone('');
      setWhatsappNumber('');
      setEmail('');
      setPalette('natural');
      setStorefrontTheme('soft');
      setGalleryLayout('slider');
      setProductLayout('cards');
      setServiceLayout('cards');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'אירעה שגיאה לא צפויה.');
    } finally {
      setLoading(false);
    }
  }


  const loadAdminData = useCallback(async () => {
    setAdminLoading(true);
    setAdminMessage('');
    try {
      const [overviewResponse, businessesResponse, deletionResponse, recoveryResponse, storageOptionsResponse, storagePolicyResponse] = await Promise.all([
        fetch('/api/admin/overview', { cache: 'no-store' }),
        fetch('/api/admin/businesses', { cache: 'no-store' }),
        fetch('/api/admin/deletion-requests', { cache: 'no-store' }),
        fetch('/api/admin/business-sync-recovery', { cache: 'no-store' }),
        fetch('/api/admin/storage/creation-options', { cache: 'no-store' }),
        fetch('/api/admin/storage/default-policy', { cache: 'no-store' }),
      ]);
      const [overviewData, businessesData, deletionData, recoveryData, storageOptionsData, storagePolicyData] = await Promise.all([
        overviewResponse.json().catch(() => null),
        businessesResponse.json().catch(() => null),
        deletionResponse.json().catch(() => null),
        recoveryResponse.json().catch(() => null),
        storageOptionsResponse.json().catch(() => null),
        storagePolicyResponse.json().catch(() => null),
      ]);
      if (!overviewResponse.ok || !businessesResponse.ok || !deletionResponse.ok || !recoveryResponse.ok) {
        throw new Error('לא ניתן לטעון את נתוני הניהול. התחבר באמצעות חשבון שהוגדר במסד הנתונים בתפקיד super_admin.');
      }
      setOverview(overviewData as AdminOverview);
      setBusinesses((businessesData?.businesses ?? []) as BusinessOption[]);
      setDeletionRequests((deletionData?.requests ?? []) as DeletionRequest[]);
      setBusinessSyncRecovery((recoveryData?.operations ?? []) as BusinessSyncRecovery[]);
      setStorageMappingRecovery((recoveryData?.storage_mappings ?? []) as StorageMappingRecovery[]);
      const servers = (storageOptionsData?.servers ?? []) as StorageCreationServer[];
      setStorageServers(servers);
      const policy = storagePolicyData?.policy as StorageDefaultPolicy | undefined;
      if (policy?.configured || policy?.default_server_id) {
        setStorageDefaultMode(policy.default_mode);
        setStorageDefaultServerId(policy.default_server_id ?? '');
        setStorageDefaultSharedTargetId(policy.default_shared_target_id ?? '');
        setStoragePolicyConfigured(Boolean(policy.configured ?? true));
        setCreateStorageMode(policy.default_mode);
        setCreateStorageServerId(policy.default_server_id ?? '');
      } else {
        const sharedServer = servers.find((server) => server.shared_target);
        const firstServer = sharedServer ?? servers[0];
        setStorageDefaultMode('shared');
        setStorageDefaultServerId(firstServer?.server_id ?? '');
        setStorageDefaultSharedTargetId(sharedServer?.shared_target?.target_id ?? '');
        setStoragePolicyConfigured(false);
       setNewStorageServerId('');
       setNewStorageServerName('');
       setStorageSetupMessage('');
        setCreateStorageMode('shared');
        setCreateStorageServerId(firstServer?.server_id ?? '');
      }
      setAdminMessage('נתוני המערכת עודכנו.');
    } catch (err) {
      setAdminMessage(err instanceof Error ? err.message : 'טעינת נתוני הניהול נכשלה.');
    } finally {
      setAdminLoading(false);
    }
  }, []);

  // Platform data is loaded only when the super admin explicitly opens platform management.


  async function retryBusinessSync(operationId: string) {
    setSyncRetryingId(operationId);
    setAdminMessage('');
    try {
      const response = await fetch('/api/admin/business-sync-recovery/' + operationId + '/retry', {
        method: 'POST',
        cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const messages: Record<string, string> = {
          business_sync_operation_not_recoverable: 'הפעולה כבר מתבצעת או שאינה ניתנת לשחזור כרגע.',
          business_sync_pending_recovery: 'השחזור עדיין נכשל. הפעולה נשארה בתור לטיפול נוסף.',
          domain_already_registered: 'הדומיין כבר משויך לעסק אחר. יש לבדוק את הבעלות לפני ניסיון נוסף.',
        };
        throw new Error(messages[data?.error] ?? data?.message ?? 'לא ניתן לשחזר את הפעולה כרגע.');
      }
      await loadAdminData();
      setAdminMessage('הסנכרון שוחזר בהצלחה.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'השחזור נכשל.';
      await loadAdminData();
      setAdminMessage(message);
    } finally {
      setSyncRetryingId(null);
    }
  }

  async function updateBusinessStatus(id: string, status: string) {
    setAdminLoading(true); setAdminMessage('');
    try {
      const response = await fetch(`/api/admin/businesses/${id}/status`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status }), cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לעדכן את סטטוס העסק.');
      setBusinesses(current => current.map(item => item.id === id ? { ...item, status: data.status } : item));
      setAdminMessage('סטטוס העסק עודכן.');
    } catch (err) { setAdminMessage(err instanceof Error ? err.message : 'עדכון נכשל.'); }
    finally { setAdminLoading(false); }
  }

  async function updateSubscription(id: string, status: string, planCode?: 'standard' | 'plus') {
    setAdminLoading(true); setAdminMessage('');
    try {
      const body = {
        status,
        ...(status === 'trialing' ? { trial_ends_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() } : {}),
        ...(planCode ? { plan_code: planCode } : {}),
      };
      const response = await fetch(`/api/admin/businesses/${id}/subscription`, {
        method: 'PATCH', headers: { 'content-type': 'application/json', },
        body: JSON.stringify(body), cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לעדכן את המנוי.');
      setBusinesses(current => current.map(item => item.id === id ? { ...item, subscription_status: data.status, plan_code: data.plan_code, trial_ends_at: data.trial_ends_at, current_period_ends_at: data.current_period_ends_at } : item));
      setAdminMessage('פרטי המנוי עודכנו.');
      await loadAdminData();
    } catch (err) { setAdminMessage(err instanceof Error ? err.message : 'עדכון נכשל.'); }
    finally { setAdminLoading(false); }
  }

  async function verifyOwnerEmail(id: string) {
    if (!window.confirm('לאמת ידנית את כתובת המייל של בעל העסק? יש לבצע זאת רק לאחר בדיקת זהותו או אישורו בערוץ אחר.')) return;
    setAdminLoading(true); setAdminMessage('');
    try {
      const response = await fetch(`/api/admin/businesses/${id}/owner-email-verification`, {
        method: 'PATCH', cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לאמת את כתובת המייל.');
      setBusinesses(current => current.map(item => item.id === id ? { ...item, owner_email_verified: true } : item));
      setAdminMessage('כתובת המייל של בעל העסק סומנה כמאומתת ידנית. הפעולה תועדה.');
    } catch (err) { setAdminMessage(err instanceof Error ? err.message : 'האימות נכשל.'); }
    finally { setAdminLoading(false); }
  }

  async function loadBusinessManagementLink(id: string) {
    setManagementLinkLoading(id);
    setAdminMessage('');
    try {
      const response = await fetch(`/api/admin/businesses/${id}/management-link`, { cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לטעון את קישור הניהול.');
      setManagementLinks(current => ({ ...current, [id]: data as ManagementLinkInfo }));
    } catch (err) {
      setAdminMessage(err instanceof Error ? err.message : 'טעינת קישור הניהול נכשלה.');
    } finally {
      setManagementLinkLoading(null);
    }
  }

  async function associateBusinessManagementLink(id: string) {
    const management_url = legacyLinkInputs[id]?.trim();
    if (!management_url) return;
    setManagementLinkLoading(id);
    setAdminMessage('');
    try {
      const response = await fetch(`/api/admin/businesses/${id}/management-link/associate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ management_url }),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const message = data?.error === 'management_link_not_found'
          ? 'הקישור אינו שייך לעסק הזה. יש לוודא שהודבק הקישור המקורי הנכון.'
          : data?.message ?? 'לא ניתן לשייך את קישור הניהול.';
        throw new Error(message);
      }
      setLegacyLinkInputs(current => ({ ...current, [id]: '' }));
      setAdminMessage('הקישור הקיים שויך ונשמר בצורה מוצפנת. כתובת הקישור לא השתנתה.');
      await loadBusinessManagementLink(id);
    } catch (err) {
      setAdminMessage(err instanceof Error ? err.message : 'שיוך הקישור נכשל.');
    } finally {
      setManagementLinkLoading(null);
    }
  }

  async function copyBusinessManagementLink(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setAdminMessage('קישור הניהול הועתק ללוח.');
    } catch {
      setAdminMessage('לא ניתן להעתיק אוטומטית. אפשר לסמן ולהעתיק את הקישור שמופיע.');
    }
  }

  async function requestBusinessDeletion(id: string) {
    const business = businesses.find((item) => item.id === id);
    if (!business) return;
    if (!window.confirm(`לפתוח בקשת מחיקה עבור העסק "${business.name}"? העסק לא יימחק מיד. תחילה תידרש הקפאה ואישור, ולאחר מכן ביצוע מחיקה מלאה של ה-DB והמדיה.`)) return;
    setAdminLoading(true); setAdminMessage('');
    try {
      const response = await fetch(`/api/admin/businesses/${id}/deletion-request`, {
        method: 'POST', headers: { }, cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לפתוח בקשת מחיקה לעסק.');
      setAdminMessage(data?.message ?? 'בקשת המחיקה נפתחה.');
      await loadAdminData();
    } catch (err) { setAdminMessage(err instanceof Error ? err.message : 'פתיחת בקשת המחיקה נכשלה.'); }
    finally { setAdminLoading(false); }
  }

  async function executeDeletion(id: string) {
    const request = deletionRequests.find((item) => item.id === id);
    const modeLabel = request?.storage_mode === 'shared' ? 'Shared — מסד משותף'
      : request?.storage_mode === 'dedicated' ? 'Dedicated — מסד נפרד לעסק'
      : 'מצב אחסון לא זוהה';
    const serverLabel = request?.storage_server_name ?? request?.storage_server_id ?? 'שרת לא מזוהה';
    const databaseLabel = request?.storage_database_name ?? request?.database_name ?? 'מסד לא מזוהה';
    const targetSummary = `${modeLabel} · שרת: ${serverLabel} · מסד: ${databaseLabel}`;
    const backupReference = window.prompt(
      `לפני מחיקה יש ליצור גיבוי ליעד האחסון המדויק הבא, ולבדוק שניתן לקרוא ממנו/לשחזר ממנו:\n\n${targetSummary}\n\nהזן מזהה גיבוי או אסמכתה (לפחות 8 תווים). המערכת שומרת את ההצהרה והאסמכתה, אך אינה יוצרת או מאמתת את הגיבוי בעצמה:`,
    );
    if (!backupReference || backupReference.trim().length < 8) {
      setAdminMessage('המחיקה בוטלה. נדרשת אסמכתה לגיבוי מאומת עבור יעד האחסון המוצג.');
      return;
    }
    if (!window.confirm(
      `אני מאשר/ת שיצרתי ובדקתי גיבוי עבור היעד הבא, ושהאסמכתה שהזנתי נכונה:\n\n${targetSummary}\n\nידוע לי שהמערכת שומרת הצהרה זו אך אינה מאמתת טכנית את הגיבוי. המחיקה בלתי הפיכה. להמשיך?`,
    )) return;
    setAdminLoading(true); setAdminMessage('');
    try {
      const response = await fetch(`/api/admin/deletion-requests/${id}/execute`, {
        method: 'POST', headers: { 'content-type': 'application/json', },
        body: JSON.stringify({ backupVerified: true, backupReference: backupReference.trim() }), cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'המחיקה נכשלה. הבקשה נשארה מאושרת וניתן לנסות שוב לאחר בדיקה.');
      setAdminMessage(data?.message ?? 'העסק נמחק.');
      await loadAdminData();
    } catch (err) { setAdminMessage(err instanceof Error ? err.message : 'המחיקה נכשלה.'); }
    finally { setAdminLoading(false); }
  }

  async function reviewDeletion(id: string, decision: 'approve' | 'reject') {
    const prompt = decision === 'approve'
      ? 'לאשר את בקשת המחיקה? העסק ייחסם ויועבר לשלב מחיקה מבוקר.'
      : 'לדחות את בקשת המחיקה?';
    if (!window.confirm(prompt)) return;
    setAdminLoading(true); setAdminMessage('');
    try {
      const response = await fetch(`/api/admin/deletion-requests/${id}/review`, {
        method: 'PATCH', headers: { 'content-type': 'application/json', },
        body: JSON.stringify({ decision }), cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לעדכן את בקשת המחיקה.');
      setDeletionRequests(current => current.filter(item => item.id !== id));
      if (decision === 'approve') setBusinesses(current => current.map(item => item.id === data.tenant_id ? { ...item, status: 'suspended' } : item));
      setAdminMessage(decision === 'approve' ? 'הבקשה אושרה והעסק הוקפא. המחיקה הפיזית תתבצע בשלב מאובטח נפרד.' : 'בקשת המחיקה נדחתה.');
      await loadAdminData();
    } catch (err) { setAdminMessage(err instanceof Error ? err.message : 'עדכון נכשל.'); }
    finally { setAdminLoading(false); }
  }

  if (accessState !== 'allowed') {
    return (
      <main dir="rtl" className="flex min-h-screen items-center justify-center bg-slate-50 px-4 text-slate-700">
        <p role="status" aria-live="polite">{checkingLanguage ? translatePlatform(checkingLanguage, 'checkingAdminAccess') : null}</p>
      </main>
    );
  }

  return (
    <main className="btime-admin-home min-h-screen bg-slate-50 px-4 py-10 text-slate-900 sm:px-6">
      <div className="mx-auto max-w-2xl">
        <header className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <p className="mb-2 text-sm font-semibold text-blue-700">ניהול פלטפורמה</p>
          <h1 className="text-3xl font-bold tracking-tight">יצירת עסק חדש</h1>
          <p className="mt-3 leading-7 text-slate-600">
            כל עסק חדש יקבל מסד PostgreSQL נפרד בתוך שירות Railway הקיים, אתר ציבורי וקישור ניהול פרטי.
          </p>
          <button type="button" onClick={async () => {
            await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store', credentials: 'same-origin' }).catch(() => {});
            try { window.localStorage.setItem('btime-session-ended', String(Date.now())); } catch {}
            try {
              const channel = new BroadcastChannel('btime-auth');
              channel.postMessage('session-ended');
              channel.close();
            } catch {}
            window.location.replace('/login');
          }} className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold">התנתקות</button>
        </header>

        <section className="mb-6 rounded-2xl border border-blue-200 bg-white p-5 shadow-sm sm:p-6">
          <h2 className="text-lg font-bold">שיתוף הדף הראשי של BTime</h2>
          <p className="mt-1 text-sm leading-6 text-slate-600">זהו הקישור הציבורי הראשי של BTime לשיתוף עם בעלי עסקים ולקוחות — לא קישור הניהול של החשבון שלך ולא אתר של עסק מסוים.</p>
          <label htmlFor="platform-homepage-url" className="mb-1 mt-3 block text-xs font-semibold text-slate-600">קישור לדף הראשי</label>
          <input id="platform-homepage-url" readOnly value="https://btime-app.vercel.app" dir="ltr" onFocus={(event) => event.currentTarget.select()} className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-3 text-left text-sm font-semibold" />
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" onClick={async () => {
              const url = 'https://btime-app.vercel.app';
              if (typeof navigator.share === 'function') {
                try { await navigator.share({ title: 'BTime', text: 'הכירו את BTime', url }); }
                catch (error) { if (error instanceof Error && error.name !== 'AbortError') setAdminMessage('לא ניתן לשתף את הקישור כרגע.'); }
              } else {
                try { await navigator.clipboard.writeText(url); setAdminMessage('הקישור לדף הראשי של BTime הועתק.'); }
                catch { setAdminMessage('לא ניתן להעתיק את הקישור.'); }
              }
            }} className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-3 text-sm font-semibold text-blue-800">שיתוף</button>
            <button type="button" onClick={async () => {
              try { await navigator.clipboard.writeText('https://btime-app.vercel.app'); setAdminMessage('הקישור לדף הראשי של BTime הועתק.'); }
              catch { setAdminMessage('לא ניתן להעתיק את הקישור.'); }
            }} className="rounded-xl border border-slate-300 px-3 py-3 text-sm font-semibold">העתקת קישור</button>
          </div>
        </section>

        <section className="mb-6 rounded-2xl border border-blue-200 bg-white p-5 shadow-sm sm:p-6">
          <h2 className="text-lg font-bold">ניהול הפלטפורמה</h2>
          <p className="mt-1 text-sm leading-6 text-slate-600">מסך הכניסה מציג את קישור BTime לשיתוף. נתוני עסקים, מנויים וכלי הניהול ייטענו רק כשתיכנס לניהול הפלטפורמה.</p>
          <button type="button" onClick={() => { setPlatformManagementOpen(true); if (!overview && businesses.length === 0) void loadAdminData(); }} className="mt-4 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white">כניסה לניהול הפלטפורמה</button>
        </section>

        {platformManagementOpen && <>
        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-lg font-bold">לוח בקרה</h2><p className="mt-1 text-sm text-slate-600">ניהול עסקים, מנויים ובקשות מחיקה.</p></div>
            <div className="flex flex-wrap gap-2">
              <Link href="/platform-admin/content" className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-800">תוכן ותקשורת</Link>
              <Link href="/platform-admin/retention" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">מדיניות שמירה</Link>
              <Link href="/platform-admin/channels" className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800">הרשאות ערוצים</Link>
              <Link href="/platform-admin/communication-inventory" className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold">מלאי תקשורת</Link>
              <Link href="/register" className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold">הרשמת בעל עסק</Link>
              <button type="button" onClick={loadAdminData} disabled={adminLoading} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{adminLoading ? 'טוען…' : 'טעינת נתוני מערכת'}</button>
            </div>
          </div>
          {adminMessage && <p role="status" className="mt-3 text-sm text-slate-700">{adminMessage}</p>}
          {overview && <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              ['עסקים במערכת', overview.total_businesses],
              ['עסקים פעילים', overview.active_businesses],
              ['עסקים חסומים', overview.suspended_businesses],
              ['בתקופת ניסיון', overview.trialing_subscriptions],
              ['מנויים פעילים', overview.paid_subscriptions],
              ['בקשות מחיקה', overview.pending_deletion_requests],
            ].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-2xl font-bold tabular-nums">{value}</p></div>)}
          </div>}
        </section>


        {(businessSyncRecovery.length > 0 || storageMappingRecovery.length > 0) && <section className="mb-6 rounded-2xl border border-amber-300 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-bold">התאוששות וסנכרון Registry</h2>
              <p className="mt-1 text-xs text-slate-600">פעולות שלא הושלמו בין ה־Registry למסד העסק, או שיוכי אחסון שדורשים בדיקה.</p>
            </div>
            <button type="button" onClick={loadAdminData} disabled={adminLoading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50">רענון</button>
          </div>
          {businessSyncRecovery.length > 0 && <div className="mt-4 space-y-3">
            <h3 className="text-sm font-semibold">פעולות סנכרון ממתינות ({businessSyncRecovery.length})</h3>
            {businessSyncRecovery.map((operation) => <article key={operation.id} className="rounded-xl border border-amber-200 bg-amber-50 p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold">{operation.business_name ?? operation.slug ?? operation.tenant_id}</p>
                  <p className="mt-1 text-xs text-slate-600">
                    {operation.operation_type === 'business_status' ? 'שינוי סטטוס' : operation.operation_type === 'business_profile' ? 'עדכון פרטי עסק' : 'עדכון דומיין'}
                    {' · '}{operation.resource_key}
                    {operation.desired_action ? ' · ' + operation.desired_action : ''}
                  </p>
                  <p className="mt-1 text-xs text-slate-600">
                    מצב: {operation.status === 'running' ? 'תהליך שפג תוקפו' : operation.status === 'pending' ? 'ממתין' : 'דורש טיפול'}
                    {' · '}ניסיונות: {operation.attempts}
                    {operation.last_error_code ? ' · ' + operation.last_error_code : ''}
                  </p>
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-500" dir="ltr">{operation.id}</p>
                </div>
                <button type="button" disabled={adminLoading || syncRetryingId !== null} onClick={() => retryBusinessSync(operation.id)} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                  {syncRetryingId === operation.id ? 'משחזר…' : 'ניסיון שחזור'}
                </button>
              </div>
            </article>)}
          </div>}
          {storageMappingRecovery.length > 0 && <div className="mt-4 space-y-2">
            <h3 className="text-sm font-semibold">שיוכי אחסון חריגים ({storageMappingRecovery.length})</h3>
            {storageMappingRecovery.map((mapping) => <div key={mapping.tenant_id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <p className="text-sm font-semibold">{mapping.slug ?? mapping.tenant_id}</p>
              <p className="mt-1 text-xs text-slate-600">
                {mapping.mapping_status === 'missing_mapping' ? 'חסר שיוך אחסון'
                  : mapping.mapping_status === 'legacy_mapping' ? 'מיפוי ישן שטרם הומר לשיוך מנורמל'
                  : mapping.mapping_status === 'legacy_mapping_mismatch' ? 'סתירה בין המיפוי המנורמל למיפוי הישן'
                  : mapping.mapping_status === 'invalid_database_name' ? 'שם מסד הנתונים אינו תואם לעסק'
                  : mapping.mapping_status === 'server_disabled' ? 'שרת האחסון אינו פעיל'
                  : mapping.mapping_status === 'target_not_ready' ? 'יעד האחסון עדיין אינו מוכן'
                  : mapping.mapping_status === 'missing_target' ? 'יעד האחסון חסר'
                  : mapping.mapping_status === 'missing_server' ? 'שרת האחסון חסר'
                  : mapping.mapping_status === 'orphan_mapping' ? 'מיפוי ישן ללא עסק תואם'
                  : mapping.mapping_status}
              </p>
              <p className="mt-1 break-all font-mono text-xs text-slate-500" dir="ltr">
                {mapping.storage_mode ? mapping.storage_mode.toUpperCase() + ' · ' : 'LEGACY · '}
                {mapping.server_id ?? 'unknown server'} · {mapping.database_name ?? 'missing mapping'}
                {mapping.target_state ? ' · ' + mapping.target_state : ''}
                {mapping.expected_database_name ? ' → ' + mapping.expected_database_name : ''}
              </p>
            </div>)}
          </div>}
        </section>}

        {businesses.length > 0 && <section className="mb-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold">עסקים ({filteredBusinesses.length} מתוך {businesses.length})</h2><button type="button" onClick={loadAdminData} disabled={adminLoading} className="text-sm font-semibold text-blue-700 underline">רענון הרשימה</button></div>
          <div className="grid gap-2 sm:grid-cols-4">
            <input aria-label="חיפוש עסקים" value={businessSearch} onChange={e=>setBusinessSearch(e.target.value)} placeholder="חיפוש לפי עסק, כתובת, מייל או טלפון" className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm sm:col-span-4" />
            <select aria-label="סינון לפי סטטוס עסק" value={businessStatusFilter} onChange={e=>setBusinessStatusFilter(e.target.value)} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"><option value="all">כל מצבי העסק</option><option value="active">פעיל</option><option value="suspended">חסום</option><option value="archived">בארכיון</option></select>
            <select aria-label="סינון לפי מנוי" value={subscriptionFilter} onChange={e=>setSubscriptionFilter(e.target.value)} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"><option value="all">כל מצבי המנוי</option><option value="trialing">תקופת ניסיון</option><option value="active">מנוי פעיל</option><option value="past_due">תשלום באיחור</option><option value="canceled">בוטל</option><option value="suspended">מושהה</option><option value="none">ללא מנוי</option></select>
            <select aria-label="סינון לפי אימות מייל" value={emailVerificationFilter} onChange={e=>setEmailVerificationFilter(e.target.value)} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"><option value="all">כל מצבי הבעלות</option><option value="verified">מייל בעלים מאומת</option><option value="unverified">מייל בעלים לא אומת</option><option value="no_owner">ללא חשבון בעלים</option></select>
            <button type="button" onClick={()=>{setBusinessSearch('');setBusinessStatusFilter('all');setSubscriptionFilter('all');setEmailVerificationFilter('all');}} className="rounded-xl border border-slate-300 px-3 py-2 text-sm">ניקוי סינון</button>
          </div>
          {filteredBusinesses.length===0 && <p className="rounded-xl bg-white p-4 text-sm text-slate-500">לא נמצאו עסקים התואמים לסינון.</p>}
          {filteredBusinesses.map(business => <article key={business.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h3 className="font-bold">{business.name}</h3><p className="mt-1 text-xs text-slate-500" dir="ltr">/biz/{business.slug}</p><p className="mt-1 text-xs text-slate-600">אחסון: {business.storage_mode === 'shared' ? 'Shared' : 'Dedicated'} · שרת: {business.storage_server_id ?? 'primary'}</p>
                <p className="mt-1 text-xs text-slate-500">{business.owner_email ?? business.email ?? 'ללא מייל בעלים'} · {business.owner_phone ?? business.phone ?? 'ללא טלפון'}</p>
                <p className="mt-1 text-xs">{business.owner_email ? <>אימות מייל בעלים: <span className={business.owner_email_verified?'text-emerald-700':'text-amber-700'}>{business.owner_email_verified?'מאומת':'לא אומת'}</span></> : <span className="text-slate-500">לעסק אין חשבון בעלים משויך</span>}</p></div>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold">{business.status === 'active' ? 'פעיל' : business.status === 'suspended' ? 'חסום' : business.status}</span>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <label className="text-xs font-semibold text-slate-600">סטטוס גישה
                <select value={business.status} disabled={adminLoading} onChange={e=>updateBusinessStatus(business.id,e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm text-slate-900">
                  <option value="active">פעיל</option><option value="suspended">חסום</option><option value="archived">בארכיון</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-600">מנוי
                <span className="mt-1 block font-normal text-slate-500">אפשר לאשר מנוי גם כשהמייל עדיין לא אומת.</span>
                <select value={business.subscription_status ?? 'none'} disabled={adminLoading} onChange={e=>updateSubscription(business.id,e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm text-slate-900">
                  <option value="none" disabled>ללא מנוי קיים</option><option value="trialing">ניסיון ל-30 יום</option><option value="active">פעיל</option><option value="past_due">תשלום באיחור</option><option value="canceled">בוטל</option><option value="suspended">מושהה</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-600">מסלול עסק
                <span className="mt-1 block font-normal text-slate-500">המסלול נקבע על ידי האדמין, בנפרד מסטטוס המנוי.</span>
                <select value={business.plan_code ?? 'standard'} disabled={adminLoading || !business.subscription_status} onChange={e=>updateSubscription(business.id,business.subscription_status ?? 'trialing',e.target.value as 'standard' | 'plus')} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-sm text-slate-900">
                  <option value="standard">Basic</option><option value="plus">Plus</option>
                </select>
              </label>
            </div>
            {!business.owner_email_verified && business.owner_email && <button type="button" disabled={adminLoading} onClick={()=>verifyOwnerEmail(business.id)} className="mt-3 rounded-lg border border-amber-300 px-3 py-2 text-xs font-semibold text-amber-900 disabled:opacity-50">אימות מייל ידני לאחר בדיקה</button>}
            <button type="button" disabled={adminLoading || deletionRequests.some((request) => request.tenant_id === business.id)} onClick={()=>requestBusinessDeletion(business.id)} className="mt-3 mr-2 rounded-lg border border-red-300 px-3 py-2 text-xs font-semibold text-red-800 disabled:opacity-50">פתיחת בקשת מחיקה מלאה</button>
            {business.trial_ends_at && <p className="mt-2 text-xs text-slate-500">סיום ניסיון: {new Date(business.trial_ends_at).toLocaleDateString('he-IL')}</p>}
            {business.domains.length > 0 && <p className="mt-2 break-all text-xs text-slate-500">{business.domains.map(d=>d.domain).join(' · ')}</p>}
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">קישור הניהול הקבוע</p>
                <button type="button" disabled={managementLinkLoading===business.id} onClick={()=>loadBusinessManagementLink(business.id)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold disabled:opacity-50">
                  {managementLinkLoading===business.id?'טוען…':'הצגת קישור'}
                </button>
              </div>
              {managementLinks[business.id]?.available && managementLinks[business.id]?.management_url && <div className="mt-3">
                <input readOnly value={managementLinks[business.id]?.management_url ?? ''} dir="ltr" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-xs" />
                <button type="button" onClick={()=>copyBusinessManagementLink(managementLinks[business.id]?.management_url ?? '')} className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold">העתקת הקישור</button>
              </div>}
              {managementLinks[business.id]?.requires_association && <div className="mt-3 space-y-2">
                <p className="text-xs leading-5 text-amber-900">זהו קישור ישן שנשמר בעבר רק כטביעת אבטחה. כדי להציג אותו מחדש, יש להדביק עותק קיים. לא ניצור קישור חלופי ולא נחליף את הכתובת.</p>
                <input value={legacyLinkInputs[business.id]??''} onChange={e=>setLegacyLinkInputs(current=>({...current,[business.id]:e.target.value}))} dir="ltr" placeholder="https://.../manage/..." className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-xs" />
                <button type="button" disabled={managementLinkLoading===business.id||!legacyLinkInputs[business.id]?.trim()} onClick={()=>associateBusinessManagementLink(business.id)} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">שיוך הקישור הקיים ושמירתו</button>
              </div>}
              {managementLinks[business.id]&&!managementLinks[business.id].available&&!managementLinks[business.id].requires_association&&<p className="mt-2 text-xs text-slate-600">לא נמצאה לעסק רשומת קישור ניהול קבועה.</p>}
            </div>
          </article>)}
        </section>}

        {deletionRequests.some((request) => request.status === 'pending' || request.status === 'approved') && <section className="mb-6 rounded-2xl border border-amber-200 bg-white p-5 shadow-sm">
          <h2 className="font-bold">בקשות מחיקה לטיפול ({deletionRequests.filter((request) => request.status === 'pending' || request.status === 'approved').length})</h2>
          <div className="mt-3 space-y-3">
            {deletionRequests.filter((request) => request.status === 'pending' || request.status === 'approved').map(request => <div key={request.id} className="rounded-xl bg-amber-50 p-3">
              <p className="font-semibold">{request.business_name}</p><p className="mt-1 text-xs text-slate-600">{request.owner_email ?? 'ללא חשבון בעלים'}{request.owner_phone ? ` · ${request.owner_phone}` : ''}</p>
              {request.reason && <p className="mt-2 text-sm">{request.reason}</p>}
              <p className="mt-2 text-xs text-slate-700">{request.storage_mode === 'shared' ? 'Shared' : request.storage_mode === 'dedicated' ? 'Dedicated' : 'אחסון לא מזוהה'} · {request.storage_server_name ?? request.storage_server_id ?? 'שרת לא מזוהה'} · {request.storage_database_name ?? request.database_name ?? 'מסד לא מזוהה'}</p>
              <p className="mt-2 text-xs font-semibold text-amber-900">{request.status === 'approved' ? 'אושרה — העסק חסום וממתין למחיקה מלאה' : 'ממתינה לאישור'}</p>
              {request.storage_operation_id && <p className="mt-1 break-all text-xs text-slate-600">פעולת אחסון: <span dir="ltr" className="font-mono">{request.storage_operation_id}</span> · מצב: {request.storage_operation_status ?? 'לא זמין'} · פריטי מדיה: {request.media_manifest_count ?? 0}</p>}
              {request.storage_operation_last_error && <p className="mt-1 break-words text-xs text-red-800">שגיאת הניסיון האחרון: {request.storage_operation_last_error}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {request.status === 'approved' ? <>
                  {request.storage_operation_status === 'failed' && <span className="self-center text-xs font-semibold text-red-800">הניסיון הקודם נכשל — ניתן לנסות שוב לאחר בדיקה</span>}
                  <button type="button" disabled={adminLoading} onClick={()=>executeDeletion(request.id)} className="rounded-lg bg-red-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">ביצוע / ניסיון מחיקה</button>
                </> : <>
                  <button type="button" disabled={adminLoading} onClick={()=>reviewDeletion(request.id,'approve')} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">אישור והקפאת העסק</button>
                  <button type="button" disabled={adminLoading} onClick={()=>reviewDeletion(request.id,'reject')} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50">דחיית בקשה</button>
                </>}
              </div>
            </div>)}
          </div>
        </section>}
        {deletionRequests.some((request) => !['pending', 'approved'].includes(request.status)) && <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="font-bold">היסטוריית מחיקות ({deletionRequests.filter((request) => !['pending', 'approved'].includes(request.status)).length})</h2>
          <div className="mt-3 space-y-3">
            {deletionRequests.filter((request) => !['pending', 'approved'].includes(request.status)).map(request => <article key={request.id} className="rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">{request.business_name || request.business_slug || 'עסק ללא שם שמור'}</p>
                  <p className="mt-1 text-xs text-slate-600">{request.status === 'completed' ? 'המחיקה הושלמה' : request.status === 'rejected' ? 'הבקשה נדחתה' : request.status === 'cancelled' ? 'הבקשה בוטלה' : request.status}</p>
                </div>
                <p className="text-xs text-slate-500">{request.completed_at ? new Date(request.completed_at).toLocaleString('he-IL') : request.reviewed_at ? new Date(request.reviewed_at).toLocaleString('he-IL') : new Date(request.requested_at).toLocaleString('he-IL')}</p>
              </div>
              <p className="mt-2 text-xs text-slate-600">{request.storage_mode === 'shared' ? 'Shared' : request.storage_mode === 'dedicated' ? 'Dedicated' : 'אחסון לא ידוע'} · {request.storage_server_name ?? request.storage_server_id ?? 'שרת לא ידוע'} · {request.storage_database_name ?? request.database_name ?? 'מסד לא זמין'}</p>
              <p className="mt-1 text-xs text-slate-600">מזהה בקשה: <span dir="ltr" className="font-mono">{request.id}</span></p>
              {request.storage_operation_id && <p className="mt-1 break-all text-xs text-slate-600">פעולת אחסון: <span dir="ltr" className="font-mono">{request.storage_operation_id}</span> · מצב: {request.storage_operation_status ?? 'לא זמין'}</p>}
              <p className="mt-1 text-xs text-slate-600">פריטי מדיה במניפסט: {request.media_manifest_count ?? 0}</p>
              {request.backup_verified_at && <p className="mt-1 break-words text-xs text-slate-600">הצהרת גיבוי נשמרה: {new Date(request.backup_verified_at).toLocaleString('he-IL')} · אסמכתה: {request.backup_reference ?? 'לא נשמרה'}</p>}
              {request.storage_operation_last_error && <p className="mt-2 break-words text-xs text-red-800">שגיאת פעולה: {request.storage_operation_last_error}</p>}
              {request.review_note && <p className="mt-2 text-xs text-slate-600">הערת טיפול: {request.review_note}</p>}
            </article>)}
          </div>
        </section>}

        <section className="mb-6 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          <div>
            <h2 className="text-lg font-bold">שרתי אחסון ויעדי Shared</h2>
            <p className="mt-1 text-sm leading-6 text-slate-600">רושמים כאן שרת PostgreSQL שהוגדר מראש בסודות הסביבה של השרת. אין להזין סיסמאות או כתובות חיבור במסך הזה.</p>
            <p className="mt-1 text-xs leading-5 text-slate-500" dir="ltr">For non-primary servers configure STORAGE_SERVER_{'{SERVER_ID}'}_ADMIN_DATABASE_URL and STORAGE_SERVER_{'{SERVER_ID}'}_DATABASE_URL. For primary, DATABASE_ADMIN_URL and APP_DATABASE_URL are used.</p>
          </div>
          <form className="grid gap-3 sm:grid-cols-4" onSubmit={async (event) => {
            event.preventDefault();
            setStorageServerSaving(true);
            setStorageSetupMessage('');
            try {
              const response = await fetch('/api/admin/storage/servers', {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  server_id: newStorageServerId.trim().toLowerCase(),
                  display_name: newStorageServerName.trim(),
                  provider: newStorageProvider || null,
                }),
                cache: 'no-store',
              });
              const data = await response.json().catch(() => null);
              if (!response.ok) throw new Error(data?.message ?? data?.error ?? 'רישום שרת האחסון נכשל.');
              const optionsResponse = await fetch('/api/admin/storage/creation-options', { cache: 'no-store' });
              const optionsData = await optionsResponse.json().catch(() => null);
              if (!optionsResponse.ok) throw new Error(optionsData?.message ?? optionsData?.error ?? 'רענון רשימת השרתים נכשל.');
              const servers = (optionsData?.servers ?? []) as StorageCreationServer[];
              setStorageServers(servers);
              setStorageDefaultServerId((current) => current || newStorageServerId.trim().toLowerCase());
              setCreateStorageServerId((current) => current || newStorageServerId.trim().toLowerCase());
              setStorageSetupMessage('השרת נרשם וחיבור מנהל נבדק בהצלחה. השלב הבא הוא אתחול יעד Shared.');
              setNewStorageServerId('');
              setNewStorageServerName('');
            } catch (error) {
              setStorageSetupMessage(error instanceof Error ? error.message : 'רישום שרת האחסון נכשל.');
            } finally {
              setStorageServerSaving(false);
            }
          }}>
            <label className="block text-sm font-semibold">מזהה שרת
              <input required pattern="[a-z][a-z0-9_-]{0,62}" value={newStorageServerId} onChange={(event) => setNewStorageServerId(event.target.value.toLowerCase())} placeholder="railway-eu" className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-3 font-normal" dir="ltr" />
            </label>
            <label className="block text-sm font-semibold">שם לתצוגה
              <input required minLength={1} maxLength={120} value={newStorageServerName} onChange={(event) => setNewStorageServerName(event.target.value)} placeholder="Railway Europe" className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-3 font-normal" />
            </label>
            <label className="block text-sm font-semibold">ספק
              <select value={newStorageProvider} onChange={(event) => setNewStorageProvider(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-3 font-normal">
                <option value="railway">Railway</option>
                <option value="supabase">Supabase</option>
                <option value="neon">Neon</option>
                <option value="other">אחר / PostgreSQL</option>
              </select>
            </label>
            <div className="flex items-end">
              <button type="submit" disabled={storageServerSaving || !newStorageServerId.trim() || !newStorageServerName.trim()} className="w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{storageServerSaving ? 'בודק ורושם…' : 'בדיקת חיבור ורישום שרת'}</button>
            </div>
          </form>
          {storageServers.length > 0 && <div className="space-y-2">
            {storageServers.map((server) => <div key={server.server_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
              <div><p className="font-semibold">{server.display_name}</p><p className="text-xs text-slate-500" dir="ltr">{server.server_id} · {server.provider ?? 'PostgreSQL'}</p>
                <p className="text-xs text-slate-600">{server.shared_target ? 'יעד Shared מוכן: ' + server.shared_target.database_name : 'עדיין אין יעד Shared מוכן'}</p></div>
              {!server.shared_target && <button type="button" disabled={sharedTargetCreatingId !== null} onClick={async () => {
                setSharedTargetCreatingId(server.server_id);
                setStorageSetupMessage('');
                try {
                  const response = await fetch('/api/admin/storage/shared-target', {
                    method: 'POST', headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ server_id: server.server_id }),
                    cache: 'no-store',
                  });
                  const data = await response.json().catch(() => null);
                  if (!response.ok) throw new Error(data?.message ?? data?.error ?? 'אתחול יעד Shared נכשל.');
                  const [optionsResponse, policyResponse] = await Promise.all([
                    fetch('/api/admin/storage/creation-options', { cache: 'no-store' }),
                    fetch('/api/admin/storage/default-policy', { cache: 'no-store' }),
                  ]);
                  const [optionsData, policyData] = await Promise.all([
                    optionsResponse.json().catch(() => null),
                    policyResponse.json().catch(() => null),
                  ]);
                  if (!optionsResponse.ok) throw new Error(optionsData?.message ?? optionsData?.error ?? 'רענון רשימת השרתים נכשל.');
                  const servers = (optionsData?.servers ?? []) as StorageCreationServer[];
                  setStorageServers(servers);
                  const policy = policyData?.policy as StorageDefaultPolicy | undefined;
                  if (policy?.configured || policy?.default_server_id) {
                    setStoragePolicyConfigured(Boolean(policy.configured));
                    setStorageDefaultMode(policy.default_mode);
                    setStorageDefaultServerId(policy.default_server_id ?? '');
                    setStorageDefaultSharedTargetId(policy.default_shared_target_id ?? '');
                    setCreateStorageMode(policy.default_mode);
                    setCreateStorageServerId(policy.default_server_id ?? '');
                  }
                  const updated = servers.find((item) => item.server_id === server.server_id);
                  if (updated?.shared_target) {
                    if (!storageDefaultServerId || storageDefaultServerId === server.server_id) {
                      setStorageDefaultServerId(server.server_id);
                      setStorageDefaultSharedTargetId(updated.shared_target.target_id);
                    }
                    if (!createStorageServerId) setCreateStorageServerId(server.server_id);
                  }
                  setStorageSetupMessage('יעד Shared נוצר, הסכמה הותקנה, בדיקות RLS וחיבור runtime עברו. ניתן לבחור אותו כברירת מחדל.');
                } catch (error) {
                  setStorageSetupMessage(error instanceof Error ? error.message : 'אתחול יעד Shared נכשל.');
                } finally {
                  setSharedTargetCreatingId(null);
                }
              }} className="rounded-xl border border-indigo-300 px-4 py-2 text-sm font-semibold text-indigo-800 disabled:opacity-50">{sharedTargetCreatingId === server.server_id ? 'מאתחל מסד…' : 'אתחול יעד Shared'}</button>}
            </div>)}
          </div>}
          {storageSetupMessage && <p role="status" className="text-sm text-slate-700">{storageSetupMessage}</p>}
        </section>

        <section className="mb-6 space-y-4 rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm sm:p-7">
          <div>
            <h2 className="text-lg font-bold">ברירת מחדל לאחסון עסקים חדשים</h2>
            <p className="mt-1 text-sm leading-6 text-slate-600">ברירת המחדל היא Shared. אפשר לשנות אותה כאן; השינוי נשמר ב־Registry ומשפיע על יצירות חדשות בלבד. עסקים קיימים אינם מועברים או משתנים.</p>
            {!storagePolicyConfigured && <p className="mt-2 text-sm text-amber-800">מדיניות ברירת המחדל עדיין לא נשמרה. יש לבחור שרת ויעד Shared מוכן לפני שמירת המדיניות.</p>}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm font-semibold">מצב ברירת מחדל
              <select value={storageDefaultMode} onChange={(event) => setStorageDefaultMode(event.target.value as 'shared' | 'dedicated')} className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-3">
                <option value="shared">Shared — מסד משותף</option>
                <option value="dedicated">Dedicated — מסד נפרד לכל עסק</option>
              </select>
            </label>
            <label className="block text-sm font-semibold">שרת אחסון
              <select value={storageDefaultServerId} onChange={(event) => {
                const serverId = event.target.value;
                setStorageDefaultServerId(serverId);
                const server = storageServers.find((item) => item.server_id === serverId);
                setStorageDefaultSharedTargetId(server?.shared_target?.target_id ?? '');
              }} className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-3" required>
                <option value="">בחירת שרת</option>
                {storageServers.map((server) => <option key={server.server_id} value={server.server_id} disabled={storageDefaultMode === 'shared' && !server.shared_target}>{server.display_name}</option>)}
              </select>
            </label>
            {storageDefaultMode === 'shared' && <label className="block text-sm font-semibold">יעד Shared מוכן
              <select value={storageDefaultSharedTargetId} onChange={(event) => setStorageDefaultSharedTargetId(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-3" required>
                <option value="">בחירת יעד Shared</option>
                {storageServers.filter((server) => server.server_id === storageDefaultServerId && server.shared_target).map((server) => <option key={server.shared_target!.target_id} value={server.shared_target!.target_id}>{server.shared_target!.database_name}</option>)}
              </select>
            </label>}
          </div>
          {storageDefaultMode === 'shared' && !storageServers.some((server) => server.server_id === storageDefaultServerId && server.shared_target) && <p className="text-sm text-amber-800">בשרת שנבחר עדיין אין יעד Shared שסומן כמוכן. לא ניתן לשמור אותו כברירת מחדל.</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={storagePolicySaving || !storageDefaultServerId || (storageDefaultMode === 'shared' && !storageDefaultSharedTargetId)} onClick={async () => {
              setStoragePolicySaving(true);
              setAdminMessage('');
              try {
                const response = await fetch('/api/admin/storage/default-policy', {
                  method: 'PUT', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    default_mode: storageDefaultMode,
                    default_server_id: storageDefaultServerId,
                    default_shared_target_id: storageDefaultMode === 'shared' ? storageDefaultSharedTargetId : null,
                  }),
                  cache: 'no-store',
                });
                const data = await response.json().catch(() => null);
                if (!response.ok) throw new Error(data?.message ?? data?.error ?? 'שמירת מדיניות האחסון נכשלה.');
                setStoragePolicyConfigured(true);
                setCreateStorageMode(storageDefaultMode);
                setCreateStorageServerId(storageDefaultServerId);
                setAdminMessage('ברירת המחדל לאחסון נשמרה. היא תחול על יצירות חדשות בלבד.');
              } catch (error) {
                setAdminMessage(error instanceof Error ? error.message : 'שמירת מדיניות האחסון נכשלה.');
              } finally {
                setStoragePolicySaving(false);
              }
            }} className="rounded-xl bg-indigo-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{storagePolicySaving ? 'שומר…' : 'שמירת ברירת המחדל'}</button>
            <span className="text-xs text-slate-500">השרתים מוצגים רק אם הם מופעלים ברישום האחסון.</span>
          </div>
        </section>

        <form onSubmit={submit} className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          <div>
            <label htmlFor="name" className="mb-2 block text-sm font-semibold">שם העסק *</label>
            <input id="name" required minLength={2} maxLength={120} value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-3 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
              placeholder="למשל: מרפאת דנה" />
          </div>

          <div>
            <label htmlFor="slug" className="mb-2 block text-sm font-semibold">כתובת ייחודית באנגלית *</label>
            <div className="flex items-center gap-2">
              <input id="slug" required minLength={2} maxLength={63} pattern="[a-z0-9]+(-[a-z0-9]+)*"
                value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())}
                className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-3 text-left outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
                placeholder="clinic-dana" dir="ltr" />
              <span className="text-xs text-slate-500">/biz/</span>
            </div>
          </div>

          <div className="grid gap-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-4 sm:grid-cols-2">
            <label className="block text-sm font-semibold">אופן אחסון לעסק הזה
              <select value={createStorageMode} onChange={(event) => setCreateStorageMode(event.target.value as 'shared' | 'dedicated')} className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-3">
                <option value="shared">Shared — מסד משותף</option>
                <option value="dedicated">Dedicated — מסד נפרד</option>
              </select>
            </label>
            <label className="block text-sm font-semibold">שרת אחסון לעסק הזה
              <select value={createStorageServerId} onChange={(event) => setCreateStorageServerId(event.target.value)} required className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-3">
                <option value="">בחירת שרת</option>
                {storageServers.map((server) => <option key={server.server_id} value={server.server_id}>
                  {server.display_name}{createStorageMode === 'shared' && !server.shared_target ? ' — ללא יעד Shared מוכן' : ''}
                </option>)}
              </select>
            </label>
            <p className="text-xs leading-5 text-slate-600 sm:col-span-2">
              {createStorageMode === 'shared'
                ? 'העסק יוקם בתוך יעד Shared המוכן של השרת שנבחר. עסקים אחרים יכולים להשתמש באותו מסד תוך הפרדה לפי tenant_id.'
                : 'לעסק יוקם מסד Dedicated נפרד בשרת שנבחר.'}
              {' '}בחירה זו חלה רק על העסק החדש ואינה משנה את ברירת המחדל או עסקים קיימים.
            </p>
          </div>
          <PalettePicker value={palette} onChange={setPalette} />
          <StorefrontDesignPicker theme={storefrontTheme} onThemeChange={setStorefrontTheme} galleryLayout={galleryLayout} onGalleryLayoutChange={setGalleryLayout} productLayout={productLayout} onProductLayoutChange={setProductLayout} serviceLayout={serviceLayout} onServiceLayoutChange={setServiceLayout} />

          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="phone" className="mb-2 block text-sm font-semibold">טלפון עסק</label>
              <input id="phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-3 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
                placeholder="050-1234567" dir="ltr" />
            </div>
            <div>
              <label htmlFor="whatsapp" className="mb-2 block text-sm font-semibold">WhatsApp עסק</label>
              <input id="whatsapp" type="tel" value={whatsappNumber} onChange={(e) => setWhatsappNumber(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-3 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
                placeholder="050-1234567" dir="ltr" />
            </div>
          </div>

          <div>
            <label htmlFor="email" className="mb-2 block text-sm font-semibold">דוא״ל העסק</label>
            <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-3 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
              placeholder="hello@example.co.il" dir="ltr" />
          </div>

          {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}

          <button type="submit" disabled={loading || !createStorageServerId || (createStorageMode === 'shared' && !storageServers.some((server) => server.server_id === createStorageServerId && server.shared_target))}
            className="w-full rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60">
            {loading ? 'יוצר מסד ומקים את העסק…' : 'יצירת העסק והקישורים'}
          </button>
        </form>

        {created && (
          <section aria-live="polite" className="mt-6 space-y-4 rounded-2xl border border-emerald-200 bg-white p-5 sm:p-7">
            <h2 className="text-xl font-bold text-emerald-800">העסק נוצר בהצלחה</h2>
            <p className="text-sm text-slate-600">מסד ייעודי: <code dir="ltr">{created.database}</code></p>
            <div>
              <p className="mb-1 text-sm font-semibold">אתר ציבורי</p>
              <a className="break-all text-blue-700 underline" href={created.public_url} target="_blank" rel="noreferrer">{created.public_url}</a>
            </div>
            <div>
              <p className="mb-1 text-sm font-semibold">קישור ניהול למוכר — יש לשמור ולמסור לבעל העסק</p>
              <a className="break-all text-blue-700 underline" href={created.management_url} target="_blank" rel="noreferrer">{created.management_url}</a>
              <button type="button" onClick={()=>copyBusinessManagementLink(created.management_url)} className="mt-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold">העתקת קישור הניהול</button>
              <p className="mt-2 text-xs leading-5 text-amber-800">הקישור מכיל הרשאת גישה פרטית. העבר אותו לבעל העסק בערוץ מאובטח ואל תפרסם אותו.</p>
            </div>
          </section>
        )}


        <section className="mt-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
          <h2 className="text-lg font-bold">בחירת עסק קיים</h2>
          <p className="text-sm text-slate-600">אם האתר כבר הוקם, אפשר לבחור אותו כאן — אין צורך ליצור עסק נוסף.</p>
          <button type="button" disabled={domainLoading} onClick={async () => {
            setDomainLoading(true); setBusinessesMessage('');
            try {
              const response = await fetch('/api/admin/businesses', { headers: { }, cache: 'no-store' });
              const data = await response.json().catch(() => null);
              if (!response.ok) throw new Error(data?.message ?? 'לא ניתן לטעון את רשימת העסקים.');
              setBusinesses((data?.businesses ?? []) as BusinessOption[]);
              setBusinessesMessage(`נטענו ${(data?.businesses ?? []).length} עסקים.`);
            } catch (err) { setBusinessesMessage(err instanceof Error ? err.message : 'אירעה שגיאה.'); }
            finally { setDomainLoading(false); }
          }} className="rounded-xl border border-slate-300 px-4 py-2 font-semibold disabled:opacity-60">טעינת עסקים קיימים</button>
          {businesses.length > 0 && <select aria-label="בחירת עסק קיים" value={selectedBusinessId} onChange={(e) => { setSelectedBusinessId(e.target.value); setDomainSetup(null); setDomainMessage(''); }} className="w-full rounded-xl border border-slate-300 px-3 py-3">
            <option value="">בחר עסק…</option>
            {businesses.map((business) => <option key={business.id} value={business.id}>{business.name} — /biz/{business.slug}</option>)}
          </select>}
          {businessesMessage && <p className="text-sm text-slate-600">{businessesMessage}</p>}
          {targetBusinessId && targetBusiness && <div className="space-y-1 text-sm"><p className="font-semibold">דומיינים רשומים:</p>{targetBusiness.domains.length ? targetBusiness.domains.map((item) => <p key={item.domain} dir="ltr">{item.domain} — {item.is_verified ? 'מאומת' : 'ממתין לאימות'}</p>) : <p className="text-slate-500">עדיין אין דומיין לעסק הזה.</p>}</div>}
        </section>

        {targetBusinessId && (
          <section className="mt-6 space-y-4 rounded-2xl border border-blue-200 bg-white p-5 sm:p-7">
            <h2 className="text-xl font-bold">חיבור דומיין של העסק</h2>
            <p className="text-sm leading-6 text-slate-600">
              קודם רושמים את הדומיין ומאמתים בעלות באמצעות רשומת DNS מסוג TXT. לאחר מכן צריך לחבר את הדומיין בפרויקט Vercel ולהגדיר את רשומת ה-DNS שלו.
            </p>
            <form className="flex flex-col gap-3 sm:flex-row" onSubmit={async (event) => {
              event.preventDefault();
              setDomainLoading(true);
              setDomainMessage('');
              setDomainSetup(null);
              try {
                const response = await fetch(`/api/admin/businesses/${targetBusinessId}/domains`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', },
                  body: JSON.stringify({ domain: domain.trim() }),
                  cache: 'no-store',
                });
                const data = await response.json().catch(() => null);
                if (!response.ok) {
                  const messages: Record<string, string> = {
                    domain_already_registered: 'הדומיין כבר רשום במערכת.',
                    invalid_domain: 'יש להזין דומיין תקין בלבד, ללא https:// או נתיב.',
                    business_not_found: 'העסק לא נמצא במערכת.',
                  };
                  throw new Error(messages[data?.error] ?? data?.message ?? 'לא ניתן לרשום את הדומיין.');
                }
                setDomainSetup(data as DomainSetup);
                setBusinesses((current) => current.map((business) => {
                  if (business.id !== targetBusinessId) return business;
                  const item = { domain: data.domain as string, is_verified: Boolean(data.verified), is_primary: false };
                  const domains = business.domains.some((existing) => existing.domain === item.domain)
                    ? business.domains.map((existing) => existing.domain === item.domain ? { ...existing, is_verified: item.is_verified } : existing)
                    : [...business.domains, item];
                  return { ...business, domains };
                }));
                setDomain('');
              } catch (err) {
                setDomainMessage(err instanceof Error ? err.message : 'אירעה שגיאה.');
              } finally {
                setDomainLoading(false);
              }
            }}>
              <input aria-label="דומיין העסק" required value={domain} onChange={(e) => setDomain(e.target.value)}
                className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-3 text-left outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
                placeholder="www.example.co.il" dir="ltr" />
              <button type="submit" disabled={domainLoading}
                className="rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white disabled:opacity-60">
                {domainLoading ? 'רושם…' : 'רישום דומיין'}
              </button>
            </form>
            {domainMessage && <p role="alert" className="text-sm text-red-700">{domainMessage}</p>}
            {domainSetup && (
              <div className="space-y-3 rounded-xl bg-slate-50 p-4">
                <p className="font-semibold">הוסף אצל ספק הדומיין את רשומת ה-TXT הבאה:</p>
                <div><p className="text-xs text-slate-500">שם / Host</p><code className="block break-all" dir="ltr">{domainSetup.verification.name}</code></div>
                <div><p className="text-xs text-slate-500">ערך / Value</p><code className="block break-all" dir="ltr">{domainSetup.verification.value}</code></div>
                <p className="text-sm leading-6 text-slate-600">לאחר שמירת הרשומה והפצת ה-DNS, לחץ על בדיקת אימות. האימות עשוי לקחת זמן בהתאם לספק הדומיין.</p>
                <button type="button" disabled={domainLoading} onClick={async () => {
                  setDomainLoading(true);
                  setDomainMessage('');
                  try {
                    const response = await fetch(`/api/admin/businesses/${targetBusinessId}/domains/${encodeURIComponent(domainSetup.domain)}/verify`, {
                      method: 'POST',
                      headers: { },
                      cache: 'no-store',
                    });
                    const data = await response.json().catch(() => null);
                    if (!response.ok) {
                      const messages: Record<string, string> = {
                        dns_verification_not_found: 'רשומת האימות עדיין לא נמצאה. בדוק את שם הרשומה והערך ונסה שוב בהמשך.',
                      };
                      throw new Error(messages[data?.error] ?? data?.message ?? 'האימות נכשל.');
                    }
                    setDomainSetup({ ...domainSetup, verified: true });
                    setBusinesses((current) => current.map((business) => business.id !== targetBusinessId ? business : ({
                      ...business,
                      domains: business.domains.map((item) => item.domain === domainSetup.domain ? { ...item, is_verified: true } : item),
                    })));
                    setDomainMessage('הדומיין אומת. עדיין צריך לחבר אותו בפרויקט Vercel ולהגדיר DNS לפני שהוא יגיש את האתר.');
                  } catch (err) {
                    setDomainMessage(err instanceof Error ? err.message : 'אירעה שגיאה.');
                  } finally {
                    setDomainLoading(false);
                  }
                }} className="rounded-xl border border-blue-700 px-4 py-2 font-semibold text-blue-800 disabled:opacity-60">
                  {domainLoading ? 'בודק…' : domainSetup.verified ? 'הדומיין אומת' : 'בדיקת אימות DNS'}
                </button>
                {domainMessage && <p role="status" className="text-sm text-slate-700">{domainMessage}</p>}
              </div>
            )}
          </section>
        )}

        </>}

        <p className="mt-6 text-center text-xs text-slate-500">הגישה לניהול הפלטפורמה זמינה רק לחשבון מאומת שתפקידו super_admin.</p>
      </div>
    </main>
  );
}
