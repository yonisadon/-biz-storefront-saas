import pg from 'pg';
import { validateDatabaseRoleSnapshots, type DatabaseRoleSnapshot } from '../src/dbRoleAudit';

const urls = {
  APP_DATABASE_URL: process.env.APP_DATABASE_URL,
  SUPERADMIN_DATABASE_URL: process.env.SUPERADMIN_DATABASE_URL,
  DATABASE_ADMIN_URL: process.env.DATABASE_ADMIN_URL,
};
const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;

for (const [label, value] of Object.entries(urls)) {
  if (!value) throw new Error(label + ' is required');
}

async function inspectRole(
  label: DatabaseRoleSnapshot['label'],
  connectionString: string,
): Promise<DatabaseRoleSnapshot> {
  const client = new pg.Client({ connectionString, ssl, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    const result = await client.query(
      `SELECT current_user AS current_user,
              current_database() AS database_name,
              r.rolsuper AS is_superuser,
              r.rolbypassrls AS bypass_rls,
              r.rolcreatedb AS can_create_database,
              r.rolcreaterole AS can_create_role,
              EXISTS (
                SELECT 1 FROM pg_roles privileged
                 WHERE privileged.rolname <> r.rolname
                   AND (privileged.rolsuper OR privileged.rolbypassrls)
                   AND pg_has_role(r.rolname, privileged.rolname, 'MEMBER')
              ) AS member_of_privileged_role
         FROM pg_roles r
        WHERE r.rolname = current_user`,
    );
    const row = result.rows[0];
    if (!row) throw new Error(label + ' could not resolve the connected PostgreSQL role.');
    return {
      label,
      currentUser: String(row.current_user),
      databaseName: String(row.database_name),
      isSuperuser: row.is_superuser === true,
      bypassRls: row.bypass_rls === true,
      canCreateDatabase: row.can_create_database === true,
      canCreateRole: row.can_create_role === true,
      memberOfPrivilegedRole: row.member_of_privileged_role === true,
    };
  } finally {
    await client.end();
  }
}

async function main() {
  const snapshots = await Promise.all([
    inspectRole('APP_DATABASE_URL', urls.APP_DATABASE_URL!),
    inspectRole('SUPERADMIN_DATABASE_URL', urls.SUPERADMIN_DATABASE_URL!),
    inspectRole('DATABASE_ADMIN_URL', urls.DATABASE_ADMIN_URL!),
  ]);
  for (const role of snapshots) {
    console.log(
      role.label + ': role=' + role.currentUser +
      ', database=' + role.databaseName +
      ', superuser=' + role.isSuperuser +
      ', bypassRls=' + role.bypassRls +
      ', createdb=' + role.canCreateDatabase +
      ', createrole=' + role.canCreateRole +
      ', memberOfPrivilegedRole=' + role.memberOfPrivilegedRole,
    );
  }
  const issues = validateDatabaseRoleSnapshots(snapshots);
  if (issues.length) throw new Error('Database role boundary audit failed: ' + issues.join(' '));
  console.log('Database role boundary audit passed. No connection URLs or secrets were printed.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'database_role_audit_failed');
  process.exitCode = 1;
});
