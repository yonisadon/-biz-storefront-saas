/**
 * Review visibility is a business-controlled public feature.
 * Missing configuration preserves the existing enabled behavior for legacy tenants.
 */
export function isCustomerReviewsEnabled(config: unknown): boolean {
  if (!config || typeof config !== 'object') return true;
  const reviews = (config as Record<string, unknown>).reviews;
  if (!reviews || typeof reviews !== 'object') return true;
  return (reviews as Record<string, unknown>).enabled !== false;
}
