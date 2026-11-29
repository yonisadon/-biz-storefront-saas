'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useStorefrontLanguage } from '@/components/StorefrontLanguageProvider';
import { translateStorefront } from '@/lib/storefrontI18n';
import { fetchPlatformLegalDocuments, type PlatformLegalDocumentKey } from '@/lib/platformLegalClient';

export default function StorefrontLegalDefaultText({ doc }: { doc: PlatformLegalDocumentKey }) {
  const { language } = useStorefrontLanguage();
  const [body, setBody] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    setBody('');
    setStatus('loading');
    fetchPlatformLegalDocuments(language).then((result) => {
      if (!cancelled) {
        setBody(result.documents![doc].body);
        setStatus('ready');
      }
    }).catch(() => {
      if (!cancelled) setStatus('error');
    });
    return () => { cancelled = true; };
  }, [doc, language]);

  if (status === 'ready') return <>{body}</>;
  return <span role={status === 'error' ? 'alert' : 'status'}>
    {translateStorefront(language, status === 'error' ? 'legalDocumentUnavailable' : 'legalDocumentLoading')}
  </span>;
}

export function StorefrontLegalDocumentTitle({ doc, fallback }: { doc: PlatformLegalDocumentKey; fallback: ReactNode }) {
  const { language } = useStorefrontLanguage();
  const [title, setTitle] = useState('');
  useEffect(() => {
    let cancelled = false;
    setTitle('');
    fetchPlatformLegalDocuments(language).then((result) => {
      if (!cancelled) setTitle(result.documents![doc].title);
    }).catch(() => {
      if (!cancelled) setTitle('');
    });
    return () => { cancelled = true; };
  }, [doc, language]);
  return <>{title || fallback}</>;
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
