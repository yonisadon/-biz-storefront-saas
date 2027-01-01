export type DatabaseRoleSnapshot = {
  label: 'APP_DATABASE_URL' | 'SUPERADMIN_DATABASE_URL' | 'DATABASE_ADMIN_URL';
  currentUser: string;
  databaseName: string;
  isSuperuser: boolean;
  bypassRls: boolean;
  canCreateDatabase: boolean;
  canCreateRole: boolean;
  memberOfPrivilegedRole: boolean;
};

export function validateDatabaseRoleSnapshots(snapshots: DatabaseRoleSnapshot[]): string[] {
  const issues: string[] = [];
  const byLabel = new Map(snapshots.map((snapshot) => [snapshot.label, snapshot]));
  const app = byLabel.get('APP_DATABASE_URL');
  const superadmin = byLabel.get('SUPERADMIN_DATABASE_URL');
  const admin = byLabel.get('DATABASE_ADMIN_URL');

  if (snapshots.length !== 3 || !app || !superadmin || !admin) {
    return ['All three database connection roles must be audited.'];
  }

  if (app.currentUser !== 'app_runtime') issues.push('APP_DATABASE_URL must connect as app_runtime.');
  if (app.isSuperuser || app.bypassRls || app.canCreateDatabase || app.canCreateRole || app.memberOfPrivilegedRole) {
    issues.push('APP_DATABASE_URL is over-privileged; app_runtime must not bypass RLS or inherit a privileged role.');
  }

  if (superadmin.currentUser !== 'app_superadmin') issues.push('SUPERADMIN_DATABASE_URL must connect as app_superadmin.');
  if (!superadmin.bypassRls || superadmin.isSuperuser || superadmin.canCreateDatabase ||
      superadmin.canCreateRole || superadmin.memberOfPrivilegedRole) {
    issues.push('SUPERADMIN_DATABASE_URL must be BYPASSRLS-only for the Registry, not a superuser or database/role administrator.');
  }

  if (admin.currentUser === 'app_runtime' || admin.currentUser === 'app_superadmin') {
    issues.push('DATABASE_ADMIN_URL must use a separate infrastructure administrator role.');
  }
  if (!admin.isSuperuser && !(admin.bypassRls && admin.canCreateDatabase && admin.canCreateRole)) {
    issues.push('DATABASE_ADMIN_URL must be SUPERUSER or have BYPASSRLS, CREATEDB and CREATEROLE for provisioning/migrations.');
  }

  if (new Set(snapshots.map((snapshot) => snapshot.currentUser)).size !== 3) {
    issues.push('APP, Super Admin and infrastructure connections must use three distinct PostgreSQL roles.');
  }
  if (new Set(snapshots.map((snapshot) => snapshot.databaseName)).size !== 1) {
    issues.push('All three control-plane connection URLs must point to the same Registry database.');
  }

  return issues;
}
