import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDatabaseRoleSnapshots, type DatabaseRoleSnapshot } from '../src/dbRoleAudit';

const valid: DatabaseRoleSnapshot[] = [
  { label: 'APP_DATABASE_URL', currentUser: 'app_runtime', databaseName: 'railway', isSuperuser: false, bypassRls: false, canCreateDatabase: false, canCreateRole: false, memberOfPrivilegedRole: false },
  { label: 'SUPERADMIN_DATABASE_URL', currentUser: 'app_superadmin', databaseName: 'railway', isSuperuser: false, bypassRls: true, canCreateDatabase: false, canCreateRole: false, memberOfPrivilegedRole: false },
  { label: 'DATABASE_ADMIN_URL', currentUser: 'postgres', databaseName: 'railway', isSuperuser: true, bypassRls: true, canCreateDatabase: true, canCreateRole: true, memberOfPrivilegedRole: false },
];

test('accepts separated runtime, Super Admin and infrastructure database roles', () => {
  assert.deepEqual(validateDatabaseRoleSnapshots(valid), []);
});

test('rejects an APP role that bypasses RLS or inherits a privileged role', () => {
  const unsafe = valid.map((item) => item.label === 'APP_DATABASE_URL'
    ? { ...item, bypassRls: true, memberOfPrivilegedRole: true }
    : item);
  assert.ok(validateDatabaseRoleSnapshots(unsafe).some((issue) => issue.includes('APP_DATABASE_URL is over-privileged')));
});

test('rejects a Super Admin URL pointed at a tenant database or a superuser', () => {
  const unsafe = valid.map((item) => item.label === 'SUPERADMIN_DATABASE_URL'
    ? { ...item, isSuperuser: true, databaseName: 'biz_aaaaaaaaaaaaaaaaaaaaaaaa' }
    : item);
  const issues = validateDatabaseRoleSnapshots(unsafe);
  assert.ok(issues.some((issue) => issue.includes('SUPERADMIN_DATABASE_URL must be BYPASSRLS-only')));
  assert.ok(issues.some((issue) => issue.includes('same Registry database')));
});

test('requires a separate infrastructure administrator with database and role creation rights', () => {
  const unsafe = valid.map((item) => item.label === 'DATABASE_ADMIN_URL'
    ? { ...item, isSuperuser: false, bypassRls: false, canCreateDatabase: false, canCreateRole: false }
    : item);
  assert.ok(validateDatabaseRoleSnapshots(unsafe).some((issue) => issue.includes('DATABASE_ADMIN_URL must be SUPERUSER')));
});
