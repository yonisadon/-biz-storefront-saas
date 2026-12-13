-- Keep the communication reference on summary idempotency events so
-- unresolved messages can retain their event keys past the normal 90-day window.
ALTER TABLE public.platform_communication_summary_events
  ADD COLUMN IF NOT EXISTS communication_id uuid;

CREATE INDEX IF NOT EXISTS idx_platform_communication_summary_events_communication
  ON public.platform_communication_summary_events (tenant_id, communication_id, created_at)
  WHERE communication_id IS NOT NULL;

COMMENT ON COLUMN public.platform_communication_summary_events.communication_id IS
  'Communication Outbox/dispatch reference used to retain idempotency events while the corresponding queue message remains unresolved.';
