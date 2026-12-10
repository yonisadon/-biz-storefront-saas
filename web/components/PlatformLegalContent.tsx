'use client';

import { useEffect, useState } from 'react';
import PlatformLegalBackLink from '@/components/PlatformLegalBackLink';
import { PlatformLanguageSwitcher, usePlatformLanguage } from '@/components/PlatformLanguageProvider';

type LegalDocumentKey = 'terms_of_use' | 'privacy_policy' | 'accessibility_statement';
type LegalDocument = { title: string; body: string };
type LegalResponse = {
  available: boolean;
  language: 'he' | 'en' | 'ru' | null;
  version: string | null;
  documents: Record<LegalDocumentKey, LegalDocument> | null;
};

const LABELS = {
  he: {
    pageTitle: 'תנאי שימוש, פרטיות ונגישות',
    draft: 'מסמכי BTime. אם אין גרסה בשפה שבחרת, תוצג גרסת ברירת המחדל הזמינה.',
    updated: 'גרסת מסמכים',
    unavailable: 'עדיין לא פורסמו מסמכים משפטיים מלאים באף שפה. ההרשמה אינה זמינה כרגע; יש לפנות למנהל הפלטפורמה.',
    loading: 'טוען מסמכים…',
    fallback: (language: string) => `המסמכים בשפה שבחרת עדיין לא פורסמו. מוצגת גרסת המסמכים הזמינה: ${language}.`,
  },
  en: {
    pageTitle: 'Terms, privacy and accessibility',
    draft: 'BTime platform legal documents. If your selected language is unavailable, the configured fallback version is shown.',
    updated: 'Document version',
    unavailable: 'No complete legal documents are currently published. Registration is unavailable; please contact the platform administrator.',
    loading: 'Loading documents…',
    fallback: (language: string) => `The documents in your selected language are not published yet. Showing the available ${language} version.`,
  },
  ru: {
    pageTitle: 'Условия использования, конфиденциальность и доступность',
    draft: 'Юридические документы платформы BTime. Если выбранный язык недоступен, будет показана настроенная резервная версия.',
    updated: 'Версия документов',
    unavailable: 'Полный комплект юридических документов пока не опубликован ни на одном языке. Регистрация временно недоступна; обратитесь к администратору платформы.',
    loading: 'Загрузка документов…',
    fallback: (language: string) => `Документы на выбранном языке ещё не опубликованы. Показана доступная версия: ${language}.`,
  },
} as const;

export default function PlatformLegalContent() {
  const { language, t } = usePlatformLanguage();
  const [state, setState] = useState<{ loading: boolean; available: boolean; loadError: boolean; language: 'he' | 'en' | 'ru' | null; version: string | null; documents: Record<LegalDocumentKey, LegalDocument> | null }>({
    loading: true, available: false, loadError: false, language: null, version: null, documents: null,
  });

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    setState({ loading: true, available: false, loadError: false, language: null, version: null, documents: null });
    fetch(`/api/auth/platform-legal?language=${language}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('legal_content_unavailable');
        return response.json() as Promise<LegalResponse>;
      })
      .then(data => {
        if (active) setState({
          loading: false,
          available: data.available === true,
          loadError: false,
          language: data.language ?? null,
          version: data.version,
          documents: data.documents,
        });
      })
      .catch(() => {
        if (active) setState({
          loading: false,
          available: false,
          loadError: true,
          language: null,
          version: null,
          documents: null,
        });
      }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [language]);

  const copy = LABELS[language];
  const displayedLanguage = state.language ?? language;
  const languageNames = { he: 'עברית', en: 'English', ru: 'Русский' } as const;
  const sections = state.documents
    ? (['terms_of_use', 'privacy_policy', 'accessibility_statement'] as LegalDocumentKey[]).map(id => ({
        id,
        title: state.documents![id].title,
        paragraphs: state.documents![id].body.split(/\n\s*\n/).filter(Boolean),
      }))
    : [];

  return (
    <main dir={language === 'he' ? 'rtl' : 'ltr'} lang={language} className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-center justify-between gap-3"><PlatformLegalBackLink /><PlatformLanguageSwitcher /></div>
        <header dir={language === 'he' ? 'rtl' : 'ltr'} lang={language} className="mt-5 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-sm font-semibold text-[#17365d]">BTime</p>
          <h1 className="mt-2 text-3xl font-bold">{copy.pageTitle}</h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">{copy.draft}</p>
          {state.version && <p className="mt-2 text-xs text-slate-500">{copy.updated}: {state.version}</p>}
          {!state.loading && state.available && state.language !== language && <p role="status" className="mt-3 rounded-xl bg-blue-50 p-3 text-sm leading-6 text-blue-900">{copy.fallback(languageNames[state.language!])}</p>}
          {state.loading && <p role="status" className="mt-4 text-sm text-slate-600">{copy.loading}</p>}
          {!state.loading && !state.available && <p role="alert" className="mt-4 rounded-xl bg-amber-50 p-3 text-sm leading-6 text-amber-900">{state.loadError ? t('serverUnavailable') : copy.unavailable}</p>}
          {sections.length > 0 && <nav aria-label={copy.pageTitle} className="mt-4 flex flex-wrap gap-2">
            {sections.map(section => <a key={section.id} href={`#${section.id}`} className="rounded-full border border-slate-300 px-3 py-2 text-sm font-semibold">{section.title}</a>)}
          </nav>}
        </header>
        {sections.length > 0 && <div className="mt-4 space-y-4">
          {sections.map(section => <section key={section.id} id={section.id} dir={displayedLanguage === 'he' ? 'rtl' : 'ltr'} lang={displayedLanguage} className="scroll-mt-5 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold">{section.title}</h2>
            <div className="mt-4 space-y-3 text-sm leading-7 text-slate-700">{section.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
          </section>)}
        </div>}
      </div>
    </main>
  );
}
