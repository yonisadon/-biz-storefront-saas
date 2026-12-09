-- Idempotency ledger for provider API responses and delivery webhooks.
-- It stores normalized event metadata only, never raw provider payloads or customer PII.
CREATE TABLE IF NOT EXISTS public.communication_provider_event_ledger (
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  provider_name text NOT NULL CHECK (length(provider_name) BETWEEN 1 AND 64),
  provider_event_id text NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 256),
  communication_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  period_start date NOT NULL CHECK (extract(day FROM period_start) = 1),
  provider_status text NOT NULL CHECK (provider_status IN (
    'submitted', 'accepted', 'sent', 'delivered', 'failed', 'rejected', 'unknown'
  )),
  response_at timestamptz NOT NULL,
  provider_billed_units integer NOT NULL DEFAULT 0 CHECK (provider_billed_units >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider_name, provider_event_id)
);

ALTER TABLE public.communication_provider_event_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communication_provider_event_ledger FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.communication_provider_event_ledger;
CREATE POLICY tenant_isolation ON public.communication_provider_event_ledger
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT ON public.communication_provider_event_ledger TO app_runtime;

CREATE INDEX IF NOT EXISTS idx_communication_provider_event_ledger_message
  ON public.communication_provider_event_ledger (communication_id, response_at DESC);

COMMENT ON TABLE public.communication_provider_event_ledger IS
  'Deduplicates provider API responses and delivery webhooks by provider event ID; stores only normalized status, time, channel, and billed units.';
