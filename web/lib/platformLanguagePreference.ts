import type { PlatformLanguage } from './platformI18n';

const isPlatformLanguage = (value: unknown): value is PlatformLanguage =>
  value === 'he' || value === 'en' || value === 'ru';

/**
 * Resolve the first platform language for a browser session.
 * Explicit choices win; legacy non-Hebrew values are retained because the
 * previous Hebrew-default implementation only wrote them after a user switch.
 * A legacy Hebrew value is ambiguous because the old provider auto-wrote it
 * for visitors who had never selected a language, so the admin default wins.
 */
export function resolveInitialPlatformLanguage(input: {
  explicitLanguage?: unknown;
  legacyLanguage?: unknown;
  defaultLanguage?: unknown;
}): PlatformLanguage {
  if (isPlatformLanguage(input.explicitLanguage)) return input.explicitLanguage;
  if (input.legacyLanguage === 'en' || input.legacyLanguage === 'ru') return input.legacyLanguage;
  if (isPlatformLanguage(input.defaultLanguage)) return input.defaultLanguage;
  return 'he';
}
