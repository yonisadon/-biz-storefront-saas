'use client';

import { LEGAL_DEFAULTS_BY_LANGUAGE, type LegalDoc } from '@/lib/legalDefaults';
import { useStorefrontLanguage } from '@/components/StorefrontLanguageProvider';

export default function StorefrontLegalDefaultText({ doc }: { doc: LegalDoc }) {
  const { language } = useStorefrontLanguage();
  return <>{LEGAL_DEFAULTS_BY_LANGUAGE[language][doc]}</>;
}
