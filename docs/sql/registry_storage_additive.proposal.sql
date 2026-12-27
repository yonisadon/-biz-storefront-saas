-- REVIEW ONLY — DO NOT EXECUTE AS A SHARED-STORAGE MIGRATION.
-- This file is a historical compatibility sketch, NOT an executable upgrade path.
-- It intentionally preserves constraints that prevent Shared mappings.
-- Replace it with a separately reviewed DDL contract before implementation.
-- Does not enable shared storage. Existing unique database_name constraint
-- remains in place until a separately reviewed cutover migration.
BEGIN;
ALTER TABLE app.tenant_databases
  ADD COLUMN IF NOT EXISTS storage_server_id text,
  ADD COLUMN IF NOT EXISTS storage_mode text;
-- Legacy rows remain NULL/NULL and resolve to primary/dedicated.
-- Explicit mappings must contain both fields.
DO $proposal$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'app.tenant_databases'::regclass
       AND conname = 'tenant_databases_storage_pair_check'
  ) THEN
    ALTER TABLE app.tenant_databases
      ADD CONSTRAINT tenant_databases_storage_pair_check
      CHECK (
        (storage_server_id IS NULL AND storage_mode IS NULL)
        OR
        (storage_server_id IS NOT NULL AND storage_mode IS NOT NULL
          AND storage_server_id ~ '^[a-z][a-z0-9_-]{0,62}$'
          AND storage_mode IN ('dedicated', 'shared'))
      );
  END IF;
END
$proposal$;
-- Existing database_name CHECK and UNIQUE are intentionally unchanged.
-- Shared mappings cannot be inserted until a later migration replaces
-- those constraints and all runtime consumers support shared storage.
COMMIT;
