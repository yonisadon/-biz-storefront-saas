-- Public customer reviews are tenant-scoped and independent of CRM/appointment retention.
CREATE TABLE IF NOT EXISTS public.customer_reviews (
  tenant_id uuid NOT NULL DEFAULT app.current_tenant_id() REFERENCES public.businesses(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  display_name text CHECK (display_name IS NULL OR char_length(display_name) <= 80),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 500),
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_customer_reviews_public
  ON public.customer_reviews (tenant_id, created_at DESC)
  WHERE is_hidden = false;

CREATE TABLE IF NOT EXISTS public.customer_review_reports (
  tenant_id uuid NOT NULL DEFAULT app.current_tenant_id() REFERENCES public.businesses(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('spam', 'abuse', 'inappropriate', 'other')),
  details text CHECK (details IS NULL OR char_length(details) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES public.customer_reviews (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_customer_review_reports_review
  ON public.customer_review_reports (tenant_id, review_id, created_at DESC);

ALTER TABLE public.customer_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_reviews;
CREATE POLICY tenant_isolation ON public.customer_reviews
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_reviews TO app_runtime;

ALTER TABLE public.customer_review_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_review_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_review_reports;
CREATE POLICY tenant_isolation ON public.customer_review_reports
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_review_reports TO app_runtime;
