CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.products (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  appointment_duration_minutes integer NOT NULL DEFAULT 30
);

CREATE TABLE public.appointments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  service_id uuid,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  service_items_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb
);

INSERT INTO public.products (id, tenant_id, appointment_duration_minutes)
VALUES
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000001', 60),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000001', 30);

INSERT INTO public.appointments (id, tenant_id, service_id, start_at, end_at, service_items_snapshot)
VALUES
  ('00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '2026-12-28 14:00+00', '2026-12-28 15:00+00',
   '[{"product_id":"00000000-0000-0000-0000-000000000101","quantity":1}]'::jsonb),
  ('00000000-0000-0000-0000-000000000202', '00000000-0000-0000-0000-000000000001',
   NULL, '2026-12-28 15:00+00', '2026-12-28 16:30+00',
   '[{"product_id":"00000000-0000-0000-0000-000000000101","quantity":1},{"product_id":"00000000-0000-0000-0000-000000000102","quantity":1}]'::jsonb),
  ('00000000-0000-0000-0000-000000000203', '00000000-0000-0000-0000-000000000001',
   NULL, '2026-12-28 16:30+00', '2026-12-28 17:00+00', '[]'::jsonb);
