-- Disposable PostgreSQL assertions for docs/sql/registry_storage_contract.proposal.sql.
-- This fixture is used only by the Registry migration smoke workflow.
-- It must never be pointed at a persistent or Production database.

INSERT INTO public.businesses (id, slug, name)
VALUES
  ('10000000-0000-0000-0000-000000000010', 'storage-shared-a', 'Storage Shared A'),
  ('11000000-0000-0000-0000-000000000011', 'storage-shared-b', 'Storage Shared B'),
  ('12000000-0000-0000-0000-000000000012', 'storage-dedicated-a', 'Storage Dedicated A'),
  ('13000000-0000-0000-0000-000000000013', 'storage-dedicated-b', 'Storage Dedicated B')
ON CONFLICT (id) DO NOTHING;

-- Legacy mapping was seeded by the workflow before applying the proposal.
-- It must be backfilled as Dedicated on primary without being rewritten or marked ready.

DO $legacy$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM app.tenant_storage_assignments a
    JOIN app.storage_targets t ON t.target_id = a.target_id
    JOIN app.storage_servers s ON s.server_id = t.server_id
    WHERE a.tenant_id = '00000000-0000-0000-0000-000000000001'
      AND a.storage_mode = 'dedicated'
      AND t.database_name = 'biz_000000000000000000000000'
      AND t.lifecycle_state = 'provisioning'
      AND s.server_id = 'primary'
      AND s.enabled = false
  ) THEN
    RAISE EXCEPTION 'legacy tenant was not safely backfilled as unready Dedicated on primary';
  END IF;
END
$legacy$;

INSERT INTO app.storage_servers (server_id, display_name, provider, secret_reference, enabled)
VALUES
  ('shared-test', 'Disposable Shared Test', 'test', 'env:TEST_SHARED_DATABASE_URL', true),
  ('dedicated-test', 'Disposable Dedicated Test', 'test', 'env:TEST_DEDICATED_DATABASE_URL', true)
ON CONFLICT (server_id) DO NOTHING;

INSERT INTO app.storage_targets
  (server_id, database_name, storage_mode, is_default_shared, lifecycle_state, schema_version, readiness_verified_at)
VALUES
  ('shared-test', 'btime_shared', 'shared', true, 'ready', 'test-schema-1', now()),
  ('dedicated-test', 'biz_120000000000000000000000', 'dedicated', false, 'ready', 'test-schema-1', now()),
  ('dedicated-test', 'biz_130000000000000000000000', 'dedicated', false, 'ready', 'test-schema-1', now()),
  ('shared-test', 'btime_shared_archive', 'shared', false, 'ready', 'test-schema-1', now())
ON CONFLICT (server_id, database_name) DO NOTHING;

