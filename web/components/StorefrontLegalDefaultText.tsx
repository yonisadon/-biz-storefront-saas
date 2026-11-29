'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useStorefrontLanguage } from '@/components/StorefrontLanguageProvider';
import { translateStorefront } from '@/lib/storefrontI18n';
import { fetchPlatformLegalDocuments, type PlatformLegalDocumentKey } from '@/lib/platformLegalClient';

export default function StorefrontLegalDefaultText({ doc }: { doc: PlatformLegalDocumentKey }) {
  const { language } = useStorefrontLanguage();
  const [body, setBody] = useState('');
  const [resolvedLanguage, setResolvedLanguage] = useState<'he' | 'en' | 'ru' | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    setBody('');
    setResolvedLanguage(null);
    setStatus('loading');
    fetchPlatformLegalDocuments(language).then((result) => {
      if (!cancelled) {
        setBody(result.documents![doc].body);
        setResolvedLanguage(result.language);
        setStatus('ready');
      }
    }).catch(() => {
      if (!cancelled) setStatus('error');
    });
    return () => { cancelled = true; };
  }, [doc, language]);

  if (status === 'ready') return <div dir={resolvedLanguage === 'he' ? 'rtl' : 'ltr'} lang={resolvedLanguage ?? language}>{body}</div>;
  return <span role={status === 'error' ? 'alert' : 'status'}>
    {translateStorefront(language, status === 'error' ? 'legalDocumentUnavailable' : 'legalDocumentLoading')}
  </span>;
}

export function StorefrontLegalDocumentTitle({ doc, fallback }: { doc: PlatformLegalDocumentKey; fallback: ReactNode }) {
  const { language } = useStorefrontLanguage();
  const [title, setTitle] = useState('');
  const [resolvedLanguage, setResolvedLanguage] = useState<'he' | 'en' | 'ru' | null>(null);
  useEffect(() => {
    let cancelled = false;
    setTitle('');
    setResolvedLanguage(null);
    fetchPlatformLegalDocuments(language).then((result) => {
      if (!cancelled) {
        setTitle(result.documents![doc].title);
        setResolvedLanguage(result.language);
      }
    }).catch(() => {
      if (!cancelled) setTitle('');
    });
    return () => { cancelled = true; };
  }, [doc, language]);
  return <span dir={title ? (resolvedLanguage === 'he' ? 'rtl' : 'ltr') : (language === 'he' ? 'rtl' : 'ltr')} lang={title ? (resolvedLanguage ?? language) : language}>{title || fallback}</span>;
}

export function StorefrontLegalLanguageNotice() {
  const { language } = useStorefrontLanguage();
  const [resolvedLanguage, setResolvedLanguage] = useState<'he' | 'en' | 'ru' | null>(null);
  useEffect(() => {
    let cancelled = false;
    setResolvedLanguage(null);
    fetchPlatformLegalDocuments(language).then((result) => {
      if (!cancelled) setResolvedLanguage(result.language);
    }).catch(() => {
      if (!cancelled) setResolvedLanguage(null);
    });
    return () => { cancelled = true; };
  }, [language]);
  if (!resolvedLanguage || resolvedLanguage === language) return null;
  const names = language === 'he'
    ? { he: 'עברית', en: 'אנגלית', ru: 'רוסית' }
    : language === 'ru'
      ? { he: 'иврит', en: 'английский', ru: 'русский' }
      : { he: 'Hebrew', en: 'English', ru: 'Russian' };
  return <p role="status" className="mt-2 text-xs leading-5 text-ink/65">
    {translateStorefront(language, 'legalFallbackNotice').replace('{language}', names[resolvedLanguage])}
  </p>;
}

export function StorefrontLegalVersion() {
  const { language } = useStorefrontLanguage();
  const [version, setVersion] = useState('');
  useEffect(() => {
    let cancelled = false;
    fetchPlatformLegalDocuments(language).then((result) => {
      if (!cancelled) setVersion(result.version ?? '');
    }).catch(() => {
      if (!cancelled) setVersion('');
    });
    return () => { cancelled = true; };
  }, [language]);
  return <>{version}</>;
}
