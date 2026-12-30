'use client';

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import BTimeFeedbackToast from '@/components/BTimeFeedbackToast';

type MarketingTranslation = {
  heroEyebrow: string;
  heroTitle: string;
  heroDescription: string;
  announcements: Array<{ title: string; body: string }>;
  demoBusinessTitle: string;
  demoBusinessDescription: string;
};
type MarketingContent = {
  defaultLanguage: ContentLanguage;
  heroEyebrow: string;
  heroTitle: string;
  heroDescription: string;
  announcementEnabled: boolean;
  announcementTitle: string;
  announcementBody: string;
  announcements: Array<{ title: string; body: string }>;
  heroImageUrl: string | null;
  heroImageUrls: string[];
  screenshotUrls: string[];
  demoBusinessEnabled: boolean;
  demoBusinessSlug: string | null;
  demoBusinessTitle: string;
  demoBusinessDescription: string;
  translations: Record<ContentLanguage, MarketingTranslation>;
};
type ContentLanguage = 'he' | 'en' | 'ru';
type LegalDocumentKey = 'terms_of_use' | 'privacy_policy' | 'accessibility_statement';
type LegalDocumentText = { title: string; body: string };
type LegalLanguageContent = Record<LegalDocumentKey, LegalDocumentText>;
type PlatformLegalContent = {
  defaultLanguage: ContentLanguage;
  version: Record<ContentLanguage, string>;
  published: Record<ContentLanguage, boolean>;
  documents: Record<ContentLanguage, LegalLanguageContent>;
};
const LEGAL_DOCUMENT_LABELS: Record<LegalDocumentKey, string> = {
  terms_of_use: 'תנאי שימוש',
  privacy_policy: 'מדיניות פרטיות',
  accessibility_statement: 'הצהרת נגישות',
};
function createDefaultLegalContent(): PlatformLegalContent {
  const empty = (): LegalLanguageContent => ({
    terms_of_use: { title: '', body: '' },
    privacy_policy: { title: '', body: '' },
    accessibility_statement: { title: '', body: '' },
  });
  return {
    defaultLanguage: 'he',
    version: { he: '', en: '', ru: '' },
    published: { he: false, en: false, ru: false },
    documents: { he: empty(), en: empty(), ru: empty() },
  };
}
const DEFAULT_LEGAL_CONTENT = createDefaultLegalContent();
type PlatformLegalApiContent = {
  defaultLanguage?: ContentLanguage;
  version?: Partial<Record<ContentLanguage, string>>;
  published?: Partial<Record<ContentLanguage, boolean>>;
  documents?: Partial<Record<LegalDocumentKey, Partial<Record<ContentLanguage, LegalDocumentText>>>>;
};
function normalizeLegalContent(value: PlatformLegalApiContent | null | undefined): PlatformLegalContent {
  const defaults = createDefaultLegalContent();
  const documents = { ...defaults.documents };
  for (const language of ['he', 'en', 'ru'] as const) {
    for (const document of ['terms_of_use', 'privacy_policy', 'accessibility_statement'] as const) {
      const stored = value?.documents?.[document]?.[language];
      if (stored) documents[language][document] = {
        title: typeof stored.title === 'string' ? stored.title : '',
        body: typeof stored.body === 'string' ? stored.body : '',
      };
    }
  }
  const sharedVersion = value?.version?.he || value?.version?.en || value?.version?.ru || '';
  return {
    defaultLanguage: value?.defaultLanguage === 'en' || value?.defaultLanguage === 'ru' ? value.defaultLanguage : 'he',
    version: { he: sharedVersion, en: sharedVersion, ru: sharedVersion },
    published: { ...defaults.published, ...(value?.published ?? {}) },
    documents,
  };
}
function serializeLegalContent(value: PlatformLegalContent): PlatformLegalApiContent {
  return {
    defaultLanguage: value.defaultLanguage,
    version: value.version,
    published: value.published,
    documents: {
      terms_of_use: { he: value.documents.he.terms_of_use, en: value.documents.en.terms_of_use, ru: value.documents.ru.terms_of_use },
      privacy_policy: { he: value.documents.he.privacy_policy, en: value.documents.en.privacy_policy, ru: value.documents.ru.privacy_policy },
      accessibility_statement: { he: value.documents.he.accessibility_statement, en: value.documents.en.accessibility_statement, ru: value.documents.ru.accessibility_statement },
    },
  };
}
type Business = { id: string; name: string; slug: string; owner_email?: string | null };
type MessageRecipient = {
  business_name: string | null; email: string | null; language?: 'he' | 'en' | 'ru'; email_status: string; email_error: string | null;
  delivered_at: string | null; opened_at: string | null; in_app_read_at: string | null;
};
type Message = {
  id: string; title: string; body: string; source_language?: 'he' | 'en' | 'ru';
  translations?: Record<'he' | 'en' | 'ru', { title: string; body: string }>;
  channel: string; category: string; status: string;
  created_at: string; recipient_count: number; email_accepted_count: number; email_failed_count: number;
  email_skipped_count: number; email_delivered_count: number; email_opened_count: number; in_app_read_count: number;
  recipients: MessageRecipient[];
};
type MessageLanguage = ContentLanguage;
type MessageTranslation = { title: string; body: string };
type MessageTranslations = Record<MessageLanguage, MessageTranslation>;
const EMPTY_MESSAGE_TRANSLATIONS: MessageTranslations = {
  he: { title: '', body: '' },
  en: { title: '', body: '' },
  ru: { title: '', body: '' },
};
const MESSAGE_LANGUAGE_LABELS: Record<MessageLanguage, string> = {
  he: 'עברית', en: 'English', ru: 'Русский',
};

