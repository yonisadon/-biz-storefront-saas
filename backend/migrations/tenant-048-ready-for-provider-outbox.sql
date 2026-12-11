-- Replace the active simulation-success state with an explicit provider-ready state.
-- Preserve provider_status and historical quota accounting exactly as recorded.
BEGIN;
UPDATE public.communication_outbox
   SET status = CASE WHEN status = 'simulated_sent' THEN 'ready_for_provider' ELSE status END,
       delivery_mode = CASE WHEN delivery_mode = 'simulation' THEN 'provider' ELSE delivery_mode END,
       updated_at = now()
 WHERE status = 'simulated_sent' OR delivery_mode = 'simulation';

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check;
ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_status_check
  CHECK (status IN (
    'pending_dispatch', 'queued', 'processing', 'ready_for_provider',
    'failed', 'blocked', 'cancelled', 'expired'
  ));

DROP INDEX IF EXISTS public.idx_communication_outbox_terminal_reconcile;
CREATE INDEX IF NOT EXISTS idx_communication_outbox_terminal_reconcile
  ON public.communication_outbox (updated_at, id)
  WHERE status IN ('ready_for_provider', 'failed', 'blocked', 'cancelled', 'expired');

COMMENT ON CONSTRAINT communication_outbox_status_check
  ON public.communication_outbox IS
  'Current internal Outbox lifecycle. Provider outcomes are stored only in provider_status. ready_for_provider means internal preparation succeeded; it does not mean sent or accepted.';
ALTER TABLE public.communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS ready_for_provider_count integer NOT NULL DEFAULT 0
    CHECK (ready_for_provider_count >= 0);

-- Preserve the cumulative monthly count after Outbox retention removes rows.
WITH ready AS (
  SELECT tenant_id, channel,
         date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start,
         count(*)::int AS ready_count
    FROM public.communication_outbox
   WHERE status = 'ready_for_provider'
   GROUP BY tenant_id, channel, date_trunc('month', created_at AT TIME ZONE 'UTC')::date
)
UPDATE public.communication_monthly_summaries s
   SET ready_for_provider_count = ready.ready_count
  FROM ready
 WHERE s.tenant_id = ready.tenant_id
   AND s.channel = ready.channel
   AND s.period_start = ready.period_start;

CREATE OR REPLACE FUNCTION app.refresh_communication_ready_for_provider_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $function$
DECLARE
  v_delta integer := 0;
  v_period date;
BEGIN
  v_period := date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date;
  IF TG_OP = 'INSERT' THEN
    v_delta := CASE WHEN NEW.status = 'ready_for_provider' THEN 1 ELSE 0 END;
  ELSE
    v_delta := CASE WHEN NEW.status = 'ready_for_provider' AND OLD.status <> 'ready_for_provider' THEN 1 ELSE 0 END;
  END IF;

  IF v_delta > 0 THEN
    INSERT INTO public.communication_monthly_summaries
      (tenant_id, period_start, channel, ready_for_provider_count, updated_at)
    VALUES (NEW.tenant_id, v_period, NEW.channel, v_delta, now())
    ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
      SET ready_for_provider_count = public.communication_monthly_summaries.ready_for_provider_count + EXCLUDED.ready_for_provider_count,
          updated_at = now();
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_communication_outbox_ready_for_provider_count ON public.communication_outbox;
CREATE TRIGGER trg_communication_outbox_ready_for_provider_count
AFTER INSERT OR UPDATE OF status ON public.communication_outbox
FOR EACH ROW EXECUTE FUNCTION app.refresh_communication_ready_for_provider_count();

REVOKE ALL ON FUNCTION app.refresh_communication_ready_for_provider_count() FROM PUBLIC;

COMMIT;
