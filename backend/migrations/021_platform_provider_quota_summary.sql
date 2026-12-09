-- Separate BTime quota reservation/consumption from provider-side billing in admin summaries.
ALTER TABLE public.platform_communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS provider_quota_units_reserved integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_reserved >= 0),
  ADD COLUMN IF NOT EXISTS provider_quota_units_consumed integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_consumed >= 0);

ALTER TABLE public.platform_communication_summary_events
  DROP CONSTRAINT IF EXISTS platform_communication_summary_events_event_type_check;

ALTER TABLE public.platform_communication_summary_events
  ADD CONSTRAINT platform_communication_summary_events_event_type_check
  CHECK (event_type IN (
    'created', 'simulated', 'provider_accepted', 'delivered',
    'failed', 'blocked', 'cancelled', 'retry', 'quota_reserved',
    'quota_released', 'provider_reserved', 'provider_released', 'provider_billed'
  ));
