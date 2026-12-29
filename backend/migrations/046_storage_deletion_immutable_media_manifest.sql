-- Require new storage deletion operations to capture their complete media
-- manifest inside the already-immutable target_snapshot before destructive work.
--
-- NOT VALID preserves any pre-existing legacy delete operations for explicit
-- manual reconciliation, while enforcing the contract for every new/updated row.
BEGIN;

DO $manifest_check$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'storage_operation_delete_media_manifest_check'
       AND conrelid = 'app.storage_operations'::regclass
  ) THEN
    ALTER TABLE app.storage_operations
      ADD CONSTRAINT storage_operation_delete_media_manifest_check
      CHECK (
        operation_type <> 'delete'
        OR (
          target_snapshot ? 'media_manifest'
          AND jsonb_typeof(target_snapshot->'media_manifest') = 'array'
        )
      ) NOT VALID;
  END IF;
END
$manifest_check$;

COMMENT ON CONSTRAINT storage_operation_delete_media_manifest_check
  ON app.storage_operations IS
  'Every new delete operation must freeze its media manifest inside immutable target_snapshot before external objects or tenant data are removed. Existing legacy rows are left NOT VALID for explicit reconciliation.';

COMMIT;
