BEGIN;

-- Remove obsolete simulation/preview dispatch metadata. The central queue now
-- records only internal job state plus the independent provider lifecycle.
ALTER TABLE public.platform_communication_dispatch_queue
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_delivery_mode_check,
  DROP COLUMN IF EXISTS delivery_mode;

ALTER TABLE public.platform_communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS ready_for_provider_count integer NOT NULL DEFAULT 0
    CHECK (ready_for_provider_count >= 0);

UPDATE public.platform_communication_monthly_summaries
   SET ready_for_provider_count = queue_completed_count
 WHERE ready_for_provider_count = 0 AND queue_completed_count > 0;

ALTER TABLE public.platform_communication_monthly_summaries
  DROP CONSTRAINT IF EXISTS platform_communication_monthly_summaries_simulated_count_check,
  DROP CONSTRAINT IF EXISTS platform_communication_monthly_summaries_quota_units_consumed_check,
  DROP COLUMN IF EXISTS simulated_count,
  DROP COLUMN IF EXISTS quota_units_consumed;

-- Old simulation ledger events are not part of the provider lifecycle and are
-- intentionally retired rather than kept as active historical event types.
DELETE FROM public.platform_communication_summary_events
 WHERE event_type IN ('simulated', 'simulation_quota_consumed', 'simulation_quota_released');

ALTER TABLE public.platform_communication_summary_events
  DROP CONSTRAINT IF EXISTS platform_communication_summary_events_event_type_check;

ALTER TABLE public.platform_communication_summary_events
  ADD CONSTRAINT platform_communication_summary_events_event_type_check
  CHECK (event_type IN (
    'created', 'provider_accepted', 'delivered',
    'failed', 'provider_failed', 'provider_unknown', 'provider_unknown_resolved',
    'blocked', 'cancelled', 'retry',
    'quota_reserved', 'quota_consumed', 'quota_released',
    'provider_reserved', 'provider_released', 'provider_billed',
    'queue_pending', 'queue_processing', 'queue_completed', 'queue_failed',
    'queue_blocked', 'queue_cancelled', 'queue_cancelled_pending',
    'queue_cancelled_completed', 'queue_cancelled_failed', 'queue_cancelled_blocked',
    'queue_requeued', 'queue_retry_pending'
  ));

-- Worker checks only a bounded, indexed set of completed jobs that have not
-- entered the provider lifecycle and have remained ready for 24 hours.
CREATE INDEX IF NOT EXISTS idx_platform_communication_ready_provider_expiry
  ON public.platform_communication_dispatch_queue (updated_at, id)
  WHERE status = 'completed' AND provider_status IS NULL;

COMMENT ON COLUMN public.platform_communication_monthly_summaries.ready_for_provider_count IS
  'Messages whose tenant Outbox completed internal preparation and reached ready_for_provider. This is not provider acceptance or delivery.';

COMMIT;
