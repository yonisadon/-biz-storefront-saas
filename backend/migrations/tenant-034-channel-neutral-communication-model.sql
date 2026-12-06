-- Extend the shared communication ledger into a channel-neutral delivery model.
-- Existing preview rows remain readable and are never picked up for dispatch.
-- No provider is configured or called by this migration.

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS sms_outbox_event_type_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_event_type_check,
  DROP CONSTRAINT IF EXISTS sms_outbox_status_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_delivery_mode_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_quota_units_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_simulation_units_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_billed_units_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_attempt_count_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_event_type_check
    CHECK (event_type IN (
      'appointment_confirmation',
      'appointment_reminder',
      'appointment_updated',
      'appointment_updated_by_business',
      'appointment_cancelled'
    )),
  ADD CONSTRAINT communication_outbox_status_check
    CHECK (status IN (
      'dry_run',
      'blocked_length',
      'pending_dispatch',
      'queued',
      'processing',
      'simulated_sent',
      'provider_accepted',
      'sent',
      'delivered',
      'failed',
      'blocked',
      'unknown',
      'cancelled',
      'expired'
    ));

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'preview',
  ADD COLUMN IF NOT EXISTS quota_units integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS simulation_units_consumed integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_billed_units integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS dispatch_enqueued_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_name text,
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS simulated_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error_code text;

-- Preserve the existing SMS segment estimate as the generic quota-unit estimate.
UPDATE public.communication_outbox
   SET quota_units = CASE
     WHEN channel = 'sms' THEN GREATEST(1, COALESCE(billable_units, 1))
     ELSE 1
   END
 WHERE quota_units = 1;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_delivery_mode_check
    CHECK (delivery_mode IN ('preview', 'simulation', 'provider')),
  ADD CONSTRAINT communication_outbox_quota_units_check
    CHECK (quota_units >= 1),
  ADD CONSTRAINT communication_outbox_simulation_units_check
    CHECK (simulation_units_consumed >= 0),
  ADD CONSTRAINT communication_outbox_provider_billed_units_check
    CHECK (provider_billed_units >= 0),
  ADD CONSTRAINT communication_outbox_attempt_count_check
    CHECK (attempt_count >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS idx_communication_outbox_idempotency
  ON public.communication_outbox (tenant_id, channel, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_communication_outbox_provider_message
  ON public.communication_outbox (provider_name, provider_message_id)
  WHERE provider_name IS NOT NULL AND provider_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_communication_outbox_dispatch_pending
  ON public.communication_outbox (next_attempt_at, created_at)
  WHERE status = 'pending_dispatch' AND dispatch_enqueued_at IS NULL;

-- One selected operational channel per business/event. This prevents accidental
-- duplicate SMS + WhatsApp sends for the same event. The seller may switch channel.
CREATE TABLE IF NOT EXISTS public.customer_communication_preferences (
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN (
    'appointment_confirmation',
    'appointment_reminder',
    'appointment_updated',
    'appointment_cancelled'
  )),
  channel text NOT NULL DEFAULT 'sms' CHECK (channel IN ('sms', 'whatsapp')),
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_type)
);

ALTER TABLE public.customer_communication_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_communication_preferences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_communication_preferences;
CREATE POLICY tenant_isolation ON public.customer_communication_preferences
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_communication_preferences TO app_runtime;

-- Migrate the existing seller SMS choices without changing their behavior.
INSERT INTO public.customer_communication_preferences
  (tenant_id, event_type, channel, enabled)
SELECT tenant_id, event_type, 'sms', enabled
  FROM (
    SELECT tenant_id, 'appointment_confirmation'::text AS event_type, appointment_confirmation AS enabled
      FROM public.customer_sms_settings
    UNION ALL
    SELECT tenant_id, 'appointment_reminder', appointment_reminder
      FROM public.customer_sms_settings
    UNION ALL
    SELECT tenant_id, 'appointment_updated', appointment_updated
      FROM public.customer_sms_settings
    UNION ALL
    SELECT tenant_id, 'appointment_cancelled', appointment_cancelled
      FROM public.customer_sms_settings
  ) existing_preferences
ON CONFLICT (tenant_id, event_type) DO NOTHING;

-- Provisioning creates the tenant business row after tenant migrations run.
-- This trigger supplies the same defaults for every newly created tenant business.
CREATE OR REPLACE FUNCTION app.create_default_customer_communication_preferences()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  INSERT INTO public.customer_communication_preferences
    (tenant_id, event_type, channel, enabled)
  VALUES
    (NEW.id, 'appointment_confirmation', 'sms', true),
    (NEW.id, 'appointment_reminder', 'sms', true),
    (NEW.id, 'appointment_updated', 'sms', true),
    (NEW.id, 'appointment_cancelled', 'sms', true)
  ON CONFLICT (tenant_id, event_type) DO NOTHING;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_business_default_customer_communication_preferences ON public.businesses;
CREATE TRIGGER trg_business_default_customer_communication_preferences
AFTER INSERT ON public.businesses
FOR EACH ROW EXECUTE FUNCTION app.create_default_customer_communication_preferences();

REVOKE ALL ON FUNCTION app.create_default_customer_communication_preferences() FROM PUBLIC;

COMMENT ON TABLE public.customer_communication_preferences IS
  'Tenant-scoped operational customer communication preferences. One selected channel per event prevents accidental duplicate SMS and WhatsApp delivery.';
COMMENT ON COLUMN public.communication_outbox.idempotency_key IS
  'Deterministic event/channel key used to prevent duplicate communication records; NULL for legacy preview rows.';
COMMENT ON COLUMN public.communication_outbox.delivery_mode IS
  'preview for legacy dry-run records, simulation for provider-free simulation, provider for explicitly enabled real delivery.';
