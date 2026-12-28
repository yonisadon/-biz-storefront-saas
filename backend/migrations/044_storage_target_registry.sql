-- Migration 044: normalized storage target registry for Shared and Dedicated.
-- Additive only: legacy tenant_databases rows remain unchanged and are backfilled
-- as unready Dedicated assignments on the existing primary server.
-- This migration does not enable a server, activate Shared, or change signup defaults.

BEGIN;

CREATE TABLE IF NOT EXISTS app.storage_servers (
  server_id text PRIMARY KEY
    CHECK (server_id ~ '^[a-z][a-z0-9_-]{0,62}$'),
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
  provider text,
  secret_reference text NOT NULL CHECK (length(btrim(secret_reference)) BETWEEN 1 AND 255),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON COLUMN app.storage_servers.secret_reference IS
  'Deployment environment variable reference for this server admin connection; never stores a connection string or credential.';

CREATE TABLE IF NOT EXISTS app.storage_targets (
  target_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id text NOT NULL REFERENCES app.storage_servers(server_id) ON DELETE RESTRICT,
  database_name text NOT NULL
    CHECK (database_name = lower(database_name) AND database_name ~ '^[a-z][a-z0-9_]{0,62}$'),
  storage_mode text NOT NULL CHECK (storage_mode IN ('shared', 'dedicated')),
  is_default_shared boolean NOT NULL DEFAULT false,
  lifecycle_state text NOT NULL DEFAULT 'provisioning'
    CHECK (lifecycle_state IN ('provisioning', 'ready', 'disabled', 'deleting', 'error')),
  schema_version text,
  migration_started_at timestamptz,
  readiness_verified_at timestamptz,
  readiness_error text CHECK (readiness_error IS NULL OR length(readiness_error) <= 2000),
  CONSTRAINT storage_target_ready_requires_verification CHECK (
    lifecycle_state <> 'ready' OR (readiness_verified_at IS NOT NULL AND schema_version IS NOT NULL)
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT storage_target_default_shared_mode_check CHECK (storage_mode = 'shared' OR NOT is_default_shared),
  CONSTRAINT storage_target_database_name_by_mode CHECK (
    (storage_mode = 'dedicated' AND database_name ~ '^biz_[a-f0-9]{24}$')
    OR
    (storage_mode = 'shared' AND database_name ~ '^btime_shared(_[a-z0-9]+)*$')
  ),
  CONSTRAINT storage_targets_server_database_unique UNIQUE (server_id, database_name),
  CONSTRAINT storage_targets_id_mode_unique UNIQUE (target_id, storage_mode),
  CONSTRAINT storage_targets_id_server_mode_unique UNIQUE (target_id, server_id, storage_mode)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_storage_targets_one_default_shared_per_server
  ON app.storage_targets(server_id)
  WHERE storage_mode = 'shared' AND is_default_shared;

CREATE TABLE IF NOT EXISTS app.tenant_storage_assignments (
  tenant_id uuid PRIMARY KEY
    REFERENCES public.businesses(id) ON DELETE RESTRICT,
  target_id uuid NOT NULL,
  storage_mode text NOT NULL CHECK (storage_mode IN ('shared', 'dedicated')),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by text,
  CONSTRAINT tenant_storage_assignment_target_mode_fk
    FOREIGN KEY (target_id, storage_mode)
    REFERENCES app.storage_targets(target_id, storage_mode)
    ON DELETE RESTRICT
);

-- A Shared target may have many tenant assignments. A Dedicated target may have one.
CREATE UNIQUE INDEX IF NOT EXISTS uq_storage_assignment_dedicated_target
  ON app.tenant_storage_assignments(target_id)
  WHERE storage_mode = 'dedicated';
CREATE INDEX IF NOT EXISTS idx_storage_assignment_target
  ON app.tenant_storage_assignments(target_id, tenant_id);

CREATE TABLE IF NOT EXISTS app.storage_default_policy (
  policy_id smallint PRIMARY KEY DEFAULT 1 CHECK (policy_id = 1),
  default_server_id text NOT NULL
    REFERENCES app.storage_servers(server_id) ON DELETE RESTRICT,
  default_mode text NOT NULL CHECK (default_mode IN ('shared', 'dedicated')),
  default_shared_target_id uuid,
  default_shared_target_mode text NOT NULL DEFAULT 'shared'
    CHECK (default_shared_target_mode = 'shared'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  CONSTRAINT storage_default_shared_target_fk
    FOREIGN KEY (default_shared_target_id, default_server_id, default_shared_target_mode)
    REFERENCES app.storage_targets(target_id, server_id, storage_mode)
    ON DELETE RESTRICT,
  CONSTRAINT storage_default_mode_target_check CHECK (
    (default_mode = 'shared' AND default_shared_target_id IS NOT NULL)
    OR
    (default_mode = 'dedicated' AND default_shared_target_id IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS app.storage_operations (
  operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_type text NOT NULL
    CHECK (operation_type IN ('provision', 'delete', 'move', 'repair')),
  tenant_id uuid, -- retained as an audit identifier even after the business Registry row is removed
  idempotency_key text NOT NULL UNIQUE
    CHECK (length(btrim(idempotency_key)) BETWEEN 8 AND 200),
  source_snapshot jsonb,
  target_snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'waiting', 'succeeded', 'failed', 'cancelled')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lease_owner text,
  lease_expires_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 4000),
  requested_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  CONSTRAINT storage_operation_target_snapshot_object
    CHECK (jsonb_typeof(target_snapshot) = 'object'),
  CONSTRAINT storage_operation_target_snapshot_required
    CHECK (target_snapshot ?& ARRAY['environment', 'server_id', 'target_id', 'database_name', 'storage_mode', 'schema_version']),
  CONSTRAINT storage_operation_source_snapshot_object
    CHECK (source_snapshot IS NULL OR jsonb_typeof(source_snapshot) = 'object')
);
CREATE INDEX IF NOT EXISTS idx_storage_operations_tenant_created
  ON app.storage_operations(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_storage_operations_status_lease
  ON app.storage_operations(status, lease_expires_at)
  WHERE status IN ('pending', 'running', 'waiting', 'failed');

ALTER TABLE app.tenant_storage_assignments
  ADD COLUMN IF NOT EXISTS last_operation_id uuid;

DO $assignment_operation_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'tenant_storage_assignment_operation_fk'
       AND conrelid = 'app.tenant_storage_assignments'::regclass
  ) THEN
    ALTER TABLE app.tenant_storage_assignments
      ADD CONSTRAINT tenant_storage_assignment_operation_fk
      FOREIGN KEY (last_operation_id)
      REFERENCES app.storage_operations(operation_id)
      ON DELETE RESTRICT;
  END IF;
END
$assignment_operation_fk$;


-- Link controlled deletion requests to the immutable physical-target operation.
-- Keep legacy database_name/storage_keys during the compatibility period.
ALTER TABLE public.business_deletion_requests
  ADD COLUMN IF NOT EXISTS storage_operation_id uuid;

DO $deletion_operation_fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'business_deletion_storage_operation_fk'
      AND conrelid = 'public.business_deletion_requests'::regclass
  ) THEN
    ALTER TABLE public.business_deletion_requests
      ADD CONSTRAINT business_deletion_storage_operation_fk
      FOREIGN KEY (storage_operation_id)
      REFERENCES app.storage_operations(operation_id)
      ON DELETE RESTRICT;
  END IF;
END
$deletion_operation_fk$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_business_deletion_storage_operation
  ON public.business_deletion_requests(storage_operation_id)
  WHERE storage_operation_id IS NOT NULL;

-- The target/source identity and idempotency identity are immutable after creation.
CREATE OR REPLACE FUNCTION app.prevent_storage_operation_snapshot_change()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF ROW(NEW.operation_type, NEW.tenant_id, NEW.idempotency_key,
         NEW.source_snapshot, NEW.target_snapshot)
     IS DISTINCT FROM
     ROW(OLD.operation_type, OLD.tenant_id, OLD.idempotency_key,
         OLD.source_snapshot, OLD.target_snapshot) THEN
    RAISE EXCEPTION 'storage_operation_identity_is_immutable';
  END IF;
  RETURN NEW;
END
$function$;

DO $trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_storage_operation_snapshot_immutable'
      AND tgrelid = 'app.storage_operations'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_storage_operation_snapshot_immutable
      BEFORE UPDATE ON app.storage_operations
      FOR EACH ROW EXECUTE FUNCTION app.prevent_storage_operation_snapshot_change();
  END IF;
END
$trigger$;

-- Legacy compatibility bootstrap: every current tenant database is Dedicated
-- on the existing primary server. No existing database is moved or renamed.
-- Imported server/targets remain disabled/provisioning until a separate readiness
-- check verifies the secret reference, physical identity, schema and grants.
INSERT INTO app.storage_servers
  (server_id, display_name, provider, secret_reference, enabled)
VALUES
  ('primary', 'Existing primary PostgreSQL server', 'existing', 'env:DATABASE_ADMIN_URL', false)
ON CONFLICT (server_id) DO NOTHING;

INSERT INTO app.storage_targets
  (server_id, database_name, storage_mode, lifecycle_state)
SELECT 'primary', td.database_name, 'dedicated', 'provisioning'
FROM app.tenant_databases td
ON CONFLICT (server_id, database_name) DO NOTHING;

INSERT INTO app.tenant_storage_assignments
  (tenant_id, target_id, storage_mode, assigned_by)
SELECT td.tenant_id, st.target_id, 'dedicated', 'legacy-backfill'
FROM app.tenant_databases td
JOIN app.storage_targets st
  ON st.server_id = 'primary'
 AND st.database_name = td.database_name
 AND st.storage_mode = 'dedicated'
ON CONFLICT (tenant_id) DO NOTHING;

-- Fail closed if an earlier/partial run left a mapping that disagrees with the
-- legacy registry mapping. Do not silently bless a conflicting assignment.
DO $validate_backfill$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM app.tenant_databases td
    LEFT JOIN app.tenant_storage_assignments a ON a.tenant_id = td.tenant_id
    LEFT JOIN app.storage_targets st ON st.target_id = a.target_id
    WHERE a.tenant_id IS NULL
       OR a.storage_mode <> 'dedicated'
       OR st.server_id <> 'primary'
       OR st.database_name <> td.database_name
       OR st.storage_mode <> 'dedicated'
  ) THEN
    RAISE EXCEPTION 'storage_registry_backfill_mismatch: inspect legacy mappings and assignments before continuing';
  END IF;
END
$validate_backfill$;


-- A physical target is an identity, not a mutable pointer. Relocation creates a
-- new target and changes tenant assignments through a separately audited operation.
CREATE OR REPLACE FUNCTION app.prevent_storage_target_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF ROW(NEW.target_id, NEW.server_id, NEW.database_name, NEW.storage_mode)
     IS DISTINCT FROM
     ROW(OLD.target_id, OLD.server_id, OLD.database_name, OLD.storage_mode) THEN
    RAISE EXCEPTION 'storage_target_identity_is_immutable';
  END IF;
  RETURN NEW;
END
$function$;

DO $target_trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_storage_target_identity_immutable'
      AND tgrelid = 'app.storage_targets'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_storage_target_identity_immutable
      BEFORE UPDATE ON app.storage_targets
      FOR EACH ROW EXECUTE FUNCTION app.prevent_storage_target_identity_change();
  END IF;
END
$target_trigger$;

CREATE OR REPLACE FUNCTION app.prevent_storage_server_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.server_id IS DISTINCT FROM OLD.server_id THEN
    RAISE EXCEPTION 'storage_server_identity_is_immutable';
  END IF;
  RETURN NEW;
END
$function$;

DO $server_trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_storage_server_identity_immutable'
      AND tgrelid = 'app.storage_servers'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_storage_server_identity_immutable
      BEFORE UPDATE ON app.storage_servers
      FOR EACH ROW EXECUTE FUNCTION app.prevent_storage_server_identity_change();
  END IF;
END
$server_trigger$;

-- New tenant assignments must never point to an unready or disabled target.
-- Legacy backfill is the sole exception: it preserves the existing Dedicated mapping
-- while explicitly keeping the imported server disabled and target in provisioning.
CREATE OR REPLACE FUNCTION app.validate_tenant_storage_assignment()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  v_database_name text;
  v_mode text;
  v_target_state text;
  v_schema_version text;
  v_readiness_verified_at timestamptz;
  v_server_enabled boolean;
  v_expected_dedicated_name text;
  v_operation_type text;
  v_operation_tenant uuid;
  v_operation_status text;
  v_target_snapshot jsonb;
  v_source_snapshot jsonb;
  v_source_target_id text;
  v_source_server_id text;
  v_source_database_name text;
  v_source_storage_mode text;
  v_is_infrastructure_admin boolean;
BEGIN
  SELECT t.database_name, t.storage_mode, t.lifecycle_state,
         t.schema_version, t.readiness_verified_at, s.enabled
    INTO v_database_name, v_mode, v_target_state,
         v_schema_version, v_readiness_verified_at, v_server_enabled
    FROM app.storage_targets t
    JOIN app.storage_servers s ON s.server_id = t.server_id
   WHERE t.target_id = NEW.target_id
   FOR SHARE OF t, s;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'storage_target_not_found';
  END IF;

  IF v_mode <> NEW.storage_mode THEN
    RAISE EXCEPTION 'storage_assignment_mode_mismatch';
  END IF;

  v_expected_dedicated_name :=
    'biz_' || substring(replace(NEW.tenant_id::text, '-', '') FROM 1 FOR 24);
  IF NEW.storage_mode = 'dedicated' AND v_database_name <> v_expected_dedicated_name THEN
    RAISE EXCEPTION 'dedicated_target_does_not_match_tenant_identity';
  END IF;

  IF NEW.assigned_by = 'legacy-backfill' THEN
    SELECT rolsuper OR (rolbypassrls AND rolcreatedb AND rolcreaterole)
      INTO v_is_infrastructure_admin
      FROM pg_roles WHERE rolname = current_user;
    IF TG_OP <> 'INSERT' OR v_is_infrastructure_admin IS DISTINCT FROM true
       OR NEW.last_operation_id IS NOT NULL
       OR NEW.storage_mode <> 'dedicated'
       OR v_target_state <> 'provisioning'
       OR v_server_enabled IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'legacy_backfill_must_be_infrastructure_only_unready_dedicated';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.last_operation_id IS NULL THEN
    RAISE EXCEPTION 'storage_assignment_requires_immutable_operation';
  END IF;

  SELECT operation_type, tenant_id, status, target_snapshot, source_snapshot
    INTO v_operation_type, v_operation_tenant, v_operation_status,
         v_target_snapshot, v_source_snapshot
    FROM app.storage_operations
   WHERE operation_id = NEW.last_operation_id
   FOR SHARE;

  IF NOT FOUND
     OR v_operation_tenant IS DISTINCT FROM NEW.tenant_id
     OR v_operation_status NOT IN ('running', 'succeeded')
     OR v_target_snapshot->>'target_id' IS DISTINCT FROM NEW.target_id::text
     OR v_target_snapshot->>'server_id' IS DISTINCT FROM (
       SELECT server_id FROM app.storage_targets WHERE target_id = NEW.target_id
     )
     OR v_target_snapshot->>'database_name' IS DISTINCT FROM v_database_name
     OR v_target_snapshot->>'storage_mode' IS DISTINCT FROM NEW.storage_mode THEN
    RAISE EXCEPTION 'storage_assignment_operation_snapshot_mismatch';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_operation_type <> 'provision' OR v_source_snapshot IS NOT NULL THEN
      RAISE EXCEPTION 'new_storage_assignment_requires_provision_operation';
    END IF;
  ELSE
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'storage_assignment_tenant_identity_is_immutable';
    END IF;
    IF v_operation_type <> 'move' OR v_source_snapshot IS NULL THEN
      RAISE EXCEPTION 'storage_assignment_change_requires_move_operation';
    END IF;

    SELECT t.target_id::text, t.server_id, t.database_name, t.storage_mode
      INTO v_source_target_id, v_source_server_id, v_source_database_name, v_source_storage_mode
      FROM app.tenant_storage_assignments a
      JOIN app.storage_targets t ON t.target_id = a.target_id
     WHERE a.tenant_id = OLD.tenant_id
     FOR SHARE OF t;

    IF v_source_snapshot->>'target_id' IS DISTINCT FROM v_source_target_id
       OR v_source_snapshot->>'server_id' IS DISTINCT FROM v_source_server_id
       OR v_source_snapshot->>'database_name' IS DISTINCT FROM v_source_database_name
       OR v_source_snapshot->>'storage_mode' IS DISTINCT FROM v_source_storage_mode THEN
      RAISE EXCEPTION 'storage_move_source_snapshot_mismatch';
    END IF;
  END IF;

  IF v_server_enabled IS DISTINCT FROM true
     OR v_target_state <> 'ready'
     OR v_schema_version IS NULL
     OR v_readiness_verified_at IS NULL THEN
    RAISE EXCEPTION 'new_tenant_assignment_requires_enabled_server_and_ready_target';
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_validate_tenant_storage_assignment
  ON app.tenant_storage_assignments;
CREATE TRIGGER trg_validate_tenant_storage_assignment
BEFORE INSERT OR UPDATE OF tenant_id, target_id, storage_mode, assigned_by
ON app.tenant_storage_assignments
FOR EACH ROW EXECUTE FUNCTION app.validate_tenant_storage_assignment();

-- The default policy may only point new signups at an enabled server and,
-- for Shared mode, that server's designated, fully-ready Shared target.
CREATE OR REPLACE FUNCTION app.validate_storage_default_policy()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  v_server_enabled boolean;
  v_target_default boolean;
  v_target_state text;
  v_schema_version text;
  v_readiness_verified_at timestamptz;
BEGIN
  SELECT enabled INTO v_server_enabled
    FROM app.storage_servers
   WHERE server_id = NEW.default_server_id
   FOR SHARE;

  IF v_server_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'storage_default_server_must_be_enabled';
  END IF;

  IF NEW.default_mode = 'shared' THEN
    SELECT is_default_shared, lifecycle_state, schema_version, readiness_verified_at
      INTO v_target_default, v_target_state, v_schema_version, v_readiness_verified_at
      FROM app.storage_targets
     WHERE target_id = NEW.default_shared_target_id
       AND server_id = NEW.default_server_id
       AND storage_mode = 'shared'
     FOR SHARE;

    IF NOT FOUND
       OR v_target_default IS DISTINCT FROM true
       OR v_target_state <> 'ready'
       OR v_schema_version IS NULL
       OR v_readiness_verified_at IS NULL THEN
      RAISE EXCEPTION 'default_shared_target_must_be_designated_and_ready';
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_validate_storage_default_policy
  ON app.storage_default_policy;
CREATE TRIGGER trg_validate_storage_default_policy
BEFORE INSERT OR UPDATE OF default_server_id, default_mode, default_shared_target_id
ON app.storage_default_policy
FOR EACH ROW EXECUTE FUNCTION app.validate_storage_default_policy();

-- A target referenced by the active default policy cannot silently lose
-- its default designation or readiness. Switch the policy first.
-- A server that hosts the active signup default cannot be disabled until
-- the default policy has been moved to another enabled server.
CREATE OR REPLACE FUNCTION app.prevent_disabling_storage_default_server()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.enabled IS DISTINCT FROM NEW.enabled
     AND NEW.enabled = false
     AND EXISTS (
       SELECT 1 FROM app.storage_default_policy p
        WHERE p.default_server_id = OLD.server_id
     ) THEN
    RAISE EXCEPTION 'cannot_disable_server_used_by_storage_default_policy';
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_prevent_disabling_storage_default_server
  ON app.storage_servers;
CREATE TRIGGER trg_prevent_disabling_storage_default_server
BEFORE UPDATE OF enabled ON app.storage_servers
FOR EACH ROW EXECUTE FUNCTION app.prevent_disabling_storage_default_server();

CREATE OR REPLACE FUNCTION app.prevent_invalidating_default_shared_target()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1 FROM app.storage_default_policy p
     WHERE p.default_mode = 'shared'
       AND p.default_shared_target_id = OLD.target_id
  ) AND (
       NEW.is_default_shared IS DISTINCT FROM true
       OR NEW.lifecycle_state <> 'ready'
       OR NEW.schema_version IS NULL
       OR NEW.readiness_verified_at IS NULL
  ) THEN
    RAISE EXCEPTION 'cannot_invalidate_active_default_shared_target_before_policy_change';
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_prevent_invalidating_default_shared_target
  ON app.storage_targets;
CREATE TRIGGER trg_prevent_invalidating_default_shared_target
BEFORE UPDATE OF is_default_shared, lifecycle_state, schema_version, readiness_verified_at
ON app.storage_targets
FOR EACH ROW EXECUTE FUNCTION app.prevent_invalidating_default_shared_target();

-- Assignment deletion is a controlled post-cleanup step. The operation snapshot
-- and approved, backup-attested deletion request must match the current assignment.
CREATE OR REPLACE FUNCTION app.complete_tenant_storage_deletion(
  p_tenant_id uuid,
  p_operation_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $function$
DECLARE
  v_operation app.storage_operations%ROWTYPE;
  v_assignment app.tenant_storage_assignments%ROWTYPE;
  v_target app.storage_targets%ROWTYPE;
BEGIN
  SELECT * INTO v_operation
    FROM app.storage_operations
   WHERE operation_id = p_operation_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_operation.operation_type <> 'delete'
     OR v_operation.tenant_id IS DISTINCT FROM p_tenant_id
     OR v_operation.status <> 'succeeded' THEN
    RAISE EXCEPTION 'storage_deletion_operation_not_succeeded_or_mismatched';
  END IF;

  SELECT * INTO v_assignment
    FROM app.tenant_storage_assignments
   WHERE tenant_id = p_tenant_id
   FOR UPDATE;

  -- Idempotent retry after the assignment was already released.
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT * INTO v_target
    FROM app.storage_targets
   WHERE target_id = v_assignment.target_id;

  IF v_operation.target_snapshot->>'target_id' IS DISTINCT FROM v_target.target_id::text
     OR v_operation.target_snapshot->>'server_id' IS DISTINCT FROM v_target.server_id
     OR v_operation.target_snapshot->>'database_name' IS DISTINCT FROM v_target.database_name
     OR v_operation.target_snapshot->>'storage_mode' IS DISTINCT FROM v_assignment.storage_mode THEN
    RAISE EXCEPTION 'storage_deletion_snapshot_does_not_match_assignment';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.business_deletion_requests dr
     WHERE dr.tenant_id = p_tenant_id
       AND dr.storage_operation_id = p_operation_id
       AND dr.status = 'approved'
       AND dr.backup_verified_at IS NOT NULL
       AND dr.backup_reference IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'approved_backup_attested_deletion_request_required';
  END IF;

  DELETE FROM app.tenant_storage_assignments WHERE tenant_id = p_tenant_id;
END
$function$;

REVOKE ALL ON FUNCTION app.complete_tenant_storage_deletion(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.complete_tenant_storage_deletion(uuid, uuid) TO app_superadmin;

-- Do not seed storage_default_policy before a Shared target is ready.
-- The first successfully provisioned Shared target initializes Shared as the
-- default only when no admin policy exists; an explicit admin policy is preserved.
-- Existing tenant assignments are never changed by this bootstrap.
-- No credentials are stored here; secret_reference is only a secret-manager/env key.


-- Least-privilege Registry access:
-- Runtime may resolve assignments and routing metadata, but cannot read secret
-- references or mutate the storage catalog/operation ledger.
GRANT SELECT (server_id, enabled) ON app.storage_servers TO app_runtime;
GRANT SELECT ON app.storage_targets TO app_runtime;
GRANT SELECT ON app.tenant_storage_assignments TO app_runtime;
GRANT SELECT ON app.storage_default_policy TO app_runtime;

-- Super Admin may manage catalog/policy/assignments and advance operation state.
-- No DELETE is granted: physical resources and audit operations are retired through
-- explicit lifecycle transitions, not by deleting Registry history.
GRANT SELECT, INSERT, UPDATE ON app.storage_servers TO app_superadmin;
GRANT SELECT, INSERT, UPDATE ON app.storage_targets TO app_superadmin;
GRANT SELECT, INSERT, UPDATE ON app.tenant_storage_assignments TO app_superadmin;
GRANT SELECT, INSERT, UPDATE ON app.storage_default_policy TO app_superadmin;
GRANT SELECT, INSERT, UPDATE ON app.storage_operations TO app_superadmin;

COMMIT;
