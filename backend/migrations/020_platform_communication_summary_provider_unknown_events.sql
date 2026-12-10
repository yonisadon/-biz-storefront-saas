BEGIN;

-- Keep the platform event ledger aligned with the normalized provider
-- lifecycle events emitted by the application. Unknown outcomes are retained
-- for reconciliation and are not treated as automatic retries.
ALTER TABLE public.platform_communication_summary_events
  DROP CONSTRAINT IF EXISTS platform_communication_summary_events_event_type_check;

ALTER TABLE public.platform_communication_summary_events
  ADD CONSTRAINT platform_communication_summary_events_event_type_check
  CHECK (event_type IN (
    'created', 'simulated', 'provider_accepted', 'delivered',
    'failed', 'provider_failed', 'provider_unknown', 'provider_unknown_resolved',
    'blocked', 'cancelled', 'retry', 'quota_reserved', 'quota_released',
    'provider_reserved', 'provider_released', 'provider_billed',
    'queue_pending', 'queue_processing', 'queue_completed', 'queue_failed',
    'queue_blocked', 'queue_cancelled', 'queue_cancelled_pending',
    'queue_requeued', 'queue_retry_pending',
    'simulation_quota_consumed', 'simulation_quota_released'
  ));

-- The existing retention runner removes terminal routing rows and old idempotency
-- events after their retention windows; aggregate monthly summaries are retained.
GRANT DELETE ON public.platform_communication_dispatch_queue TO app_runtime;
GRANT DELETE ON public.platform_communication_summary_events TO app_runtime;

COMMIT;
