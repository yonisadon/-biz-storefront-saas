-- Support the two high-value Outbox access paths:
-- 1) relay only messages not yet represented in the central Registry queue;
-- 2) supersede all still-in-flight appointment messages without scanning history.

DROP INDEX IF EXISTS public.idx_communication_outbox_dispatch_pending;
-- The legacy tenant-wide idempotency key already enforces the stricter rule; the channel-scoped unique index is redundant.
DROP INDEX IF EXISTS public.idx_communication_outbox_idempotency;
CREATE INDEX IF NOT EXISTS idx_communication_outbox_relay_pending
  ON public.communication_outbox (created_at, id)
  WHERE status = 'pending_dispatch' AND dispatch_enqueued_at IS NULL;

DROP INDEX IF EXISTS public.idx_communication_outbox_pending_appointment;
CREATE INDEX idx_communication_outbox_pending_appointment
  ON public.communication_outbox (appointment_id, created_at, id)
  WHERE appointment_id IS NOT NULL
    AND status IN ('pending_dispatch', 'queued', 'processing');

CREATE INDEX IF NOT EXISTS idx_communication_outbox_terminal_reconcile
  ON public.communication_outbox (updated_at, id)
  WHERE status IN ('simulated_sent', 'provider_accepted', 'sent', 'delivered', 'failed', 'blocked', 'cancelled');


COMMENT ON INDEX public.idx_communication_outbox_relay_pending IS
  'Bounded Relay scan for messages that have not yet been inserted into the central Registry queue.';
COMMENT ON INDEX public.idx_communication_outbox_pending_appointment IS
  'Appointment-scoped supersession lookup for all in-flight Outbox states; excludes terminal message history.';

-- Provider event deduplication rows are subordinate to their Outbox message.
-- Retiring a terminal message must not leave orphaned provider event metadata.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'communication_provider_event_ledger_communication_fk'
       AND conrelid = 'public.communication_provider_event_ledger'::regclass
  ) THEN
    ALTER TABLE public.communication_provider_event_ledger
      ADD CONSTRAINT communication_provider_event_ledger_communication_fk
      FOREIGN KEY (communication_id)
      REFERENCES public.communication_outbox(id)
      ON DELETE CASCADE;
  END IF;
END
$$;
