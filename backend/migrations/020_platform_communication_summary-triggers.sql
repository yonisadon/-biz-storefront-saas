-- Central admin projection for communication lifecycle. This trigger makes
-- queue transitions and their monthly aggregates atomic and idempotent.
-- No message body, phone, or provider payload is stored in the central Registry.

ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'simulation'
    CHECK (delivery_mode IN ('preview', 'simulation', 'provider')),
  ADD COLUMN IF NOT EXISTS quota_units integer NOT NULL DEFAULT 1
    CHECK (quota_units >= 1);

ALTER TABLE public.platform_communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS queue_pending_count integer NOT NULL DEFAULT 0 CHECK (queue_pending_count >= 0),
  ADD COLUMN IF NOT EXISTS queue_processing_count integer NOT NULL DEFAULT 0 CHECK (queue_processing_count >= 0),
  ADD COLUMN IF NOT EXISTS queue_failed_count integer NOT NULL DEFAULT 0 CHECK (queue_failed_count >= 0),
  ADD COLUMN IF NOT EXISTS queue_completed_count integer NOT NULL DEFAULT 0 CHECK (queue_completed_count >= 0),
  ADD COLUMN IF NOT EXISTS max_failed_attempts integer NOT NULL DEFAULT 0 CHECK (max_failed_attempts >= 0),
  ADD COLUMN IF NOT EXISTS failed_error_codes text[] NOT NULL DEFAULT ARRAY[]::text[];

CREATE OR REPLACE FUNCTION public.refresh_platform_communication_monthly_summary()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_period date;
  v_created integer := 0;
  v_pending integer := 0;
  v_processing integer := 0;
  v_failed integer := 0;
  v_queue_failed integer := 0;
  v_completed integer := 0;
  v_simulated integer := 0;
  v_blocked integer := 0;
  v_cancelled integer := 0;
  v_retries integer := 0;
  v_quota_delta integer := 0;
  v_failed_code text;
BEGIN
  v_period := date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date;

  IF TG_OP = 'INSERT' THEN
    v_created := 1;
    v_pending := CASE WHEN NEW.status = 'pending' THEN 1 ELSE 0 END;
    v_processing := CASE WHEN NEW.status = 'processing' THEN 1 ELSE 0 END;
    v_failed := CASE WHEN NEW.status = 'failed' THEN 1 ELSE 0 END;
    v_queue_failed := v_failed;
    v_completed := CASE WHEN NEW.status = 'completed' THEN 1 ELSE 0 END;
    v_simulated := CASE WHEN NEW.status = 'completed' AND NEW.delivery_mode = 'simulation' THEN 1 ELSE 0 END;
    v_blocked := CASE WHEN NEW.status = 'blocked' THEN 1 ELSE 0 END;
    v_cancelled := CASE WHEN NEW.status = 'cancelled' THEN 1 ELSE 0 END;
    v_quota_delta := CASE WHEN NEW.delivery_mode = 'simulation' THEN NEW.quota_units ELSE 0 END;
  ELSE
    v_pending := CASE WHEN NEW.status = 'pending' THEN 1 ELSE 0 END
               - CASE WHEN OLD.status = 'pending' THEN 1 ELSE 0 END;
    v_processing := CASE WHEN NEW.status = 'processing' THEN 1 ELSE 0 END
                  - CASE WHEN OLD.status = 'processing' THEN 1 ELSE 0 END;
    v_failed := CASE WHEN NEW.status = 'failed' AND OLD.status <> 'failed' THEN 1 ELSE 0 END;
    v_queue_failed := CASE WHEN NEW.status = 'failed' THEN 1 ELSE 0 END
                    - CASE WHEN OLD.status = 'failed' THEN 1 ELSE 0 END;
    v_completed := CASE WHEN NEW.status = 'completed' THEN 1 ELSE 0 END
                  - CASE WHEN OLD.status = 'completed' THEN 1 ELSE 0 END;
    v_simulated := CASE WHEN NEW.status = 'completed' AND NEW.delivery_mode = 'simulation'
                          AND OLD.status <> 'completed' THEN 1 ELSE 0 END;
    v_blocked := CASE WHEN NEW.status = 'blocked' AND OLD.status <> 'blocked' THEN 1 ELSE 0 END;
    v_cancelled := CASE WHEN NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN 1 ELSE 0 END;
    v_retries := GREATEST(0, NEW.attempt_count - GREATEST(OLD.attempt_count, 1));
    IF OLD.status IN ('pending', 'processing') AND NEW.status IN ('failed', 'blocked', 'cancelled')
       AND NEW.delivery_mode = 'simulation' THEN
      v_quota_delta := -OLD.quota_units;
    ELSIF OLD.status = 'failed' AND NEW.status = 'pending'
       AND NEW.delivery_mode = 'simulation' THEN
      v_quota_delta := NEW.quota_units;
    END IF;
  END IF;

  IF NEW.status = 'failed' AND NEW.last_error_code IS NOT NULL THEN
    v_failed_code := NEW.last_error_code;
  END IF;

  INSERT INTO public.platform_communication_monthly_summaries (
    tenant_id, period_start, channel, created_count, simulated_count,
    failed_count, blocked_count, cancelled_count, retry_attempt_count,
    quota_units_consumed, queue_pending_count, queue_processing_count,
    queue_failed_count, queue_completed_count, updated_at
  ) VALUES (
    NEW.tenant_id, v_period, NEW.channel, v_created, v_simulated,
    CASE WHEN v_failed > 0 THEN v_failed ELSE 0 END,
    v_blocked, v_cancelled, v_retries, GREATEST(0, v_quota_delta),
    GREATEST(0, v_pending), GREATEST(0, v_processing),
    GREATEST(0, v_queue_failed), GREATEST(0, v_completed), now()
  )
  ON CONFLICT (tenant_id, period_start, channel) DO UPDATE SET
    created_count = GREATEST(0, platform_communication_monthly_summaries.created_count + EXCLUDED.created_count),
    simulated_count = GREATEST(0, platform_communication_monthly_summaries.simulated_count + EXCLUDED.simulated_count),
    failed_count = GREATEST(0, platform_communication_monthly_summaries.failed_count + v_failed),
    blocked_count = GREATEST(0, platform_communication_monthly_summaries.blocked_count + EXCLUDED.blocked_count),
    cancelled_count = GREATEST(0, platform_communication_monthly_summaries.cancelled_count + EXCLUDED.cancelled_count),
    retry_attempt_count = GREATEST(0, platform_communication_monthly_summaries.retry_attempt_count + EXCLUDED.retry_attempt_count),
    quota_units_consumed = GREATEST(0, platform_communication_monthly_summaries.quota_units_consumed + v_quota_delta),
    queue_pending_count = GREATEST(0, platform_communication_monthly_summaries.queue_pending_count + v_pending),
    queue_processing_count = GREATEST(0, platform_communication_monthly_summaries.queue_processing_count + v_processing),
    queue_failed_count = GREATEST(0, platform_communication_monthly_summaries.queue_failed_count + v_queue_failed),
    queue_completed_count = GREATEST(0, platform_communication_monthly_summaries.queue_completed_count + v_completed),
    max_failed_attempts = CASE WHEN v_failed > 0 THEN GREATEST(platform_communication_monthly_summaries.max_failed_attempts, NEW.attempt_count)
                               ELSE platform_communication_monthly_summaries.max_failed_attempts END,
    failed_error_codes = CASE WHEN v_failed_code IS NOT NULL
      THEN ARRAY(SELECT DISTINCT codes.code FROM unnest(platform_communication_monthly_summaries.failed_error_codes || ARRAY[v_failed_code]) AS codes(code))
      ELSE platform_communication_monthly_summaries.failed_error_codes END,
    updated_at = now();

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_platform_communication_monthly_summary ON public.platform_communication_dispatch_queue;
CREATE TRIGGER trg_platform_communication_monthly_summary
AFTER INSERT OR UPDATE OF status, attempt_count, last_error_code
ON public.platform_communication_dispatch_queue
FOR EACH ROW EXECUTE FUNCTION public.refresh_platform_communication_monthly_summary();

