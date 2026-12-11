-- Keep the central dispatch lifecycle and provider lifecycle as separate dimensions.
-- Tenant Outbox remains authoritative; this table stores a compact synchronized provider snapshot.

ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS provider_name text,
  ADD COLUMN IF NOT EXISTS provider_message_id text,
  ADD COLUMN IF NOT EXISTS provider_status text,
  ADD COLUMN IF NOT EXISTS provider_response_code text,
  ADD COLUMN IF NOT EXISTS provider_response_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_status_source text;

ALTER TABLE public.platform_communication_dispatch_queue
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_provider_status_check,
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_provider_source_check,
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_provider_name_check,
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_provider_message_id_check,
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_provider_code_check;

ALTER TABLE public.platform_communication_dispatch_queue
  ADD CONSTRAINT platform_communication_dispatch_queue_provider_status_check
    CHECK (provider_status IS NULL OR provider_status IN (
      'submitted', 'accepted', 'sent', 'delivered', 'failed', 'rejected', 'unknown'
    )),
  ADD CONSTRAINT platform_communication_dispatch_queue_provider_source_check
    CHECK (provider_status_source IS NULL OR provider_status_source IN (
      'api_response', 'webhook', 'reconciliation'
    )),
  ADD CONSTRAINT platform_communication_dispatch_queue_provider_name_check
    CHECK (provider_name IS NULL OR length(provider_name) BETWEEN 1 AND 64),
  ADD CONSTRAINT platform_communication_dispatch_queue_provider_message_id_check
    CHECK (provider_message_id IS NULL OR length(provider_message_id) <= 255),
  ADD CONSTRAINT platform_communication_dispatch_queue_provider_code_check
    CHECK (provider_response_code IS NULL OR length(provider_response_code) <= 128);

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_provider_unresolved
  ON public.platform_communication_dispatch_queue (provider_status, provider_response_at)
  WHERE provider_status IN ('submitted', 'unknown');

-- Older code marked the internal queue failed when the supplier outcome was
-- unknown. Normalize those rows: the internal job completed, while the provider
-- outcome remains unresolved and its quota reservation must stay allocated.
WITH migrated AS (
  UPDATE public.platform_communication_dispatch_queue
     SET status = 'completed',
         provider_status = 'unknown',
         provider_response_at = COALESCE(provider_response_at, updated_at),
         provider_status_source = COALESCE(provider_status_source, 'reconciliation'),
         completed_at = COALESCE(completed_at, updated_at),
         last_error_code = NULL,
         locked_until = NULL,
         locked_by = NULL,
         updated_at = now()
   WHERE status = 'failed' AND last_error_code = 'provider_outcome_unknown'
  RETURNING tenant_id, channel,
            date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start
), grouped AS (
  SELECT tenant_id, channel, period_start, count(*)::int AS migrated_count
    FROM migrated
   GROUP BY tenant_id, channel, period_start
)
INSERT INTO public.platform_communication_monthly_summaries AS summary (
  tenant_id, period_start, channel, queue_completed_count, queue_failed_count, updated_at
)
SELECT tenant_id, period_start, channel, migrated_count, 0, now()
  FROM grouped
ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
  queue_completed_count = summary.queue_completed_count + EXCLUDED.queue_completed_count,
  queue_failed_count = GREATEST(0, summary.queue_failed_count - EXCLUDED.queue_completed_count),
  updated_at = now();

COMMENT ON COLUMN public.platform_communication_dispatch_queue.status IS
  'Internal BTime dispatch-job lifecycle only; never represents provider acceptance or delivery.';
COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_status IS
  'Mirrored provider lifecycle from the authoritative tenant Outbox; independent from the internal queue status.';
