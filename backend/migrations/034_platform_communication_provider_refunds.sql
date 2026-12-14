-- Record supplier refunds separately from gross billed units in admin summaries.
BEGIN;

ALTER TABLE public.platform_communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS provider_units_refunded integer NOT NULL DEFAULT 0
    CHECK (provider_units_refunded >= 0);

ALTER TABLE public.platform_communication_summary_events
  DROP CONSTRAINT IF EXISTS platform_communication_summary_events_event_type_check;

ALTER TABLE public.platform_communication_summary_events
  ADD CONSTRAINT platform_communication_summary_events_event_type_check
  CHECK (event_type IN (
    'created', 'provider_accepted', 'delivered',
    'failed', 'provider_failed', 'provider_unknown', 'provider_unknown_resolved',
    'blocked', 'cancelled', 'retry',
    'quota_reserved', 'quota_consumed', 'quota_released',
    'provider_reserved', 'provider_released', 'provider_consumed', 'provider_billed', 'provider_refunded',
    'queue_pending', 'queue_processing', 'queue_completed', 'queue_failed',
    'queue_blocked', 'queue_cancelled', 'queue_cancelled_pending',
    'queue_cancelled_completed', 'queue_cancelled_failed', 'queue_cancelled_blocked',
    'queue_requeued', 'queue_retry_pending'
  ));

COMMIT;
