export type PlatformMessageLanguage = 'he' | 'en' | 'ru';

export type PlatformMessageTranslation = {
  title?: string;
  body?: string;
};

export type ResolvedPlatformMessage = {
  language: PlatformMessageLanguage;
  title: string;
  body: string;
};

const isPlatformMessageLanguage = (value: unknown): value is PlatformMessageLanguage =>
  value === 'he' || value === 'en' || value === 'ru';

const isCompleteTranslation = (value: PlatformMessageTranslation | undefined): value is { title: string; body: string } =>
  Boolean(value?.title?.trim() && value?.body?.trim());

export function resolvePlatformMessageTranslation(input: {
  preferredLanguage: unknown;
  // The administrator-selected fallback language for recipients without a complete preferred-language translation.
  sourceLanguage: unknown;
  translations?: Partial<Record<PlatformMessageLanguage, PlatformMessageTranslation>>;
  fallbackTitle: string;
  fallbackBody: string;
}): ResolvedPlatformMessage {
  const sourceLanguage = isPlatformMessageLanguage(input.sourceLanguage) ? input.sourceLanguage : 'he';
  const preferredLanguage = isPlatformMessageLanguage(input.preferredLanguage)
    ? input.preferredLanguage
    : sourceLanguage;

  const preferred = input.translations?.[preferredLanguage];
  if (isCompleteTranslation(preferred)) {
    return { language: preferredLanguage, title: preferred.title.trim(), body: preferred.body.trim() };
  }

  const source = input.translations?.[sourceLanguage];
  if (isCompleteTranslation(source)) {
    return { language: sourceLanguage, title: source.title.trim(), body: source.body.trim() };
  }

  return {
    language: sourceLanguage,
    title: input.fallbackTitle,
    body: input.fallbackBody,
  };
}
