-- Tenant-specific provider account routing.
-- A business can use its own Vibrate sub-account (key, sender and balance),
-- while tenants without an explicit route may use the platform channel default.
BEGIN;

CREATE TABLE IF NOT EXISTS public.platform_communication_provider_tenant_routes (
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  account_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, channel),
  FOREIGN KEY (account_id, channel)
    REFERENCES public.platform_communication_provider_accounts(id, channel)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_platform_communication_provider_tenant_routes_account
  ON public.platform_communication_provider_tenant_routes (account_id, channel);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.platform_communication_provider_tenant_routes TO app_runtime;
GRANT SELECT
  ON public.platform_communication_provider_tenant_routes TO app_superadmin;

COMMENT ON TABLE public.platform_communication_provider_tenant_routes IS
  'Optional per-business provider sub-account route. An explicit disabled tenant route blocks sending; only tenants without a row inherit the global channel route.';

COMMIT;
