-- Per-event customer SMS preferences. Seller notifications are intentionally out of scope.
CREATE TABLE IF NOT EXISTS public.customer_sms_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  appointment_confirmation boolean NOT NULL DEFAULT true,
  appointment_reminder boolean NOT NULL DEFAULT true,
  appointment_updated boolean NOT NULL DEFAULT true,
  appointment_cancelled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.customer_sms_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_sms_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_sms_settings;
CREATE POLICY tenant_isolation ON public.customer_sms_settings
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_sms_settings TO app_runtime;
