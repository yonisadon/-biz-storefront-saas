'use client';

import { useEffect, useState } from 'react';
import { themeVars } from '@/lib/theme';
import { mcallWithTimeout } from '@/lib/manageApi';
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
import GoogleCalendarPanel from './GoogleCalendarPanel';
import PushSettingsPanel from './PushSettingsPanel';
import SmsSettingsPanel from './SmsSettingsPanel';
import { PlatformLanguageSwitcher, usePlatformLanguage } from '@/components/PlatformLanguageProvider';
import type { PlatformMessageKey } from '@/lib/platformI18n';

type Tab = 'leads' | 'calendar' | 'waitlist' | 'products' | 'gallery' | 'hours' | 'business' | 'design' | 'legal' | 'push';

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

const TABS: [Tab, PlatformMessageKey][] = [
  ['calendar', 'tabCalendar'], ['leads', 'tabLeads'], ['waitlist', 'tabWaitlist'], ['products', 'tabProducts'], ['gallery', 'tabGallery'], ['hours', 'tabHours'], ['business', 'tabBusiness'], ['design', 'tabDesign'], ['legal', 'tabLegal'], ['push', 'tabPush'],
];

export default function Dashboard({ token, initialBusiness, publicBaseUrl }: {
  token: string; initialBusiness: ManageBusiness; publicBaseUrl: string;
}) {
  const { t, language } = usePlatformLanguage();
  const [tab, setTab] = useState<Tab>('calendar');
  const [biz, setBiz] = useState(initialBusiness);
  const [retention, setRetention] = useState<CrmRetentionSummary | null>(null);
  const [claimState, setClaimState] = useState<'checking' | 'claimable' | 'connected'>('checking');
  const [claiming, setClaiming] = useState(false);
  const [claimMessage, setClaimMessage] = useState('');
  const [claimError, setClaimError] = useState('');
  const [onboardingCompleted, setOnboardingCompleted] = useState(Boolean(initialBusiness.onboarding_completed_at));
  const [onboardingVisible, setOnboardingVisible] = useState(!initialBusiness.onboarding_completed_at);
  const [onboardingSaving, setOnboardingSaving] = useState(false);
  const [onboardingError, setOnboardingError] = useState('');
  const [onboardingMessage, setOnboardingMessage] = useState('');
  const [onboardingCounts, setOnboardingCounts] = useState<{ products: number; gallery: number } | null>(null);
  const [onboardingCountsError, setOnboardingCountsError] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [customerLinkFeedback, setCustomerLinkFeedback] = useState('');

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

  const openingDays = biz.config?.opening_hours?.days ?? {};
  const hasOpeningHours = Object.values(openingDays).some((day) => Array.isArray(day) && day.length > 0);
  const onboardingSteps = [
    { id: 'business', title: t('tabBusiness'), description: t('businessStepDescription'), done: Boolean((biz.phone || biz.whatsapp_number || biz.email) && biz.about_text?.trim()), tab: 'business' as Tab },
    { id: 'products', title: t('tabProducts'), description: t('productsStepDescription'), done: (onboardingCounts?.products ?? 0) > 0, tab: 'products' as Tab },
    { id: 'hours', title: t('tabHours'), description: t('hoursStepDescription'), done: hasOpeningHours, tab: 'hours' as Tab },
    { id: 'gallery', title: t('tabGallery'), description: t('galleryStepDescription'), done: (onboardingCounts?.gallery ?? 0) > 0, tab: 'gallery' as Tab },
  ];
  const onboardingDoneCount = onboardingSteps.filter((step) => step.done).length;

  useEffect(() => {
    let cancelled = false;
    fetchWithTimeout('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' }, 10000)
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (cancelled) return;
        if (response.ok && data?.user?.role === 'super_admin') {
          setClaimState('connected');
        } else if (response.ok && data?.user?.business_slug === biz.slug) {
          setClaimState('connected');
        } else {
          setClaimState('claimable');
        }
      })
      .catch(() => { if (!cancelled) setClaimState('claimable'); });
    return () => { cancelled = true; };
  }, [biz.slug]);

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

  async function copyCustomerLink() {
    const customerUrl = `${publicBaseUrl.replace(/\/+$/, '')}/biz/${encodeURIComponent(biz.slug)}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(customerUrl);
      } else {
        throw new Error('clipboard_unavailable');
      }
      setCustomerLinkFeedback(t('copyCustomerLinkSuccess'));
    } catch {
      // Clipboard API can be unavailable outside a secure context or when browser
      // permissions deny access. Keep a selectable URL visible as a reliable fallback.
      setCustomerLinkFeedback(t('copyCustomerLinkFail'));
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
      setClaimState('connected');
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
      style={themeVars(biz.config?.branding?.colors)}
    >
      <div className="mx-auto max-w-6xl px-3 py-4 sm:px-6 sm:py-7">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-[1.5rem] border border-ink/10 bg-white px-4 py-5 shadow-sm sm:rounded-[1.75rem] sm:px-6 sm:py-6">
          <div>
            <p className="text-xs font-semibold text-ink/55">{t('sellerArea')}</p>
            <h1 className="mt-1 text-xl font-extrabold tracking-tight">{biz.name}</h1>
            <p className="mt-1 text-sm text-ink/65">{t('sellerManagementSubtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <a href={`${publicBaseUrl.replace(/\/+$/, '')}/biz/${encodeURIComponent(biz.slug)}`} target="_blank" rel="noopener noreferrer"
              aria-label={t('viewCustomerSite')} title={t('viewCustomerSite')}
              className="inline-flex min-h-11 items-center gap-2 rounded-full border border-primary/30 bg-primary/5 px-3 text-sm font-semibold text-primary transition hover:bg-primary/10">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 3h7v7" /><path d="M10 14 21 3" /><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6" />
              </svg>
              <span>{t('openCustomerSite')}</span>
            </a>
            <details className="group relative">
              <summary aria-label={t('navigation')} title={t('navigation')}
                className="grid h-11 w-11 cursor-pointer list-none place-items-center rounded-full border border-ink/15 bg-white text-ink transition hover:bg-ink/5 [&::-webkit-details-marker]:hidden">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </summary>
              <div className={`absolute ${language === 'he' ? 'left-0' : 'right-0'} top-full z-50 mt-2 flex max-h-[min(70vh,32rem)] w-max min-w-56 max-w-[calc(100vw-2rem)] flex-col gap-1 overflow-y-auto rounded-2xl border border-ink/10 bg-white p-2 shadow-xl`}>
                {claimState === 'connected' && <a href="/account" className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-ink hover:bg-primary/5">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 text-ink/60" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0" /></svg>
                  {t('accountTitle')}
                </a>}
                <div className="flex min-h-11 items-center gap-3 rounded-xl px-3 hover:bg-primary/5">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-ink/60" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m5 8 4 4-4 4M12 16h7" /></svg>
                  <PlatformLanguageSwitcher />
                </div>
                <div className="flex min-h-11 items-center gap-3 rounded-xl px-3 hover:bg-primary/5">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-ink/60" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m-5-5 5 5 5-5" /><path d="M5 17v3h14v-3" /></svg>
                  <PwaInstallButton label={t('installManagement')} translate={(key) => t(key as PlatformMessageKey)} />
                </div>
                {claimState === 'connected' && <>
                  <div className="my-1 border-t border-ink/10" />
                  <button type="button" onClick={logout} disabled={loggingOut} className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-start text-sm font-semibold text-ink hover:bg-red-50 disabled:opacity-50">
                    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 text-ink/60" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" /></svg>
                    {loggingOut ? t('loading') : t('logout')}
                  </button>
                </>}
              </div>
            </details>
          </div>
        </header>

        <section aria-label={t('publicVsManagement')} className="mt-4 rounded-2xl border border-primary/20 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="font-bold">{t('publicVsManagement')}</h2>
              <p className="mt-1 text-sm leading-6 text-ink/65">{t('publicVsManagementDescription')}</p>
              <input
                aria-label={t('copyCustomerSite')}
                readOnly
                value={`${publicBaseUrl.replace(/\/+$/, '')}/biz/${encodeURIComponent(biz.slug)}`}
                onFocus={(event) => event.currentTarget.select()}
                className="mt-2 min-h-11 w-full rounded-lg border border-ink/15 bg-surface px-3 text-left text-sm font-semibold text-ink"
                dir="ltr"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <a href={`/biz/${biz.slug}`} target="_blank" rel="noopener noreferrer"
                className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg">{t('openCustomerSite')} ↗</a>
              <button type="button" onClick={copyCustomerLink}
                className="rounded-full border border-ink/20 bg-white px-4 py-2 text-sm font-semibold text-ink">{t('copyCustomerSite')}</button>
            </div>
          </div>
          {customerLinkFeedback && <p role="status" className="mt-2 text-sm text-ink/70">{customerLinkFeedback}</p>}
        </section>

        {claimState === 'claimable' && <section className="mt-4 rounded-2xl border border-ink/15 bg-white p-4 shadow-sm">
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

        {onboardingVisible && <section className="mt-4 rounded-2xl border border-primary/20 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-bold tracking-wide text-primary">{t('onboardingTitle')}</p>
              <h2 className="mt-1 text-xl font-bold text-ink">{t('onboardingHeadline')}</h2>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-ink/70">{t('onboardingIntro')}</p>
            </div>
            <button type="button" onClick={completeOnboarding} disabled={onboardingSaving} className="rounded-full border border-ink/20 bg-white px-3 py-2 text-xs font-semibold text-ink disabled:opacity-50">{onboardingSaving ? t('saving') : t('closeGuide')}</button>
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
                <button type="button" onClick={() => setTab(step.tab)} className="flex min-h-24 w-full items-start gap-3 rounded-xl border border-ink/10 bg-white p-3 text-right transition hover:border-primary/40 hover:bg-primary/[0.03]">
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

          <div className="mt-4 rounded-xl border border-ink/10 p-3">
            <p className="text-sm font-bold">{t('publicVsManagement')}</p>
            <p className="mt-1 text-sm leading-6 text-ink/65">{t('publicVsManagementDescription')}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a href={`/biz/${biz.slug}`} target="_blank" rel="noopener noreferrer" className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg">{t('openCustomerSite')} ↗</a>
              <button type="button" onClick={copyCustomerLink} className="rounded-full border border-ink/20 bg-white px-4 py-2 text-sm font-semibold text-ink">{t('copyCustomerSite')}</button>
              <button type="button" onClick={() => setTab('design')} className="rounded-full border border-ink/20 bg-white px-4 py-2 text-sm font-semibold text-ink">{t('customizeDesign')}</button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" onClick={completeOnboarding} disabled={onboardingSaving} className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-fg disabled:opacity-50">{onboardingSaving ? t('saving') : t('finishSetup')}</button>
            <span className="text-xs text-ink/55">{t('continueEditing')}</span>
          </div>
          {onboardingError && <p role="alert" className="mt-3 text-sm text-red-700">{onboardingError}</p>}
          {onboardingMessage && <p role="status" className="mt-3 text-sm text-emerald-800">{onboardingMessage}</p>}
        </section>}

        {onboardingCompleted && onboardingMessage && <p role="status" className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{onboardingMessage}</p>}

        {retention && (retention.due_within_7_days > 0 || retention.overdue > 0) && (
          <section role="status" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <p className="font-bold">{t('retentionReminder')}</p>
            {retention.overdue > 0 && <p className="mt-1">{retention.overdue} {t('retentionOverdue')}</p>}
            {retention.overdue === 0 && retention.due_within_24_hours > 0 && <p className="mt-1">{retention.due_within_24_hours} {t('retention24Hours')}</p>}
            {retention.overdue === 0 && retention.due_within_24_hours === 0 && retention.due_within_7_days > 0 && <p className="mt-1">{retention.due_within_7_days} {t('retention7Days')}</p>}
            <p className="mt-1">{t('exportBeforeDelete')}</p>
            <button type="button" onClick={() => setTab('leads')} className="mt-2 rounded-full border border-amber-700 px-3 py-1.5 font-semibold">{t('goToLeads')}</button>
          </section>
        )}

        {!onboardingVisible && !onboardingCompleted && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink/10 bg-white px-4 py-3">
            <p className="text-sm text-ink/70">{onboardingCompleted ? t('revisitSetup') : t('continueSetup')}</p>
            <button type="button" onClick={() => { setOnboardingVisible(true); setOnboardingMessage(''); setOnboardingError(''); }}
              className="rounded-full border border-primary/30 bg-primary/5 px-4 py-2 text-sm font-semibold text-primary">
              {onboardingCompleted ? t('showGuideAgain') : t('continueBusinessSetup')}
            </button>
          </div>
        )}

        <nav className="sticky top-2 z-30 mt-4 flex gap-2 overflow-x-auto rounded-2xl border border-ink/10 bg-surface/95 p-2 pb-2 shadow-sm backdrop-blur [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label={t('navigation')}>
          {TABS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
              className={`min-h-11 shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-sm font-semibold transition-colors ${tab === id ? 'bg-primary text-primary-fg shadow-sm' : 'bg-white text-ink ring-1 ring-ink/15 hover:bg-primary/5'}`}>
              {t(label)}
            </button>
          ))}
        </nav>

        <div className="mt-5">
          {tab === 'leads' && <LeadsPanel token={token} />}
          {tab === 'calendar' && <>{GOOGLE_CALENDAR_UI_ENABLED && <GoogleCalendarPanel token={token} />}<CalendarPanel token={token} biz={biz} /></>}
          {tab === 'waitlist' && <WaitlistPanel token={token} />}
          {tab === 'products' && <ProductsPanel token={token} />}
          {tab === 'gallery' && <GalleryPanel token={token} />}
          {tab === 'hours' && <HoursPanel token={token} biz={biz} onSaved={setBiz} />}
          <div hidden={tab !== 'business'}><BusinessPanel token={token} biz={biz} onSaved={setBiz} /></div>
          <div hidden={tab !== 'design'}><DesignPanel token={token} biz={biz} onSaved={setBiz} /></div>
          {tab === 'legal' && <LegalPanel token={token} biz={biz} onSaved={setBiz} />}
          {tab === 'push' && <><PushSettingsPanel token={token} /><SmsSettingsPanel token={token} /></>}
        </div>
      </div>
    </div>
  );
}
