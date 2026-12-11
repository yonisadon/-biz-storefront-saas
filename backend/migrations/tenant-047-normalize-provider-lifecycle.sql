-- Normalize the old mixed Outbox status column into independent internal/provider states.
-- Preserve reservations for submitted/unknown provider outcomes; finalize legacy accepted and definitive failures.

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
    v_new_unknown := NEW.status = 'unknown' OR COALESCE(NEW.provider_status = 'unknown', false);
    v_unknown := CASE WHEN v_new_unknown THEN 1 ELSE 0 END;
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
    v_old_pending := OLD.status IN ('pending_dispatch', 'queued', 'processing');
    v_new_pending := NEW.status IN ('pending_dispatch', 'queued', 'processing');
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
    v_old_unknown := OLD.status = 'unknown' OR COALESCE(OLD.provider_status = 'unknown', false);
    v_new_unknown := NEW.status = 'unknown' OR COALESCE(NEW.provider_status = 'unknown', false);
    v_unknown := CASE WHEN v_new_unknown THEN 1 ELSE 0 END
                 - CASE WHEN v_old_unknown THEN 1 ELSE 0 END;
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
         count(*) FILTER (WHERE o.status IN ('pending_dispatch', 'queued', 'processing'))::int AS pending_count,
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

UPDATE public.communication_outbox
   SET provider_status = COALESCE(provider_status,
         CASE status
           WHEN 'accepted' THEN 'accepted'
           WHEN 'provider_accepted' THEN 'accepted'
           WHEN 'sent' THEN 'sent'
           WHEN 'delivered' THEN 'delivered'
           WHEN 'unknown' THEN 'unknown'
         END),
       provider_response_at = COALESCE(provider_response_at, accepted_at, delivered_at, failed_at, updated_at),
       provider_status_source = COALESCE(provider_status_source, 'reconciliation'),
       provider_response_code = CASE
         WHEN status = 'failed' AND provider_status IN ('failed', 'rejected')
         THEN COALESCE(provider_response_code, last_error_code)
         ELSE provider_response_code
       END,
       accepted_at = CASE
         WHEN COALESCE(provider_status,
           CASE status WHEN 'accepted' THEN 'accepted' WHEN 'provider_accepted' THEN 'accepted'
             WHEN 'sent' THEN 'sent' WHEN 'delivered' THEN 'delivered' END
         ) IN ('accepted', 'sent', 'delivered')
         THEN COALESCE(accepted_at, updated_at) ELSE accepted_at END,
       delivered_at = CASE
         WHEN COALESCE(provider_status, CASE status WHEN 'delivered' THEN 'delivered' END) = 'delivered'
         THEN COALESCE(delivered_at, updated_at) ELSE delivered_at END,
       failed_at = CASE
         WHEN COALESCE(provider_status,
           CASE WHEN status = 'failed' AND provider_status IN ('failed', 'rejected') THEN provider_status END
         ) IN ('failed', 'rejected')
         THEN COALESCE(failed_at, updated_at) ELSE failed_at END,
       simulated_at = COALESCE(simulated_at, updated_at),
       last_error_code = CASE
         WHEN status IN ('accepted', 'provider_accepted', 'sent', 'delivered', 'unknown')
           OR (status = 'failed' AND provider_status IN ('accepted', 'sent', 'delivered', 'failed', 'rejected'))
         THEN NULL ELSE last_error_code END,
       status = CASE
         WHEN status IN ('accepted', 'provider_accepted', 'sent', 'delivered', 'unknown')
           OR (status = 'failed' AND provider_status IN ('accepted', 'sent', 'delivered', 'failed', 'rejected'))
         THEN 'simulated_sent' ELSE status END,
       updated_at = now()
 WHERE status IN ('accepted', 'provider_accepted', 'sent', 'delivered', 'unknown')
    OR (status = 'failed' AND provider_status IN ('accepted', 'sent', 'delivered', 'failed', 'rejected'));

-- Reconcile any legacy quota allocation that had not yet moved from reserved
-- to consumed/released. The monthly Outbox trigger updates the business read model.
WITH candidates AS (
  SELECT id, tenant_id, channel, created_at,
         provider_quota_units_reserved,
         provider_units_reserved,
         (accepted_at IS NOT NULL OR provider_status IN ('accepted', 'sent', 'delivered')) AS consume_units
    FROM public.communication_outbox
   WHERE (provider_quota_units_reserved > 0 OR provider_units_reserved > 0)
     AND (
       accepted_at IS NOT NULL
       OR provider_status IN ('accepted', 'sent', 'delivered')
       OR (provider_status IN ('failed', 'rejected') AND accepted_at IS NULL)
       OR (provider_status IS NULL AND status IN ('failed', 'blocked', 'cancelled', 'expired'))
     )
), updated AS (
  UPDATE public.communication_outbox o
     SET provider_quota_units_reserved = 0,
         provider_quota_units_consumed = o.provider_quota_units_consumed
           + CASE WHEN c.consume_units THEN c.provider_quota_units_reserved ELSE 0 END,
         provider_units_reserved = 0,
         updated_at = now()
    FROM candidates c
   WHERE o.id = c.id
  RETURNING o.id
), totals AS (
  SELECT c.tenant_id, c.channel,
         date_trunc('month', c.created_at AT TIME ZONE 'UTC')::date AS period_start,
         sum(c.provider_quota_units_reserved)::int AS reserved_quota,
         sum(CASE WHEN c.consume_units THEN c.provider_quota_units_reserved ELSE 0 END)::int AS consumed_quota,
         sum(c.provider_units_reserved)::int AS reserved_supplier_units
    FROM candidates c
    JOIN updated u ON u.id = c.id
   GROUP BY c.tenant_id, c.channel, date_trunc('month', c.created_at AT TIME ZONE 'UTC')::date
)
UPDATE public.communication_quota_counters q
   SET provider_quota_units_reserved = GREATEST(0, q.provider_quota_units_reserved - totals.reserved_quota),
       provider_quota_units_used = q.provider_quota_units_used + totals.consumed_quota,
       provider_units_reserved = GREATEST(0, q.provider_units_reserved - totals.reserved_supplier_units),
       updated_at = now()
  FROM totals
 WHERE q.tenant_id = totals.tenant_id
   AND q.channel = totals.channel
   AND q.period_start = totals.period_start;

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_status_check
  CHECK (status IN (
    'pending_dispatch', 'queued', 'processing', 'simulated_sent',
    'failed', 'blocked', 'cancelled', 'expired'
  ));

DROP INDEX IF EXISTS public.idx_communication_outbox_terminal_reconcile;
CREATE INDEX IF NOT EXISTS idx_communication_outbox_terminal_reconcile
  ON public.communication_outbox (updated_at, id)
  WHERE status IN ('simulated_sent', 'failed', 'blocked', 'cancelled', 'expired');

COMMENT ON CONSTRAINT communication_outbox_status_check
  ON public.communication_outbox IS
  'Internal Outbox lifecycle only. Provider acceptance, delivery, rejection and uncertainty are stored exclusively in provider_status.';
COMMENT ON COLUMN public.communication_outbox.provider_status IS
  'Provider lifecycle only; never replace the internal Outbox status with a provider result.';
