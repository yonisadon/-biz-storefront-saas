-- Support appointment-scoped supersession of pending notifications without scanning the full Outbox.
-- Only pending appointment rows are indexed; completed/history rows stay out of this index.
CREATE INDEX IF NOT EXISTS idx_communication_outbox_pending_appointment
  ON public.communication_outbox (appointment_id, created_at)
  WHERE appointment_id IS NOT NULL AND status = 'pending_dispatch';
