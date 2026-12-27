import { HttpError } from './errors';

const WAITLIST_SERVICE_REFERENCE_ERROR = 'service_referenced_by_waitlist_entries';

/**
 * Convert the database guard that protects waitlist service snapshots into a
 * stable API conflict. Preserve every unrelated PostgreSQL error unchanged.
 */
export function normalizeCatalogMutationError(error: unknown): unknown {
  if (
    error !== null &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === '23503' &&
    (error as { message?: unknown }).message === WAITLIST_SERVICE_REFERENCE_ERROR
  ) {
    return new HttpError(
      409,
      WAITLIST_SERVICE_REFERENCE_ERROR,
      'לא ניתן למחוק שירות או לשנות את סוגו כל עוד הוא מופיע בבקשות ברשימת ההמתנה. יש לטפל תחילה בבקשות הרלוונטיות.',
    );
  }
  return error;
}
