-- Persist the exact monthly period in which the Worker reserved BTime quota.
-- A message may be created at month-end and sent after its capacity wait crosses
-- into the next month; all consume/release paths must settle the reserved period.

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_quota_period_start date;

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_quota_units_last_released integer NOT NULL DEFAULT 0;

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_quota_units_last_released_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_provider_quota_units_last_released_check
  CHECK (provider_quota_units_last_released >= 0);

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_quota_period_start_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_provider_quota_period_start_check
  CHECK (provider_quota_period_start IS NULL OR EXTRACT(DAY FROM provider_quota_period_start) = 1);

UPDATE public.communication_outbox
   SET provider_quota_period_start = date_trunc('month', created_at AT TIME ZONE 'UTC')::date
 WHERE provider_quota_period_start IS NULL
   AND (provider_quota_units_reserved > 0 OR provider_quota_units_consumed > 0);

CREATE OR REPLACE FUNCTION app.refresh_communication_provider_quota_summary()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $function$
DECLARE
  v_old_period date;
  v_new_period date;
  v_old_reserved integer := 0;
  v_new_reserved integer := 0;
  v_old_consumed integer := 0;
  v_new_consumed integer := 0;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_new_period := COALESCE(
      NEW.provider_quota_period_start,
      date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date
    );
    v_new_reserved := COALESCE(NEW.provider_quota_units_reserved, 0);
    v_new_consumed := COALESCE(NEW.provider_quota_units_consumed, 0);

    INSERT INTO public.communication_monthly_summaries (
      tenant_id, period_start, channel, provider_quota_units_reserved,
      provider_quota_units_consumed, updated_at
    ) VALUES (
      NEW.tenant_id, v_new_period, NEW.channel, v_new_reserved,
      v_new_consumed, now()
    )
    ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
      provider_quota_units_reserved = GREATEST(
        0, communication_monthly_summaries.provider_quota_units_reserved + EXCLUDED.provider_quota_units_reserved
      ),
      provider_quota_units_consumed = GREATEST(
        0, communication_monthly_summaries.provider_quota_units_consumed + EXCLUDED.provider_quota_units_consumed
      ),
      updated_at = now();

    RETURN NEW;
  END IF;

  v_old_period := COALESCE(
    OLD.provider_quota_period_start,
    date_trunc('month', OLD.created_at AT TIME ZONE 'UTC')::date
  );
  v_new_period := COALESCE(NEW.provider_quota_period_start, v_old_period);
  v_old_reserved := COALESCE(OLD.provider_quota_units_reserved, 0);
  v_new_reserved := COALESCE(NEW.provider_quota_units_reserved, 0);
  v_old_consumed := COALESCE(OLD.provider_quota_units_consumed, 0);
  v_new_consumed := COALESCE(NEW.provider_quota_units_consumed, 0);

  IF v_old_period = v_new_period THEN
    INSERT INTO public.communication_monthly_summaries (
      tenant_id, period_start, channel, provider_quota_units_reserved,
      provider_quota_units_consumed, updated_at
    ) VALUES (
      NEW.tenant_id, v_new_period, NEW.channel,
      GREATEST(0, v_new_reserved - v_old_reserved),
      GREATEST(0, v_new_consumed - v_old_consumed),
      now()
    )
    ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
      provider_quota_units_reserved = GREATEST(
        0, communication_monthly_summaries.provider_quota_units_reserved
           + (v_new_reserved - v_old_reserved)
      ),
      provider_quota_units_consumed = GREATEST(
        0, communication_monthly_summaries.provider_quota_units_consumed
           + (v_new_consumed - v_old_consumed)
      ),
      updated_at = now();
  ELSE
    UPDATE public.communication_monthly_summaries
       SET provider_quota_units_reserved = GREATEST(0, provider_quota_units_reserved - v_old_reserved),
           provider_quota_units_consumed = GREATEST(0, provider_quota_units_consumed - v_old_consumed),
           updated_at = now()
     WHERE tenant_id = OLD.tenant_id
       AND period_start = v_old_period
       AND channel = OLD.channel;

    IF v_new_reserved > 0 OR v_new_consumed > 0 THEN
      INSERT INTO public.communication_monthly_summaries (
        tenant_id, period_start, channel, provider_quota_units_reserved,
        provider_quota_units_consumed, updated_at
      ) VALUES (
        NEW.tenant_id, v_new_period, NEW.channel, v_new_reserved,
        v_new_consumed, now()
      )
      ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
        provider_quota_units_reserved = GREATEST(
          0, communication_monthly_summaries.provider_quota_units_reserved + EXCLUDED.provider_quota_units_reserved
        ),
        provider_quota_units_consumed = GREATEST(
          0, communication_monthly_summaries.provider_quota_units_consumed + EXCLUDED.provider_quota_units_consumed
        ),
        updated_at = now();
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_communication_outbox_provider_quota_summary ON public.communication_outbox;
CREATE TRIGGER trg_communication_outbox_provider_quota_summary
AFTER INSERT OR UPDATE OF provider_quota_units_reserved, provider_quota_units_consumed, provider_quota_period_start
ON public.communication_outbox
FOR EACH ROW EXECUTE FUNCTION app.refresh_communication_provider_quota_summary();

REVOKE ALL ON FUNCTION app.refresh_communication_provider_quota_summary() FROM PUBLIC;

COMMENT ON COLUMN public.communication_outbox.provider_quota_period_start IS
  'UTC month in which the Worker reserved BTime quota; used for all later consume/release accounting even if the message crosses month-end.';
COMMENT ON COLUMN public.communication_quota_counters.provider_quota_units_used IS
  'BTime monthly quota units consumed after sent/delivered confirmation; separate from supplier-billed units.';
