'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError, mcallWithTimeout } from '@/lib/manageApi';
import PwaInstallButton from '@/components/PwaInstallButton';
import type { CrmRetentionSummary, ManageBusiness } from '@/lib/types';
import BusinessPanel from './BusinessPanel';
import DesignPanel from './DesignPanel';
import CalendarPanel from './CalendarPanel';
import GalleryPanel from './GalleryPanel';
import HoursPanel from './HoursPanel';
import LeadsPanel from './LeadsPanel';
import LegalPanel from './LegalPanel';
import ProductsPanel from './ProductsPanel';
import WaitlistPanel from './WaitlistPanel';
import ReviewsPanel from './ReviewsPanel';
import GoogleCalendarPanel from './GoogleCalendarPanel';
import PushSettingsPanel from './PushSettingsPanel';
import CommunicationSettingsPanel from './CommunicationSettingsPanel';
import { PlatformLanguageSwitcher, usePlatformLanguage } from '@/components/PlatformLanguageProvider';
import BTimeLoading from '@/components/BTimeLoading';
import type { PlatformMessageKey } from '@/lib/platformI18n';

type Tab = 'leads' | 'calendar' | 'waitlist' | 'reviews' | 'products' | 'gallery' | 'hours' | 'business' | 'design' | 'legal' | 'push';

// Keep the Google Calendar connection UI hidden until the feature is explicitly enabled.
// This only controls the seller-facing panel; calendar booking and backend sync code remain untouched.
const GOOGLE_CALENDAR_UI_ENABLED = false;
async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

const TAB_GROUPS: { id: string; label: { he: string; en: string; ru: string }; tabs: [Tab, PlatformMessageKey][] }[] = [
  { id: 'daily', label: { he: 'עבודה יומית', en: 'Daily work', ru: 'Рабочие задачи' }, tabs: [['calendar', 'tabCalendar'], ['leads', 'tabLeads'], ['waitlist', 'tabWaitlist'], ['reviews', 'tabReviews']] },
  { id: 'storefront', label: { he: 'תוכן האתר', en: 'Storefront', ru: 'Витрина' }, tabs: [['products', 'tabProducts'], ['gallery', 'tabGallery']] },
  { id: 'settings', label: { he: 'הגדרות העסק', en: 'Business settings', ru: 'Настройки бизнеса' }, tabs: [['hours', 'tabHours'], ['business', 'tabBusiness'], ['design', 'tabDesign'], ['legal', 'tabLegal'], ['push', 'tabPush']] },
];

