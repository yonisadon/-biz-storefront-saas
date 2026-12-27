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

SELECT set_config('app.current_tenant', '00000000-0000-0000-0000-000000000099', true);

DO $tenant_b$
BEGIN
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

SELECT set_config('app.current_tenant', '', true);

DO $no_tenant$
BEGIN
  IF EXISTS (SELECT 1 FROM public.products
              WHERE id IN ('00000000-0000-0000-0000-000000000301',
                           '00000000-0000-0000-0000-000000000302')) THEN
    RAISE EXCEPTION 'app_runtime without a tenant context can see tenant rows';
  END IF;
END
$no_tenant$;

RESET ROLE;

DELETE FROM public.products
 WHERE id IN ('00000000-0000-0000-0000-000000000301',
              '00000000-0000-0000-0000-000000000302');

COMMIT;
