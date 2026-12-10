BEGIN;

-- Expand the existing terminal Outbox index to cover legacy terminal states
-- retained by tenant-039 for backward compatibility. This supports the daily
-- bounded retention query without a tenant-wide scan.
DROP INDEX IF EXISTS public.idx_communication_outbox_terminal_reconcile;

CREATE INDEX IF NOT EXISTS idx_communication_outbox_terminal_reconcile
  ON public.communication_outbox (updated_at, id)
  WHERE status IN (
    'dry_run', 'blocked_length', 'expired', 'accepted',
    'simulated_sent', 'provider_accepted', 'sent', 'delivered',
    'failed', 'blocked', 'cancelled'
  );

COMMENT ON INDEX public.idx_communication_outbox_terminal_reconcile IS
  'Indexed access path for terminal message reconciliation and scheduled retention, including legacy terminal SMS states.';

COMMIT;
