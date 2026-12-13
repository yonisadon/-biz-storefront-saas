-- Remove the retired simulation/preview model. Current quota accounting is
-- based only on BTime reservations/consumption and actual provider billing.
DROP TRIGGER IF EXISTS trg_communication_outbox_monthly_summary ON public.communication_outbox;

CREATE OR REPLACE FUNCTION app.refresh_communication_monthly_summary()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $function$
DECLARE
  v_period date;
  v_created integer := 0;
  v_pending integer := 0;
  v_unknown integer := 0;
  v_accepted integer := 0;
  v_delivered integer := 0;
  v_failed integer := 0;
  v_provider_failed integer := 0;
  v_blocked integer := 0;
  v_cancelled integer := 0;
  v_reserved_delta integer := 0;
  v_billed_delta integer := 0;
  v_old_pending boolean := false;
  v_new_pending boolean := false;
  v_old_unknown boolean := false;
  v_new_unknown boolean := false;
  v_old_accepted boolean := false;
  v_new_accepted boolean := false;
  v_old_delivered boolean := false;
  v_new_delivered boolean := false;
BEGIN
  v_period := date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date;

  IF TG_OP = 'INSERT' THEN
    v_created := 1;
    v_new_pending := NEW.status IN ('pending_dispatch', 'queued', 'processing');
    v_pending := CASE WHEN v_new_pending THEN 1 ELSE 0 END;
    v_new_unknown := COALESCE(NEW.provider_status = 'unknown', false);
    v_unknown := CASE WHEN v_new_unknown THEN 1 ELSE 0 END;
    v_new_accepted := COALESCE(NEW.provider_status IN ('accepted', 'sent', 'delivered'), false);
    v_new_delivered := COALESCE(NEW.provider_status = 'delivered', false);
    v_accepted := CASE WHEN v_new_accepted THEN 1 ELSE 0 END;
    v_delivered := CASE WHEN v_new_delivered THEN 1 ELSE 0 END;
    v_failed := CASE WHEN NEW.status = 'failed' THEN 1 ELSE 0 END;
    v_provider_failed := CASE WHEN NEW.provider_status IN ('failed', 'rejected') THEN 1 ELSE 0 END;
    v_blocked := CASE WHEN NEW.status = 'blocked' THEN 1 ELSE 0 END;
    v_cancelled := CASE WHEN NEW.status = 'cancelled' THEN 1 ELSE 0 END;
    v_reserved_delta := NEW.provider_units_reserved;
    v_billed_delta := NEW.provider_billed_units;
  ELSE
    v_old_pending := OLD.status IN ('pending_dispatch', 'queued', 'processing');
    v_new_pending := NEW.status IN ('pending_dispatch', 'queued', 'processing');
    v_old_accepted := COALESCE(OLD.provider_status IN ('accepted', 'sent', 'delivered'), false);
    v_new_accepted := COALESCE(NEW.provider_status IN ('accepted', 'sent', 'delivered'), false);
    v_old_delivered := COALESCE(OLD.provider_status = 'delivered', false);
    v_new_delivered := COALESCE(NEW.provider_status = 'delivered', false);

    v_pending := CASE WHEN v_new_pending THEN 1 ELSE 0 END
               - CASE WHEN v_old_pending THEN 1 ELSE 0 END;
    v_old_unknown := COALESCE(OLD.provider_status = 'unknown', false);
    v_new_unknown := COALESCE(NEW.provider_status = 'unknown', false);
    v_unknown := CASE WHEN v_new_unknown THEN 1 ELSE 0 END
               - CASE WHEN v_old_unknown THEN 1 ELSE 0 END;
    v_accepted := CASE WHEN v_new_accepted AND NOT v_old_accepted THEN 1 ELSE 0 END;
    v_delivered := CASE WHEN v_new_delivered AND NOT v_old_delivered THEN 1 ELSE 0 END;
    v_failed := CASE WHEN NEW.status = 'failed' AND OLD.status <> 'failed' THEN 1 ELSE 0 END;
    v_provider_failed := CASE WHEN NEW.provider_status IN ('failed', 'rejected')
      AND COALESCE(OLD.provider_status, '') NOT IN ('failed', 'rejected') THEN 1 ELSE 0 END;
    v_blocked := CASE WHEN NEW.status = 'blocked' AND OLD.status <> 'blocked' THEN 1 ELSE 0 END;
    v_cancelled := CASE WHEN NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN 1 ELSE 0 END;
    v_reserved_delta := NEW.provider_units_reserved - OLD.provider_units_reserved;
    v_billed_delta := NEW.provider_billed_units - OLD.provider_billed_units;
  END IF;

  INSERT INTO public.communication_monthly_summaries (
    tenant_id, period_start, channel, created_count, pending_count, unknown_count,
    provider_accepted_count, delivered_count, failed_count, provider_failed_count,
    blocked_count, cancelled_count, retry_attempt_count,
    provider_units_reserved, provider_units_billed, updated_at
  ) VALUES (
    NEW.tenant_id, v_period, NEW.channel, v_created, GREATEST(0, v_pending), GREATEST(0, v_unknown),
    v_accepted, v_delivered, v_failed, v_provider_failed, v_blocked, v_cancelled,
    0, GREATEST(0, v_reserved_delta), GREATEST(0, v_billed_delta), now()
  )
  ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
    created_count = GREATEST(0, communication_monthly_summaries.created_count + EXCLUDED.created_count),
    pending_count = GREATEST(0, communication_monthly_summaries.pending_count + v_pending),
    unknown_count = GREATEST(0, communication_monthly_summaries.unknown_count + v_unknown),
    provider_accepted_count = GREATEST(0, communication_monthly_summaries.provider_accepted_count + EXCLUDED.provider_accepted_count),
    delivered_count = GREATEST(0, communication_monthly_summaries.delivered_count + EXCLUDED.delivered_count),
    failed_count = GREATEST(0, communication_monthly_summaries.failed_count + EXCLUDED.failed_count),
    provider_failed_count = GREATEST(0, communication_monthly_summaries.provider_failed_count + EXCLUDED.provider_failed_count),
    blocked_count = GREATEST(0, communication_monthly_summaries.blocked_count + EXCLUDED.blocked_count),
    cancelled_count = GREATEST(0, communication_monthly_summaries.cancelled_count + EXCLUDED.cancelled_count),
    retry_attempt_count = GREATEST(0, communication_monthly_summaries.retry_attempt_count + EXCLUDED.retry_attempt_count),
    provider_units_reserved = GREATEST(0, communication_monthly_summaries.provider_units_reserved + v_reserved_delta),
    provider_units_billed = GREATEST(0, communication_monthly_summaries.provider_units_billed + v_billed_delta),
    updated_at = now();

  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.refresh_communication_monthly_summary() FROM PUBLIC;

CREATE TRIGGER trg_communication_outbox_monthly_summary
AFTER INSERT OR UPDATE OF status, provider_status, provider_units_reserved, provider_billed_units
ON public.communication_outbox
FOR EACH ROW EXECUTE FUNCTION app.refresh_communication_monthly_summary();

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_delivery_mode_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_simulation_units_consumed_check;

ALTER TABLE public.communication_outbox
  DROP COLUMN IF EXISTS delivery_mode,
  DROP COLUMN IF EXISTS simulation_units_consumed,
  DROP COLUMN IF EXISTS simulated_at;

ALTER TABLE public.communication_quota_counters
  DROP CONSTRAINT IF EXISTS communication_quota_counters_simulation_units_used_check,
  DROP COLUMN IF EXISTS simulation_units_used;

ALTER TABLE public.communication_monthly_summaries
  DROP CONSTRAINT IF EXISTS communication_monthly_summaries_simulated_count_check,
  DROP CONSTRAINT IF EXISTS communication_monthly_summaries_quota_units_consumed_check,
  DROP COLUMN IF EXISTS simulated_count,
  DROP COLUMN IF EXISTS quota_units_consumed;
