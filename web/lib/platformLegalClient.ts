'use client';

export type PlatformLegalLanguage = 'he' | 'en' | 'ru';
export type PlatformLegalDocumentKey = 'terms_of_use' | 'privacy_policy' | 'accessibility_statement';
export type PlatformLegalDocument = { title: string; body: string };
export type PlatformLegalDocumentsResponse = {
  available: boolean;
  requestedLanguage: PlatformLegalLanguage;
  language: PlatformLegalLanguage | null;
  version: string | null;
  documents: Record<PlatformLegalDocumentKey, PlatformLegalDocument> | null;
};

const requestCache = new Map<PlatformLegalLanguage, Promise<PlatformLegalDocumentsResponse>>();

export function fetchPlatformLegalDocuments(language: PlatformLegalLanguage): Promise<PlatformLegalDocumentsResponse> {
  const cached = requestCache.get(language);
  if (cached) return cached;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15_000);
  const request = fetch(`/api/auth/platform-legal?language=${encodeURIComponent(language)}`, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
    signal: controller.signal,
  }).then(async (response) => {
    if (!response.ok) throw new Error('platform_legal_unavailable');
    const data = await response.json() as PlatformLegalDocumentsResponse;
    if (!data.available || !data.documents || !data.version) throw new Error('platform_legal_unpublished');
    return data;
  }).catch((error) => {
    requestCache.delete(language);
    throw error;
  }).finally(() => {
    window.clearTimeout(timeout);
  });

  requestCache.set(language, request);
  return request;
}
