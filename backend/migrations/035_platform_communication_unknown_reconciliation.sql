-- Targeted, bounded reconciliation for ambiguous Vibrate send outcomes.
-- No broad tenant scan: only unknown provider rows with a due timestamp are indexed.

BEGIN;

ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS provider_reconcile_attempt_count integer NOT NULL DEFAULT 0
    CHECK (provider_reconcile_attempt_count >= 0),
  ADD COLUMN IF NOT EXISTS provider_reconcile_after_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_reconcile_last_error_code text,
  ADD COLUMN IF NOT EXISTS provider_reconcile_manual_review_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_unknown_reconciliation
  ON public.platform_communication_dispatch_queue
     (provider_reconcile_after_at, created_at, id)
  WHERE status = 'completed'
    AND provider_status = 'unknown'
    AND provider_reconcile_after_at IS NOT NULL;

COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_reconcile_attempt_count IS
  'Number of targeted provider-status reconciliation attempts after an ambiguous send outcome; max 2 automatic checks.';
COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_reconcile_manual_review_at IS
  'Set after two automatic checks remain ambiguous; reservations stay held for explicit admin review.';

COMMIT;
