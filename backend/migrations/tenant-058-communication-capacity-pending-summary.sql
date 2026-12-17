-- Maintain the tenant-facing monthly projection transactionally with Outbox changes.
-- The Outbox remains the source of message-level truth; the summary is a compact read model.

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_units_reserved integer NOT NULL DEFAULT 0
    CHECK (provider_units_reserved >= 0);

ALTER TABLE public.communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS pending_count integer NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  ADD COLUMN IF NOT EXISTS unknown_count integer NOT NULL DEFAULT 0 CHECK (unknown_count >= 0);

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
  v_simulated integer := 0;
  v_accepted integer := 0;
  v_delivered integer := 0;
  v_failed integer := 0;
  v_provider_failed integer := 0;
  v_blocked integer := 0;
  v_cancelled integer := 0;
  v_quota_delta integer := 0;
  v_reserved_delta integer := 0;
  v_billed_delta integer := 0;
  v_old_pending boolean := false;
  v_new_pending boolean := false;
  v_old_accepted boolean := false;
  v_new_accepted boolean := false;
  v_old_delivered boolean := false;
  v_new_delivered boolean := false;
BEGIN
  v_period := date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date;

  IF TG_OP = 'INSERT' THEN
    v_created := 1;
    v_new_pending := NEW.status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity');
    v_pending := CASE WHEN v_new_pending THEN 1 ELSE 0 END;
    v_unknown := CASE WHEN NEW.status = 'unknown' THEN 1 ELSE 0 END;
    v_new_accepted := NEW.status = 'provider_accepted'
      OR COALESCE(NEW.provider_status IN ('accepted', 'sent', 'delivered'), false);
    v_new_delivered := NEW.status = 'delivered'
      OR COALESCE(NEW.provider_status = 'delivered', false);
    v_accepted := CASE WHEN v_new_accepted THEN 1 ELSE 0 END;
    v_delivered := CASE WHEN v_new_delivered THEN 1 ELSE 0 END;
    v_simulated := CASE WHEN NEW.status = 'simulated_sent' THEN 1 ELSE 0 END;
    v_failed := CASE WHEN NEW.status = 'failed' THEN 1 ELSE 0 END;
    v_provider_failed := CASE WHEN NEW.provider_status IN ('failed', 'rejected') THEN 1 ELSE 0 END;
    v_blocked := CASE WHEN NEW.status = 'blocked' THEN 1 ELSE 0 END;
    v_cancelled := CASE WHEN NEW.status = 'cancelled' THEN 1 ELSE 0 END;
    v_quota_delta := NEW.simulation_units_consumed;
    v_reserved_delta := NEW.provider_units_reserved;
    v_billed_delta := NEW.provider_billed_units;
  ELSE
    v_old_pending := OLD.status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity');
    v_new_pending := NEW.status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity');
    v_old_accepted := OLD.status = 'provider_accepted'
      OR COALESCE(OLD.provider_status IN ('accepted', 'sent', 'delivered'), false);
    v_new_accepted := NEW.status = 'provider_accepted'
      OR COALESCE(NEW.provider_status IN ('accepted', 'sent', 'delivered'), false);
    v_old_delivered := OLD.status = 'delivered'
      OR COALESCE(OLD.provider_status = 'delivered', false);
    v_new_delivered := NEW.status = 'delivered'
      OR COALESCE(NEW.provider_status = 'delivered', false);

    v_pending := CASE WHEN v_new_pending THEN 1 ELSE 0 END
               - CASE WHEN v_old_pending THEN 1 ELSE 0 END;
    v_unknown := CASE WHEN NEW.status = 'unknown' AND OLD.status <> 'unknown' THEN 1
                      WHEN OLD.status = 'unknown' AND NEW.status <> 'unknown' THEN -1 ELSE 0 END;
    v_simulated := CASE WHEN NEW.status = 'simulated_sent' AND OLD.status <> 'simulated_sent' THEN 1 ELSE 0 END;
    v_accepted := CASE WHEN v_new_accepted AND NOT v_old_accepted THEN 1 ELSE 0 END;
    v_delivered := CASE WHEN v_new_delivered AND NOT v_old_delivered THEN 1 ELSE 0 END;
    v_failed := CASE WHEN NEW.status = 'failed' AND OLD.status <> 'failed' THEN 1 ELSE 0 END;
    v_provider_failed := CASE WHEN NEW.provider_status IN ('failed', 'rejected')
      AND COALESCE(OLD.provider_status, '') NOT IN ('failed', 'rejected') THEN 1 ELSE 0 END;
    v_blocked := CASE WHEN NEW.status = 'blocked' AND OLD.status <> 'blocked' THEN 1 ELSE 0 END;
    v_cancelled := CASE WHEN NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN 1 ELSE 0 END;
    v_quota_delta := NEW.simulation_units_consumed - OLD.simulation_units_consumed;
    v_reserved_delta := NEW.provider_units_reserved - OLD.provider_units_reserved;
    v_billed_delta := NEW.provider_billed_units - OLD.provider_billed_units;
  END IF;

  INSERT INTO public.communication_monthly_summaries (
    tenant_id, period_start, channel, created_count, pending_count, unknown_count,
    simulated_count, provider_accepted_count, delivered_count,
    failed_count, provider_failed_count, blocked_count, cancelled_count, retry_attempt_count,
    quota_units_consumed, provider_units_reserved, provider_units_billed, updated_at
  ) VALUES (
    NEW.tenant_id, v_period, NEW.channel, v_created, GREATEST(0, v_pending), GREATEST(0, v_unknown),
    v_simulated, v_accepted, v_delivered, v_failed, v_provider_failed, v_blocked, v_cancelled,
    0, GREATEST(0, v_quota_delta), GREATEST(0, v_reserved_delta),
    GREATEST(0, v_billed_delta), now()
  )
  ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
    created_count = GREATEST(0, communication_monthly_summaries.created_count + EXCLUDED.created_count),
    pending_count = GREATEST(0, communication_monthly_summaries.pending_count + v_pending),
    unknown_count = GREATEST(0, communication_monthly_summaries.unknown_count + v_unknown),
    simulated_count = GREATEST(0, communication_monthly_summaries.simulated_count + EXCLUDED.simulated_count),
    provider_accepted_count = GREATEST(0, communication_monthly_summaries.provider_accepted_count + EXCLUDED.provider_accepted_count),
    delivered_count = GREATEST(0, communication_monthly_summaries.delivered_count + EXCLUDED.delivered_count),
    failed_count = GREATEST(0, communication_monthly_summaries.failed_count + EXCLUDED.failed_count),
    provider_failed_count = GREATEST(0, communication_monthly_summaries.provider_failed_count + EXCLUDED.provider_failed_count),
    blocked_count = GREATEST(0, communication_monthly_summaries.blocked_count + EXCLUDED.blocked_count),
    cancelled_count = GREATEST(0, communication_monthly_summaries.cancelled_count + EXCLUDED.cancelled_count),
    retry_attempt_count = GREATEST(0, communication_monthly_summaries.retry_attempt_count + EXCLUDED.retry_attempt_count),
    quota_units_consumed = GREATEST(0, communication_monthly_summaries.quota_units_consumed + v_quota_delta),
    provider_units_reserved = GREATEST(0, communication_monthly_summaries.provider_units_reserved + v_reserved_delta),
    provider_units_billed = GREATEST(0, communication_monthly_summaries.provider_units_billed + v_billed_delta),
    updated_at = now();

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_communication_outbox_monthly_summary ON public.communication_outbox;
CREATE TRIGGER trg_communication_outbox_monthly_summary
AFTER INSERT OR UPDATE OF status, provider_status, simulation_units_consumed,
  provider_units_reserved, provider_billed_units
