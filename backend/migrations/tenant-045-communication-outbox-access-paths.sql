-- Support the two high-value Outbox access paths:
-- 1) relay only messages not yet represented in the central Registry queue;
-- 2) supersede all still-in-flight appointment messages without scanning history.

CREATE INDEX IF NOT EXISTS idx_communication_outbox_relay_pending
  ON public.communication_outbox (created_at, id)
  WHERE status = 'pending_dispatch' AND dispatch_enqueued_at IS NULL;

DROP INDEX IF EXISTS public.idx_communication_outbox_pending_appointment;
CREATE INDEX idx_communication_outbox_pending_appointment
  ON public.communication_outbox (appointment_id, created_at, id)
  WHERE appointment_id IS NOT NULL
    AND status IN ('pending_dispatch', 'queued', 'processing');

COMMENT ON INDEX public.idx_communication_outbox_relay_pending IS
  'Bounded Relay scan for messages that have not yet been inserted into the central Registry queue.';
COMMENT ON INDEX public.idx_communication_outbox_pending_appointment IS
  'Appointment-scoped supersession lookup for all in-flight Outbox states; excludes terminal message history.';
