-- Complete the tenant-local provider response and monthly usage model.
-- Provider metadata is intentionally separate from the customer-facing lifecycle
-- status. Do not store phone numbers, message bodies, tokens, or raw webhook bodies here.

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_status text,
  ADD COLUMN IF NOT EXISTS provider_response_code text,
  ADD COLUMN IF NOT EXISTS provider_response_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_status_source text,
  ADD COLUMN IF NOT EXISTS provider_response_metadata jsonb;

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_status_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_status_source_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_provider_status_check
    CHECK (provider_status IS NULL OR provider_status IN (
      'submitted', 'accepted', 'sent', 'delivered', 'failed', 'rejected', 'unknown'
    )),
  ADD CONSTRAINT communication_outbox_provider_status_source_check
    CHECK (provider_status_source IS NULL OR provider_status_source IN (
      'api_response', 'webhook', 'reconciliation'
    ));

CREATE INDEX IF NOT EXISTS idx_communication_outbox_provider_status
  ON public.communication_outbox (provider_status, provider_response_at)
  WHERE provider_status IS NOT NULL;

-- A compact business-facing monthly projection. The existing quota counter
-- remains authoritative for quota arithmetic; this table is for fast status
-- summaries and does not contain per-message data.
CREATE TABLE IF NOT EXISTS public.communication_monthly_summaries (
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  period_start date NOT NULL CHECK (extract(day FROM period_start) = 1),
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  created_count integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  simulated_count integer NOT NULL DEFAULT 0 CHECK (simulated_count >= 0),
  provider_accepted_count integer NOT NULL DEFAULT 0 CHECK (provider_accepted_count >= 0),
  delivered_count integer NOT NULL DEFAULT 0 CHECK (delivered_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  provider_failed_count integer NOT NULL DEFAULT 0 CHECK (provider_failed_count >= 0),
  blocked_count integer NOT NULL DEFAULT 0 CHECK (blocked_count >= 0),
  cancelled_count integer NOT NULL DEFAULT 0 CHECK (cancelled_count >= 0),
  retry_attempt_count integer NOT NULL DEFAULT 0 CHECK (retry_attempt_count >= 0),
  quota_units_consumed integer NOT NULL DEFAULT 0 CHECK (quota_units_consumed >= 0),
  provider_quota_units_reserved integer NOT NULL DEFAULT 0 CHECK (provider_quota_units_reserved >= 0),
  provider_quota_units_consumed integer NOT NULL DEFAULT 0 CHECK (provider_quota_units_consumed >= 0),
  provider_units_reserved integer NOT NULL DEFAULT 0 CHECK (provider_units_reserved >= 0),
  provider_units_billed integer NOT NULL DEFAULT 0 CHECK (provider_units_billed >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, period_start, channel)
);

ALTER TABLE public.communication_monthly_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communication_monthly_summaries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.communication_monthly_summaries;
CREATE POLICY tenant_isolation ON public.communication_monthly_summaries
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.communication_monthly_summaries TO app_runtime;

COMMENT ON COLUMN public.communication_outbox.provider_status IS
  'Normalized status returned by the provider or a verified delivery webhook; distinct from BTime internal status.';
COMMENT ON COLUMN public.communication_outbox.provider_response_metadata IS
  'Allowlisted, sanitized provider response metadata only. Never store raw payloads, customer PII, message content, or credentials.';
COMMENT ON TABLE public.communication_monthly_summaries IS
  'Fast tenant-facing monthly communication summary; updated idempotently by lifecycle transitions.';
