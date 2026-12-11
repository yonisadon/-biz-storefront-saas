-- Normalize rows written by the retired dry-run/simulation lifecycle before
-- removing its legacy status vocabulary. Tenant Outbox remains the source of truth.
BEGIN;

-- Old preview/length-blocked rows never reached a real provider. Retire them
-- without leaving BTime or supplier quota reservations behind.
WITH released AS (
  SELECT channel,
         date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start,
         sum(provider_quota_units_reserved)::int AS btime_units,
         sum(provider_units_reserved)::int AS provider_units
    FROM public.communication_outbox
   WHERE status IN ('dry_run', 'blocked_length')
   GROUP BY channel, date_trunc('month', created_at AT TIME ZONE 'UTC')::date
)
UPDATE public.communication_quota_counters c
   SET provider_quota_units_reserved = GREATEST(0, c.provider_quota_units_reserved - released.btime_units),
       provider_units_reserved = GREATEST(0, c.provider_units_reserved - released.provider_units),
       updated_at = now()
  FROM released
 WHERE c.tenant_id = app.current_tenant_id()
   AND c.channel = released.channel
   AND c.period_start = released.period_start;

UPDATE public.communication_outbox
   SET status = CASE WHEN status = 'dry_run' THEN 'cancelled' ELSE 'blocked' END,
       last_error_code = CASE
         WHEN status = 'dry_run' THEN 'legacy_simulation_retired'
         ELSE COALESCE(last_error_code, 'legacy_message_length_blocked')
       END,
       provider_quota_units_reserved = 0,
       provider_units_reserved = 0,
       updated_at = now()
 WHERE status IN ('dry_run', 'blocked_length');

-- Historical provider-result statuses are moved out of the internal status
-- column. Preserve their meaning in provider_status, which is the dedicated
-- provider lifecycle field. Accepted outcomes consume BTime quota exactly once.
WITH accepted AS (
  SELECT channel,
         date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start,
         sum(provider_quota_units_reserved)::int AS btime_units,
         sum(provider_units_reserved)::int AS provider_units
    FROM public.communication_outbox
   WHERE status IN ('provider_accepted', 'accepted', 'sent', 'delivered')
   GROUP BY channel, date_trunc('month', created_at AT TIME ZONE 'UTC')::date
)
UPDATE public.communication_quota_counters c
   SET provider_quota_units_reserved = GREATEST(0, c.provider_quota_units_reserved - accepted.btime_units),
       provider_quota_units_used = c.provider_quota_units_used + accepted.btime_units,
       provider_units_reserved = GREATEST(0, c.provider_units_reserved - accepted.provider_units),
       updated_at = now()
  FROM accepted
 WHERE c.tenant_id = app.current_tenant_id()
   AND c.channel = accepted.channel
   AND c.period_start = accepted.period_start;

UPDATE public.communication_outbox
   SET status = 'ready_for_provider',
       provider_status = COALESCE(provider_status, CASE status
         WHEN 'provider_accepted' THEN 'sent'
         WHEN 'accepted' THEN 'accepted'
         WHEN 'sent' THEN 'sent'
         WHEN 'delivered' THEN 'delivered'
       END),
       provider_quota_units_consumed = provider_quota_units_consumed + provider_quota_units_reserved,
       provider_quota_units_reserved = 0,
       provider_units_reserved = 0,
       updated_at = now()
 WHERE status IN ('provider_accepted', 'accepted', 'sent', 'delivered');

-- Unknown remains unresolved and therefore keeps its quota reservation.
UPDATE public.communication_outbox
   SET status = 'ready_for_provider',
       provider_status = COALESCE(provider_status, 'unknown'),
       updated_at = now()
 WHERE status = 'unknown';

-- The old simulated_sent state means only that BTime's internal preparation
-- finished. It never proves provider acceptance.
UPDATE public.communication_outbox
   SET status = 'ready_for_provider',
       updated_at = now()
 WHERE status = 'simulated_sent';

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_status_check
  CHECK (status IN (
    'pending_dispatch', 'queued', 'processing', 'ready_for_provider',
    'blocked', 'failed', 'cancelled', 'expired'
  ));

COMMENT ON CONSTRAINT communication_outbox_status_check
  ON public.communication_outbox IS
  'BTime internal Outbox lifecycle only. Provider outcomes are stored separately in provider_status.';

COMMIT;
