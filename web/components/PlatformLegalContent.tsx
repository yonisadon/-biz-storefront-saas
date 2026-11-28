'use client';

import { useEffect, useState } from 'react';
import PlatformLegalBackLink from '@/components/PlatformLegalBackLink';
import { usePlatformLanguage } from '@/components/PlatformLanguageProvider';
import { PLATFORM_LEGAL_SECTIONS } from '@/lib/platformLegalDefaults';

type LegalDocumentKey = 'terms_of_use' | 'privacy_policy' | 'accessibility_statement';
type LegalDocument = { title: string; body: string };
type LegalResponse = {
  available: boolean;
  version: string | null;
  documents: Record<LegalDocumentKey, LegalDocument> | null;
};

const LABELS = {
  he: {
    pageTitle: 'תנאי שימוש, פרטיות ונגישות',
    draft: 'טיוטת מסמכי הפלטפורמה. יש להשלים אימות ספקים, תקופות שמירה וסקירה משפטית לפני פרסום מחייב.',
    updated: 'גרסת מסמכים',
    unavailable: 'המסמכים המשפטיים בשפה זו עדיין לא אושרו ופורסמו. ניתן לעבור לעברית כדי לעיין בנוסח הזמין.',
    loading: 'טוען מסמכים…',
  },
  en: {
    pageTitle: 'Terms, privacy and accessibility',
    draft: 'Draft platform documents. Provider details, retention periods and legal review must be completed before binding publication.',
    updated: 'Document version',
    unavailable: 'The legal documents in this language have not yet been approved and published. Switch to Hebrew to read the currently available version.',
    loading: 'Loading documents…',
  },
  ru: {
    pageTitle: 'Условия использования, конфиденциальность и доступность',
    draft: 'Проект документов платформы. Перед публикацией необходимо проверить поставщиков, сроки хранения данных и провести юридическую проверку.',
    updated: 'Версия документов',
    unavailable: 'Юридические документы на этом языке ещё не утверждены и не опубликованы. Переключитесь на иврит, чтобы ознакомиться с доступной версией.',
    loading: 'Загрузка документов…',
  },
} as const;

export default function PlatformLegalContent() {
  const { language } = usePlatformLanguage();
  const [state, setState] = useState<{ loading: boolean; available: boolean; version: string | null; documents: Record<LegalDocumentKey, LegalDocument> | null }>({
    loading: true, available: language === 'he', version: null, documents: null,
  });

  useEffect(() => {
    let active = true;
    setState({ loading: true, available: language === 'he', version: null, documents: null });
    fetch(`/api/auth/platform-legal?language=${language}`, { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('legal_content_unavailable');
        return response.json() as Promise<LegalResponse>;
      })
      .then(data => {
        if (active) setState({
          loading: false,
          available: data.available === true,
          version: data.version,
          documents: data.documents,
        });
      })
      .catch(() => {
        if (active) setState({
          loading: false,
          available: language === 'he',
          version: language === 'he' ? '2026-11-18-v1' : null,
          documents: null,
        });
      });
    return () => { active = false; };
  }, [language]);

  const copy = LABELS[language];
  const sections = state.documents
    ? (['terms_of_use', 'privacy_policy', 'accessibility_statement'] as LegalDocumentKey[]).map(id => ({
        id,
        title: state.documents![id].title,
        paragraphs: state.documents![id].body.split(/\\n\\s*\\n/).filter(Boolean),
      }))
    : language === 'he' && state.available
      ? PLATFORM_LEGAL_SECTIONS
      : [];

  return (
    <main dir={language === 'he' ? 'rtl' : 'ltr'} lang={language} className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900">
      <div className="mx-auto max-w-3xl">
        <PlatformLegalBackLink />
        <header className="mt-5 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-sm font-semibold text-blue-700">BTime</p>
          <h1 className="mt-2 text-3xl font-bold">{copy.pageTitle}</h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">{copy.draft}</p>
          {state.version && <p className="mt-2 text-xs text-slate-500">{copy.updated}: {state.version}</p>}
          {state.loading && <p role="status" className="mt-4 text-sm text-slate-600">{copy.loading}</p>}
          {!state.loading && !state.available && <p role="alert" className="mt-4 rounded-xl bg-amber-50 p-3 text-sm leading-6 text-amber-900">{copy.unavailable}</p>}
          {sections.length > 0 && <nav aria-label={copy.pageTitle} className="mt-4 flex flex-wrap gap-2">
            {sections.map(section => <a key={section.id} href={`#${section.id}`} className="rounded-full border border-slate-300 px-3 py-2 text-sm font-semibold">{section.title}</a>)}
          </nav>}
        </header>
        {sections.length > 0 && <div className="mt-4 space-y-4">
          {sections.map(section => <section key={section.id} id={section.id} className="scroll-mt-5 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold">{section.title}</h2>
            <div className="mt-4 space-y-3 text-sm leading-7 text-slate-700">{section.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
          </section>)}
        </div>}
      </div>
    </main>
  );
}
