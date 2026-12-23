'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { platformDirection, translatePlatform, type PlatformLanguage, type PlatformMessageKey } from '@/lib/platformI18n';

type ContextValue = { language: PlatformLanguage; setLanguage: (language: PlatformLanguage) => void; t: (key: PlatformMessageKey) => string };
const Context = createContext<ContextValue | null>(null);
const STORAGE_KEY = 'btime-platform-language';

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
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === 'he' || stored === 'en' || stored === 'ru') setLanguageState(stored);
    } catch { /* Storage may be unavailable; Hebrew remains the safe default. */ }
    setHydrated(true);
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
          try { window.localStorage.setItem(STORAGE_KEY, preferred); } catch { /* Account preference still applies in this session. */ }
        }
      })
      .catch(() => { /* Keep the browser preference if the account service is unavailable. */ })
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
    if (hydrated && !isPlatformAdmin) {
      try { window.localStorage.setItem(STORAGE_KEY, displayLanguage); } catch { /* Language still works for this session. */ }
    }
  }, [displayLanguage, isCustomerStorefront, isPlatformAdmin, hydrated]);

  useEffect(() => {
    if (!hydrated || !isAccountArea || !accountLanguageLoaded || !shouldPersistAccountLanguage) return;
    setShouldPersistAccountLanguage(false);
    void fetch('/api/auth/language', {
      method: 'PUT', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language }),
    }).catch(() => { /* Browser preference remains available if account sync fails. */ });
  }, [language, hydrated, isAccountArea, accountLanguageLoaded, shouldPersistAccountLanguage]);

  const setLanguage = useCallback((next: PlatformLanguage) => {
    if (isPlatformAdmin || next === language) return;
    userChangedLanguageRef.current = true;
    setLanguageState(next);
    if (isAccountArea) setShouldPersistAccountLanguage(true);
  }, [isAccountArea, isPlatformAdmin, language]);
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
  return <label className={'inline-flex min-h-9 items-center gap-2 rounded-full border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 ' + className}>
    <span>{t('language')}</span>
    <select value={language} onChange={event => setLanguage(event.target.value as PlatformLanguage)} className="min-h-8 rounded-full bg-transparent px-1 outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-500" aria-label={t('language')}>
      <option value="he">עברית</option><option value="en">English</option><option value="ru">Русский</option>
    </select>
  </label>;
}
