-- Disposable PostgreSQL integration assertions for actual tenant RLS in Shared mode.
-- Run only after tenant-schema.sql and the full tenant migration smoke prerequisites.
-- This verifies row visibility as app_runtime, not as the migration/superuser role.

BEGIN;

INSERT INTO public.businesses (id, slug, name)
VALUES
  ('00000000-0000-0000-0000-000000000001', 'shared-rls-tenant-a', 'Shared RLS Tenant A'),
  ('00000000-0000-0000-0000-000000000099', 'shared-rls-tenant-b', 'Shared RLS Tenant B')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.products (id, tenant_id, kind, name)
VALUES
  ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000001', 'product', 'Tenant A product'),
  ('00000000-0000-0000-0000-000000000302', '00000000-0000-0000-0000-000000000099', 'product', 'Tenant B product')
ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE app_runtime;
SELECT set_config('app.current_tenant', '00000000-0000-0000-0000-000000000001', true);

DO $tenant_a$
BEGIN
  IF (SELECT count(*) FROM public.businesses
       WHERE id IN ('00000000-0000-0000-0000-000000000001',
                    '00000000-0000-0000-0000-000000000099')) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.businesses
                     WHERE id = '00000000-0000-0000-0000-000000000001')
     OR EXISTS (SELECT 1 FROM public.businesses
                 WHERE id = '00000000-0000-0000-0000-000000000099') THEN
    RAISE EXCEPTION 'app_runtime tenant A can see another tenant business or cannot see its own';
  END IF;
  IF (SELECT count(*) FROM public.products
       WHERE id IN ('00000000-0000-0000-0000-000000000301',
                    '00000000-0000-0000-0000-000000000302')) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.products
                     WHERE id = '00000000-0000-0000-0000-000000000301')
     OR EXISTS (SELECT 1 FROM public.products
                 WHERE id = '00000000-0000-0000-0000-000000000302') THEN
    RAISE EXCEPTION 'app_runtime tenant A can see another tenant product or cannot see its own';
  END IF;
END
$tenant_a$;

DO $tenant_a_write$
DECLARE
  affected integer;
BEGIN
  UPDATE public.businesses SET name = 'Tenant A business updated'
   WHERE id = '00000000-0000-0000-0000-000000000001';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'app_runtime tenant A cannot update its own business';
  END IF;

  UPDATE public.businesses SET name = 'cross-tenant business update must be blocked'
   WHERE id = '00000000-0000-0000-0000-000000000099';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'app_runtime tenant A updated tenant B business';
  END IF;

  UPDATE public.products SET name = 'Tenant A product updated'
   WHERE id = '00000000-0000-0000-0000-000000000301';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'app_runtime tenant A cannot update its own product';
  END IF;

  UPDATE public.products SET name = 'cross-tenant update must be blocked'
   WHERE id = '00000000-0000-0000-0000-000000000302';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'app_runtime tenant A updated tenant B product';
  END IF;

  DELETE FROM public.products
   WHERE id = '00000000-0000-0000-0000-000000000302';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'app_runtime tenant A deleted tenant B product';
  END IF;

  BEGIN
    INSERT INTO public.products (id, tenant_id, kind, name)
    VALUES ('00000000-0000-0000-0000-000000000303',
            '00000000-0000-0000-0000-000000000099',
            'product', 'cross-tenant insert must be blocked');
    RAISE EXCEPTION 'app_runtime tenant A inserted a row for tenant B';
  EXCEPTION
    WHEN insufficient_privilege OR check_violation THEN
      NULL;
  END;
END
$tenant_a_write$;

SELECT set_config('app.current_tenant', '00000000-0000-0000-0000-000000000099', true);

DO $tenant_b$
BEGIN
  IF (SELECT count(*) FROM public.businesses
       WHERE id IN ('00000000-0000-0000-0000-000000000001',
                    '00000000-0000-0000-0000-000000000099')) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.businesses
                     WHERE id = '00000000-0000-0000-0000-000000000099')
     OR EXISTS (SELECT 1 FROM public.businesses
                 WHERE id = '00000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'app_runtime tenant B can see another tenant business or cannot see its own';
  END IF;
  IF (SELECT count(*) FROM public.products
       WHERE id IN ('00000000-0000-0000-0000-000000000301',
                    '00000000-0000-0000-0000-000000000302')) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.products
                     WHERE id = '00000000-0000-0000-0000-000000000302')
     OR EXISTS (SELECT 1 FROM public.products
                 WHERE id = '00000000-0000-0000-0000-000000000301') THEN
    RAISE EXCEPTION 'app_runtime tenant B can see another tenant product or cannot see its own';
  END IF;
END
$tenant_b$;

DO $tenant_b_write$
DECLARE
  affected integer;
BEGIN
  UPDATE public.businesses SET name = 'Tenant B business updated'
   WHERE id = '00000000-0000-0000-0000-000000000099';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'app_runtime tenant B cannot update its own business';
  END IF;

  UPDATE public.businesses SET name = 'cross-tenant business update must be blocked'
   WHERE id = '00000000-0000-0000-0000-000000000001';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'app_runtime tenant B updated tenant A business';
  END IF;

  UPDATE public.products SET name = 'Tenant B product updated'
   WHERE id = '00000000-0000-0000-0000-000000000302';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN
    RAISE EXCEPTION 'app_runtime tenant B cannot update its own product';
  END IF;

  UPDATE public.products SET name = 'cross-tenant update must be blocked'
   WHERE id = '00000000-0000-0000-0000-000000000301';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'app_runtime tenant B updated tenant A product';
  END IF;

  DELETE FROM public.products
   WHERE id = '00000000-0000-0000-0000-000000000301';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN
    RAISE EXCEPTION 'app_runtime tenant B deleted tenant A product';
  END IF;
END
$tenant_b_write$;

SELECT set_config('app.current_tenant', '', true);

DO $no_tenant$
BEGIN
  IF EXISTS (SELECT 1 FROM public.businesses
              WHERE id IN ('00000000-0000-0000-0000-000000000001',
                           '00000000-0000-0000-0000-000000000099')) THEN
    RAISE EXCEPTION 'app_runtime without a tenant context can see tenant business rows';
  END IF;
  IF EXISTS (SELECT 1 FROM public.products
              WHERE id IN ('00000000-0000-0000-0000-000000000301',
                           '00000000-0000-0000-0000-000000000302')) THEN
    RAISE EXCEPTION 'app_runtime without a tenant context can see tenant rows';
  END IF;
END
$no_tenant$;

DO $no_tenant_write$
BEGIN
  BEGIN
    INSERT INTO public.products (id, tenant_id, kind, name)
    VALUES ('00000000-0000-0000-0000-000000000304',
            '00000000-0000-0000-0000-000000000001',
            'product', 'missing tenant context must be blocked');
    RAISE EXCEPTION 'app_runtime without tenant context inserted a tenant row';
  EXCEPTION
    WHEN insufficient_privilege OR check_violation THEN
      NULL;
  END;
END
$no_tenant_write$;

RESET ROLE;

DELETE FROM public.products
 WHERE id IN ('00000000-0000-0000-0000-000000000301',
              '00000000-0000-0000-0000-000000000302');

COMMIT;
