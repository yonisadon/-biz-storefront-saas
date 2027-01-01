export type TenantSchemaMigrationAssignment = {
  tenantId: string;
  hasAssignment?: boolean;
  legacyDatabaseName?: string | null;
  assignedBy?: string | null;
  storageMode?: string | null;
  serverId?: string | null;
  targetDatabaseName?: string | null;
  lifecycleState?: string | null;
  schemaVersion?: string | null;
  readinessVerifiedAt?: string | Date | null;
  serverEnabled?: boolean | null;
};

export type TenantSchemaMigrationTarget = {
  serverId: string;
  databaseName: string;
  mode: 'shared' | 'dedicated';
  tenantIds: string[];
};

function expectedDedicatedDatabaseName(tenantId: string): string {
  return `biz_${tenantId.replace(/-/g, '').slice(0, 24)}`;
}

/**
 * Groups logical tenants by their physical PostgreSQL target.
 * Schema migrations are applied once per physical database, never once per
 * tenant. Legacy mappings remain primary/Dedicated until explicitly assigned.
 */
export function groupTenantSchemaMigrationTargets(
  assignments: TenantSchemaMigrationAssignment[],
): TenantSchemaMigrationTarget[] {
  const grouped = new Map<string, TenantSchemaMigrationTarget>();

  for (const assignment of assignments) {
    const hasAssignment = assignment.hasAssignment ?? Boolean(assignment.assignedBy);
    if (hasAssignment && !assignment.assignedBy) {
      throw new Error(`tenant_storage_assignment_actor_missing:${assignment.tenantId}`);
    }
    const hasNewAssignment = hasAssignment && assignment.assignedBy !== 'legacy-backfill';
    let serverId = 'primary';
    let databaseName = assignment.legacyDatabaseName ?? '';
    let mode: 'shared' | 'dedicated' = 'dedicated';

    if (hasNewAssignment) {
      if (assignment.serverEnabled !== true ||
          assignment.lifecycleState !== 'ready' ||
          !assignment.schemaVersion ||
          !assignment.readinessVerifiedAt) {
        throw new Error(`tenant_storage_target_not_ready:${assignment.tenantId}`);
      }
      if (!assignment.serverId || !/^[a-z][a-z0-9_-]{0,62}$/.test(assignment.serverId)) {
        throw new Error(`tenant_storage_server_invalid:${assignment.tenantId}`);
      }
      if (assignment.storageMode === 'dedicated') {
        mode = 'dedicated';
        serverId = assignment.serverId;
        databaseName = assignment.targetDatabaseName ?? '';
        if (databaseName !== expectedDedicatedDatabaseName(assignment.tenantId)) {
          throw new Error(`tenant_dedicated_database_mismatch:${assignment.tenantId}`);
        }
      } else if (assignment.storageMode === 'shared') {
        mode = 'shared';
        serverId = assignment.serverId;
        databaseName = assignment.targetDatabaseName ?? '';
        if (!/^btime_shared(?:_[a-z0-9]+)*$/.test(databaseName)) {
          throw new Error(`tenant_shared_database_invalid:${assignment.tenantId}`);
        }
      } else {
        throw new Error(`tenant_storage_mode_invalid:${assignment.tenantId}`);
      }
    } else {
      if (assignment.storageMode && assignment.storageMode !== 'dedicated') {
        throw new Error(`legacy_tenant_storage_mode_invalid:${assignment.tenantId}`);
      }
      if (assignment.serverId && assignment.serverId !== 'primary') {
        throw new Error(`legacy_tenant_storage_server_invalid:${assignment.tenantId}`);
      }
      if (databaseName !== expectedDedicatedDatabaseName(assignment.tenantId)) {
        throw new Error(`legacy_tenant_database_mapping_invalid:${assignment.tenantId}`);
      }
    }

    const key = JSON.stringify([serverId, databaseName]);
    const current = grouped.get(key);
    if (current) {
      if (current.mode !== mode) throw new Error(`tenant_storage_target_mode_conflict:${databaseName}`);
      current.tenantIds.push(assignment.tenantId);
    } else {
      grouped.set(key, { serverId, databaseName, mode, tenantIds: [assignment.tenantId] });
    }
  }

  return [...grouped.values()]
    .map((target) => ({ ...target, tenantIds: [...target.tenantIds].sort() }))
    .sort((a, b) => a.serverId.localeCompare(b.serverId) || a.databaseName.localeCompare(b.databaseName));
}
