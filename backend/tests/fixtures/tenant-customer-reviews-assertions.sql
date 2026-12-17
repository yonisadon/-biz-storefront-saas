SET ROLE app_runtime;
SELECT set_config('app.current_tenant_id', '00000000-0000-0000-0000-000000000001', false);

INSERT INTO public.customer_reviews (rating, display_name, body)
VALUES (5, 'Test customer', 'A useful review')
RETURNING id AS review_id \gset

INSERT INTO public.customer_review_reports (review_id, reason, details)
VALUES (:'review_id', 'inappropriate', 'Smoke-test report');

DO $$
BEGIN
  IF (SELECT count(*) FROM public.customer_reviews) <> 1 THEN
    RAISE EXCEPTION 'Tenant one must see its own review';
  END IF;
  IF (SELECT count(*) FROM public.customer_review_reports) <> 1 THEN
    RAISE EXCEPTION 'Tenant one must see its own report';
  END IF;
END $$;

UPDATE public.customer_reviews SET is_hidden = true WHERE id = :'review_id';
DO $$
BEGIN
  IF (SELECT count(*) FROM public.customer_reviews WHERE is_hidden = false) <> 0 THEN
    RAISE EXCEPTION 'Hidden review must not be public';
  END IF;
END $$;
UPDATE public.customer_reviews SET is_hidden = false WHERE id = :'review_id';

SELECT set_config('app.current_tenant_id', '00000000-0000-0000-0000-000000000002', false);
DO $$
BEGIN
  IF (SELECT count(*) FROM public.customer_reviews) <> 0 THEN
    RAISE EXCEPTION 'Tenant two must not see tenant one reviews';
  END IF;
  IF (SELECT count(*) FROM public.customer_review_reports) <> 0 THEN
    RAISE EXCEPTION 'Tenant two must not see tenant one reports';
  END IF;
END $$;
RESET ROLE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'customer_reviews'
       AND column_name IN ('lead_id', 'appointment_id')
  ) THEN
    RAISE EXCEPTION 'Reviews must remain independent of CRM and appointments';
  END IF;
END $$;
