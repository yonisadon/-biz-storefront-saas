import { describe, expect, it } from 'vitest';
import { planNewTenantStorage } from '../src/storageProvisioningPlan';

const id = '12345678-1234-1234-1234-123456789abc';
const policy = { defaultServerId: 'primary', defaultMode: 'dedicated' as const, sharedDatabaseName: 'btime_shared' };

describe('new tenant storage planning', () => {
  it('plans dedicated storage on the selected server', () => {
    expect(planNewTenantStorage(id, policy)).toEqual({
      serverId: 'primary', databaseName: 'biz_123456781234123412341234', mode: 'dedicated',
    });
  });
  it('plans shared storage only when explicitly selected', () => {
    expect(planNewTenantStorage(id, { ...policy, defaultServerId: 'secondary', defaultMode: 'shared' })).toEqual({
      serverId: 'secondary', databaseName: 'btime_shared', mode: 'shared',
    });
  });
  it('rejects invalid tenant and shared database names', () => {
    expect(() => planNewTenantStorage('bad', policy)).toThrow('invalid_tenant_id');
    expect(() => planNewTenantStorage(id, { ...policy, defaultMode: 'shared', sharedDatabaseName: 'postgres' })).toThrow('invalid_shared_database');
  });
});
