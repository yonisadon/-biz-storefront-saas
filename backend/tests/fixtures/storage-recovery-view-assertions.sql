-- Disposable assertions for the normalized Shared/Dedicated storage recovery view.
-- This verifies Registry assignment/readiness reporting only; it intentionally does
-- not claim to inspect physical databases on primary or remote PostgreSQL servers.
BEGIN;

DO $assertions$
DECLARE
  v_shared_a uuid := gen_random_uuid();
  v_shared_b uuid := gen_random_uuid();
  v_dedicated_primary uuid := gen_random_uuid();
  v_dedicated_secondary uuid := gen_random_uuid();
  v_disabled uuid := gen_random_uuid();
  v_not_ready uuid := gen_random_uuid();
  v_legacy uuid := gen_random_uuid();
  v_missing uuid := gen_random_uuid();

  v_shared_target uuid;
  v_primary_target uuid;
  v_secondary_target uuid;
  v_disabled_target uuid;
  v_not_ready_target uuid;

  v_operation uuid;
  v_database_name text;
  v_status text;
  v_server text;
  v_mode text;
  v_target uuid;
  v_source text;
BEGIN
  UPDATE app.storage_servers SET enabled = true WHERE server_id = 'primary';

  INSERT INTO app.storage_servers
    (server_id, display_name, provider, secret_reference, enabled)
  VALUES
    ('recovery_secondary', 'Recovery fixture secondary', 'fixture',
     'env:RECOVERY_SECONDARY_ADMIN_DATABASE_URL', true),
    ('recovery_disabled', 'Recovery fixture disabled', 'fixture',
     'env:RECOVERY_DISABLED_ADMIN_DATABASE_URL', true);

  INSERT INTO public.businesses (id, slug, name, status)
  VALUES
    (v_shared_a, 'recovery-shared-a-' || substring(replace(v_shared_a::text, '-', '') FROM 1 FOR 8), 'Recovery Shared A', 'active'),
    (v_shared_b, 'recovery-shared-b-' || substring(replace(v_shared_b::text, '-', '') FROM 1 FOR 8), 'Recovery Shared B', 'active'),
    (v_dedicated_primary, 'recovery-dedicated-p-' || substring(replace(v_dedicated_primary::text, '-', '') FROM 1 FOR 8), 'Recovery Dedicated Primary', 'active'),
    (v_dedicated_secondary, 'recovery-dedicated-s-' || substring(replace(v_dedicated_secondary::text, '-', '') FROM 1 FOR 8), 'Recovery Dedicated Secondary', 'active'),
    (v_disabled, 'recovery-disabled-' || substring(replace(v_disabled::text, '-', '') FROM 1 FOR 8), 'Recovery Disabled Server', 'active'),
    (v_not_ready, 'recovery-not-ready-' || substring(replace(v_not_ready::text, '-', '') FROM 1 FOR 8), 'Recovery Target Not Ready', 'active'),
    (v_legacy, 'recovery-legacy-' || substring(replace(v_legacy::text, '-', '') FROM 1 FOR 8), 'Recovery Legacy Mapping', 'active'),
    (v_missing, 'recovery-missing-' || substring(replace(v_missing::text, '-', '') FROM 1 FOR 8), 'Recovery Missing Mapping', 'active');

  INSERT INTO app.storage_targets
    (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
  VALUES
    ('primary', 'btime_shared_recovery_fixture', 'shared', 'ready', 'fixture', now())
  RETURNING target_id INTO v_shared_target;

  v_database_name := 'biz_' || substring(replace(v_dedicated_primary::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_targets
    (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
  VALUES ('primary', v_database_name, 'dedicated', 'ready', 'fixture', now())
  RETURNING target_id INTO v_primary_target;

  v_database_name := 'biz_' || substring(replace(v_dedicated_secondary::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_targets
    (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
  VALUES ('recovery_secondary', v_database_name, 'dedicated', 'ready', 'fixture', now())
  RETURNING target_id INTO v_secondary_target;

  v_database_name := 'biz_' || substring(replace(v_disabled::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_targets
    (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
  VALUES ('recovery_disabled', v_database_name, 'dedicated', 'ready', 'fixture', now())
  RETURNING target_id INTO v_disabled_target;

  v_database_name := 'biz_' || substring(replace(v_not_ready::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_targets
    (server_id, database_name, storage_mode, lifecycle_state, schema_version, readiness_verified_at)
  VALUES ('recovery_secondary', v_database_name, 'dedicated', 'ready', 'fixture', now())
  RETURNING target_id INTO v_not_ready_target;

  -- Shared tenants share one physical target, but each has its own immutable
  -- provisioning operation and logical assignment.
  INSERT INTO app.storage_operations
    (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
  VALUES
    ('provision', v_shared_a, 'recovery-view-shared-a-' || replace(v_shared_a::text, '-', ''),
     jsonb_build_object('environment', 'test', 'server_id', 'primary', 'target_id', v_shared_target::text,
       'database_name', 'btime_shared_recovery_fixture', 'storage_mode', 'shared', 'schema_version', 'fixture'),
     'succeeded', 'fixture')
  RETURNING operation_id INTO v_operation;
  INSERT INTO app.tenant_storage_assignments
    (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
  VALUES (v_shared_a, v_shared_target, 'shared', 'fixture', v_operation);

  INSERT INTO app.storage_operations
    (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
  VALUES
    ('provision', v_shared_b, 'recovery-view-shared-b-' || replace(v_shared_b::text, '-', ''),
     jsonb_build_object('environment', 'test', 'server_id', 'primary', 'target_id', v_shared_target::text,
       'database_name', 'btime_shared_recovery_fixture', 'storage_mode', 'shared', 'schema_version', 'fixture'),
     'succeeded', 'fixture')
  RETURNING operation_id INTO v_operation;
  INSERT INTO app.tenant_storage_assignments
    (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
  VALUES (v_shared_b, v_shared_target, 'shared', 'fixture', v_operation);

  v_database_name := 'biz_' || substring(replace(v_dedicated_primary::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_operations
    (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
  VALUES
    ('provision', v_dedicated_primary, 'recovery-view-primary-' || replace(v_dedicated_primary::text, '-', ''),
     jsonb_build_object('environment', 'test', 'server_id', 'primary', 'target_id', v_primary_target::text,
       'database_name', v_database_name, 'storage_mode', 'dedicated', 'schema_version', 'fixture'),
     'succeeded', 'fixture')
  RETURNING operation_id INTO v_operation;
  INSERT INTO app.tenant_storage_assignments
    (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
  VALUES (v_dedicated_primary, v_primary_target, 'dedicated', 'fixture', v_operation);

  v_database_name := 'biz_' || substring(replace(v_dedicated_secondary::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_operations
    (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
  VALUES
    ('provision', v_dedicated_secondary, 'recovery-view-secondary-' || replace(v_dedicated_secondary::text, '-', ''),
     jsonb_build_object('environment', 'test', 'server_id', 'recovery_secondary', 'target_id', v_secondary_target::text,
       'database_name', v_database_name, 'storage_mode', 'dedicated', 'schema_version', 'fixture'),
     'succeeded', 'fixture')
  RETURNING operation_id INTO v_operation;
  INSERT INTO app.tenant_storage_assignments
    (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
  VALUES (v_dedicated_secondary, v_secondary_target, 'dedicated', 'fixture', v_operation);

  v_database_name := 'biz_' || substring(replace(v_disabled::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_operations
    (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
  VALUES
    ('provision', v_disabled, 'recovery-view-disabled-' || replace(v_disabled::text, '-', ''),
     jsonb_build_object('environment', 'test', 'server_id', 'recovery_disabled', 'target_id', v_disabled_target::text,
       'database_name', v_database_name, 'storage_mode', 'dedicated', 'schema_version', 'fixture'),
     'succeeded', 'fixture')
  RETURNING operation_id INTO v_operation;
  INSERT INTO app.tenant_storage_assignments
    (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
  VALUES (v_disabled, v_disabled_target, 'dedicated', 'fixture', v_operation);

  v_database_name := 'biz_' || substring(replace(v_not_ready::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.storage_operations
    (operation_type, tenant_id, idempotency_key, target_snapshot, status, requested_by)
  VALUES
    ('provision', v_not_ready, 'recovery-view-not-ready-' || replace(v_not_ready::text, '-', ''),
     jsonb_build_object('environment', 'test', 'server_id', 'recovery_secondary', 'target_id', v_not_ready_target::text,
       'database_name', v_database_name, 'storage_mode', 'dedicated', 'schema_version', 'fixture'),
     'succeeded', 'fixture')
  RETURNING operation_id INTO v_operation;
  INSERT INTO app.tenant_storage_assignments
    (tenant_id, target_id, storage_mode, assigned_by, last_operation_id)
  VALUES (v_not_ready, v_not_ready_target, 'dedicated', 'fixture', v_operation);

  UPDATE app.storage_servers SET enabled = false WHERE server_id = 'recovery_disabled';
  UPDATE app.storage_targets
     SET lifecycle_state = 'error', readiness_verified_at = NULL, readiness_error = 'fixture target not ready'
   WHERE target_id = v_not_ready_target;

  -- A legacy-only mapping is reported as legacy, never as physically present/missing.
  v_database_name := 'biz_' || substring(replace(v_legacy::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.tenant_databases (tenant_id, database_name)
  VALUES (v_legacy, v_database_name);

  SELECT mapping_status, server_id, storage_mode, target_id, mapping_source
    INTO v_status, v_server, v_mode, v_target, v_source
    FROM app.v_tenant_storage_recovery WHERE tenant_id = v_shared_a;
  IF v_status <> 'mapped' OR v_server <> 'primary' OR v_mode <> 'shared'
     OR v_target IS DISTINCT FROM v_shared_target OR v_source <> 'normalized' THEN
    RAISE EXCEPTION 'Shared assignment was not reported as mapped: %, %, %, %, %',
      v_status, v_server, v_mode, v_target, v_source;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_shared_b AND mapping_status = 'mapped' AND target_id = v_shared_target
  ) THEN
    RAISE EXCEPTION 'second Shared tenant did not resolve to the same physical target';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_dedicated_primary AND mapping_status = 'mapped'
       AND server_id = 'primary' AND storage_mode = 'dedicated'
  ) THEN
    RAISE EXCEPTION 'Dedicated primary assignment was not reported as mapped';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_dedicated_secondary AND mapping_status = 'mapped'
       AND server_id = 'recovery_secondary' AND storage_mode = 'dedicated'
  ) THEN
    RAISE EXCEPTION 'Dedicated secondary-server assignment was falsely reported missing';
  END IF;

  -- The legacy table implicitly routes to primary; retaining such a row for a
  -- secondary-server assignment is a stale/conflicting mapping even if the DB
  -- name happens to be identical.
  v_database_name := 'biz_' || substring(replace(v_dedicated_secondary::text, '-', '') FROM 1 FOR 24);
  INSERT INTO app.tenant_databases (tenant_id, database_name)
  VALUES (v_dedicated_secondary, v_database_name);
  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_dedicated_secondary AND mapping_status = 'legacy_mapping_mismatch'
  ) THEN
    RAISE EXCEPTION 'stale primary legacy mapping was not flagged for a secondary-server assignment';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_disabled AND mapping_status = 'server_disabled'
  ) THEN
    RAISE EXCEPTION 'disabled storage server state was not exposed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_not_ready AND mapping_status = 'target_not_ready'
  ) THEN
    RAISE EXCEPTION 'unready storage target state was not exposed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_legacy AND mapping_status = 'legacy_mapping'
       AND mapping_source = 'legacy' AND server_id = 'primary'
  ) THEN
    RAISE EXCEPTION 'legacy fallback mapping was not identified as legacy';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.v_tenant_storage_recovery
     WHERE tenant_id = v_missing AND mapping_status = 'missing_mapping'
  ) THEN
    RAISE EXCEPTION 'business without any mapping was not reported as missing_mapping';
  END IF;
END
$assertions$;

ROLLBACK;
