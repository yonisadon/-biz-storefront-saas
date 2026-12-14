-- Track supplier credits returned after an SMS was accepted but failed before
-- leaving Vibrate. Gross billed units remain auditable; refunds are separate.
BEGIN;

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_refunded_units integer NOT NULL DEFAULT 0
    CHECK (provider_refunded_units >= 0);

ALTER TABLE public.communication_quota_counters
  ADD COLUMN IF NOT EXISTS provider_units_refunded integer NOT NULL DEFAULT 0
    CHECK (provider_units_refunded >= 0);

ALTER TABLE public.communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS provider_units_refunded integer NOT NULL DEFAULT 0
    CHECK (provider_units_refunded >= 0);

ALTER TABLE public.communication_provider_event_ledger
  ADD COLUMN IF NOT EXISTS provider_refunded_units integer NOT NULL DEFAULT 0
    CHECK (provider_refunded_units >= 0);

CREATE OR REPLACE FUNCTION app.refresh_communication_provider_refunds()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $function$
DECLARE
  v_delta integer;
  v_period date;
BEGIN
  v_delta := CASE WHEN TG_OP = 'INSERT'
    THEN NEW.provider_refunded_units
    ELSE NEW.provider_refunded_units - OLD.provider_refunded_units
  END;
  IF v_delta <> 0 THEN
    v_period := date_trunc('month', NEW.created_at AT TIME ZONE 'UTC')::date;
    INSERT INTO public.communication_monthly_summaries
      (tenant_id, period_start, channel, provider_units_refunded, updated_at)
    VALUES (NEW.tenant_id, v_period, NEW.channel, v_delta, now())
    ON CONFLICT (tenant_id, period_start, channel) DO UPDATE
      SET provider_units_refunded = GREATEST(
        0, communication_monthly_summaries.provider_units_refunded + v_delta
      ),
      updated_at = now();
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_communication_outbox_provider_refunds ON public.communication_outbox;
CREATE TRIGGER trg_communication_outbox_provider_refunds
AFTER INSERT OR UPDATE OF provider_refunded_units
ON public.communication_outbox
FOR EACH ROW EXECUTE FUNCTION app.refresh_communication_provider_refunds();

REVOKE ALL ON FUNCTION app.refresh_communication_provider_refunds() FROM PUBLIC;

COMMENT ON COLUMN public.communication_outbox.provider_refunded_units IS
  'Supplier credits explicitly returned after an accepted SMS failed before leaving the provider; separate from gross provider_billed_units.';

COMMIT;