const DEFAULT_MARKETING: MarketingContent = {
  defaultLanguage: 'he',
  heroEyebrow: 'העסק שלך. פשוט יותר.',
  heroTitle: 'כל מה שהעסק שלך צריך כדי להיות נוכח ולהתנהל.',
  heroDescription: 'אתר עסקי שאפשר לשתף עם לקוחות, יחד עם כלים נוחים להצגת מוצרים ושירותים, לקבלת פניות ולניהול תורים — בלי להסתבך עם בניית אתר.',
  announcementEnabled: false, announcementTitle: '', announcementBody: '', announcements: [], heroImageUrl: null, heroImageUrls: [], screenshotUrls: [],
  demoBusinessEnabled: false, demoBusinessSlug: null, demoBusinessTitle: '', demoBusinessDescription: '',
  translations: {
    he: {
      heroEyebrow: 'העסק שלך. פשוט יותר.',
      heroTitle: 'כל מה שהעסק שלך צריך כדי להיות נוכח ולהתנהל.',
      heroDescription: 'אתר עסקי שאפשר לשתף עם לקוחות, יחד עם כלים נוחים להצגת מוצרים ושירותים, לקבלת פניות ולניהול תורים — בלי להסתבך עם בניית אתר.',
      announcements: [], demoBusinessTitle: '', demoBusinessDescription: '',
    },
    en: { heroEyebrow: '', heroTitle: '', heroDescription: '', announcements: [], demoBusinessTitle: '', demoBusinessDescription: '' },
    ru: { heroEyebrow: '', heroTitle: '', heroDescription: '', announcements: [], demoBusinessTitle: '', demoBusinessDescription: '' },
  },
};
function normalizeMarketingContent(value: Partial<MarketingContent> | null | undefined): MarketingContent {
  const merged = { ...DEFAULT_MARKETING, ...(value ?? {}) };
  if (!Array.isArray(value?.announcements)) {
    merged.announcements = merged.announcementEnabled && merged.announcementBody
      ? [{ title: merged.announcementTitle, body: merged.announcementBody }]
      : [];
  }
  const stored = value?.translations;
  const he = {
    ...DEFAULT_MARKETING.translations.he,
    ...(stored?.he ?? {}),
    heroEyebrow: stored?.he?.heroEyebrow ?? merged.heroEyebrow,
    heroTitle: stored?.he?.heroTitle ?? merged.heroTitle,
    heroDescription: stored?.he?.heroDescription ?? merged.heroDescription,
    announcements: stored?.he?.announcements ?? merged.announcements,
    demoBusinessTitle: stored?.he?.demoBusinessTitle ?? merged.demoBusinessTitle,
    demoBusinessDescription: stored?.he?.demoBusinessDescription ?? merged.demoBusinessDescription,
  };
  return {
    ...merged,
    heroImageUrls: Array.isArray(value?.heroImageUrls) ? value.heroImageUrls.filter((url): url is string => typeof url === 'string').slice(0, 5) : (merged.heroImageUrl ? [merged.heroImageUrl] : []),
    defaultLanguage: value?.defaultLanguage === 'en' || value?.defaultLanguage === 'ru' ? value.defaultLanguage : 'he',
    translations: {
      he,
      en: { ...DEFAULT_MARKETING.translations.en, ...(stored?.en ?? {}) },
      ru: { ...DEFAULT_MARKETING.translations.ru, ...(stored?.ru ?? {}) },
    },
  };
}

function dateTimeLabel(value: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('he-IL');
}

function errorMessage(data: unknown, fallback: string) {
  const messages: Record<string, string> = {
    unauthorized: 'אין הרשאה לבצע פעולה זו. יש להתחבר מחדש לחשבון סופר אדמין.',
    platform_content_not_migrated: 'מסד הנתונים המרכזי עדיין לא עודכן. נדרשת מיגרציית Registry לפני ניהול התוכן.',
    email_service_not_configured: 'שירות הדוא״ל אינו מוגדר כרגע בשרת.',
    duplicate_message_submission: 'הבקשה הזו כבר נשלחה או נמצאת בתהליך. בדוק את היסטוריית השליחות.',
    no_message_recipients: 'לא נמצאו בעלי עסקים מתאימים לקהל שנבחר.',
    legal_version_must_change: 'תוכן המסמכים השתנה. יש לעדכן את מספר הגרסה המשותף לכל השפות.',
  };
  if (!data || typeof data !== 'object') return fallback;
  const payload = data as { error?: unknown; message?: unknown };
  const code = typeof payload.error === 'string' ? payload.error : '';
  const serverMessage = typeof payload.message === 'string' ? payload.message : '';
  return messages[code] ?? serverMessage ?? fallback;
}

