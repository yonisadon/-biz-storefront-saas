'use client';

import { useEffect, useState } from 'react';
import { mcallWithTimeout } from '@/lib/manageApi';
import { fetchPlatformLegalDocuments, type PlatformLegalDocumentsResponse } from '@/lib/platformLegalClient';
import type { ManageBusiness } from '@/lib/types';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';

const DOCS = ['accessibility_statement', 'terms_of_use', 'privacy_policy'] as const;

type DocKey = (typeof DOCS)[number];
type LegalValues = Record<DocKey, string>;

function readLegal(biz: ManageBusiness): LegalValues {
  const legal = biz.config?.legal ?? {};
  return {
    accessibility_statement: String(legal.accessibility_statement?.custom_text ?? ''),
    terms_of_use: String(legal.terms_of_use?.custom_text ?? ''),
    privacy_policy: String(legal.privacy_policy?.custom_text ?? ''),
  };
}

export default function LegalPanel({ token, biz, onSaved }: {
  token: string; biz: ManageBusiness; onSaved: (b: ManageBusiness) => void;
}) {
  const { t, language } = usePlatformLanguage();
  const languageNames = language === 'he'
    ? { he: 'עברית', en: 'אנגלית', ru: 'רוסית' }
    : language === 'ru'
      ? { he: 'иврит', en: 'английский', ru: 'русский' }
      : { he: 'Hebrew', en: 'English', ru: 'Russian' };
  const [values, setValues] = useState<LegalValues>(() => readLegal(biz));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [platformLegal, setPlatformLegal] = useState<PlatformLegalDocumentsResponse | null>(null);
  const [platformLegalError, setPlatformLegalError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPlatformLegal(null);
    setPlatformLegalError(false);
    fetchPlatformLegalDocuments(language).then((result) => {
      if (!cancelled) setPlatformLegal(result);
    }).catch(() => {
      if (!cancelled) setPlatformLegalError(true);
    });
    return () => { cancelled = true; };
  }, [language]);

  async function save() {
    setSaving(true); setMessage(null);
    try {
      const latest = await mcallWithTimeout<ManageBusiness>(token, 'business');
      const legal = Object.fromEntries(DOCS.map((key) => [
        key, { custom_text: values[key].trim() || '' },
      ]));
      const saved = await mcallWithTimeout<Partial<ManageBusiness>>(token, 'business', {
        method: 'PATCH',
        body: JSON.stringify({ config: { legal } }),
      });
      onSaved({ ...latest, ...saved, config: { ...latest.config, ...(saved.config ?? {}), legal } });
      setMessage(t('legalSaved'));
    } catch {
      setMessage(t('legalSaveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label={t("legalDocuments")} className="space-y-4">
      <div className="rounded-2xl border border-ink/10 bg-white p-4 sm:p-5">
        <h2 className="text-lg font-bold">{t("legalDocuments")}</h2>
        <p className="mt-2 text-sm leading-6 text-ink/70">
          {t('legalIntro')} {platformLegal?.version ? `${t('legalUpdatedAt')} ${platformLegal.version}. ` : ''}{t('legalAdvice')}
        </p>
        {platformLegal?.language && platformLegal.language !== language && (
          <p role="status" className="mt-2 text-sm leading-6 text-ink/70">
            {t('legalFallbackNotice').replace('{language}', languageNames[platformLegal.language])}
          </p>
        )}
        <p className="mt-2 text-sm leading-6 text-ink/70">
          {t('legalDuplicateWarning')}
        </p>
      </div>
      {DOCS.map((key) => {
        const title = key === 'accessibility_statement' ? t('accessibilityDoc') : key === 'terms_of_use' ? t('termsDoc') : t('privacyDoc');
        const hint = key === 'accessibility_statement' ? t('accessibilityHint') : key === 'terms_of_use' ? t('termsBusinessHint') : t('privacyBusinessHint');
        const placeholder = key === 'accessibility_statement' ? t('accessibilityPlaceholder') : key === 'terms_of_use' ? t('termsBusinessPlaceholder') : t('privacyBusinessPlaceholder');
        return (
        <section key={key} aria-labelledby={`legal-${key}`} className="rounded-2xl border border-ink/10 bg-white p-4 sm:p-5">
          <h3 id={`legal-${key}`} className="font-bold">{title}</h3>
          <p className="mt-1 text-sm leading-5 text-ink/65">{hint}</p>

          <details className="mt-3 rounded-xl border border-ink/10 bg-slate-50 p-3">
            <summary className="cursor-pointer text-sm font-semibold">
              {t('legalFixedTitle')}
            </summary>
            <p
              dir={platformLegal?.language === 'he' ? 'rtl' : platformLegal?.language ? 'ltr' : language === 'he' ? 'rtl' : 'ltr'}
              lang={platformLegal?.language ?? language}
              className="mt-3 whitespace-pre-line break-words text-sm leading-6 text-ink/75"
            >
              {platformLegal ? platformLegal.documents![key].body : platformLegalError ? t('genericApiError') : t('loading')}
            </p>
          </details>

          <label htmlFor={`legal-input-${key}`} className="mt-4 block text-sm font-semibold">
            {t('legalBusinessAdditions')}
          </label>
          <textarea
            id={`legal-input-${key}`}
            value={values[key]}
            onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
            maxLength={20000}
            rows={6}
            placeholder={placeholder}
            className="mt-2 w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 text-sm leading-6 text-gray-900"
          />
          <span className="mt-1 block text-end text-xs text-gray-500">{values[key].length}/20,000 {t('characters')}</span>
        </section>
      );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={saving}
          className="seller-sticky-save min-h-11 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-primary-fg disabled:opacity-50">
          {saving ? t('saving') : t('save')}
        </button>
        {message && <p role="status" className="text-sm text-ink/75">{message}</p>}
      </div>
    </section>
  );
}
