export function adminConnectionStringForTarget(
  serverId: string,
  databaseName: string,
  environment: Record<string, string | undefined>,
): string {
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(serverId) ||
      !/^[a-z][a-z0-9_]{0,62}$/.test(databaseName)) {
    throw new Error('Invalid storage target identity');
  }
  const envKey = `STORAGE_SERVER_${serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_ADMIN_DATABASE_URL`;
  const configuredUrl = environment[envKey] ||
    (serverId === 'primary' ? environment.DATABASE_ADMIN_URL : undefined);
  if (!configuredUrl) throw new Error('Storage server admin connection is not configured');
  const url = new URL(configuredUrl);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Unsupported database admin URL protocol');
  }
  url.pathname = `/${databaseName}`;
  return url.toString();
}
