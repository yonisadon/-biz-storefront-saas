-- Customer contact encryption storage and keyed blind-index structures.
-- Plaintext columns are retained for legacy rows and rollback compatibility.
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS customer_name_encrypted text,
  ADD COLUMN IF NOT EXISTS customer_phone_encrypted text;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS customer_phone_encrypted text,
  ALTER COLUMN customer_phone DROP NOT NULL;

ALTER TABLE public.waitlist_entries
  ADD COLUMN IF NOT EXISTS customer_name_encrypted text,
  ADD COLUMN IF NOT EXISTS customer_phone_encrypted text,
  ADD COLUMN IF NOT EXISTS customer_phone_lookup_hash text CHECK (customer_phone_lookup_hash IS NULL OR customer_phone_lookup_hash ~ '^[a-f0-9]{64}
  ALTER COLUMN customer_name DROP NOT NULL,
  ALTER COLUMN customer_phone DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.lead_customer_search_grams (
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL,
  token text NOT NULL CHECK (token ~ '^[a-f0-9]{64}
);

CREATE INDEX IF NOT EXISTS idx_lead_customer_search_grams_lookup
  ON public.lead_customer_search_grams (tenant_id, token, lead_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_waitlist_active_request_pii
  ON public.waitlist_entries (
    tenant_id, customer_phone_lookup_hash, service_ids, preferred_date,
    COALESCE(preferred_time, TIME '00:00')
  )
  WHERE status = 'waiting' AND customer_phone_lookup_hash IS NOT NULL;

ALTER TABLE public.lead_customer_search_grams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_customer_search_grams FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.lead_customer_search_grams;
CREATE POLICY tenant_isolation ON public.lead_customer_search_grams
  TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_customer_search_grams TO app_runtime;
),
  PRIMARY KEY (tenant_id, lead_id, token),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES public.leads(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lead_customer_search_grams_lookup
  ON public.lead_customer_search_grams (tenant_id, token, lead_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_waitlist_active_request_pii
  ON public.waitlist_entries (
    tenant_id, customer_phone_lookup_hash, service_ids, preferred_date,
    COALESCE(preferred_time, TIME '00:00')
  )
  WHERE status = 'waiting' AND customer_phone_lookup_hash IS NOT NULL;

ALTER TABLE public.lead_customer_search_grams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_customer_search_grams FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.lead_customer_search_grams;
CREATE POLICY tenant_isolation ON public.lead_customer_search_grams
  TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_customer_search_grams TO app_runtime;
),
  ALTER COLUMN customer_name DROP NOT NULL,
  ALTER COLUMN customer_phone DROP NOT NULL;

CREATE TABLE IF NOT EXISTS public.lead_customer_search_grams (
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL,
  token text NOT NULL CHECK (token ~ '^[a-f0-9]{64}
);

CREATE INDEX IF NOT EXISTS idx_lead_customer_search_grams_lookup
  ON public.lead_customer_search_grams (tenant_id, token, lead_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_waitlist_active_request_pii
  ON public.waitlist_entries (
    tenant_id, customer_phone_lookup_hash, service_ids, preferred_date,
    COALESCE(preferred_time, TIME '00:00')
  )
  WHERE status = 'waiting' AND customer_phone_lookup_hash IS NOT NULL;

ALTER TABLE public.lead_customer_search_grams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_customer_search_grams FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.lead_customer_search_grams;
CREATE POLICY tenant_isolation ON public.lead_customer_search_grams
  TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_customer_search_grams TO app_runtime;
),
  PRIMARY KEY (tenant_id, lead_id, token),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES public.leads(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lead_customer_search_grams_lookup
  ON public.lead_customer_search_grams (tenant_id, token, lead_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_waitlist_active_request_pii
  ON public.waitlist_entries (
    tenant_id, customer_phone_lookup_hash, service_ids, preferred_date,
    COALESCE(preferred_time, TIME '00:00')
  )
  WHERE status = 'waiting' AND customer_phone_lookup_hash IS NOT NULL;

ALTER TABLE public.lead_customer_search_grams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_customer_search_grams FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.lead_customer_search_grams;
CREATE POLICY tenant_isolation ON public.lead_customer_search_grams
  TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.lead_customer_search_grams TO app_runtime;