-- One-time backfill preserves current queue visibility before old rows are cleaned up.
INSERT INTO public.platform_communication_monthly_summaries (
  tenant_id, period_start, channel, created_count, simulated_count,
  failed_count, blocked_count, cancelled_count, quota_units_consumed,
  queue_pending_count, queue_processing_count, queue_failed_count,
  queue_completed_count, max_failed_attempts, failed_error_codes, updated_at
)
SELECT q.tenant_id,
       date_trunc('month', q.created_at AT TIME ZONE 'UTC')::date,
       q.channel,
       count(*)::int,
       count(*) FILTER (WHERE q.status = 'completed' AND q.delivery_mode = 'simulation')::int,
       count(*) FILTER (WHERE q.status = 'failed')::int,
       count(*) FILTER (WHERE q.status = 'blocked')::int,
       count(*) FILTER (WHERE q.status = 'cancelled')::int,
       COALESCE(sum(CASE WHEN q.delivery_mode = 'simulation'
                          AND q.status NOT IN ('failed', 'blocked', 'cancelled')
                         THEN q.quota_units ELSE 0 END), 0)::int,
       count(*) FILTER (WHERE q.status = 'pending')::int,
       count(*) FILTER (WHERE q.status = 'processing')::int,
       count(*) FILTER (WHERE q.status = 'failed')::int,
       count(*) FILTER (WHERE q.status = 'completed')::int,
       COALESCE(max(q.attempt_count) FILTER (WHERE q.status = 'failed'), 0)::int,
       COALESCE(array_agg(DISTINCT q.last_error_code) FILTER (WHERE q.status = 'failed' AND q.last_error_code IS NOT NULL), ARRAY[]::text[]),
       now()
  FROM public.platform_communication_dispatch_queue q
 GROUP BY q.tenant_id, date_trunc('month', q.created_at AT TIME ZONE 'UTC')::date, q.channel
ON CONFLICT (tenant_id, period_start, channel) DO NOTHING;

REVOKE ALL ON FUNCTION public.refresh_platform_communication_monthly_summary() FROM PUBLIC;

COMMENT ON FUNCTION public.refresh_platform_communication_monthly_summary() IS
  'Maintains durable admin monthly communication summaries atomically with central dispatch queue lifecycle changes.';
