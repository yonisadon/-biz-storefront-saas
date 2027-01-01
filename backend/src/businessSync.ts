import { randomUUID } from 'node:crypto';

export type BusinessSyncOperationType =
  | 'business_status'
  | 'business_profile'
  | 'business_domain';

export type BusinessSyncOperationInput = {
  tenantId: string;
  operationType: BusinessSyncOperationType;
  resourceKey: string;
  desiredState: Record<string, unknown>;
  requestedBy: string;
};

export type BusinessSyncLease = {
  operationId: string;
  leaseOwner: string;
};

type QueryResultLike = {
  rows: Array<Record<string, unknown>>;
  rowCount: number | null;
};

export type BusinessSyncQueryable = {
  query(text: string, values?: any[]): Promise<QueryResultLike>;
};

const LEASE_SECONDS = 15 * 60;

export async function startBusinessSyncOperation(
  db: BusinessSyncQueryable,
  input: BusinessSyncOperationInput,
): Promise<BusinessSyncLease> {
  const operationId = randomUUID();
  const leaseOwner = randomUUID();

  await db.query('BEGIN');
  try {
    await db.query(
      `INSERT INTO app.business_sync_operations
         (id, tenant_id, operation_type, resource_key, desired_state, status, requested_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, 'pending', $6)`,
      [
        operationId,
        input.tenantId,
        input.operationType,
        input.resourceKey,
        JSON.stringify(input.desiredState),
        input.requestedBy,
      ],
    );

    const claimed = await db.query(
      `UPDATE app.business_sync_operations
          SET status = 'running',
              attempts = attempts + 1,
              lease_owner = $2,
              lease_expires_at = now() + ($3 * interval '1 second'),
              last_error_code = NULL,
              updated_at = now()
        WHERE id = $1 AND status = 'pending'
        RETURNING id`,
      [operationId, leaseOwner, LEASE_SECONDS],
    );
    if (claimed.rowCount !== 1) throw new Error('business_sync_operation_claim_failed');

    await db.query('COMMIT');
    return { operationId, leaseOwner };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function claimBusinessSyncOperation(
  db: BusinessSyncQueryable,
  operationId: string,
): Promise<BusinessSyncLease | null> {
  const leaseOwner = randomUUID();
  const claimed = await db.query(
    `UPDATE app.business_sync_operations
        SET status = 'running',
            attempts = attempts + 1,
            lease_owner = $2,
            lease_expires_at = now() + ($3 * interval '1 second'),
            last_error_code = NULL,
            updated_at = now()
      WHERE id = $1
        AND (
          status IN ('pending', 'needs_attention')
          OR (status = 'running' AND lease_expires_at <= now())
        )
      RETURNING id`,
    [operationId, leaseOwner, LEASE_SECONDS],
  );
  return claimed.rowCount === 1 ? { operationId, leaseOwner } : null;
}

export async function completeBusinessSyncOperation(
  db: BusinessSyncQueryable,
  lease: BusinessSyncLease,
): Promise<void> {
  const result = await db.query(
    `UPDATE app.business_sync_operations
        SET status = 'completed',
            completed_at = now(),
            lease_owner = NULL,
            lease_expires_at = NULL,
            last_error_code = NULL,
            updated_at = now()
      WHERE id = $1 AND status = 'running' AND lease_owner = $2`,
    [lease.operationId, lease.leaseOwner],
  );
  if (result.rowCount !== 1) throw new Error('business_sync_operation_lease_lost');
}

export async function failBusinessSyncOperation(
  db: BusinessSyncQueryable,
  lease: BusinessSyncLease,
  error: unknown,
): Promise<void> {
  const rawCode = (error as { code?: unknown } | null)?.code;
  const errorCode = typeof rawCode === 'string' && /^[A-Z0-9_]{1,64}$/.test(rawCode)
    ? rawCode
    : 'sync_failed';

  const result = await db.query(
    `UPDATE app.business_sync_operations
        SET status = 'needs_attention',
            lease_owner = NULL,
            lease_expires_at = NULL,
            last_error_code = $3,
            updated_at = now()
      WHERE id = $1 AND status = 'running' AND lease_owner = $2`,
    [lease.operationId, lease.leaseOwner, errorCode],
  );
  if (result.rowCount !== 1) throw new Error('business_sync_operation_lease_lost');
}

export async function cancelBusinessSyncOperation(
  db: BusinessSyncQueryable,
  lease: BusinessSyncLease,
  errorCode: string,
): Promise<void> {
  const safeCode = /^[A-Z0-9_]{1,64}$/.test(errorCode) ? errorCode : 'sync_cancelled';
  const result = await db.query(
    `UPDATE app.business_sync_operations
        SET status = 'cancelled',
            lease_owner = NULL,
            lease_expires_at = NULL,
            last_error_code = $3,
            updated_at = now()
      WHERE id = $1 AND status = 'running' AND lease_owner = $2`,
    [lease.operationId, lease.leaseOwner, safeCode],
  );
  if (result.rowCount !== 1) throw new Error('business_sync_operation_lease_lost');
}