export default function PlatformAdminContent() {
  const [allowed, setAllowed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [marketing, setMarketing] = useState<MarketingContent>(DEFAULT_MARKETING);
  const [legalContent, setLegalContent] = useState<PlatformLegalContent>(DEFAULT_LEGAL_CONTENT);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [history, setHistory] = useState<Message[]>([]);
  const [translations, setTranslations] = useState<MessageTranslations>(EMPTY_MESSAGE_TRANSLATIONS);
  const [sourceLanguage, setSourceLanguage] = useState<MessageLanguage>('he');
  const [channel, setChannel] = useState<'in_app' | 'email' | 'both'>('in_app');
  const [category, setCategory] = useState<'service' | 'marketing'>('service');
  const [audience, setAudience] = useState<'all' | 'selected'>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [requestKey, setRequestKey] = useState('');

  async function loadData() {
    setLoading(true);
    setError('');
    try {
      const authResponse = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' });
      const authData = await authResponse.json().catch(() => null);
      if (!authResponse.ok || authData?.user?.role !== 'super_admin') {
        window.location.replace('/login?next=%2Fplatform-admin%2Fcontent');
        return;
      }
      setAllowed(true);
      const [marketingResponse, legalResponse, businessResponse, historyResponse] = await Promise.all([
        fetch('/api/admin/platform-content/marketing_page', { cache: 'no-store' }),
        fetch('/api/admin/platform-content/legal_documents', { cache: 'no-store' }),
        fetch('/api/admin/businesses', { cache: 'no-store' }),
        fetch('/api/admin/messages', { cache: 'no-store' }),
      ]);
      const [marketingData, legalData, businessData, historyData] = await Promise.all([
        marketingResponse.json().catch(() => null),
        legalResponse.json().catch(() => null),
        businessResponse.json().catch(() => null), historyResponse.json().catch(() => null),
      ]);
      if (!marketingResponse.ok || !legalResponse.ok || !businessResponse.ok || !historyResponse.ok) {
        throw new Error(errorMessage(marketingData ?? legalData ?? historyData, 'לא ניתן לטעון את נתוני התוכן והתקשורת.'));
      }
      setMarketing(normalizeMarketingContent(marketingData?.content));
      setLegalContent(normalizeLegalContent(legalData?.content));
      setBusinesses((businessData?.businesses ?? []) as Business[]);
      setHistory((historyData?.messages ?? []) as Message[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'טעינת הנתונים נכשלה.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const clearProtectedState = () => {
      setAllowed(false);
      setMarketing(DEFAULT_MARKETING);
      setLegalContent(DEFAULT_LEGAL_CONTENT);
      setBusinesses([]);
      setHistory([]);
      setSelectedIds([]);
      setTranslations(EMPTY_MESSAGE_TRANSLATIONS);
      setSourceLanguage('he');
      setRequestKey('');
    };
    const endSession = () => {
      clearProtectedState();
      window.location.replace('/login?next=%2Fplatform-admin%2Fcontent');
    };
    const handlePageShow = () => { void loadData(); };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'btime-session-ended') endSession();
    };
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('btime-auth') : null;
    const handleBroadcast = (event: MessageEvent) => {
      if (event.data === 'session-ended') endSession();
    };
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('storage', handleStorage);
    channel?.addEventListener('message', handleBroadcast);
    void loadData();
    return () => {
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('storage', handleStorage);
      channel?.removeEventListener('message', handleBroadcast);
      channel?.close();
    };
  }, []);

  function updateMarketing<K extends keyof MarketingContent>(key: K, value: MarketingContent[K]) {
    setMarketing(current => {
      const he = { ...current.translations.he };
      if (key === 'heroEyebrow') he.heroEyebrow = value as string;
      if (key === 'heroTitle') he.heroTitle = value as string;
      if (key === 'heroDescription') he.heroDescription = value as string;
      if (key === 'announcements') he.announcements = value as Array<{ title: string; body: string }>;
      if (key === 'demoBusinessTitle') he.demoBusinessTitle = value as string;
      if (key === 'demoBusinessDescription') he.demoBusinessDescription = value as string;
      if (key === 'heroImageUrls') {
        const urls = value as string[];
        return { ...current, heroImageUrls: urls, heroImageUrl: urls[0] ?? null, translations: { ...current.translations, he } };
      }
      return { ...current, [key]: value, translations: { ...current.translations, he } };
    });
  }

  function addMarketingAnnouncement() {
    setMarketing(current => {
      const blank = { title: '', body: '' };
      return {
        ...current,
        announcements: [...current.announcements, blank],
        translations: {
          he: { ...current.translations.he, announcements: [...current.translations.he.announcements, blank] },
          en: { ...current.translations.en, announcements: [...current.translations.en.announcements, blank] },
          ru: { ...current.translations.ru, announcements: [...current.translations.ru.announcements, blank] },
        },
      };
    });
  }

  function removeMarketingAnnouncement(index: number) {
    setMarketing(current => ({
      ...current,
      announcements: current.announcements.filter((_, i) => i !== index),
      translations: {
        he: { ...current.translations.he, announcements: current.translations.he.announcements.filter((_, i) => i !== index) },
        en: { ...current.translations.en, announcements: current.translations.en.announcements.filter((_, i) => i !== index) },
        ru: { ...current.translations.ru, announcements: current.translations.ru.announcements.filter((_, i) => i !== index) },
      },
    }));
  }

  function updateMarketingTranslation<K extends keyof MarketingTranslation>(
    language: Exclude<ContentLanguage, 'he'>,
    key: K,
    value: MarketingTranslation[K],
  ) {
    setMarketing(current => ({
      ...current,
      translations: {
        ...current.translations,
        [language]: { ...current.translations[language], [key]: value },
      },
    }));
  }

  function updateMarketingAnnouncement(
    language: Exclude<ContentLanguage, 'he'>,
    index: number,
    field: 'title' | 'body',
    value: string,
  ) {
    setMarketing(current => {
      const announcements = [...current.translations[language].announcements];
      while (announcements.length <= index) announcements.push({ title: '', body: '' });
      announcements[index] = { ...announcements[index], [field]: value };
      return {
        ...current,
        translations: {
          ...current.translations,
          [language]: { ...current.translations[language], announcements },
        },
      };
    });
  }

  function updateMessageTranslation(language: MessageLanguage, field: keyof MessageTranslation, value: string) {
    setTranslations(current => ({
      ...current,
      [language]: { ...current[language], [field]: value },
    }));
  }

  async function persistMarketingContent(nextMarketing: MarketingContent) {
    const response = await fetch('/api/admin/platform-content/marketing_page', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...nextMarketing,
        announcementTitle: nextMarketing.announcements[0]?.title ?? '',
        announcementBody: nextMarketing.announcements[0]?.body ?? '',
        announcementEnabled: nextMarketing.announcementEnabled && nextMarketing.announcements.length > 0,
      }),
      cache: 'no-store',
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(errorMessage(data, 'שמירת העמוד השיווקי נכשלה.'));
    const saved = normalizeMarketingContent(data.content);
    setMarketing(saved);
    return saved;
  }

  async function uploadImage(event: ChangeEvent<HTMLInputElement>, target: 'hero') {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setSaving(true); setError(''); setMessage('');
    try {
      if (marketing.heroImageUrls.length >= 5) throw new Error('אפשר להעלות עד 5 תמונות.');
      const form = new FormData();
      form.append('file', file);
      const response = await fetch('/api/admin/platform-media', { method: 'POST', body: form, cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.url) throw new Error(errorMessage(data, 'העלאת התמונה נכשלה.'));
      const nextUrls = [...marketing.heroImageUrls, data.url].slice(0, 5);
      const nextMarketing = { ...marketing, heroImageUrls: nextUrls, heroImageUrl: nextUrls[0] ?? null };
      if (target === 'hero') await persistMarketingContent(nextMarketing);
      setMessage('התמונה הועלתה ונשמרה בעמוד השיווקי.');
    } catch (err) { setError(err instanceof Error ? err.message : 'העלאת התמונה נכשלה.'); }
    finally { setSaving(false); }
  }

  async function saveMarketing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(''); setMessage('');
    try {
      await persistMarketingContent(marketing);
      setMessage('תוכן העמוד השיווקי נשמר.');
    } catch (err) { setError(err instanceof Error ? err.message : 'השמירה נכשלה.'); }
    finally { setSaving(false); }
  }

  function isLegalLanguageComplete(language: ContentLanguage, content = legalContent) {
    return (['terms_of_use', 'privacy_policy', 'accessibility_statement'] as LegalDocumentKey[])
      .every(document => Boolean(
        content.documents[language][document].title.trim()
        && content.documents[language][document].body.trim()
      ));
  }

  function updateLegalDocument(language: ContentLanguage, document: LegalDocumentKey, field: keyof LegalDocumentText, value: string) {
    setLegalContent(current => ({
      ...current,
      // Editing a language unpublishes only that language until it is reviewed
      // and explicitly republished. Other complete translations stay available.
      published: { ...current.published, [language]: language === 'he' ? current.published.he : false },
      documents: {
        ...current.documents,
        [language]: {
          ...current.documents[language],
          [document]: { ...current.documents[language][document], [field]: value },
        },
      },
    }));
  }

  async function saveLegalContent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/admin/platform-content/legal_documents', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(serializeLegalContent(legalContent)), cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(data, 'שמירת המסמכים המשפטיים נכשלה.'));
      setLegalContent(normalizeLegalContent(data.content));
      setMessage('מסמכי BTime נשמרו.');
    } catch (err) { setError(err instanceof Error ? err.message : 'השמירה נכשלה.'); }
    finally { setSaving(false); }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sourceTitle = translations[sourceLanguage].title.trim();
    const sourceBody = translations[sourceLanguage].body.trim();
    if (!sourceTitle || !sourceBody) {
      setError('יש למלא כותרת ותוכן בשפת ברירת המחדל שנבחרה.');
      return;
    }
    const recipients = audience === 'all' ? businesses.filter(item => Boolean(item.owner_email)).length : selectedIds.length;
    if (!recipients) { setError('יש לבחור לפחות עסק אחד.'); return; }
    const channelLabel = channel === 'in_app' ? 'הודעה בתוך המערכת' : channel === 'email' ? 'דוא״ל' : 'הודעה ודוא״ל';
    if (!window.confirm('לשלוח ' + channelLabel + ' לכ-' + recipients + ' עסקים?\n\nהשליחה תירשם בהיסטוריה ולא ניתן לבטל אותה.')) return;
    setSaving(true); setError(''); setMessage('');
    const key = requestKey || crypto.randomUUID();
    setRequestKey(key);
    try {
      const response = await fetch('/api/admin/messages', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestKey: key, title: sourceTitle, body: sourceBody, sourceLanguage, translations, channel, category,
          audience: audience === 'all' ? { type: 'all' } : { type: 'selected', businessIds: selectedIds },
        }),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(data, 'שליחת ההודעה נכשלה.'));
      setMessage('ההודעה נוצרה. נמענים: ' + data.recipient_count + '. דוא״ל שהתקבל אצל הספק: ' + data.email_accepted_count + ', כשלונות: ' + data.email_failed_count + '. קבלה אצל הספק אינה אישור מסירה או פתיחה.');
      setTranslations(EMPTY_MESSAGE_TRANSLATIONS); setSourceLanguage('he'); setRequestKey(''); setSelectedIds([]);
      await loadData();
    } catch (err) { setError(err instanceof Error ? err.message : 'שליחת ההודעה נכשלה.'); }
    finally { setSaving(false); }
  }

  if (loading) return <main className="btime-admin-content" dir="rtl"><p>טוען נתוני ניהול…</p></main>;
  if (!allowed) return null;

  return <main className="btime-admin-content" dir="rtl">
    <div className="bac-shell">
      <header className="bac-header">
        <div><Link href="/platform-admin" className="bac-back">← חזרה לניהול הפלטפורמה</Link><p className="bac-eyebrow">BTime / SUPER ADMIN</p><h1>תוכן ותקשורת</h1><p>ניהול התוכן שמופיע בפלטפורמה והודעות לבעלי העסקים.</p></div>
        <button type="button" onClick={()=>void loadData()} disabled={saving} className="bac-secondary">רענון נתונים</button>
      </header>
      {error ? <BTimeFeedbackToast message={error} variant="error" dismissLabel="סגירת הודעה" onDismiss={() => { setError(''); setMessage(''); }} /> : message ? <BTimeFeedbackToast message={message} variant="success" dismissLabel="סגירת הודעה" onDismiss={() => setMessage('')} /> : null}

      <section className="bac-section">
        <div className="bac-section-heading"><div><span>01 / MARKETING</span><h2>העמוד השיווקי</h2><p>התוכן מתפרסם בדומיין הפלטפורמה בלבד. תמונות שמעלים נשמרות באחסון הפלטפורמה, לא במסד של עסק.</p></div><a href="/" target="_blank" rel="noreferrer">צפייה בעמוד השיווקי ↗</a></div>
        <form onSubmit={saveMarketing} className="bac-form">
          <label>שפת ברירת המחדל של הפלטפורמה והתוכן השיווקי
            <select value={marketing.defaultLanguage} onChange={e=>updateMarketing('defaultLanguage',e.target.value as ContentLanguage)}>
              <option value="he">עברית</option><option value="en">English</option><option value="ru">Русский</option>
            </select>
          </label>
          <p className="bac-note">המבקר יראה תרגום בשפה שבחר, אם הוזן. כשאין תרגום לשדה מסוים, יוצג הנוסח בשפת ברירת המחדל. כדי לבחור אנגלית או רוסית כברירת מחדל, יש להשלים בשפה הזו את כל התוכן הפעיל שמוצג באתר: כותרת ותיאור, עדכונים ופרטי עסק לדוגמה אם הם מופעלים.</p>
          <label>כותרת קטנה מעל הכותרת הראשית<input value={marketing.heroEyebrow} maxLength={100} onChange={e=>updateMarketing('heroEyebrow',e.target.value)} /></label>
          <label>כותרת ראשית<textarea required rows={2} maxLength={180} value={marketing.heroTitle} onChange={e=>updateMarketing('heroTitle',e.target.value)} /></label>
          <label>תיאור ראשי<textarea required rows={3} maxLength={700} value={marketing.heroDescription} onChange={e=>updateMarketing('heroDescription',e.target.value)} /></label>
          {(['en', 'ru'] as const).map(language => (
            <details className="bac-language-details" key={language}>
              <summary>{MESSAGE_LANGUAGE_LABELS[language]} · תרגום העמוד</summary>
              <fieldset className="bac-audience">
                <legend>{MESSAGE_LANGUAGE_LABELS[language]}</legend>
              <label>כותרת קטנה מעל הכותרת הראשית<input maxLength={100} value={marketing.translations[language].heroEyebrow} onChange={e=>updateMarketingTranslation(language,'heroEyebrow',e.target.value)} /></label>
              <label>כותרת ראשית<textarea rows={2} maxLength={180} value={marketing.translations[language].heroTitle} onChange={e=>updateMarketingTranslation(language,'heroTitle',e.target.value)} /></label>
              <label>תיאור ראשי<textarea rows={3} maxLength={700} value={marketing.translations[language].heroDescription} onChange={e=>updateMarketingTranslation(language,'heroDescription',e.target.value)} /></label>
              {marketing.announcements.map((item,index) => (
                <div key={index}>
                  <label>כותרת עדכון {index+1}<input maxLength={100} value={marketing.translations[language].announcements[index]?.title ?? ''} onChange={e=>updateMarketingAnnouncement(language,index,'title',e.target.value)} /></label>
                  <label>תוכן עדכון {index+1}<textarea rows={2} maxLength={500} value={marketing.translations[language].announcements[index]?.body ?? ''} onChange={e=>updateMarketingAnnouncement(language,index,'body',e.target.value)} /></label>
                </div>
              ))}
              <label>כותרת עסק לדוגמה<input maxLength={100} value={marketing.translations[language].demoBusinessTitle} onChange={e=>updateMarketingTranslation(language,'demoBusinessTitle',e.target.value)} /></label>
              <label>תיאור עסק לדוגמה<textarea rows={2} maxLength={300} value={marketing.translations[language].demoBusinessDescription} onChange={e=>updateMarketingTranslation(language,'demoBusinessDescription',e.target.value)} /></label>
              
              </fieldset>
            </details>
          ))}
          <div className="bac-media-field">
            <div><b>תמונה ראשית (אופציונלי)</b><p>JPEG, PNG או WebP עד 8MB. כל תמונה שעולה נשמרת ומתפרסמת אוטומטית בגלריה.</p></div>
            <div className="bac-screenshot-previews">{marketing.heroImageUrls.map((url,index)=><figure key={url}><Image src={url} alt={'תמונה '+(index+1)} width={900} height={560} unoptimized /><div className="flex flex-wrap items-center gap-2"><span className="text-xs font-semibold">{index===0?'תמונה ראשית':'תמונה '+(index+1)}</span>{index>0&&<button type="button" disabled={saving} onClick={()=>updateMarketing('heroImageUrls',[url,...marketing.heroImageUrls.filter(item=>item!==url)])}>קבע כתמונה ראשית</button>}<button type="button" disabled={saving} onClick={()=>updateMarketing('heroImageUrls',marketing.heroImageUrls.filter(item=>item!==url))}>הסרה</button></div></figure>)}</div>
            {marketing.heroImageUrls.length<5&&<label className="bac-upload">הוספת תמונה ראשית ({marketing.heroImageUrls.length}/5)<input type="file" accept="image/jpeg,image/png,image/webp" disabled={saving} onChange={e=>void uploadImage(e,'hero')} /></label>}
          </div>
          <div className="bac-media-field">
            <div><b>דוגמה חיה לעסק</b><p>אפשר לפרסם קישור לעסק קיים רק לאחר שבדקת שהאתר והתוכן שלו מתאימים להצגה פומבית. לא נבחר עסק אוטומטית.</p></div>
            <label className="bac-check"><input type="checkbox" checked={marketing.demoBusinessEnabled} onChange={e=>updateMarketing('demoBusinessEnabled',e.target.checked)} /> הצגת עסק לדוגמה בעמוד השיווקי</label>
            <label>כתובת העסק באנגלית<input value={marketing.demoBusinessSlug??''} required={marketing.demoBusinessEnabled} pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={63} dir="ltr" placeholder="business-slug" onChange={e=>updateMarketing('demoBusinessSlug',e.target.value.trim()?e.target.value.toLowerCase():null)} /></label>
            <label>כותרת לדוגמה<input value={marketing.demoBusinessTitle} maxLength={100} onChange={e=>updateMarketing('demoBusinessTitle',e.target.value)} /></label>
            <label>תיאור קצר<textarea rows={2} maxLength={300} value={marketing.demoBusinessDescription} onChange={e=>updateMarketing('demoBusinessDescription',e.target.value)} /></label>
          </div>
          <div className="bac-announcement-fields">
            <label className="bac-check"><input type="checkbox" checked={marketing.announcementEnabled} onChange={e=>updateMarketing('announcementEnabled',e.target.checked)} /> הצגת עדכונים בעמוד השיווקי</label>
            <p className="bac-announcement-help">אפשר להגדיר עד 5 הודעות. כשההצגה מופעלת, הן מתחלפות אוטומטית כל כמה שניות. המבקר יכול לעבור ביניהן גם ידנית.</p>
            {marketing.announcements.map((item,index)=><div className="bac-announcement-item" key={index}>
              <label>כותרת עדכון {index+1}<input value={item.title} maxLength={100} onChange={e=>updateMarketing('announcements',marketing.announcements.map((current,i)=>i===index?{...current,title:e.target.value}:current))} /></label>
              <label>תוכן עדכון {index+1}<textarea rows={2} maxLength={500} value={item.body} onChange={e=>updateMarketing('announcements',marketing.announcements.map((current,i)=>i===index?{...current,body:e.target.value}:current))} /></label>
              <button type="button" className="bac-remove-announcement" onClick={()=>removeMarketingAnnouncement(index)}>הסרת העדכון</button>
            </div>)}
            {marketing.announcements.length<5&&<button type="button" className="bac-add-announcement" onClick={addMarketingAnnouncement}>+ הוספת עדכון ({marketing.announcements.length}/5)</button>}
          </div>
          <button type="submit" disabled={saving} className="bac-primary">{saving?'שומר…':'שמירת העמוד השיווקי'}</button>
        </form>
      </section>

      <details className="bac-section bac-collapsible">
        <summary className="bac-section-summary">
          <div><span>02 / LEGAL DOCUMENTS</span><h2>מסמכי BTime</h2><p>תנאי השימוש, מדיניות הפרטיות והצהרת הנגישות — נוסח משותף לכל העסקים והלקוחות. מנהלים כאן את שלוש השפות יחד; תוספות שבעל העסק כותב נשארות נפרדות.</p></div>
          <span className="bac-summary-hint">פתיחה / סגירה</span>
        </summary>
        <div className="bac-section-content">
          <div className="bac-section-heading"><div><p>המסמכים יוצגו בשפת המבקר. אם תרגום מסוים עדיין לא פורסם, תוצג גרסת העברית הקיימת. פרסום של גרסה חדשה בכל השפות נעשה יחד, לאחר השלמת התרגומים.</p></div><a href="/platform-legal" target="_blank" rel="noreferrer">צפייה במסמכים ↗</a></div>
          <form onSubmit={saveLegalContent} className="bac-form">
            <label>מספר גרסה משותף לכל השפות
              <input required maxLength={64} value={legalContent.version.he} onChange={e=>setLegalContent(current=>({...current,version:{he:e.target.value,en:e.target.value,ru:e.target.value},published:{he:current.published.he,en:false,ru:false}}))} />
            </label>
            <p className="bac-note">כל שינוי בתוכן של אחת השפות מחייב מספר גרסה חדש. אותו מספר גרסה יישמר בעברית, באנגלית וברוסית. אין תרגום אוטומטי — יש להזין ולבדוק את הנוסח בכל שפה.</p>
            <p className="bac-note">אפשר לפרסם כל שפה בנפרד לאחר השלמת שלושת המסמכים שלה. עריכת מסמך בשפה מסוימת מחזירה רק את אותה שפה לטיוטה; שפות אחרות שכבר פורסמו ממשיכות להיות זמינות. המסמכים יוצגו תחילה בשפת ברירת המחדל של הפלטפורמה, אלא אם המבקר בחר שפה אחרת. אם אין פרסום מלא בשפה המבוקשת, יוצג מסמך זמין לפי מנגנון הגיבוי.</p>
            {(['he','en','ru'] as ContentLanguage[]).map(language => (
              <details className="bac-legal-language" key={language} open={language==='he'}>
                <summary>
                  <span>{MESSAGE_LANGUAGE_LABELS[language]}</span>
                  <small>{legalContent.published[language] ? 'פורסם' : 'טיוטה / תרגום בהכנה'}</small>
                </summary>
                {language !== 'he' && (
                  <label className="bac-check">
                    <input
                      type="checkbox"
                      checked={legalContent.published[language]}
                      disabled={!isLegalLanguageComplete(language)}
                      onChange={e=>setLegalContent(current=>({...current,published:{...current.published,[language]:e.target.checked}}))}
                    />
                    <span>{'פרסום גרסת ' + MESSAGE_LANGUAGE_LABELS[language]}</span>
                  </label>
                )}
                {!isLegalLanguageComplete(language) && language !== 'he' && (
                  <p className="bac-note">כדי לפרסם שפה זו יש למלא כותרת ותוכן בכל שלושת המסמכים שלה.</p>
                )}
                {(['terms_of_use','privacy_policy','accessibility_statement'] as LegalDocumentKey[]).map(document => (
                  <div className="bac-legal-document" key={document}>
                    <h3>{LEGAL_DOCUMENT_LABELS[document]}</h3>
                    <label>כותרת
                      <input required={legalContent.published[language]} maxLength={180} value={legalContent.documents[language][document].title} onChange={e=>updateLegalDocument(language,document,'title',e.target.value)} />
                    </label>
                    <label>תוכן מלא
                      <textarea required={legalContent.published[language]} rows={9} maxLength={30000} dir={language==='he'?'rtl':'ltr'} value={legalContent.documents[language][document].body} onChange={e=>updateLegalDocument(language,document,'body',e.target.value)} />
                    </label>
                  </div>
                ))}
              </details>
            ))}
            <button type="submit" disabled={saving} className="bac-primary">{saving?'שומר…':'שמירת מסמכי BTime'}</button>
          </form>
        </div>
      </details>

      <section className="bac-section">
        <div className="bac-section-heading"><div><span>03 / COMMUNICATION</span><h2>שליחת הודעה לבעלי עסקים</h2><p>הודעות בתוך המערכת, דוא״ל דרך Brevo או שניהם. SMS אינו נשלח.</p></div></div>
        <form onSubmit={sendMessage} className="bac-form">
          <label>שפת ברירת המחדל להודעה
            <select value={sourceLanguage} onChange={e=>setSourceLanguage(e.target.value as MessageLanguage)}>
              <option value="he">עברית</option><option value="en">English</option><option value="ru">Русский</option>
            </select>
          </label>
          <p className="bac-note">מלא כותרת ותוכן בשפת ברירת המחדל. אפשר למלא שפה אחת, שתיים או את שלושתן. בעל העסק יקבל תחילה את השפה המועדפת עליו אם קיימת גרסה מלאה; אחרת יקבל את שפת ברירת המחדל שבחרת כאן. אין תרגום אוטומטי, ולא תישלח הודעה ריקה.</p>
          {(['he', 'en', 'ru'] as MessageLanguage[]).map(language => (
            <fieldset className="bac-audience" key={language}>
              <legend>{MESSAGE_LANGUAGE_LABELS[language]}{language === sourceLanguage ? ' · ברירת מחדל' : ''}</legend>
              <label>כותרת<input maxLength={160} value={translations[language].title} onChange={e=>updateMessageTranslation(language,'title',e.target.value)} /></label>
              <label>תוכן<textarea rows={4} maxLength={5000} value={translations[language].body} onChange={e=>updateMessageTranslation(language,'body',e.target.value)} /></label>
            </fieldset>
          ))}
          <details className="bac-recipient-details">
            <summary>תצוגה מקדימה לפי שפה</summary>
            {(['he', 'en', 'ru'] as MessageLanguage[]).map(language => {
              const complete = Boolean(translations[language].title.trim() && translations[language].body.trim());
              const preview = complete ? translations[language] : translations[sourceLanguage];
              return <article key={language} className="bac-history" dir={language === 'he' ? 'rtl' : 'ltr'}>
                <b>{MESSAGE_LANGUAGE_LABELS[language]}{complete ? '' : ' · יוצג נוסח ברירת המחדל'}</b>
                <h3>{preview.title || '—'}</h3>
                <p className="bac-history-body">{preview.body || '—'}</p>
              </article>;
            })}
          </details>
          <div className="bac-two-col">
            <label>ערוץ שליחה<select value={channel} onChange={e=>setChannel(e.target.value as typeof channel)}><option value="in_app">הודעה בתוך המערכת</option><option value="email">דוא״ל</option><option value="both">הודעה + דוא״ל</option></select></label>
            <label>סוג הודעה<select value={category} onChange={e=>setCategory(e.target.value as typeof category)}><option value="service">הודעת שירות/תפעול</option><option value="marketing">הודעה שיווקית</option></select></label>
          </div>
          {category==='marketing'&&channel!=='in_app'&&<p className="bac-note">דוא״ל שיווקי יישלח רק לבעלי עסקים שנתנו הסכמה לקבלת דיוור שיווקי בדוא״ל. נמענים ללא הסכמה יופיעו כהוחרגו בהיסטוריה.</p>}
          <fieldset className="bac-audience"><legend>קהל יעד</legend>
            <label className="bac-check"><input type="radio" name="audience" checked={audience==='all'} onChange={()=>setAudience('all')} /> כל בעלי העסקים ({businesses.length})</label>
            <label className="bac-check"><input type="radio" name="audience" checked={audience==='selected'} onChange={()=>setAudience('selected')} /> בחירת עסקים</label>
            {audience==='selected'&&<div className="bac-business-picker">{businesses.map(item=><label key={item.id} className="bac-check"><input type="checkbox" disabled={!item.owner_email} checked={selectedIds.includes(item.id)} onChange={e=>setSelectedIds(current=>e.target.checked?[...current,item.id]:current.filter(id=>id!==item.id))} /><span>{item.name} <small>/biz/{item.slug}{item.owner_email ? "" : " · ללא חשבון בעלים משויך"}</small></span></label>)}</div>}
          </fieldset>
          <button type="submit" disabled={saving||!translations[sourceLanguage].title.trim()||!translations[sourceLanguage].body.trim()||(audience==='selected'&&!selectedIds.length)} className="bac-primary">{saving?'שולח…':'בדיקה ואישור שליחה'}</button>
        </form>
      </section>

      <section className="bac-section">
        <div className="bac-section-heading"><div><span>04 / HISTORY</span><h2>היסטוריית הודעות ושליחות</h2><p>אישור ספק אינו מעיד על מסירה או פתיחה. פתיחה בתוך המערכת נספרת רק לאחר שבעל העסק סימן את ההודעה כנקראה.</p></div></div>
        {history.length===0?<p className="bac-empty">עדיין לא נשלחו הודעות.</p>:<div className="bac-history">{history.map(item=><article key={item.id}>
          <div className="bac-history-top"><div><b>{item.title}</b><p>{new Date(item.created_at).toLocaleString('he-IL')}</p></div><span>{item.status==='sent'?'נשלח במערכת':item.status==='accepted'?'התקבל אצל ספק הדוא״ל':item.status==='partial'?'נשלח חלקית':item.status==='failed'?'נכשל':item.status==='skipped'?'לא נשלח — הוחרג':'בתהליך'}</span></div>
          <p className="bac-history-body">{item.body}</p>
          <div className="bac-history-stats"><span>נמענים: {item.recipient_count}</span><span>דוא״ל התקבל אצל הספק: {item.email_accepted_count}</span><span>מסירה שאושרה: {item.email_delivered_count}</span><span>נפתחו: {item.email_opened_count}</span><span>כשלונות: {item.email_failed_count}</span><span>הוחרגו: {item.email_skipped_count}</span><span>נקראו במערכת: {item.in_app_read_count}</span></div>
          <details className="bac-recipient-details"><summary>פרטי נמענים, תוצאות ושגיאות ({item.recipients?.length ?? 0})</summary>
            <div className="bac-recipient-list">{(item.recipients ?? []).map((recipient,index)=><div key={item.id+'-'+index} className="bac-recipient">
              <div><b>{recipient.business_name || 'חשבון בעל עסק'}</b>{recipient.email&&<p dir="ltr">{recipient.email}</p>}</div>
              <div className="bac-recipient-status">
                {recipient.language&&<small>שפה שנבחרה: {MESSAGE_LANGUAGE_LABELS[recipient.language]}</small>}
                <span>{recipient.email_status==='accepted'?'התקבל אצל ספק':recipient.email_status==='failed'?'שליחה נכשלה':recipient.email_status==='skipped_consent'?'הוחרג — אין הסכמה או כתובת':recipient.email_status==='pending'?'ממתין לשליחה':'לא נשלח דוא״ל'}</span>
                {recipient.email_error&&<small className="bac-recipient-error">{recipient.email_error}</small>}
                {recipient.delivered_at&&<small>נמסר: {dateTimeLabel(recipient.delivered_at)}</small>}
                {recipient.opened_at&&<small>נפתח: {dateTimeLabel(recipient.opened_at)}</small>}
                {item.channel!=='email'&&<small>{recipient.in_app_read_at?'נקרא במערכת: '+dateTimeLabel(recipient.in_app_read_at):'טרם נקרא במערכת'}</small>}
              </div>
            </div>)}</div>
          </details>
        </article>)}</div>}
      </section>
    </div>
  </main>;
}
