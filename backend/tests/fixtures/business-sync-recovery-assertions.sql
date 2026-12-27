-- Disposable assertions for Registry migration 043 business sync recovery ledger.
-- Run only against the isolated PostgreSQL smoke-test database.
DO $acl$
BEGIN
  IF has_table_privilege('app_runtime', 'app.business_sync_operations', 'SELECT')
     OR has_table_privilege('app_runtime', 'app.business_sync_operations', 'INSERT')
     OR has_table_privilege('app_runtime', 'app.business_sync_operations', 'UPDATE')
     OR has_table_privilege('app_runtime', 'app.v_business_sync_recovery', 'SELECT') THEN
    RAISE EXCEPTION 'app_runtime must not read or mutate Super Admin business sync recovery records';
  END IF;
  IF NOT has_table_privilege('app_superadmin', 'app.business_sync_operations', 'SELECT')
     OR NOT has_table_privilege('app_superadmin', 'app.business_sync_operations', 'INSERT')
     OR NOT has_table_privilege('app_superadmin', 'app.business_sync_operations', 'UPDATE')
     OR NOT has_table_privilege('app_superadmin', 'app.v_business_sync_recovery', 'SELECT')
     OR NOT has_table_privilege('app_superadmin', 'app.v_tenant_storage_recovery', 'SELECT') THEN
    RAISE EXCEPTION 'app_superadmin is missing business/storage recovery visibility or operation privileges';
  END IF;
  IF has_table_privilege('app_superadmin', 'app.business_sync_operations', 'DELETE') THEN
    RAISE EXCEPTION 'business sync recovery history must not be deletable by app_superadmin';
  END IF;
END
$acl$;

INSERT INTO app.business_sync_operations
  (tenant_id, operation_type, resource_key, desired_state, requested_by)
VALUES
  ('00000000-0000-0000-0000-000000000001',
   'business_status', 'business.status',
   jsonb_build_object('status', 'suspended'), 'registry-smoke')
ON CONFLICT DO NOTHING;

DO $ledger$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id
    FROM app.business_sync_operations
   WHERE tenant_id = '00000000-0000-0000-0000-000000000001'
     AND operation_type = 'business_status'
     AND resource_key = 'business.status'
     AND requested_by = 'registry-smoke'
   ORDER BY created_at DESC
   LIMIT 1;

  IF v_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.v_business_sync_recovery WHERE id = v_id AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'pending business sync operation is not visible through recovery view';
  END IF;

  BEGIN
    INSERT INTO app.business_sync_operations
      (tenant_id, operation_type, resource_key, desired_state, requested_by)
    VALUES (
      '00000000-0000-0000-0000-000000000001',
      'business_status', 'business.status',
      jsonb_build_object('status', 'active'), 'registry-smoke-duplicate'
    );
    RAISE EXCEPTION 'second open operation for the same resource unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  UPDATE app.business_sync_operations
     SET status = 'running',
         lease_owner = 'registry-smoke-lease',
         lease_expires_at = now() - interval '1 second',
         attempts = attempts + 1,
         updated_at = now()
   WHERE id = v_id;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_business_sync_recovery
     WHERE id = v_id AND status = 'running'
  ) THEN
    RAISE EXCEPTION 'expired running business sync lease is not visible for recovery';
  END IF;

  BEGIN
    UPDATE app.business_sync_operations SET desired_state = '{"status":"active"}'::jsonb WHERE id = v_id;
    RAISE EXCEPTION 'business sync desired state unexpectedly changed';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'business sync operation identity and desired state are immutable' THEN RAISE; END IF;
  END;

  UPDATE app.business_sync_operations
     SET status = 'completed', completed_at = now(),
         lease_owner = NULL, lease_expires_at = NULL,
         attempts = attempts + 1, updated_at = now()
   WHERE id = v_id;

  IF EXISTS (SELECT 1 FROM app.v_business_sync_recovery WHERE id = v_id) THEN
    RAISE EXCEPTION 'completed business sync operation must leave the recovery view';
  END IF;
END
$ledger$;

DO $mapping$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = '00000000-0000-0000-0000-000000000001'
       AND mapping_status = 'database_missing'
  ) THEN
    RAISE EXCEPTION 'storage recovery view did not expose the missing legacy database mapping';
  END IF;
END
$mapping$;

DELETE FROM app.business_sync_operations
 WHERE tenant_id = '00000000-0000-0000-0000-000000000001'
   AND requested_by = 'registry-smoke';
