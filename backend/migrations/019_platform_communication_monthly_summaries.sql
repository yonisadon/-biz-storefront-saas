-- Shared singleton cursor for fair dispatch claims and the low-frequency Relay safety sweep.
CREATE TABLE IF NOT EXISTS public.platform_communication_relay_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  last_dispatched_tenant_id uuid,
  last_tenant_id uuid,
  last_full_sweep_at timestamptz,
  sweep_has_failures boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_communication_relay_state (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_communication_relay_state
  ADD COLUMN IF NOT EXISTS last_full_sweep_at timestamptz,
  ADD COLUMN IF NOT EXISTS sweep_has_failures boolean NOT NULL DEFAULT false;

GRANT SELECT, INSERT, UPDATE ON public.platform_communication_relay_state TO app_runtime;

-- Add an explicit blocked state and durable central monthly summaries.
-- The central queue remains routing metadata only; no customer PII is stored here.

ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'simulation'
    CHECK (delivery_mode IN ('preview', 'simulation', 'provider')),
  ADD COLUMN IF NOT EXISTS quota_units integer NOT NULL DEFAULT 1
    CHECK (quota_units >= 1);

ALTER TABLE public.platform_communication_dispatch_queue
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_status_check;

ALTER TABLE public.platform_communication_dispatch_queue
  ADD CONSTRAINT platform_communication_dispatch_queue_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'blocked', 'cancelled'));

CREATE TABLE IF NOT EXISTS public.platform_communication_monthly_summaries (
  tenant_id uuid NOT NULL,
  period_start date NOT NULL CHECK (extract(day FROM period_start) = 1),
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  created_count integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  unknown_count integer NOT NULL DEFAULT 0 CHECK (unknown_count >= 0),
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
  queue_pending_count integer NOT NULL DEFAULT 0 CHECK (queue_pending_count >= 0),
  queue_processing_count integer NOT NULL DEFAULT 0 CHECK (queue_processing_count >= 0),
  queue_failed_count integer NOT NULL DEFAULT 0 CHECK (queue_failed_count >= 0),
  queue_completed_count integer NOT NULL DEFAULT 0 CHECK (queue_completed_count >= 0),
  max_failed_attempts integer NOT NULL DEFAULT 0 CHECK (max_failed_attempts >= 0),
  failed_error_codes text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, period_start, channel)
);

ALTER TABLE public.platform_communication_monthly_summaries
  ADD COLUMN IF NOT EXISTS unknown_count integer NOT NULL DEFAULT 0 CHECK (unknown_count >= 0);

-- Backfill central dispatch history into the durable admin read model.
-- Rows without a central dispatch reference are intentionally not fabricated here.
INSERT INTO public.platform_communication_monthly_summaries (
  tenant_id, period_start, channel, created_count, simulated_count,
  failed_count, blocked_count, cancelled_count, retry_attempt_count,
  quota_units_consumed, queue_pending_count, queue_processing_count,
  queue_failed_count, queue_completed_count, max_failed_attempts, failed_error_codes
)
SELECT
  tenant_id,
  date_trunc('month', created_at AT TIME ZONE 'UTC')::date,
  channel,
  count(*)::int,
  count(*) FILTER (WHERE status = 'completed' AND delivery_mode = 'simulation')::int,
  count(*) FILTER (WHERE status = 'failed')::int,
  count(*) FILTER (WHERE status = 'blocked')::int,
  count(*) FILTER (WHERE status = 'cancelled')::int,
  COALESCE(sum(GREATEST(attempt_count - 1, 0)), 0)::int,
  COALESCE(sum(quota_units) FILTER (
    WHERE delivery_mode = 'simulation' AND status IN ('pending', 'processing', 'completed')
  ), 0)::int,
  count(*) FILTER (WHERE status = 'pending')::int,
  count(*) FILTER (WHERE status = 'processing')::int,
  count(*) FILTER (WHERE status = 'failed')::int,
  count(*) FILTER (WHERE status = 'completed')::int,
  COALESCE(max(attempt_count) FILTER (WHERE status = 'failed'), 0)::int,
  COALESCE(array_agg(DISTINCT last_error_code) FILTER (
    WHERE status = 'failed' AND last_error_code IS NOT NULL
  ), '{}'::text[])
FROM public.platform_communication_dispatch_queue
GROUP BY tenant_id, date_trunc('month', created_at AT TIME ZONE 'UTC')::date, channel
ON CONFLICT (tenant_id, period_start, channel) DO NOTHING;

-- Deduplication ledger makes central summary updates safe under retries,
-- repeated webhook delivery, and reconciliation. event_key is a stable event
-- identity, not the provider's untrusted raw payload.
CREATE TABLE IF NOT EXISTS public.platform_communication_summary_events (
  tenant_id uuid NOT NULL,
  event_key text NOT NULL,
  period_start date NOT NULL CHECK (extract(day FROM period_start) = 1),
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  event_type text NOT NULL CHECK (event_type IN (
    'created', 'simulated', 'provider_accepted', 'delivered',
    'failed', 'provider_failed', 'blocked', 'cancelled', 'retry', 'quota_reserved',
    'quota_released', 'provider_reserved', 'provider_released', 'provider_billed',
    'queue_pending', 'queue_processing', 'queue_completed', 'queue_failed',
    'queue_blocked', 'queue_cancelled', 'queue_cancelled_pending', 'queue_requeued', 'queue_retry_pending',
    'simulation_quota_consumed', 'simulation_quota_released'
  )),
  units integer NOT NULL DEFAULT 0 CHECK (units >= 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_platform_communication_monthly_period
  ON public.platform_communication_monthly_summaries (period_start DESC, tenant_id, channel);

CREATE INDEX IF NOT EXISTS idx_platform_communication_summary_events_created
  ON public.platform_communication_summary_events (created_at, tenant_id, event_key);

-- Support the periodic per-tenant queue gauge reconciliation and admin transient retry scan.
CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_tenant_channel_created
  ON public.platform_communication_dispatch_queue (tenant_id, channel, created_at);

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_tenant_failed_updated
  ON public.platform_communication_dispatch_queue (tenant_id, updated_at, created_at)
  WHERE status = 'failed';

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_tenant_terminal_updated
  ON public.platform_communication_dispatch_queue (tenant_id, updated_at, communication_id)
  WHERE status IN ('completed', 'failed', 'blocked', 'cancelled');

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.platform_communication_monthly_summaries TO app_runtime;
GRANT SELECT, INSERT
  ON public.platform_communication_summary_events TO app_runtime;

COMMENT ON TABLE public.platform_communication_monthly_summaries IS
  'Durable monthly admin projection per business and channel; remains after individual Outbox and dispatch rows are cleaned up.';
COMMENT ON TABLE public.platform_communication_summary_events IS
  'Idempotency ledger for central monthly summary deltas; contains event metadata only, never message content or recipient PII.';
