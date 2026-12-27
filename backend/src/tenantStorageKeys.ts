const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_FILENAME_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.og)?\.jpg$/i;

/**
 * Only the tenant's own canonical media object keys may be included in a
 * destructive storage manifest. The public media route serves UUID.jpg and
 * UUID.og.jpg; generated icon variants are not persisted objects.
 */
export function isTenantStorageKey(tenantId: string, key: unknown): key is string {
  if (!UUID_PATTERN.test(tenantId) || typeof key !== 'string') return false;
  const prefix = tenantId + '/';
  if (!key.startsWith(prefix)) return false;
  return MEDIA_FILENAME_PATTERN.test(key.slice(prefix.length));
}
