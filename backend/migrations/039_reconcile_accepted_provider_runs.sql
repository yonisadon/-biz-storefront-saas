-- Accepted SMS runs can remain non-final if the best-effort delivery webhook is lost.
-- Reuse the bounded reconciliation schedule for both unknown and accepted provider states.
BEGIN;

DROP INDEX IF EXISTS public.idx_platform_communication_queue_unknown_reconciliation;

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_provider_reconciliation
  ON public.platform_communication_dispatch_queue
     (provider_reconcile_after_at, created_at, id)
  WHERE status = 'completed'
    AND provider_status IN ('unknown', 'accepted')
    AND provider_reconcile_after_at IS NOT NULL;

COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_reconcile_attempt_count IS
  'Number of targeted provider-status reconciliation attempts for unknown or accepted Vibrate outcomes; max 2 automatic checks.';

COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_reconcile_after_at IS
  'Next targeted provider status check for an ambiguous send or an accepted run whose delivery webhook has not finalized the status.';

COMMIT;
