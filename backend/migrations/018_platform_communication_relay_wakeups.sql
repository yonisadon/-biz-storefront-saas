-- Targeted recovery registry for tenant-local communication outboxes.
-- Rows contain tenant routing metadata only; no customer data or message content.

BEGIN;

CREATE TABLE IF NOT EXISTS public.platform_communication_relay_wakeups (
  tenant_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  locked_until timestamptz,
  locked_by text,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_communication_relay_wakeups_due
  ON public.platform_communication_relay_wakeups (available_at, created_at, tenant_id)
  WHERE locked_until IS NULL;

CREATE INDEX IF NOT EXISTS idx_platform_communication_relay_wakeups_expired
  ON public.platform_communication_relay_wakeups (locked_until)
  WHERE locked_until IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.platform_communication_relay_wakeups TO app_runtime;

COMMENT ON TABLE public.platform_communication_relay_wakeups IS
  'Targeted recovery index for tenants whose immediate post-commit communication relay failed. Contains tenant routing metadata only; generation protects concurrent wakeups.';

COMMIT;
