export const LEGAL_DOCS = ['terms_of_use', 'privacy_policy', 'accessibility_statement'] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];
export const isLegalDoc = (value: string): value is LegalDoc =>
  (LEGAL_DOCS as readonly string[]).includes(value);
