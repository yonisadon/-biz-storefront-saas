-- Replace the active simulation-success state with an explicit provider-ready state.
-- Preserve provider_status and historical quota accounting exactly as recorded.
BEGIN;
UPDATE public.communication_outbox
   SET status = CASE WHEN status = 'simulated_sent' THEN 'ready_for_provider' ELSE status END,
       delivery_mode = CASE WHEN delivery_mode = 'simulation' THEN 'provider' ELSE delivery_mode END,
       updated_at = now()
 WHERE status = 'simulated_sent' OR delivery_mode = 'simulation';

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check;
ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_status_check
  CHECK (status IN (
    'pending_dispatch', 'queued', 'processing', 'ready_for_provider',
    'failed', 'blocked', 'cancelled', 'expired'
  ));

DROP INDEX IF EXISTS public.idx_communication_outbox_terminal_reconcile;
CREATE INDEX IF NOT EXISTS idx_communication_outbox_terminal_reconcile
  ON public.communication_outbox (updated_at, id)
  WHERE status IN ('ready_for_provider', 'failed', 'blocked', 'cancelled', 'expired');

COMMENT ON CONSTRAINT communication_outbox_status_check
  ON public.communication_outbox IS
  'Current internal Outbox lifecycle. Provider outcomes are stored only in provider_status. ready_for_provider means internal preparation succeeded; it does not mean sent or accepted.';
COMMIT;
