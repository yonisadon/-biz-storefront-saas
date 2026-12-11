BEGIN;

-- A superseded message may already have completed internal processing while
-- still waiting for provider submission. Record that cancellation separately
-- so the admin queue gauge moves from completed to cancelled.
ALTER TABLE public.platform_communication_summary_events
  DROP CONSTRAINT IF EXISTS platform_communication_summary_events_event_type_check;

ALTER TABLE public.platform_communication_summary_events
  ADD CONSTRAINT platform_communication_summary_events_event_type_check
  CHECK (event_type IN (
    'created', 'simulated', 'provider_accepted', 'delivered',
    'failed', 'provider_failed', 'provider_unknown', 'provider_unknown_resolved',
    'blocked', 'cancelled', 'retry', 'quota_reserved', 'quota_consumed', 'quota_released',
    'provider_reserved', 'provider_released', 'provider_billed',
    'queue_pending', 'queue_processing', 'queue_completed', 'queue_failed',
    'queue_blocked', 'queue_cancelled', 'queue_cancelled_pending', 'queue_cancelled_completed', 'queue_cancelled_failed', 'queue_cancelled_blocked',
    'queue_requeued', 'queue_retry_pending',
    'simulation_quota_consumed', 'simulation_quota_released'
  ));

COMMIT;
