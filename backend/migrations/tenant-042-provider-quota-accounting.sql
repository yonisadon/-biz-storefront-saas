-- Keep BTime's sellable quota separate from provider billing units.
-- Provider quota units are reserved before send and consumed only after provider acceptance.

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_quota_units_reserved integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_reserved >= 0),
  ADD COLUMN IF NOT EXISTS provider_quota_units_consumed integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_consumed >= 0);

ALTER TABLE public.communication_quota_counters
  ADD COLUMN IF NOT EXISTS provider_quota_units_reserved integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_reserved >= 0),
  ADD COLUMN IF NOT EXISTS provider_quota_units_used integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_used >= 0);

ALTER TABLE public.communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS provider_quota_units_reserved integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_reserved >= 0),
  ADD COLUMN IF NOT EXISTS provider_quota_units_consumed integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_consumed >= 0);

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_response_code_length_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_response_metadata_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_provider_response_code_length_check
    CHECK (provider_response_code IS NULL OR length(provider_response_code) <= 128),
  ADD CONSTRAINT communication_outbox_provider_response_metadata_check
    CHECK (provider_response_metadata IS NULL OR
      (jsonb_typeof(provider_response_metadata) = 'object' AND pg_column_size(provider_response_metadata) <= 4096));

CREATE OR REPLACE FUNCTION app.refresh_communication_provider_quota_summary()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $function$
DECLARE
  v_period date;
  v_reserved_delta integer;
  v_consumed_delta integer;
BEGIN
  v_period := date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date;
  IF TG_OP = 'INSERT' THEN
    v_reserved_delta := NEW.provider_quota_units_reserved;
    v_consumed_delta := NEW.provider_quota_units_consumed;
  ELSE
    v_reserved_delta := NEW.provider_quota_units_reserved - OLD.provider_quota_units_reserved;
    v_consumed_delta := NEW.provider_quota_units_consumed - OLD.provider_quota_units_consumed;
  END IF;

  INSERT INTO public.communication_monthly_summaries (
    tenant_id, period_start, channel, provider_quota_units_reserved,
    provider_quota_units_consumed, updated_at
  ) VALUES (
    NEW.tenant_id, v_period, NEW.channel, GREATEST(0, v_reserved_delta),
    GREATEST(0, v_consumed_delta), now()
  )
  ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
    provider_quota_units_reserved = GREATEST(0, communication_monthly_summaries.provider_quota_units_reserved + v_reserved_delta),
    provider_quota_units_consumed = GREATEST(0, communication_monthly_summaries.provider_quota_units_consumed + v_consumed_delta),
    updated_at = now();

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_communication_outbox_provider_quota_summary ON public.communication_outbox;
CREATE TRIGGER trg_communication_outbox_provider_quota_summary
AFTER INSERT OR UPDATE OF provider_quota_units_reserved, provider_quota_units_consumed
ON public.communication_outbox
FOR EACH ROW EXECUTE FUNCTION app.refresh_communication_provider_quota_summary();

REVOKE ALL ON FUNCTION app.refresh_communication_provider_quota_summary() FROM PUBLIC;

-- Backfill the durable projection from the authoritative monthly counters.
UPDATE public.communication_monthly_summaries s
   SET provider_quota_units_reserved = c.provider_quota_units_reserved,
       provider_quota_units_consumed = c.provider_quota_units_used,
       updated_at = now()
  FROM public.communication_quota_counters c
 WHERE c.tenant_id = s.tenant_id
   AND c.period_start = s.period_start
   AND c.channel = s.channel;

INSERT INTO public.communication_monthly_summaries (
  tenant_id, period_start, channel, provider_quota_units_reserved,
  provider_quota_units_consumed, updated_at
)
SELECT c.tenant_id, c.period_start, c.channel, c.provider_quota_units_reserved,
       c.provider_quota_units_used, now()
  FROM public.communication_quota_counters c
ON CONFLICT (tenant_id, period_start, channel) DO NOTHING;

COMMENT ON COLUMN public.communication_quota_counters.provider_quota_units_reserved IS
  'BTime monthly quota units reserved for provider dispatch; separate from supplier-billed units.';
COMMENT ON COLUMN public.communication_quota_counters.provider_quota_units_used IS
  'BTime monthly quota units consumed after provider acceptance; separate from supplier-billed units.';