ON public.communication_outbox
FOR EACH ROW EXECUTE FUNCTION app.refresh_communication_monthly_summary();

-- One-time migration backfill preserves both Outbox history and quota counters.
WITH messages AS (
  SELECT o.tenant_id,
         date_trunc('month', o.created_at AT TIME ZONE 'UTC')::date AS period_start,
         o.channel,
         count(*)::int AS created_count,
         count(*) FILTER (WHERE o.status IN ('pending_dispatch', 'queued', 'processing', 'waiting_for_capacity'))::int AS pending_count,
         count(*) FILTER (WHERE o.status = 'unknown')::int AS unknown_count,
         count(*) FILTER (WHERE o.status = 'simulated_sent')::int AS simulated_count,
         count(*) FILTER (WHERE o.status = 'provider_accepted' OR o.provider_status IN ('accepted', 'sent', 'delivered'))::int AS provider_accepted_count,
         count(*) FILTER (WHERE o.status = 'delivered' OR o.provider_status = 'delivered')::int AS delivered_count,
         count(*) FILTER (WHERE o.status = 'failed')::int AS failed_count,
         count(*) FILTER (WHERE o.provider_status IN ('failed', 'rejected'))::int AS provider_failed_count,
         count(*) FILTER (WHERE o.status = 'blocked')::int AS blocked_count,
         count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled_count,
         0::int AS retry_attempt_count,
         COALESCE(sum(o.provider_units_reserved), 0)::int AS provider_units_reserved,
         COALESCE(sum(o.provider_billed_units), 0)::int AS provider_units_billed
    FROM public.communication_outbox o
   GROUP BY o.tenant_id, date_trunc('month', o.created_at AT TIME ZONE 'UTC')::date, o.channel
), quota AS (
  SELECT tenant_id, period_start, channel,
         simulation_units_used AS quota_units_consumed,
         provider_units_reserved, provider_units_billed
    FROM public.communication_quota_counters
)
INSERT INTO public.communication_monthly_summaries (
  tenant_id, period_start, channel, created_count, pending_count, unknown_count,
  simulated_count, provider_accepted_count, delivered_count, failed_count,
  provider_failed_count, blocked_count, cancelled_count, retry_attempt_count, quota_units_consumed,
  provider_units_reserved, provider_units_billed, updated_at
)
SELECT COALESCE(m.tenant_id, q.tenant_id),
       COALESCE(m.period_start, q.period_start),
       COALESCE(m.channel, q.channel),
       COALESCE(m.created_count, 0), COALESCE(m.pending_count, 0), COALESCE(m.unknown_count, 0),
       COALESCE(m.simulated_count, 0), COALESCE(m.provider_accepted_count, 0),
       COALESCE(m.delivered_count, 0), COALESCE(m.failed_count, 0),
       COALESCE(m.provider_failed_count, 0), COALESCE(m.blocked_count, 0), COALESCE(m.cancelled_count, 0),
       COALESCE(m.retry_attempt_count, 0), COALESCE(q.quota_units_consumed, 0),
       COALESCE(q.provider_units_reserved, m.provider_units_reserved, 0),
       COALESCE(q.provider_units_billed, m.provider_units_billed, 0), now()
  FROM messages m
  FULL OUTER JOIN quota q
    ON q.tenant_id = m.tenant_id AND q.period_start = m.period_start AND q.channel = m.channel
ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
  SET pending_count = EXCLUDED.pending_count,
      unknown_count = EXCLUDED.unknown_count,
      updated_at = now();

REVOKE ALL ON FUNCTION app.refresh_communication_monthly_summary() FROM PUBLIC;

COMMENT ON FUNCTION app.refresh_communication_monthly_summary() IS
  'Maintains compact tenant monthly communication summaries in the same transaction as Outbox lifecycle transitions.';