-- Every new assignment is linked to an immutable provision operation.
INSERT INTO app.storage_operations
  (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
SELECT 'provision', b.id, 'registry-contract-provision-' || b.slug,
       jsonb_build_object(
         'environment', 'ci', 'server_id', 'shared-test',
         'target_id', t.target_id::text, 'database_name', t.database_name,
         'storage_mode', 'shared', 'schema_version', t.schema_version
       ),
       'running', 'registry-contract-smoke'
  FROM public.businesses b
  CROSS JOIN app.storage_targets t
 WHERE b.id IN (
   '10000000-0000-0000-0000-000000000010',
   '11000000-0000-0000-0000-000000000011'
 )
   AND t.server_id = 'shared-test'
   AND t.database_name = 'btime_shared'
ON CONFLICT (idempotency_key) DO NOTHING;

-- Multiple logical tenants may share one physical Shared target.
INSERT INTO app.tenant_storage_assignments
  (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
SELECT b.id, t.target_id, 'shared', 'registry-contract-smoke', o.operation_id
FROM public.businesses b
JOIN app.storage_targets t
  ON t.server_id = 'shared-test'
 AND t.database_name = 'btime_shared'
JOIN app.storage_operations o
  ON o.tenant_id = b.id
 AND o.idempotency_key = 'registry-contract-provision-' || b.slug
WHERE b.id IN (
  '10000000-0000-0000-0000-000000000010',
  '11000000-0000-0000-0000-000000000011'
)
ON CONFLICT (tenant_id) DO NOTHING;

DO $shared$
BEGIN
  IF (SELECT count(*) FROM app.tenant_storage_assignments a
      JOIN app.storage_targets t ON t.target_id = a.target_id
      WHERE t.server_id = 'shared-test' AND t.database_name = 'btime_shared'
        AND a.tenant_id IN (
          '10000000-0000-0000-0000-000000000010',
          '11000000-0000-0000-0000-000000000011'
        )) <> 2 THEN
    RAISE EXCEPTION 'two tenants could not be assigned to one Shared target';
  END IF;
END
$shared$;

-- Moving a tenant requires a move operation whose immutable source and target
-- snapshots match the old and new physical assignments.
INSERT INTO app.storage_targets
  (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
VALUES ('shared-test', 'btime_shared_move_target', 'shared', 'ready', 'test-schema-1', now())
ON CONFLICT (server_id, database_name) DO NOTHING;

INSERT INTO app.storage_operations
  (operation_type, tenant_id, idempotency_key, source_snapshot, target_snapshot, status, requested_by)
SELECT 'move', '10000000-0000-0000-0000-000000000010',
       'registry-contract-move-shared-010',
       jsonb_build_object(
         'environment', 'ci', 'server_id', old_target.server_id,
         'target_id', old_target.target_id::text, 'database_name', old_target.database_name,
         'storage_mode', old_target.storage_mode, 'schema_version', old_target.schema_version
       ),
       jsonb_build_object(
         'environment', 'ci', 'server_id', new_target.server_id,
         'target_id', new_target.target_id::text, 'database_name', new_target.database_name,
         'storage_mode', new_target.storage_mode, 'schema_version', new_target.schema_version
       ),
       'running', 'registry-contract-smoke'
  FROM app.tenant_storage_assignments a
  JOIN app.storage_targets old_target ON old_target.target_id = a.target_id
  JOIN app.storage_targets new_target
    ON new_target.server_id = 'shared-test'
   AND new_target.database_name = 'btime_shared_move_target'
 WHERE a.tenant_id = '10000000-0000-0000-0000-000000000010'
ON CONFLICT (idempotency_key) DO NOTHING;

UPDATE app.tenant_storage_assignments
   SET target_id = (
         SELECT target_id FROM app.storage_targets
          WHERE server_id = 'shared-test' AND database_name = 'btime_shared_move_target'
       ),
       last_operation_id = (
         SELECT operation_id FROM app.storage_operations
          WHERE idempotency_key = 'registry-contract-move-shared-010'
       )
 WHERE tenant_id = '10000000-0000-0000-0000-000000000010';

DO $move$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.tenant_storage_assignments a
    JOIN app.storage_targets t ON t.target_id = a.target_id
    WHERE a.tenant_id = '10000000-0000-0000-0000-000000000010'
      AND t.database_name = 'btime_shared_move_target'
      AND a.last_operation_id = (
        SELECT operation_id FROM app.storage_operations
         WHERE idempotency_key = 'registry-contract-move-shared-010'
      )
  ) THEN
    RAISE EXCEPTION 'valid move operation did not update tenant storage assignment';
  END IF;
END
$move$;

-- Dedicated provisioning also records the exact tenant-derived DB identity.
INSERT INTO app.storage_operations
  (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
SELECT 'provision', '12000000-0000-0000-0000-000000000012',
       'registry-contract-provision-dedicated-012',
       jsonb_build_object(
         'environment', 'ci', 'server_id', t.server_id,
         'target_id', t.target_id::text, 'database_name', t.database_name,
         'storage_mode', 'dedicated', 'schema_version', t.schema_version
       ),
       'running', 'registry-contract-smoke'
  FROM app.storage_targets t
 WHERE t.server_id = 'dedicated-test'
   AND t.database_name = 'biz_120000000000000000000000'
ON CONFLICT (idempotency_key) DO NOTHING;

-- Dedicated target accepts one tenant only.
INSERT INTO app.tenant_storage_assignments
  (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
SELECT '12000000-0000-0000-0000-000000000012', t.target_id, 'dedicated',
       'registry-contract-smoke', o.operation_id
FROM app.storage_targets t
JOIN app.storage_operations o
  ON o.idempotency_key = 'registry-contract-provision-dedicated-012'
WHERE t.server_id = 'dedicated-test'
  AND t.database_name = 'biz_120000000000000000000000'
ON CONFLICT (tenant_id) DO NOTHING;

DO $dedicated$
DECLARE
  v_target uuid;
BEGIN
  SELECT target_id INTO v_target
  FROM app.storage_targets
  WHERE server_id = 'dedicated-test'
    AND database_name = 'biz_120000000000000000000000';

  BEGIN
    INSERT INTO app.tenant_storage_assignments (tenant_id, target_id, storage_mode, assigned_by)
    VALUES ('13000000-0000-0000-0000-000000000013', v_target, 'dedicated', 'registry-contract-smoke');
    RAISE EXCEPTION 'Dedicated target unexpectedly accepted a second tenant';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Dedicated target unexpectedly accepted a second tenant' THEN RAISE; END IF;
    IF SQLERRM <> 'dedicated_target_does_not_match_tenant_identity' THEN RAISE; END IF;
  END;
END
$dedicated$;

-- New assignments cannot use a provisioning target, even when the server is enabled.
INSERT INTO app.storage_targets
  (server_id, database_name, storage_mode, lifecycle_state)
VALUES ('shared-test', 'btime_shared_unready', 'shared', 'provisioning')
ON CONFLICT (server_id, database_name) DO NOTHING;

INSERT INTO app.storage_operations
  (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
SELECT 'provision', '13000000-0000-0000-0000-000000000013',
       'registry-contract-provision-unready-013',
       jsonb_build_object(
         'environment', 'ci', 'server_id', t.server_id,
         'target_id', t.target_id::text, 'database_name', t.database_name,
         'storage_mode', 'shared', 'schema_version', NULL
       ),
       'running', 'registry-contract-smoke'
  FROM app.storage_targets t
 WHERE t.server_id = 'shared-test' AND t.database_name = 'btime_shared_unready'
ON CONFLICT (idempotency_key) DO NOTHING;

DO $assignment_readiness$
DECLARE
  v_target uuid;
  v_operation uuid;
BEGIN
  SELECT target_id INTO v_target FROM app.storage_targets
   WHERE server_id = 'shared-test' AND database_name = 'btime_shared_unready';
  SELECT operation_id INTO v_operation FROM app.storage_operations
   WHERE idempotency_key = 'registry-contract-provision-unready-013';
  BEGIN
    INSERT INTO app.tenant_storage_assignments
      (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
    VALUES ('13000000-0000-0000-0000-000000000013', v_target, 'shared',
            'registry-contract-smoke', v_operation);
    RAISE EXCEPTION 'new assignment unexpectedly used a provisioning Shared target';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'new assignment unexpectedly used a provisioning Shared target' THEN RAISE; END IF;
    IF SQLERRM <> 'new_tenant_assignment_requires_enabled_server_and_ready_target' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO app.tenant_storage_assignments (tenant_id, target_id, storage_mode, assigned_by)
    VALUES ('13000000-0000-0000-0000-000000000013',
            (SELECT target_id FROM app.storage_targets WHERE server_id = 'shared-test' AND database_name = 'btime_shared'),
            'shared', 'registry-contract-smoke');
    RAISE EXCEPTION 'assignment without an immutable operation unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'assignment without an immutable operation unexpectedly succeeded' THEN RAISE; END IF;
    IF SQLERRM <> 'storage_assignment_requires_immutable_operation' THEN RAISE; END IF;
  END;
END
$assignment_readiness$;

-- Target mode and policy server must match through composite foreign keys.
DO $mode_fk$
DECLARE
  v_shared uuid;
BEGIN
  SELECT target_id INTO v_shared FROM app.storage_targets
  WHERE server_id = 'shared-test' AND database_name = 'btime_shared';

  BEGIN
    INSERT INTO app.tenant_storage_assignments (tenant_id, target_id, storage_mode, assigned_by)
    VALUES ('13000000-0000-0000-0000-000000000013', v_shared, 'dedicated', 'registry-contract-smoke');
    RAISE EXCEPTION 'assignment with mismatched target mode unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'assignment with mismatched target mode unexpectedly succeeded' THEN RAISE; END IF;
    IF SQLERRM <> 'storage_assignment_mode_mismatch' THEN RAISE; END IF;
  END;

  INSERT INTO app.storage_default_policy
    (policy_id, default_server_id, default_mode, default_shared_target_id, updated_by)
  VALUES (1, 'shared-test', 'shared', v_shared, 'registry-contract-smoke')
  ON CONFLICT (policy_id) DO UPDATE
    SET default_server_id = EXCLUDED.default_server_id,
        default_mode = EXCLUDED.default_mode,
        default_shared_target_id = EXCLUDED.default_shared_target_id;

  BEGIN
    UPDATE app.storage_default_policy
       SET default_shared_target_id = (
         SELECT target_id FROM app.storage_targets
          WHERE server_id = 'shared-test' AND database_name = 'btime_shared_archive'
       )
     WHERE policy_id = 1;
    RAISE EXCEPTION 'default policy accepted a Shared target that is not designated as default';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'default policy accepted a Shared target that is not designated as default' THEN RAISE; END IF;
    IF SQLERRM <> 'default_shared_target_must_be_designated_and_ready' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE app.storage_default_policy SET default_server_id = 'primary' WHERE policy_id = 1;
    RAISE EXCEPTION 'default policy accepted a disabled server';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'default policy accepted a disabled server' THEN RAISE; END IF;
    IF SQLERRM <> 'storage_default_server_must_be_enabled' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE app.storage_targets SET is_default_shared = false
     WHERE server_id = 'shared-test' AND database_name = 'btime_shared';
    RAISE EXCEPTION 'active default Shared target unexpectedly lost its designation';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'active default Shared target unexpectedly lost its designation' THEN RAISE; END IF;
    IF SQLERRM <> 'cannot_invalidate_active_default_shared_target_before_policy_change' THEN RAISE; END IF;
  END;

  BEGIN
    UPDATE app.storage_servers SET enabled = false WHERE server_id = 'shared-test';
    RAISE EXCEPTION 'active default storage server unexpectedly became disabled';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'active default storage server unexpectedly became disabled' THEN RAISE; END IF;
    IF SQLERRM <> 'cannot_disable_server_used_by_storage_default_policy' THEN RAISE; END IF;
  END;
END
$mode_fk$;

-- Same database name on different servers is valid; same server/name is not.
DO $server_identity$
BEGIN
  INSERT INTO app.storage_targets
    (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
  VALUES ('dedicated-test', 'btime_shared', 'shared', 'ready', 'test-schema-1', now());

  BEGIN
    INSERT INTO app.storage_targets
      (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
    VALUES ('shared-test', 'btime_shared', 'shared', 'ready', 'test-schema-1', now());
    RAISE EXCEPTION 'duplicate database name on same server unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END
$server_identity$;

-- Operation identity/snapshots are immutable while operational state may change.
INSERT INTO app.storage_operations
  (operation_type, tenant_id, idempotency_key, target_snapshot, status)
VALUES
  ('provision', '10000000-0000-0000-0000-000000000010',
   'registry-contract-smoke-op-1',
   jsonb_build_object(
     'environment', 'ci',
     'server_id', 'shared-test',
     'target_id', (SELECT target_id::text FROM app.storage_targets
                   WHERE server_id = 'shared-test' AND database_name = 'btime_shared'),
     'database_name', 'btime_shared',
     'storage_mode', 'shared',
     'schema_version', 'test-schema-1'
   ),
   'pending')
ON CONFLICT (idempotency_key) DO NOTHING;

DO $operation$
DECLARE
  v_id uuid;
BEGIN
  SELECT operation_id INTO v_id FROM app.storage_operations
  WHERE idempotency_key = 'registry-contract-smoke-op-1';

  UPDATE app.storage_operations SET status = 'running' WHERE operation_id = v_id;

  BEGIN
    UPDATE app.storage_operations
       SET target_snapshot = jsonb_set(target_snapshot, '{database_name}', '"wrong_db"')
     WHERE operation_id = v_id;
    RAISE EXCEPTION 'operation target snapshot unexpectedly changed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'operation target snapshot unexpectedly changed' THEN
      RAISE;
    END IF;
    IF SQLERRM <> 'storage_operation_identity_is_immutable' THEN
      RAISE;
    END IF;
  END;
END
$operation$;



-- A target cannot be marked ready before a schema version and readiness check exist.
DO $readiness$
BEGIN
  BEGIN
    INSERT INTO app.storage_targets
      (server_id, database_name, storage_mode, lifecycle_state, schema_version)
    VALUES ('shared-test', 'btime_shared_unverified', 'shared', 'ready', 'test-schema-1');
    RAISE EXCEPTION 'unverified target unexpectedly entered ready state';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END
$readiness$;

-- Registry ACL contract: runtime can resolve metadata but cannot read secret refs
-- or mutate the catalog/ledger. Super Admin can operate it without DELETE rights.
DO $acl$
BEGIN
  IF NOT has_column_privilege('app_runtime', 'app.storage_servers', 'server_id', 'SELECT')
     OR NOT has_column_privilege('app_runtime', 'app.storage_servers', 'enabled', 'SELECT') THEN
    RAISE EXCEPTION 'runtime cannot read required storage server routing metadata';
  END IF;
  IF has_column_privilege('app_runtime', 'app.storage_servers', 'secret_reference', 'SELECT') THEN
    RAISE EXCEPTION 'runtime must not read storage secret references';
  END IF;
  IF NOT has_table_privilege('app_runtime', 'app.storage_targets', 'SELECT')
     OR NOT has_table_privilege('app_runtime', 'app.tenant_storage_assignments', 'SELECT')
     OR NOT has_table_privilege('app_runtime', 'app.storage_default_policy', 'SELECT') THEN
    RAISE EXCEPTION 'runtime is missing read-only storage routing privileges';
  END IF;
  IF has_table_privilege('app_runtime', 'app.storage_targets', 'INSERT')
     OR has_table_privilege('app_runtime', 'app.tenant_storage_assignments', 'UPDATE')
     OR has_table_privilege('app_runtime', 'app.storage_operations', 'SELECT') THEN
    RAISE EXCEPTION 'runtime has an unexpected storage mutation/audit privilege';
  END IF;
  IF NOT has_table_privilege('app_superadmin', 'app.storage_servers', 'UPDATE')
     OR NOT has_table_privilege('app_superadmin', 'app.storage_targets', 'INSERT')
     OR NOT has_table_privilege('app_superadmin', 'app.tenant_storage_assignments', 'UPDATE')
     OR NOT has_table_privilege('app_superadmin', 'app.storage_operations', 'INSERT')
     OR NOT has_table_privilege('app_superadmin', 'app.storage_operations', 'UPDATE') THEN
    RAISE EXCEPTION 'Super Admin is missing expected storage administration privileges';
  END IF;
  IF has_table_privilege('app_superadmin', 'app.storage_operations', 'DELETE')
     OR has_table_privilege('app_superadmin', 'app.storage_targets', 'DELETE') THEN
    RAISE EXCEPTION 'Super Admin must not have destructive DELETE privilege on storage targets or operation history';
  END IF;
  IF has_function_privilege('app_runtime', 'app.complete_tenant_storage_deletion(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_superadmin', 'app.complete_tenant_storage_deletion(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'only Super Admin may invoke the controlled tenant assignment release function';
  END IF;
END
$acl$;

-- A target's physical identity cannot be rewritten in place.
DO $target_identity$
DECLARE
  v_target uuid;
BEGIN
  SELECT target_id INTO v_target FROM app.storage_targets
  WHERE server_id = 'shared-test' AND database_name = 'btime_shared';
  BEGIN
    UPDATE app.storage_targets SET database_name = 'btime_shared_replaced'
    WHERE target_id = v_target;
    RAISE EXCEPTION 'storage target identity unexpectedly changed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'storage target identity unexpectedly changed' THEN
      RAISE;
    END IF;
    IF SQLERRM <> 'storage_target_identity_is_immutable' THEN
      RAISE;
    END IF;
  END;
END
$target_identity$;

-- Re-applying the proposal is tested by the workflow after this fixture.


-- Keep the disposable contract fixture isolated from later platform integration
-- tests, whose retention workers iterate the legacy tenant_databases registry.
-- Deletion may release an assignment only after the matching target snapshot,
-- approved request and backup attestation are all present.
INSERT INTO app.storage_operations
  (operation_type, tenant_id, idempotency_key, target_snapshot, status, completed_at, requested_by)
SELECT 'delete', '00000000-0000-0000-0000-000000000001',
       'registry-contract-delete-legacy-001',
       jsonb_build_object(
         'environment', 'ci', 'server_id', t.server_id,
         'target_id', t.target_id::text, 'database_name', t.database_name,
         'storage_mode', 'dedicated', 'schema_version', NULL,
         'media_manifest', '[]'::jsonb
       ),
       'succeeded', now(), 'registry-contract-smoke'
  FROM app.storage_targets t
 WHERE t.server_id = 'primary'
   AND t.database_name = 'biz_000000000000000000000000'
ON CONFLICT (idempotency_key) DO NOTHING;

INSERT INTO public.business_deletion_requests
  (id, tenant_id, business_name, business_slug, requested_by_admin, status,
   backup_verified_at, backup_reference, backup_verified_by, storage_operation_id)
SELECT '00000000-0000-0000-0000-000000000099',
       '00000000-0000-0000-0000-000000000001',
       'Storage Legacy Test', 'storage-legacy-test', true, 'approved',
       now(), 'ci-backup-verified', 'registry-smoke', o.operation_id
  FROM app.storage_operations o
 WHERE o.idempotency_key = 'registry-contract-delete-legacy-001'
ON CONFLICT (id) DO NOTHING;

SELECT app.complete_tenant_storage_deletion(
  '00000000-0000-0000-0000-000000000001',
  (SELECT operation_id FROM app.storage_operations
    WHERE idempotency_key = 'registry-contract-delete-legacy-001')
);

DO $delete_release$
BEGIN
  IF EXISTS (
    SELECT 1 FROM app.tenant_storage_assignments
     WHERE tenant_id = '00000000-0000-0000-0000-000000000001'
  ) THEN
    RAISE EXCEPTION 'approved, backup-attested deletion did not release the tenant assignment';
  END IF;
END
$delete_release$;

DELETE FROM public.business_deletion_requests
 WHERE id = '00000000-0000-0000-0000-000000000099';

DELETE FROM app.storage_default_policy WHERE policy_id = 1;
DELETE FROM app.tenant_storage_assignments
WHERE tenant_id IN (
  '00000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000010',
  '11000000-0000-0000-0000-000000000011',
  '12000000-0000-0000-0000-000000000012',
  '13000000-0000-0000-0000-000000000013'
);
DELETE FROM app.storage_operations
WHERE idempotency_key LIKE 'registry-contract-%';
DELETE FROM app.tenant_databases
WHERE tenant_id = '00000000-0000-0000-0000-000000000001';
DELETE FROM app.storage_targets
WHERE server_id IN ('shared-test', 'dedicated-test')
   OR (server_id = 'primary' AND database_name = 'biz_000000000000000000000000');
DELETE FROM app.storage_servers
WHERE server_id IN ('shared-test', 'dedicated-test');
DELETE FROM public.businesses
WHERE id IN (
  '10000000-0000-0000-0000-000000000010',
  '11000000-0000-0000-0000-000000000011',
  '12000000-0000-0000-0000-000000000012',
  '13000000-0000-0000-0000-000000000013'
);

