-- Keep the manual-review dashboard count index-only and focused on exceptional rows.
BEGIN;

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_manual_review
  ON public.platform_communication_dispatch_queue
     (provider_reconcile_manual_review_at, created_at, id)
  WHERE status = 'completed'
    AND provider_reconcile_manual_review_at IS NOT NULL;

COMMENT ON INDEX public.idx_platform_communication_queue_manual_review IS
  'Partial index for super-admin manual-review monitoring; excludes normal completed communications.';

COMMIT;
