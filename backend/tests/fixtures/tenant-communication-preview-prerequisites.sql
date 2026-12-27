CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS app;
CREATE OR REPLACE FUNCTION app.current_tenant_id()
RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_tenant', true), '')::uuid
$$;

CREATE TABLE public.businesses (
  id uuid PRIMARY KEY
);

INSERT INTO public.businesses (id)
VALUES ('00000000-0000-0000-0000-000000000001');

-- Minimal tables needed by the Shared-mode waitlist reference guard.
CREATE TABLE public.products (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  kind text NOT NULL
);
CREATE TABLE public.waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  service_ids uuid[] NOT NULL
);

-- Minimal appointment relation used by tenant-057 to backfill Outbox start snapshots.
CREATE TABLE public.appointments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_phone text,
  customer_phone_encrypted text,
  start_at timestamptz NOT NULL,
  CONSTRAINT appointments_customer_phone_storage_present
    CHECK (customer_phone IS NULL OR customer_phone_encrypted IS NULL)
);

INSERT INTO public.appointments (id, tenant_id, start_at)
VALUES (
  '00000000-0000-0000-0000-000000000002',
  '00000000-0000-0000-0000-000000000001',
  '2030-01-02T10:00:00Z'
);

CREATE TABLE public.customer_sms_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  appointment_confirmation boolean NOT NULL DEFAULT true,
  appointment_reminder boolean NOT NULL DEFAULT true,
  appointment_updated boolean NOT NULL DEFAULT true,
  appointment_cancelled boolean NOT NULL DEFAULT true
);

INSERT INTO public.customer_sms_settings (tenant_id)
VALUES ('00000000-0000-0000-0000-000000000001');

CREATE TABLE public.communication_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  appointment_id uuid,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  event_type text NOT NULL,
  language text NOT NULL,
  recipient_phone_encrypted text,
  message_text text,
  management_url text,
  encoding text,
  billable_units integer,
  fits_single_unit boolean,
  status text NOT NULL,
  provider_name text,
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT sms_outbox_status_check
  CHECK (status IN ('dry_run', 'blocked_length', 'sent', 'delivered'));
