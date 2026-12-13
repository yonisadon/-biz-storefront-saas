-- Keep the message's original UTC month on every provider inventory
-- reservation/settlement movement so monthly reconciliation survives queue cleanup.
ALTER TABLE public.platform_communication_provider_inventory_events
  ADD COLUMN IF NOT EXISTS communication_period_start date;

UPDATE public.platform_communication_provider_inventory_events e
   SET communication_period_start = date_trunc('month', q.created_at AT TIME ZONE 'UTC')::date
  FROM public.platform_communication_dispatch_queue q
 WHERE e.tenant_id = q.tenant_id
   AND e.communication_id = q.communication_id
   AND e.event_type IN ('reserve', 'consume', 'release')
   AND e.communication_period_start IS NULL;

-- Older queue rows may already have been cleaned up. Preserve those legacy
-- movements using their event month; all new movements store the exact message month.
UPDATE public.platform_communication_provider_inventory_events
   SET communication_period_start = date_trunc('month', created_at AT TIME ZONE 'UTC')::date
 WHERE communication_id IS NOT NULL
   AND event_type IN ('reserve', 'consume', 'release')
   AND communication_period_start IS NULL;

CREATE INDEX IF NOT EXISTS idx_platform_comm_inventory_events_tenant_period
  ON public.platform_communication_provider_inventory_events
     (tenant_id, communication_period_start, event_type)
  WHERE communication_period_start IS NOT NULL;

COMMENT ON COLUMN public.platform_communication_provider_inventory_events.communication_period_start IS
  'UTC month of the original communication, copied from the central queue at reservation time and preserved on settlement movements; independent of queue-row retention.';
