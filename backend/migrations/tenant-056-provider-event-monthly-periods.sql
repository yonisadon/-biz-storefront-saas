-- Attribute provider lifecycle counts to the UTC month in which the supplier event
-- actually happened, while keeping creation and queue lifecycle counts in the
-- original message month. BTime quota accounting remains tied to the persisted
-- provider_quota_period_start column (tenant-051).

CREATE OR REPLACE FUNCTION app.shift_communication_provider_event_monthly_counts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $function$
DECLARE
  v_created_period date;
  v_old_accepted boolean := false;
  v_new_accepted boolean := false;
  v_old_accepted_period date;
  v_new_accepted_period date;
  v_old_delivered boolean := false;
  v_new_delivered boolean := false;
  v_old_delivered_period date;
  v_new_delivered_period date;
  v_delta integer;
BEGIN
  v_created_period := date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date;

  IF TG_OP <> 'INSERT' THEN
    v_old_accepted := OLD.accepted_at IS NOT NULL
      OR OLD.status = 'provider_accepted'
      OR COALESCE(OLD.provider_status IN ('accepted', 'sent', 'delivered'), false);
    v_old_delivered := OLD.delivered_at IS NOT NULL
      OR OLD.status = 'delivered'
      OR COALESCE(OLD.provider_status = 'delivered', false);
    IF v_old_accepted THEN
      v_old_accepted_period := date_trunc(
        'month', COALESCE(OLD.accepted_at, OLD.provider_response_at, OLD.created_at) AT TIME ZONE 'UTC'
      )::date;
    END IF;
    IF v_old_delivered THEN
      v_old_delivered_period := date_trunc(
        'month', COALESCE(OLD.delivered_at, OLD.provider_response_at, OLD.created_at) AT TIME ZONE 'UTC'
      )::date;
    END IF;
  END IF;

  v_new_accepted := NEW.accepted_at IS NOT NULL
    OR NEW.status = 'provider_accepted'
    OR COALESCE(NEW.provider_status IN ('accepted', 'sent', 'delivered'), false);
  v_new_delivered := NEW.delivered_at IS NOT NULL
    OR NEW.status = 'delivered'
    OR COALESCE(NEW.provider_status = 'delivered', false);
  IF v_new_accepted THEN
    v_new_accepted_period := date_trunc(
      'month', COALESCE(NEW.accepted_at, NEW.provider_response_at, NEW.created_at) AT TIME ZONE 'UTC'
    )::date;
  END IF;
  IF v_new_delivered THEN
    v_new_delivered_period := date_trunc(
      'month', COALESCE(NEW.delivered_at, NEW.provider_response_at, NEW.created_at) AT TIME ZONE 'UTC'
    )::date;
  END IF;

  -- The original Outbox summary trigger writes lifecycle deltas to created_at's
  -- month. Move only provider acceptance deltas to accepted_at's month.
  IF v_old_accepted AND v_new_accepted
     AND v_old_accepted_period IS DISTINCT FROM v_new_accepted_period THEN
    UPDATE public.communication_monthly_summaries
       SET provider_accepted_count = GREATEST(0, provider_accepted_count - 1),
           updated_at = now()
     WHERE tenant_id = NEW.tenant_id AND period_start = v_old_accepted_period AND channel = NEW.channel;
    INSERT INTO public.communication_monthly_summaries
      (tenant_id, period_start, channel, provider_accepted_count, updated_at)
    VALUES (NEW.tenant_id, v_new_accepted_period, NEW.channel, 1, now())
    ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
      SET provider_accepted_count = GREATEST(0, communication_monthly_summaries.provider_accepted_count + 1),
          updated_at = now();
  ELSIF v_old_accepted IS DISTINCT FROM v_new_accepted THEN
    v_delta := CASE WHEN v_new_accepted THEN 1 ELSE -1 END;
    UPDATE public.communication_monthly_summaries
       SET provider_accepted_count = GREATEST(0, provider_accepted_count - v_delta),
           updated_at = now()
     WHERE tenant_id = NEW.tenant_id AND period_start = v_created_period AND channel = NEW.channel;
    IF v_new_accepted THEN
      INSERT INTO public.communication_monthly_summaries
        (tenant_id, period_start, channel, provider_accepted_count, updated_at)
      VALUES (NEW.tenant_id, v_new_accepted_period, NEW.channel, 1, now())
      ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
        SET provider_accepted_count = GREATEST(0, communication_monthly_summaries.provider_accepted_count + 1),
            updated_at = now();
    ELSE
      UPDATE public.communication_monthly_summaries
         SET provider_accepted_count = GREATEST(0, provider_accepted_count - 1),
             updated_at = now()
       WHERE tenant_id = NEW.tenant_id AND period_start = v_old_accepted_period AND channel = NEW.channel;
    END IF;
  END IF;

  -- Delivery is a separate supplier event and is attributed to delivered_at's
  -- month, not to the message creation month or acceptance month.
  IF v_old_delivered AND v_new_delivered
     AND v_old_delivered_period IS DISTINCT FROM v_new_delivered_period THEN
    UPDATE public.communication_monthly_summaries
       SET delivered_count = GREATEST(0, delivered_count - 1),
           updated_at = now()
     WHERE tenant_id = NEW.tenant_id AND period_start = v_old_delivered_period AND channel = NEW.channel;
    INSERT INTO public.communication_monthly_summaries
      (tenant_id, period_start, channel, delivered_count, updated_at)
    VALUES (NEW.tenant_id, v_new_delivered_period, NEW.channel, 1, now())
    ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
      SET delivered_count = GREATEST(0, communication_monthly_summaries.delivered_count + 1),
          updated_at = now();
  ELSIF v_old_delivered IS DISTINCT FROM v_new_delivered THEN
    v_delta := CASE WHEN v_new_delivered THEN 1 ELSE -1 END;
    UPDATE public.communication_monthly_summaries
       SET delivered_count = GREATEST(0, delivered_count - v_delta),
           updated_at = now()
     WHERE tenant_id = NEW.tenant_id AND period_start = v_created_period AND channel = NEW.channel;
    IF v_new_delivered THEN
      INSERT INTO public.communication_monthly_summaries
        (tenant_id, period_start, channel, delivered_count, updated_at)
      VALUES (NEW.tenant_id, v_new_delivered_period, NEW.channel, 1, now())
      ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
        SET delivered_count = GREATEST(0, communication_monthly_summaries.delivered_count + 1),
            updated_at = now();
    ELSE
      UPDATE public.communication_monthly_summaries
         SET delivered_count = GREATEST(0, delivered_count - 1),
             updated_at = now()
       WHERE tenant_id = NEW.tenant_id AND period_start = v_old_delivered_period AND channel = NEW.channel;
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_communication_outbox_provider_event_periods ON public.communication_outbox;
CREATE TRIGGER trg_communication_outbox_provider_event_periods
AFTER INSERT OR UPDATE OF status, provider_status, accepted_at, delivered_at
ON public.communication_outbox
FOR EACH ROW EXECUTE FUNCTION app.shift_communication_provider_event_monthly_counts();

