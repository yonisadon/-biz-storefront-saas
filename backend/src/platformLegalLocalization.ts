export type PlatformLegalLanguage = 'he' | 'en' | 'ru';

export type PlatformLegalDocument = { title: string; body: string };
export type PlatformLegalDocumentKey = 'terms_of_use' | 'privacy_policy' | 'accessibility_statement';

export type PublishedPlatformLegalContent = {
  defaultLanguage?: PlatformLegalLanguage;
  version?: Partial<Record<PlatformLegalLanguage, string>>;
  published?: Partial<Record<PlatformLegalLanguage, boolean>>;
  documents?: Partial<Record<PlatformLegalDocumentKey, Partial<Record<PlatformLegalLanguage, PlatformLegalDocument>>>>;
};

export type ResolvedPlatformLegalDocuments = {
  available: boolean;
  requestedLanguage: PlatformLegalLanguage;
  language: PlatformLegalLanguage | null;
  version: string | null;
  documents: Record<PlatformLegalDocumentKey, PlatformLegalDocument> | null;
};

const REQUIRED_DOCUMENTS: PlatformLegalDocumentKey[] = [
  'terms_of_use',
  'privacy_policy',
  'accessibility_statement',
];

const isLanguage = (value: unknown): value is PlatformLegalLanguage =>
  value === 'he' || value === 'en' || value === 'ru';

function completeLanguage(
  content: PublishedPlatformLegalContent,
  language: PlatformLegalLanguage,
): { version: string; documents: Record<PlatformLegalDocumentKey, PlatformLegalDocument> } | null {
  const version = content.version?.[language]?.trim();
  if (content.published?.[language] !== true || !version) return null;

  const documents = {} as Record<PlatformLegalDocumentKey, PlatformLegalDocument>;
  for (const key of REQUIRED_DOCUMENTS) {
    const item = content.documents?.[key]?.[language];
    if (!item || typeof item.title !== 'string' || !item.title.trim()
      || typeof item.body !== 'string' || !item.body.trim()) return null;
    documents[key] = { title: item.title.trim(), body: item.body };
  }
  return { version, documents };
}

/**
 * Prefer the requested language, then the admin-selected fallback, and finally
 * the standard language order. Never return an empty or partially published
 * legal-document set.
 */
export function resolvePublishedPlatformLegalDocuments(
  content: PublishedPlatformLegalContent | null | undefined,
  requestedLanguage: unknown,
): ResolvedPlatformLegalDocuments {
  const requested = isLanguage(requestedLanguage) ? requestedLanguage : 'he';
  if (!content) {
    return { available: false, requestedLanguage: requested, language: null, version: null, documents: null };
  }

  const candidates = [
    requested,
    isLanguage(content.defaultLanguage) ? content.defaultLanguage : 'he',
    'he',
    'en',
    'ru',
  ] as const;
  const tried = new Set<PlatformLegalLanguage>();

  for (const language of candidates) {
    if (tried.has(language)) continue;
    tried.add(language);
    const resolved = completeLanguage(content, language);
    if (resolved) {
      return {
        available: true,
        requestedLanguage: requested,
        language,
        version: resolved.version,
        documents: resolved.documents,
      };
    }
  }

  return { available: false, requestedLanguage: requested, language: null, version: null, documents: null };
}
