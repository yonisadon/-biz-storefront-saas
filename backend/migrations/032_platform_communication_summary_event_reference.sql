-- Keep the communication reference on summary idempotency events so
-- unresolved messages can retain their event keys past the normal 90-day window.
ALTER TABLE public.platform_communication_summary_events
  ADD COLUMN IF NOT EXISTS communication_id uuid;

-- Backfill message IDs encoded in stable event keys. Dispatch keys use the
-- central queue row ID, so resolve those through the queue while it still exists.
UPDATE public.platform_communication_summary_events e
   SET communication_id = substring(lower(e.event_key) FROM '^communication:([0-9a-f-]{36}):')::uuid
 WHERE e.communication_id IS NULL
   AND e.event_key ~* '^communication:[0-9a-f-]{36}:';

UPDATE public.platform_communication_summary_events e
   SET communication_id = q.communication_id
  FROM public.platform_communication_dispatch_queue q
 WHERE e.tenant_id = q.tenant_id
   AND e.communication_id IS NULL
   AND (
     e.event_key LIKE 'dispatch:' || q.id::text || ':%'
     OR e.event_key = 'provider-ready-expired:' || q.id::text
     OR e.event_key = 'provider-ready-expired-quota:' || q.id::text
     OR e.event_key = 'provider-ready-expired-provider-units:' || q.id::text
   );

CREATE INDEX IF NOT EXISTS idx_platform_communication_summary_events_communication
  ON public.platform_communication_summary_events (tenant_id, communication_id, created_at)
  WHERE communication_id IS NOT NULL;

COMMENT ON COLUMN public.platform_communication_summary_events.communication_id IS
  'Communication Outbox/dispatch reference used to retain idempotency events until the corresponding central queue row is removed after communication retention completes.';