export default function Dashboard({ token, publicBaseUrl }: {
  token: string; publicBaseUrl: string;
}) {
  const { t, language } = usePlatformLanguage();
  const [tab, setTab] = useState<Tab>('calendar');
  const [biz, setBiz] = useState<ManageBusiness | null>(null);
  const [businessLoading, setBusinessLoading] = useState(false);
  const businessRequestStarted = useRef(false);
  const [businessLoadAttempt, setBusinessLoadAttempt] = useState(0);
  const [businessLoadError, setBusinessLoadError] = useState('');
  const [retention, setRetention] = useState<CrmRetentionSummary | null>(null);
  const [calendarAttention, setCalendarAttention] = useState<{ waitlist: number; pending_leads: number } | null>(null);
  const [claimState, setClaimState] = useState<'checking' | 'claimable' | 'connected_self_registered' | 'connected_admin_created' | 'platform_admin'>('checking');
  const [claiming, setClaiming] = useState(false);
  const [claimMessage, setClaimMessage] = useState('');
  const [claimError, setClaimError] = useState('');
  const [onboardingCompleted, setOnboardingCompleted] = useState(false);
  const [onboardingVisible, setOnboardingVisible] = useState(false);
  const [onboardingSaving, setOnboardingSaving] = useState(false);
  const [onboardingError, setOnboardingError] = useState('');
  const [onboardingMessage, setOnboardingMessage] = useState('');
  const [onboardingCounts, setOnboardingCounts] = useState<{ products: number; gallery: number } | null>(null);
  const [onboardingCountsError, setOnboardingCountsError] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [customerLinkFeedback, setCustomerLinkFeedback] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);

  // Load the seller's business profile immediately; the seller landing view opens on the calendar; CRM inquiries load only when the seller selects the inquiries tab.
  useEffect(() => {
    if (biz || businessRequestStarted.current) return;
    businessRequestStarted.current = true;
    setBusinessLoading(true);
    setBusinessLoadError('');
    mcallWithTimeout<ManageBusiness>(token, 'business')
      .then((result) => {
        setBiz(result);
        setOnboardingCompleted(Boolean(result.onboarding_completed_at));
      })
      .catch((error) => {
        if (error instanceof ApiError && error.status === 401) {
          window.location.assign('/login?next=' + encodeURIComponent('/manage/' + token));
          return;
        }
        businessRequestStarted.current = false;
        setBusinessLoadError(t('genericError'));
      })
      .finally(() => setBusinessLoading(false));
  }, [token, businessLoadAttempt, biz, t]);

  // Only fetch aggregate counts while the calendar is active; no CRM or waitlist rows are loaded here.
  useEffect(() => {
    if (tab !== 'calendar') return;
    let cancelled = false;
    const loadAttention = () => {
      mcallWithTimeout<{ waitlist: number; pending_leads: number }>(token, 'calendar/attention')
        .then((result) => { if (!cancelled) setCalendarAttention(result); })
        .catch(() => { if (!cancelled) setCalendarAttention(null); });
    };
    loadAttention();
    window.addEventListener('focus', loadAttention);
    return () => { cancelled = true; window.removeEventListener('focus', loadAttention); };
  }, [tab, token]);

  // CRM retention data is only needed when the seller opens the CRM tab.
  // A CRM endpoint failure must never prevent the rest of the management UI from rendering.
  useEffect(() => {
    if (tab !== 'leads') return;
    let cancelled = false;
    mcallWithTimeout<CrmRetentionSummary>(token, 'crm-retention')
      .then((result) => { if (!cancelled) setRetention(result); })
      .catch(() => { if (!cancelled) setRetention(null); });
    return () => { cancelled = true; };
  }, [tab, token]);

  useEffect(() => {
    if (!onboardingVisible) return;
    let cancelled = false;
    setOnboardingCountsError(false);
    Promise.all([
      mcallWithTimeout<{ total: number }>(token, 'products?limit=1&offset=0&status=active'),
      mcallWithTimeout<Array<{ id: string }>>(token, 'gallery'),
    ]).then(([products, gallery]) => {
      if (!cancelled) setOnboardingCounts({ products: products.total, gallery: gallery.length });
    }).catch(() => {
      if (!cancelled) {
        setOnboardingCounts(null);
        setOnboardingCountsError(true);
      }
    });
    return () => { cancelled = true; };
  }, [token, tab, biz, onboardingCompleted, onboardingVisible]);

  const openingDays = biz?.config?.opening_hours?.days ?? {};
  const hasOpeningHours = Object.values(openingDays).some((day) => Array.isArray(day) && day.length > 0);
  const onboardingSteps = [
    { id: 'business', title: t('tabBusiness'), description: t('businessStepDescription'), done: Boolean(biz && (biz.phone || biz.whatsapp_number || biz.email) && biz.about_text?.trim()), tab: 'business' as Tab },
    { id: 'products', title: t('tabProducts'), description: t('productsStepDescription'), done: (onboardingCounts?.products ?? 0) > 0, tab: 'products' as Tab },
    { id: 'hours', title: t('tabHours'), description: t('hoursStepDescription'), done: hasOpeningHours, tab: 'hours' as Tab },
    { id: 'gallery', title: t('tabGallery'), description: t('galleryStepDescription'), done: (onboardingCounts?.gallery ?? 0) > 0, tab: 'gallery' as Tab },
  ];
  const onboardingDoneCount = onboardingSteps.filter((step) => step.done).length;

  useEffect(() => {
    if (!menuOpen || !biz) return;
    let cancelled = false;
    fetchWithTimeout('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' }, 10000)
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (cancelled) return;
        if (response.ok && data?.user?.role === 'super_admin') {
          setClaimState('platform_admin');
        } else if (response.ok && data?.user?.business_slug === biz.slug && data?.user?.is_self_registered_business === true) {
          setClaimState('connected_self_registered');
        } else if (response.ok && data?.user?.business_slug === biz.slug) {
          setClaimState('connected_admin_created');
        } else {
          setClaimState('claimable');
        }
      })
      .catch(() => { if (!cancelled) setClaimState('claimable'); });
    return () => { cancelled = true; };
  }, [biz?.slug, menuOpen]);

  async function logout() {
    setLoggingOut(true);
    try {
      await fetchWithTimeout('/api/auth/logout', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
      }, 5000);
    } catch {
      // Continue to the login screen even if the network response is unavailable.
    }
    try { window.localStorage.setItem('btime-session-ended', String(Date.now())); } catch {}
    try {
      const channel = new BroadcastChannel('btime-auth');
      channel.postMessage('session-ended');
      channel.close();
    } catch {}
    window.location.replace('/login');
  }

  async function completeOnboarding() {
    setOnboardingSaving(true);
    setOnboardingError('');
    setOnboardingMessage('');
    try {
      const response = await fetchWithTimeout(`/api/manage/${token}/onboarding/complete`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
      }, 15000);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.completed_at) {
        throw new Error(t('genericError'));
      }
      setOnboardingCompleted(true);
      setOnboardingVisible(false);
      setOnboardingMessage(t('setupComplete'));
    } catch (error) {
      setOnboardingError(error instanceof Error && error.name !== 'AbortError' ? error.message : t('genericError'));
    } finally {
      setOnboardingSaving(false);
    }
  }

  function customerSiteUrl() {
    if (!biz) return '';
    return `${publicBaseUrl}/biz/${encodeURIComponent(biz.slug)}`;
  }

  async function copyCustomerLink() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
      await navigator.clipboard.writeText(customerSiteUrl());
      setCustomerLinkFeedback(t('copyCustomerLinkSuccess'));
    } catch {
      // Keep the selectable URL visible when clipboard access is unavailable.
      setCustomerLinkFeedback(t('copyCustomerLinkFail'));
    }
  }

  async function shareCustomerLink() {
    const url = customerSiteUrl();
    if (!url) return;
    try {
      if (typeof navigator.share !== 'function') throw new Error('share_unavailable');
      await navigator.share({
        title: biz?.name ?? 'BTime',
        text: t('shareCustomerLinkText'),
        url,
      });
      setCustomerLinkFeedback(t('shareCustomerLinkSuccess'));
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      // Sharing may be unavailable or denied; fall back to copying the public URL.
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
        await navigator.clipboard.writeText(url);
        setCustomerLinkFeedback(t('copyCustomerLinkSuccess'));
      } catch {
        setCustomerLinkFeedback(t('copyCustomerLinkFail'));
      }
    }
  }

  async function claimBusiness() {
    setClaiming(true);
    setClaimMessage('');
    setClaimError('');
    try {
      const response = await fetchWithTimeout('/api/auth/claim-business', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
        credentials: 'same-origin',
      }, 15000);
      const data = await response.json().catch(() => null);
      if (response.status === 401) {
        window.location.assign('/login?next=' + encodeURIComponent('/manage/' + token));
        return;
      }
      if (!response.ok) {
        const messages: Record<string, string> = {
          business_claim_email_mismatch: t('invalidCredentials'),
          business_claim_email_required: t('genericError'),
          business_already_claimed: t('genericError'),
          business_already_exists: t('businessAlreadyExists'),
          subscription_inactive: t('trialInactive'),
        };
        throw new Error(messages[data?.error] ?? t('genericError'));
      }
      setClaimState('connected_admin_created');
      setClaimMessage(data?.already_claimed ? t('claimBusinessAlready') : t('claimBusinessSuccess'));
      window.location.reload();
    } catch (error) {
      setClaimError(error instanceof Error && error.name !== 'AbortError' ? error.message : t('genericError'));
    } finally {
      setClaiming(false);
    }
  }


  return (
    <div dir={language === 'he' ? 'rtl' : 'ltr'}
      className="brand-root min-h-screen bg-surface text-ink"
      data-seller-dashboard="true"
    >
      {loggingOut && <BTimeLoading active={loggingOut} label={t('loading')} />}
      <div className="seller-dashboard-shell mx-auto max-w-6xl px-3 py-4 sm:px-6 sm:py-7">
        <header className="seller-dashboard-header relative z-40 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink/10 bg-surface px-3 py-2.5 shadow-sm sm:gap-3 sm:rounded-2xl sm:px-4 sm:py-3">
          <div>
            <p className="text-xs font-semibold text-ink/55">{t('sellerArea')}</p>
            <h1 className="mt-0.5 text-lg font-extrabold tracking-tight">{biz?.name ?? 'BTime'}</h1>
            <p className="mt-0.5 text-xs text-ink/60">{t('sellerManagementSubtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <button type="button" aria-label={t('navigation')} title={t('navigation')} aria-expanded={menuOpen} aria-controls="seller-navigation-menu"
                onClick={() => setMenuOpen((open) => !open)}
                className="grid h-11 w-11 place-items-center rounded-full border border-ink/15 bg-surface text-ink transition hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
              </button>
              {menuOpen && <div id="seller-navigation-menu" className={`absolute ${language === 'he' ? 'right-0' : 'left-0'} top-full z-[100] mt-2 flex max-h-[min(70vh,32rem)] w-64 max-w-[calc(100vw-2rem)] flex-col gap-1 overflow-y-auto rounded-2xl border border-ink/10 bg-surface p-3 text-ink shadow-2xl`}>
                {claimState === 'connected_self_registered' && <a href="/account" onClick={() => setMenuOpen(false)} className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-ink transition hover:bg-primary/5">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-ink/65" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.7-3.4 3.1-5 7-5s6.3 1.6 7 5" /></svg>
                  <span>{t('accountTitle')}</span>
                </a>}
                <div className="flex min-h-12 items-center gap-3 rounded-xl px-3 transition hover:bg-primary/5">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-ink/65" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></svg>
                  <PlatformLanguageSwitcher />
                </div>
                <div className="flex min-h-12 items-start rounded-xl px-3 py-2 transition hover:bg-primary/5">
                  <div className="min-w-0 flex-1">
                    <PwaInstallButton label={t('installManagement')} description={t('installManagementDescription')} translate={(key) => t(key as PlatformMessageKey)} compact />
                  </div>
                </div>
                {claimState === 'connected_self_registered' && <button type="button" onClick={() => { setMenuOpen(false); void logout(); }} disabled={loggingOut} className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-start text-sm font-semibold text-ink transition hover:bg-red-50 disabled:opacity-50">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-ink/65" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" /></svg>
                  <span>{loggingOut ? t('loading') : t('logout')}</span>
                </button>}
              </div>}
            </div>
            {biz && <a href={`${publicBaseUrl.replace(/\/+$/, '')}/biz/${encodeURIComponent(biz.slug)}`} target="_blank" rel="noopener noreferrer" title={t('viewCustomerSite')} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-primary/30 bg-primary/5 px-3 text-sm font-semibold text-primary transition hover:bg-primary/10">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3h7v7" /><path d="M10 14 21 3" /><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6" /></svg>
              <span>{t('openCustomerSite')}</span>
            </a>}
          </div>
        </header>

        {biz && <details data-seller-public-link-card="true" className="seller-public-link-card group mt-2 rounded-xl border border-ink/10 bg-surface px-3 py-2 shadow-sm">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-extrabold text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">
            <span>{t('publicVsManagement')}</span>
            <span className="shrink-0 text-xs font-semibold text-primary group-open:hidden">{t('readMore')}</span>
            <span className="hidden shrink-0 text-xs font-semibold text-primary group-open:inline">{t('readLess')}</span>
          </summary>
          <div className="mt-3 border-t border-ink/10 pt-3">
            <p className="text-sm leading-6 text-ink/75">{t('publicVsManagementDescription')}</p>
            <div className="mt-3">
              <label htmlFor="seller-public-site-link" className="mb-1 block text-xs font-semibold text-ink/65">{t('openCustomerSite')}</label>
              <input id="seller-public-site-link" aria-label={t('copyCustomerSite')} readOnly value={`${publicBaseUrl.replace(/\/+$/, '')}/biz/${encodeURIComponent(biz.slug)}`} onFocus={(event) => event.currentTarget.select()} className="min-h-11 w-full rounded-lg border border-ink/15 bg-surface px-3 text-left text-sm font-semibold text-ink" dir="ltr" />
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" onClick={shareCustomerLink} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-sm font-semibold text-primary transition hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.7 10.7 6.6-4.4M8.7 13.3l6.6 4.4" /></svg>
                  <span>{t('shareCustomerSite')}</span>
                </button>
                <button type="button" onClick={copyCustomerLink} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-ink/15 bg-surface px-3 py-2 text-sm font-semibold text-ink transition hover:bg-ink/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></svg>
                  <span>{t('copyCustomerSite')}</span>
                </button>
              </div>
            </div>
            {customerLinkFeedback && <p role="status" className="mt-3 text-sm text-ink/75">{customerLinkFeedback}</p>}
          </div>
        </details>}
        {biz && claimState === 'claimable' && <section className="mt-4 rounded-2xl border border-ink/15 bg-surface p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-bold">{t('claimBusinessTitle')}</h2>
              <p className="mt-1 text-sm leading-6 text-ink/65">{t('claimBusinessDescription')}</p>
            </div>
            <button type="button" onClick={claimBusiness} disabled={claiming} className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg disabled:opacity-50">
              {claiming ? t('claimingBusiness') : t('claimBusiness')}
            </button>
          </div>
          {claimMessage && <p role="status" className="mt-2 text-sm text-emerald-800">{claimMessage}</p>}
          {claimError && <p role="alert" className="mt-2 text-sm text-red-700">{claimError}</p>}
        </section>}

        {biz && onboardingVisible && <section className="seller-onboarding-card mt-4 rounded-2xl border border-primary/20 bg-surface p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold tracking-wide text-primary">{t('onboardingTitle')}</p>
              <h2 className="mt-1 text-xl font-bold text-ink">{t('onboardingHeadline')}</h2>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-ink/70">{t('onboardingIntro')}</p>
            </div>
            <button type="button" onClick={completeOnboarding} disabled={onboardingSaving} className="rounded-full border border-ink/20 bg-surface px-3 py-2 text-xs font-semibold text-ink disabled:opacity-50">{onboardingSaving ? t('saving') : t('closeGuide')}</button>
          </div>

          <div className="mt-4 rounded-xl bg-surface p-3">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-semibold">{t('progress')}</span>
              <span className="tabular-nums text-ink/65">{onboardingCounts === null ? (onboardingCountsError ? t('unableLoad') : t('loading')) : `${onboardingDoneCount} ${t('progressOf')} ${onboardingSteps.length} ${t('steps')}`}</span>
            </div>
            {onboardingCountsError
              ? <p className="mt-2 text-xs text-ink/55">{t('onboardingLoadError')}</p>
              : <div className="mt-2 h-2 overflow-hidden rounded-full bg-ink/10" role="progressbar" aria-label={t("progressAria")} aria-valuemin={0} aria-valuemax={onboardingSteps.length} aria-valuenow={onboardingDoneCount}>
                  <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${(onboardingDoneCount / onboardingSteps.length) * 100}%` }} />
                </div>}
          </div>

          <ol className="mt-3 grid gap-2 sm:grid-cols-2">
            {onboardingSteps.map((step, index) => (
              <li key={step.id}>
                <button type="button" onClick={() => setTab(step.tab)} className="flex min-h-24 w-full items-start gap-3 rounded-xl border border-ink/10 bg-surface p-3 text-right transition hover:border-primary/40 hover:bg-primary/[0.03]">
                  <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-bold ${step.done ? 'bg-primary text-primary-fg' : 'bg-ink/5 text-ink/65'}`}>{step.done ? '✓' : index + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-bold">{step.title}</span>
                      <span className={`text-xs font-semibold ${step.done ? 'text-primary' : 'text-ink/50'}`}>{step.done ? t('completed') : t('recommended')}</span>
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-ink/60">{step.description}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" onClick={completeOnboarding} disabled={onboardingSaving} className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg disabled:opacity-50">{onboardingSaving ? t('saving') : t('finishSetup')}</button>
            <span className="text-xs text-ink/55">{t('continueEditing')}</span>
          </div>
          {onboardingError && <p role="alert" className="mt-3 text-sm text-red-700">{onboardingError}</p>}
          {onboardingMessage && <p role="status" className="mt-3 text-sm text-emerald-800">{onboardingMessage}</p>}
        </section>}

        {onboardingCompleted && onboardingMessage && <p role="status" className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{onboardingMessage}</p>}

        {tab === 'leads' && retention && (retention.due_within_7_days > 0 || retention.overdue > 0) && (
          <section role="status" className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <strong>{t('retentionReminder')}</strong>
            {retention.overdue > 0 && <span>{retention.overdue} {t('retentionOverdue')}</span>}
            {retention.overdue === 0 && retention.due_within_24_hours > 0 && <span>{retention.due_within_24_hours} {t('retention24Hours')}</span>}
            {retention.overdue === 0 && retention.due_within_24_hours === 0 && retention.due_within_7_days > 0 && <span>{retention.due_within_7_days} {t('retention7Days')}</span>}
            <span>{t('exportBeforeDelete')}</span>
          </section>
        )}

        {biz && !onboardingVisible && !onboardingCompleted && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink/10 bg-surface px-4 py-3">
            <p className="text-sm text-ink/70">{onboardingCompleted ? t('revisitSetup') : t('continueSetup')}</p>
            <button type="button" onClick={() => { setOnboardingVisible(true); setOnboardingMessage(''); setOnboardingError(''); }}
              className="rounded-full border border-primary/30 bg-primary/5 px-4 py-2 text-sm font-semibold text-primary">
              {onboardingCompleted ? t('showGuideAgain') : t('continueBusinessSetup')}
            </button>
          </div>
        )}

        {(() => {
          const activeGroup = TAB_GROUPS.find((group) => group.tabs.some(([id]) => id === tab)) ?? TAB_GROUPS[0];
          return (
            <>
              <nav className="seller-dashboard-tabs sticky top-2 z-30 mt-4 rounded-2xl border border-ink/10 bg-surface/95 p-2 shadow-sm backdrop-blur md:hidden" aria-label={t('navigation')}>
                <div className="grid grid-cols-3 gap-1">
                  {TAB_GROUPS.map((group) => (
                    <button key={group.id} type="button" aria-pressed={activeGroup.id === group.id} onClick={() => setTab(group.tabs[0][0])}
                      className={`min-h-10 rounded-lg border px-2 py-2 text-xs transition-all ${activeGroup.id === group.id ? 'border-primary/30 bg-surface text-primary font-extrabold shadow-sm ring-1 ring-primary/15' : 'border-transparent text-ink font-medium hover:bg-surface/60'}`}>
                      {group.label[language as 'he' | 'en' | 'ru'] ?? group.label.en}
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
                  {activeGroup.tabs.map(([id, label]) => (
                    <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} aria-pressed={tab === id} onClick={() => setTab(id)}
                      className={`min-h-10 shrink-0 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${tab === id ? 'border-primary/30 bg-primary/10 text-primary shadow-sm' : 'border-transparent bg-transparent text-ink hover:border-ink/10 hover:bg-surface/70 hover:text-ink'}`}>
                      {t(label)}{(id === 'leads' ? calendarAttention?.pending_leads ?? 0 : id === 'waitlist' ? calendarAttention?.waitlist ?? 0 : 0) > 0 && <span className="ms-1 inline-flex min-w-5 items-center justify-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-amber-900">{id === 'leads' ? calendarAttention?.pending_leads : calendarAttention?.waitlist}</span>}
                    </button>
                  ))}
                </div>
              </nav>
              <nav className="seller-dashboard-tabs sticky top-2 z-30 mt-4 hidden grid-cols-1 gap-2 rounded-2xl border border-ink/10 bg-surface/95 p-2 shadow-sm backdrop-blur md:grid md:grid-cols-[1.35fr_.75fr_1.5fr]" aria-label={t('navigation')}>
                {TAB_GROUPS.map((group) => (
                  <section key={group.id} aria-current={activeGroup.id === group.id ? 'true' : undefined} className={`min-w-0 rounded-xl border p-2 transition-colors ${activeGroup.id === group.id ? 'border-primary/25 bg-primary/[0.06] shadow-sm' : 'border-transparent bg-surface/70'}`}>
                    <h2 className={`mb-1.5 rounded-md px-2 py-1 text-[11px] tracking-wide transition-colors ${activeGroup.id === group.id ? 'bg-surface font-extrabold text-primary' : 'font-semibold text-ink'}`}>{group.label[language as 'he' | 'en' | 'ru'] ?? group.label.en}</h2>
                    <div className="flex flex-wrap gap-1.5">
                      {group.tabs.map(([id, label]) => (
                        <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} aria-pressed={tab === id} onClick={() => setTab(id)}
                          className={`min-h-10 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${tab === id ? 'border-primary/30 bg-primary/10 text-primary shadow-sm' : 'border-transparent bg-transparent text-ink/70 hover:border-ink/10 hover:bg-ink/[0.03] hover:text-ink'}`}>
                          {t(label)}{(id === 'leads' ? calendarAttention?.pending_leads ?? 0 : id === 'waitlist' ? calendarAttention?.waitlist ?? 0 : 0) > 0 && <span className="ms-1 inline-flex min-w-5 items-center justify-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-amber-900">{id === 'leads' ? calendarAttention?.pending_leads : calendarAttention?.waitlist}</span>}
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </nav>
            </>
          );
        })()}

        {businessLoading && <BTimeLoading active={businessLoading} label={t('loading')} />}
        {businessLoadError && <p role="alert" className="mt-5 text-sm text-red-700">{businessLoadError}</p>}
        {businessLoadError && <button type="button" onClick={() => { businessRequestStarted.current = false; setBusinessLoadAttempt((attempt) => attempt + 1); }} className="mt-2 rounded-full border border-ink/20 px-3 py-2 text-sm font-semibold">{t('retry')}</button>}
        <div className="seller-dashboard-panel mt-5">
          {tab === 'leads' && <LeadsPanel token={token} />}
          {tab === 'calendar' && biz && <>{GOOGLE_CALENDAR_UI_ENABLED && <GoogleCalendarPanel token={token} />}<CalendarPanel token={token} biz={biz} attention={calendarAttention} /></>}
          {tab === 'waitlist' && <WaitlistPanel token={token} />}
          {tab === 'reviews' && <ReviewsPanel token={token} />}
          {tab === 'products' && <ProductsPanel token={token} calendarBookingEnabled={biz?.config?.contact_options?.services?.calendar_enabled === true} onOpenHours={() => setTab('hours')} />}
          {tab === 'gallery' && <GalleryPanel token={token} />}
          {tab === 'hours' && biz && <HoursPanel token={token} biz={biz} onSaved={setBiz} />}
          {tab === 'business' && biz && <BusinessPanel token={token} biz={biz} onSaved={setBiz} />}
          {tab === 'design' && biz && <DesignPanel token={token} biz={biz} onSaved={setBiz} />}
          {tab === 'legal' && biz && <LegalPanel token={token} biz={biz} onSaved={setBiz} />}
          {tab === 'push' && <><PushSettingsPanel token={token} /><div className="mt-5"><CommunicationSettingsPanel token={token} /></div></>}
        </div>
      </div>
    </div>
  );
}