REVOKE ALL ON FUNCTION app.shift_communication_provider_event_monthly_counts() FROM PUBLIC;

-- Rebuild only the two provider-event counters. All other lifecycle counters
-- remain grouped by message creation month; quota counters remain on the
-- separately persisted reservation month.
UPDATE public.communication_monthly_summaries
   SET provider_accepted_count = 0, delivered_count = 0, updated_at = now();

WITH accepted_periods AS (
  SELECT tenant_id, channel,
         date_trunc('month', COALESCE(accepted_at, provider_response_at, created_at) AT TIME ZONE 'UTC')::date AS period_start,
         count(*)::int AS accepted_count
    FROM public.communication_outbox
   WHERE accepted_at IS NOT NULL OR status = 'provider_accepted'
      OR provider_status IN ('accepted', 'sent', 'delivered')
   GROUP BY tenant_id, channel,
            date_trunc('month', COALESCE(accepted_at, provider_response_at, created_at) AT TIME ZONE 'UTC')::date
), delivered_periods AS (
  SELECT tenant_id, channel,
         date_trunc('month', COALESCE(delivered_at, provider_response_at, created_at) AT TIME ZONE 'UTC')::date AS period_start,
         count(*)::int AS delivered_count
    FROM public.communication_outbox
   WHERE delivered_at IS NOT NULL OR status = 'delivered' OR provider_status = 'delivered'
   GROUP BY tenant_id, channel,
            date_trunc('month', COALESCE(delivered_at, provider_response_at, created_at) AT TIME ZONE 'UTC')::date
), provider_periods AS (
  SELECT COALESCE(a.tenant_id, d.tenant_id) AS tenant_id,
         COALESCE(a.channel, d.channel) AS channel,
         COALESCE(a.period_start, d.period_start) AS period_start,
         COALESCE(a.accepted_count, 0) AS accepted_count,
         COALESCE(d.delivered_count, 0) AS delivered_count
    FROM accepted_periods a
    FULL OUTER JOIN delivered_periods d
      ON d.tenant_id = a.tenant_id AND d.channel = a.channel AND d.period_start = a.period_start
)
INSERT INTO public.communication_monthly_summaries
  (tenant_id, period_start, channel, provider_accepted_count, delivered_count, updated_at)
SELECT tenant_id, period_start, channel, accepted_count, delivered_count, now()
  FROM provider_periods
ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
  SET provider_accepted_count = communication_monthly_summaries.provider_accepted_count + EXCLUDED.provider_accepted_count,
      delivered_count = communication_monthly_summaries.delivered_count + EXCLUDED.delivered_count,
      updated_at = now();

COMMENT ON FUNCTION app.shift_communication_provider_event_monthly_counts() IS
  'Moves provider acceptance and delivery counters to the UTC month of accepted_at/delivered_at; message lifecycle and BTime quota retain their own period rules.';
