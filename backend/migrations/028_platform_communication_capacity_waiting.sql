-- Central queue capacity-wait lifecycle.
-- Capacity waits are not technical retries and do not consume attempt_count.
BEGIN;

ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS capacity_attempt_count integer NOT NULL DEFAULT 0
    CHECK (capacity_attempt_count >= 0);

ALTER TABLE public.platform_communication_dispatch_queue
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_status_check;

ALTER TABLE public.platform_communication_dispatch_queue
  ADD CONSTRAINT platform_communication_dispatch_queue_status_check
  CHECK (status IN (
    'pending', 'processing', 'waiting_for_capacity',
    'completed', 'failed', 'cancelled', 'blocked'
  ));

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_capacity_due
  ON public.platform_communication_dispatch_queue (available_at, created_at, id)
  WHERE status = 'waiting_for_capacity';

-- Supports the per-tenant FIFO head lookup without scanning every active queue row.
CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_tenant_head
  ON public.platform_communication_dispatch_queue (tenant_id, created_at, priority DESC, id)
  WHERE status IN ('pending', 'waiting_for_capacity', 'processing');

COMMENT ON COLUMN public.platform_communication_dispatch_queue.capacity_attempt_count IS
  'Number of central-worker capacity checks. Separate from attempt_count, which tracks technical processing retries.';

COMMIT;
