-- Add atomic per-tenant simulation quota counters and event-wide idempotency.
-- Simulation usage is deliberately separate from provider-reserved/billed usage.

CREATE TABLE IF NOT EXISTS public.communication_quota_counters (
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  period_start date NOT NULL CHECK (extract(day FROM period_start) = 1),
  simulation_units_used integer NOT NULL DEFAULT 0 CHECK (simulation_units_used >= 0),
  provider_units_reserved integer NOT NULL DEFAULT 0 CHECK (provider_units_reserved >= 0),
  provider_units_billed integer NOT NULL DEFAULT 0 CHECK (provider_units_billed >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, channel, period_start)
);

ALTER TABLE public.communication_quota_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communication_quota_counters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.communication_quota_counters;
CREATE POLICY tenant_isolation ON public.communication_quota_counters
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.communication_quota_counters TO app_runtime;

-- The idempotency key identifies the business event, not the transport.
-- A selected-channel change must not create a second message for that same event.
DROP INDEX IF EXISTS public.idx_communication_outbox_idempotency;
CREATE UNIQUE INDEX IF NOT EXISTS idx_communication_outbox_event_idempotency
  ON public.communication_outbox (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP TABLE IF EXISTS public.customer_sms_settings;

COMMENT ON TABLE public.communication_quota_counters IS
  'Atomic monthly communication accounting per tenant/channel. Simulated units are separate from provider reservations and provider-billed units.';
COMMENT ON COLUMN public.communication_outbox.idempotency_key IS
  'Deterministic event-level key shared across channels; dual-channel sends require a separately designed explicit event identity.';
