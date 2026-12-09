-- Complete the tenant-local provider response and monthly usage model.
-- Provider metadata is intentionally separate from the customer-facing lifecycle
-- status. Do not store phone numbers, message bodies, tokens, or raw webhook bodies here.

-- Provider quota accounting fields are kept separate from the supplier's own billable units.
ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_quota_units_reserved integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_quota_units_consumed integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_units_reserved integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_units_reserved_total integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_message_id text;

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_quota_reserved_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_quota_consumed_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_units_reserved_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_provider_units_reserved_total_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_provider_quota_reserved_check CHECK (provider_quota_units_reserved >= 0),
  ADD CONSTRAINT communication_outbox_provider_quota_consumed_check CHECK (provider_quota_units_consumed >= 0),
  ADD CONSTRAINT communication_outbox_provider_units_reserved_check CHECK (provider_units_reserved >= 0),
  ADD CONSTRAINT communication_outbox_provider_units_reserved_total_check CHECK (provider_units_reserved_total >= 0);

ALTER TABLE public.communication_quota_counters
  ADD COLUMN IF NOT EXISTS provider_quota_units_reserved integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_quota_units_used integer NOT NULL DEFAULT 0;

ALTER TABLE public.communication_quota_counters
  DROP CONSTRAINT IF EXISTS communication_quota_provider_reserved_check,
  DROP CONSTRAINT IF EXISTS communication_quota_provider_used_check;

ALTER TABLE public.communication_quota_counters
  ADD CONSTRAINT communication_quota_provider_reserved_check CHECK (provider_quota_units_reserved >= 0),
  ADD CONSTRAINT communication_quota_provider_used_check CHECK (provider_quota_units_used >= 0);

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

-- Durable provider event deduplication. This table contains identifiers and
-- normalized status only; it deliberately has no phone/body or raw webhook payload.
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
GRANT SELECT, INSERT, UPDATE, DELETE ON public.communication_provider_event_ledger TO app_runtime;

CREATE INDEX IF NOT EXISTS idx_communication_provider_event_communication
  ON public.communication_provider_event_ledger (communication_id, response_at DESC);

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

-- One-time backfill so existing businesses see their historical month totals
-- immediately after the migration. The summary table is the read model going forward.
INSERT INTO public.communication_monthly_summaries (
  tenant_id, period_start, channel, created_count, simulated_count,
  provider_accepted_count, delivered_count, failed_count, provider_failed_count,
  blocked_count, cancelled_count, quota_units_consumed,
  provider_quota_units_reserved, provider_quota_units_consumed,
  provider_units_reserved, provider_units_billed
)
SELECT
  (SELECT id FROM public.businesses ORDER BY id LIMIT 1),
  date_trunc('month', created_at AT TIME ZONE 'UTC')::date,
  channel,
  count(*)::int,
  count(*) FILTER (WHERE status = 'simulated_sent')::int,
  count(*) FILTER (WHERE status = 'provider_accepted' OR provider_status IN ('accepted', 'sent', 'delivered'))::int,
  count(*) FILTER (WHERE status = 'delivered' OR provider_status = 'delivered')::int,
  count(*) FILTER (WHERE status = 'failed')::int,
  count(*) FILTER (WHERE provider_status IN ('failed', 'rejected'))::int,
  count(*) FILTER (WHERE status = 'blocked')::int,
  count(*) FILTER (WHERE status = 'cancelled')::int,
  COALESCE(sum(simulation_units_consumed), 0)::int,
  COALESCE(sum(provider_quota_units_reserved), 0)::int,
  COALESCE(sum(provider_quota_units_consumed), 0)::int,
  COALESCE(sum(provider_units_reserved), 0)::int,
  COALESCE(sum(provider_billed_units), 0)::int
FROM public.communication_outbox
GROUP BY date_trunc('month', created_at AT TIME ZONE 'UTC')::date, channel
ON CONFLICT (tenant_id, period_start, channel) DO NOTHING;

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
