"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import {
  getStoredStorefrontLanguage,
  getStorefrontDirection as getDirection,
  getStorefrontLocale,
  normalizeStorefrontLanguage,
  storeStorefrontLanguage,
  translateStorefront,
  type StorefrontLanguage,
  type StorefrontMessageKey,
} from "@/lib/storefrontI18n";

type StorefrontLanguageContextValue = {
  language: StorefrontLanguage;
  setLanguage: (language: StorefrontLanguage) => void;
};

const StorefrontLanguageContext = createContext<StorefrontLanguageContextValue | null>(null);

export default function StorefrontLanguageProvider({
  slug,
  businessDefaultLanguage,
  children,
}: {
  slug: string;
  businessDefaultLanguage: string | null | undefined;
  children: ReactNode;
}) {
  const [language, setLanguageState] = useState<StorefrontLanguage>(() =>
    normalizeStorefrontLanguage(businessDefaultLanguage),
  );

  useEffect(() => {
    const stored = getStoredStorefrontLanguage(slug);
    setLanguageState(stored ?? normalizeStorefrontLanguage(businessDefaultLanguage));
  }, [slug, businessDefaultLanguage]);

  useEffect(() => {
    document.documentElement.lang = getStorefrontLocale(language);
    document.documentElement.dir = getDirection(language);
  }, [language]);

  const setLanguage = (next: StorefrontLanguage) => {
    setLanguageState(next);
    storeStorefrontLanguage(slug, next);
  };

  return (
    <StorefrontLanguageContext.Provider value={{ language, setLanguage }}>
      <div lang={getStorefrontLocale(language)} dir={getDirection(language)}>
        {children}
      </div>
    </StorefrontLanguageContext.Provider>
  );
}

export function useStorefrontLanguage() {
  const context = useContext(StorefrontLanguageContext);
  if (!context) throw new Error("Storefront language components must be inside StorefrontLanguageProvider");
  return context;
}

export function useStorefrontDirection() {
  const { language } = useStorefrontLanguage();
  return getDirection(language);
}

export function useStorefrontLocale() {
  const { language } = useStorefrontLanguage();
  return getStorefrontLocale(language);
}

export function useStorefrontTranslation() {
  const { language } = useStorefrontLanguage();
  return useCallback((message: StorefrontMessageKey) => translateStorefront(language, message), [language]);
}

export function StorefrontText({ message }: { message: StorefrontMessageKey }) {
  const { language } = useStorefrontLanguage();
  return <>{translateStorefront(language, message)}</>;
}

export function StorefrontLanguageSwitcher() {
  const { language, setLanguage } = useStorefrontLanguage();

  return (
    <div dir="ltr" className="flex w-full justify-start px-4 pt-3">
      <label dir={getDirection(language)} className="storefront-language-switcher relative inline-flex min-h-10 items-center gap-2 rounded-full border border-ink/15 bg-white px-3 text-sm font-semibold text-ink shadow-sm transition-shadow">
        <span aria-hidden="true">{translateStorefront(language, "language")}</span>
        <span aria-hidden="true" className="inline-flex items-center gap-2">
          <span>{language === "he" ? "עברית" : language === "en" ? "English" : "Русский"}</span>
          <svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
            <path d="m2 4 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <select
          value={language}
          onChange={(event) => setLanguage(event.target.value as StorefrontLanguage)}
          className="storefront-language-select absolute inset-0 h-full w-full cursor-pointer opacity-0"
          aria-label={translateStorefront(language, "language")}
        >
          <option value="he">עברית</option>
          <option value="en">English</option>
          <option value="ru">Русский</option>
        </select>
      </label>
    </div>
  );
}

const DAY_MESSAGE_KEYS = {
  sun: "daySunday",
  mon: "dayMonday",
  tue: "dayTuesday",
  wed: "dayWednesday",
  thu: "dayThursday",
  fri: "dayFriday",
  sat: "daySaturday",
} as const satisfies Record<string, StorefrontMessageKey>;

export function StorefrontDayName({ day }: { day: keyof typeof DAY_MESSAGE_KEYS }) {
  return <StorefrontText message={DAY_MESSAGE_KEYS[day]} />;
}
