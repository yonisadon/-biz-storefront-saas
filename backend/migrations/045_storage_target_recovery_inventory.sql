-- Make the Super Admin storage-recovery inventory compatible with normalized
-- Shared/Dedicated assignments and multiple PostgreSQL servers.
--
-- This view reports Registry assignment/readiness state only. PostgreSQL cannot
-- inspect pg_database on a different server through the Registry connection, so
-- the view deliberately does not claim that a remote physical database exists.
BEGIN;

CREATE OR REPLACE VIEW app.v_tenant_storage_recovery AS
SELECT
  b.id AS tenant_id,
  b.slug,
  b.status::text AS business_status,
  COALESCE(st.database_name, td.database_name) AS database_name,
  CASE
    WHEN COALESCE(a.storage_mode, CASE WHEN td.tenant_id IS NOT NULL THEN 'dedicated' END) = 'dedicated'
      THEN 'biz_' || substring(replace(b.id::text, '-', '') FROM 1 FOR 24)
    ELSE NULL
  END AS expected_database_name,
  CASE
    WHEN a.tenant_id IS NULL AND td.tenant_id IS NULL THEN 'missing_mapping'
    WHEN a.tenant_id IS NULL
      AND td.database_name <> ('biz_' || substring(replace(b.id::text, '-', '') FROM 1 FOR 24))
      THEN 'invalid_database_name'
    WHEN a.tenant_id IS NULL THEN 'legacy_mapping'
    WHEN st.target_id IS NULL THEN 'missing_target'
    WHEN ss.server_id IS NULL THEN 'missing_server'
    WHEN a.storage_mode = 'dedicated'
      AND st.database_name <> ('biz_' || substring(replace(b.id::text, '-', '') FROM 1 FOR 24))
      THEN 'invalid_database_name'
    WHEN td.tenant_id IS NOT NULL
      AND (a.storage_mode <> 'dedicated' OR td.database_name <> st.database_name OR st.server_id <> 'primary')
      THEN 'legacy_mapping_mismatch'
    WHEN ss.enabled IS DISTINCT FROM true THEN 'server_disabled'
    WHEN st.lifecycle_state <> 'ready'
      OR st.readiness_verified_at IS NULL
      OR st.schema_version IS NULL
      THEN 'target_not_ready'
    ELSE 'mapped'
  END AS mapping_status,
  COALESCE(st.server_id, CASE WHEN td.tenant_id IS NOT NULL THEN 'primary' END) AS server_id,
  a.target_id,
  COALESCE(a.storage_mode, CASE WHEN td.tenant_id IS NOT NULL THEN 'dedicated' END) AS storage_mode,
  st.lifecycle_state AS target_state,
  ss.enabled AS server_enabled,
  CASE
    WHEN a.tenant_id IS NOT NULL AND td.tenant_id IS NOT NULL THEN 'normalized+legacy'
    WHEN a.tenant_id IS NOT NULL THEN 'normalized'
    WHEN td.tenant_id IS NOT NULL THEN 'legacy'
    ELSE 'missing'
  END AS mapping_source
FROM public.businesses b
LEFT JOIN app.tenant_storage_assignments a ON a.tenant_id = b.id
LEFT JOIN app.storage_targets st ON st.target_id = a.target_id
LEFT JOIN app.tenant_databases td ON td.tenant_id = b.id
LEFT JOIN app.storage_servers ss
  ON ss.server_id = COALESCE(st.server_id, CASE WHEN td.tenant_id IS NOT NULL THEN 'primary' END)

UNION ALL

SELECT
  td.tenant_id,
  NULL::text AS slug,
  NULL::text AS business_status,
  td.database_name,
  NULL::text AS expected_database_name,
  'orphan_mapping'::text AS mapping_status,
  'primary'::text AS server_id,
  NULL::uuid AS target_id,
  'dedicated'::text AS storage_mode,
  NULL::text AS target_state,
  ss.enabled AS server_enabled,
  'legacy_orphan'::text AS mapping_source
FROM app.tenant_databases td
LEFT JOIN public.businesses b ON b.id = td.tenant_id
LEFT JOIN app.storage_servers ss ON ss.server_id = 'primary'
WHERE b.id IS NULL;

COMMENT ON VIEW app.v_tenant_storage_recovery IS
  'Registry-only storage assignment/readiness inventory. It does not verify physical database existence on remote PostgreSQL servers.';

GRANT SELECT ON app.v_tenant_storage_recovery TO app_superadmin;

COMMIT;
