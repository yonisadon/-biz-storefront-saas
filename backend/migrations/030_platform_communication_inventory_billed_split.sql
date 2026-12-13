-- Keep internal provider inventory consumption separate from the supplier's actual billed units.
-- The supplier-billed figure is populated from normalized provider billing evidence;
-- this field is derived from the platform inventory ledger.

BEGIN;

ALTER TABLE public.platform_communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS provider_units_consumed integer NOT NULL DEFAULT 0
    CHECK (provider_units_consumed >= 0);

ALTER TABLE public.platform_communication_summary_events
  DROP CONSTRAINT IF EXISTS platform_communication_summary_events_event_type_check;

ALTER TABLE public.platform_communication_summary_events
  ADD CONSTRAINT platform_communication_summary_events_event_type_check
  CHECK (event_type IN (
    'created', 'provider_accepted', 'delivered',
    'failed', 'provider_failed', 'provider_unknown', 'provider_unknown_resolved',
    'blocked', 'cancelled', 'retry',
    'quota_reserved', 'quota_consumed', 'quota_released',
    'provider_reserved', 'provider_released', 'provider_consumed', 'provider_billed',
    'queue_pending', 'queue_processing', 'queue_completed', 'queue_failed',
    'queue_blocked', 'queue_cancelled', 'queue_cancelled_pending',
    'queue_cancelled_completed', 'queue_cancelled_failed', 'queue_cancelled_blocked',
    'queue_requeued', 'queue_retry_pending'
  ));

-- Before this migration, the admin projection used provider_billed for both
-- internal inventory consumption and actual provider-reported billing. No live
-- provider adapter is connected yet, so rebuild the internal figure from the
-- append-only inventory ledger and start the actual-billing projection cleanly.
WITH consumed AS (
  SELECT e.tenant_id,
         date_trunc('month', q.created_at AT TIME ZONE 'UTC')::date AS period_start,
         a.channel,
         sum(e.units)::int AS units
    FROM public.platform_communication_provider_inventory_events e
    JOIN public.platform_communication_provider_accounts a ON a.id = e.account_id
    JOIN public.platform_communication_dispatch_queue q
      ON q.tenant_id = e.tenant_id AND q.communication_id = e.communication_id
   WHERE e.event_type = 'consume'
     AND e.tenant_id IS NOT NULL
   GROUP BY e.tenant_id, date_trunc('month', q.created_at AT TIME ZONE 'UTC')::date, a.channel
)
INSERT INTO public.platform_communication_monthly_summaries
  (tenant_id, period_start, channel, provider_units_consumed)
SELECT tenant_id, period_start, channel, units
  FROM consumed
ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
  SET provider_units_consumed = EXCLUDED.provider_units_consumed,
      updated_at = now();

CREATE TABLE IF NOT EXISTS public.platform_communication_inventory_billing_split_migration (
  migration_key text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

DO $body$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_communication_inventory_billing_split_migration
     WHERE migration_key = '030_provider_inventory_billed_split'
  ) THEN
    UPDATE public.platform_communication_monthly_summaries
       SET provider_units_billed = 0,
           updated_at = now();

    INSERT INTO public.platform_communication_inventory_billing_split_migration (migration_key)
    VALUES ('030_provider_inventory_billed_split');
  END IF;
END
$body$;

COMMENT ON COLUMN public.platform_communication_monthly_summaries.provider_units_consumed IS
  'Internal provider inventory units consumed, derived from the append-only inventory ledger; distinct from supplier-reported billed units.';
COMMENT ON COLUMN public.platform_communication_monthly_summaries.provider_units_billed IS
  'Supplier-reported billable units only. Never increment this from internal inventory settlement.';

COMMIT;
