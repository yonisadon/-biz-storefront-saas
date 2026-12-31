'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { platformDirection, translatePlatform, type PlatformLanguage, type PlatformMessageKey } from '@/lib/platformI18n';
import { resolveInitialPlatformLanguage } from '@/lib/platformLanguagePreference';

type ContextValue = { language: PlatformLanguage; setLanguage: (language: PlatformLanguage) => void; t: (key: PlatformMessageKey) => string };
const Context = createContext<ContextValue | null>(null);
const STORAGE_KEY = 'btime-platform-language';
const EXPLICIT_STORAGE_KEY = 'btime-platform-language-explicit';

export default function PlatformLanguageProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isCustomerStorefront = pathname.startsWith('/biz/');
  const isPlatformAdmin = pathname.startsWith('/platform-admin');
  const [language, setLanguageState] = useState<PlatformLanguage>('he');
  const [hydrated, setHydrated] = useState(false);
  const [accountLanguageLoaded, setAccountLanguageLoaded] = useState(false);
  const [shouldPersistAccountLanguage, setShouldPersistAccountLanguage] = useState(false);
  const userChangedLanguageRef = useRef(false);
  const isAccountArea = pathname.startsWith('/account') || pathname.startsWith('/manage');
  const displayLanguage: PlatformLanguage = isPlatformAdmin ? 'he' : language;

  useEffect(() => {
    let cancelled = false;
    let stored: string | null = null;
    let explicitlySelected = false;
    try {
      stored = window.localStorage.getItem(STORAGE_KEY);
      explicitlySelected = window.localStorage.getItem(EXPLICIT_STORAGE_KEY) === 'true';
    } catch { /* Storage may be unavailable; use the platform default. */ }

    const applyInitialLanguage = (defaultLanguage: unknown) => {
      if (cancelled || userChangedLanguageRef.current) return;
      setLanguageState(resolveInitialPlatformLanguage({
        explicitLanguage: explicitlySelected ? stored : null,
        legacyLanguage: stored,
        defaultLanguage,
      }));
    };

    // A pre-marker English/Russian value could only have been written after a
    // visitor changed the language in the old Hebrew-default experience.
    const hasStoredChoice = explicitlySelected || stored === 'en' || stored === 'ru';
    if (hasStoredChoice) {
      applyInitialLanguage('he');
      setHydrated(true);
      return () => { cancelled = true; };
    }

    // The admin-selected platform default applies only when the visitor has
    // not made an explicit browser choice. Do not persist this fallback as a
    // visitor choice; otherwise a later admin default change could never apply.
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    fetch('/api/platform-content/marketing', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => applyInitialLanguage(data?.content?.defaultLanguage))
      .catch(() => applyInitialLanguage('he'))
      .finally(() => {
        window.clearTimeout(timeout);
        if (!cancelled) setHydrated(true);
      });

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (!isAccountArea) {
      setAccountLanguageLoaded(false);
      setShouldPersistAccountLanguage(false);
      userChangedLanguageRef.current = false;
      return;
    }
    if (accountLanguageLoaded) return;

    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        const preferred = data?.user?.preferred_language;
        if (!cancelled && !userChangedLanguageRef.current
          && (preferred === 'he' || preferred === 'en' || preferred === 'ru')) {
          setLanguageState(preferred);
        }
      })
      .catch(() => { /* Keep the browser/platform preference if the account service is unavailable. */ })
      .finally(() => {
        if (!cancelled) {
          setAccountLanguageLoaded(true);
          if (userChangedLanguageRef.current) setShouldPersistAccountLanguage(true);
        }
      });
    return () => { cancelled = true; };
  }, [hydrated, isAccountArea, accountLanguageLoaded]);

  useEffect(() => {
    const direction = platformDirection(displayLanguage);
    if (!isCustomerStorefront) {
      document.documentElement.lang = displayLanguage;
      document.documentElement.dir = direction;
    }
  }, [displayLanguage, isCustomerStorefront]);

  useEffect(() => {
    if (!hydrated || !isAccountArea || !accountLanguageLoaded || !shouldPersistAccountLanguage) return;
    setShouldPersistAccountLanguage(false);
    void fetch('/api/auth/language', {
      method: 'PUT', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language }),
    }).catch(() => { /* Account preference remains available in this session if sync fails. */ });
  }, [language, hydrated, isAccountArea, accountLanguageLoaded, shouldPersistAccountLanguage]);

  const setLanguage = useCallback((next: PlatformLanguage) => {
    if (isPlatformAdmin) return;
    userChangedLanguageRef.current = true;
    setLanguageState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
      window.localStorage.setItem(EXPLICIT_STORAGE_KEY, 'true');
    } catch { /* The selected language still applies for this session. */ }
    if (isAccountArea) setShouldPersistAccountLanguage(true);
  }, [isAccountArea, isPlatformAdmin]);
  const t = useCallback((key: PlatformMessageKey) => translatePlatform(displayLanguage, key), [displayLanguage]);
  return <Context.Provider value={{ language: displayLanguage, setLanguage, t }}>{children}</Context.Provider>;
}

export function usePlatformLanguage() {
  const value = useContext(Context);
  if (!value) throw new Error('Platform language components must be inside PlatformLanguageProvider');
  return value;
}

export function PlatformLanguageSwitcher({ className = '' }: { className?: string }) {
  const { language, setLanguage, t } = usePlatformLanguage();
  return <label className={'platform-language-switcher relative inline-flex min-h-9 items-center gap-2 rounded-full border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 shadow-sm transition-shadow ' + className}>
    <span aria-hidden="true">{t('language')}</span>
    <span aria-hidden="true" className="inline-flex items-center gap-2">
      <span>{language === 'he' ? 'עברית' : language === 'en' ? 'English' : 'Русский'}</span>
      <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><path d="m2 4 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </span>
    <select value={language} onChange={event => setLanguage(event.target.value as PlatformLanguage)} onKeyDown={event => { if (event.key === 'Escape') event.currentTarget.blur(); }} onKeyUp={event => { if (event.key === 'Escape') event.currentTarget.blur(); }} className="platform-language-select absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label={t('language')}>
      <option value="he">עברית</option><option value="en">English</option><option value="ru">Русский</option>
    </select>
  </label>;
}
