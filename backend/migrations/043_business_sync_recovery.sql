BEGIN;

CREATE TABLE IF NOT EXISTS app.business_sync_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  operation_type text NOT NULL
    CHECK (operation_type IN ('business_status', 'business_profile', 'business_domain')),
  resource_key text NOT NULL,
  desired_state jsonb NOT NULL
    CHECK (jsonb_typeof(desired_state) = 'object'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'needs_attention', 'completed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code text,
  lease_owner text,
  lease_expires_at timestamptz,
  requested_by text NOT NULL DEFAULT 'system',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

-- Keep re-application safe if the initial table definition predates lease support.
ALTER TABLE app.business_sync_operations
  ADD COLUMN IF NOT EXISTS lease_owner text,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;

ALTER TABLE app.business_sync_operations
  DROP CONSTRAINT IF EXISTS business_sync_operations_status_check;
ALTER TABLE app.business_sync_operations
  ADD CONSTRAINT business_sync_operations_status_check
  CHECK (status IN ('pending', 'running', 'needs_attention', 'completed', 'cancelled'));

DO $lease_check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'business_sync_operations_lease_consistency'
       AND conrelid = 'app.business_sync_operations'::regclass
  ) THEN
    ALTER TABLE app.business_sync_operations
      ADD CONSTRAINT business_sync_operations_lease_consistency
      CHECK ((status = 'running') = (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL));
  END IF;
END
$lease_check$;

CREATE INDEX IF NOT EXISTS idx_business_sync_operations_recovery
  ON app.business_sync_operations (status, created_at)
  WHERE status IN ('pending', 'running', 'needs_attention');

CREATE INDEX IF NOT EXISTS idx_business_sync_operations_tenant_history
  ON app.business_sync_operations (tenant_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_business_sync_operations_one_open_resource
  ON app.business_sync_operations (tenant_id, resource_key)
  WHERE status IN ('pending', 'running', 'needs_attention');

CREATE INDEX IF NOT EXISTS idx_business_sync_operations_expired_lease
  ON app.business_sync_operations (lease_expires_at)
  WHERE status = 'running';

CREATE OR REPLACE FUNCTION app.prevent_business_sync_operation_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.operation_type IS DISTINCT FROM OLD.operation_type
     OR NEW.resource_key IS DISTINCT FROM OLD.resource_key
     OR NEW.desired_state IS DISTINCT FROM OLD.desired_state
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'business sync operation identity and desired state are immutable'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS business_sync_operations_identity_immutable
  ON app.business_sync_operations;
CREATE TRIGGER business_sync_operations_identity_immutable
BEFORE UPDATE ON app.business_sync_operations
FOR EACH ROW
EXECUTE FUNCTION app.prevent_business_sync_operation_identity_mutation();

CREATE OR REPLACE VIEW app.v_tenant_storage_recovery AS
SELECT
  b.id AS tenant_id,
  b.slug,
  b.status::text AS business_status,
  td.database_name,
  ('biz_' || substring(replace(b.id::text, '-', '') FROM 1 FOR 24)) AS expected_database_name,
  CASE
    WHEN td.tenant_id IS NULL THEN 'missing_mapping'
    WHEN td.database_name <> ('biz_' || substring(replace(b.id::text, '-', '') FROM 1 FOR 24))
      THEN 'invalid_database_name'
    WHEN NOT EXISTS (SELECT 1 FROM pg_database p WHERE p.datname = td.database_name)
      THEN 'database_missing'
    ELSE 'mapped'
  END AS mapping_status
FROM public.businesses b
LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id

UNION ALL

SELECT
  td.tenant_id,
  NULL::text AS slug,
  NULL::text AS business_status,
  td.database_name,
  NULL::text AS expected_database_name,
  CASE
    WHEN EXISTS (SELECT 1 FROM pg_database p WHERE p.datname = td.database_name)
      THEN 'orphan_mapping'
    ELSE 'orphan_mapping_database_missing'
  END AS mapping_status
FROM app.tenant_databases td
LEFT JOIN public.businesses b ON b.id = td.tenant_id
WHERE b.id IS NULL;

CREATE OR REPLACE VIEW app.v_business_sync_recovery AS
SELECT
  id,
  tenant_id,
  operation_type,
  resource_key,
  desired_state,
  status,
  attempts,
  last_error_code,
  requested_by,
  created_at,
  updated_at
FROM app.business_sync_operations
WHERE status IN ('pending', 'needs_attention')
   OR (status = 'running' AND lease_expires_at <= now());

REVOKE ALL ON TABLE app.business_sync_operations FROM PUBLIC, app_runtime, app_superadmin;
GRANT SELECT, INSERT, UPDATE ON TABLE app.business_sync_operations TO app_superadmin;

REVOKE ALL ON TABLE app.v_tenant_storage_recovery, app.v_business_sync_recovery
  FROM PUBLIC, app_runtime, app_superadmin;
GRANT SELECT ON app.v_tenant_storage_recovery, app.v_business_sync_recovery TO app_superadmin;

COMMIT;
