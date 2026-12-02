-- SMS dry-run ledger and customer appointment access capabilities.
-- This migration is additive: no existing appointment or customer data is rewritten.

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS customer_language text NOT NULL DEFAULT 'he'
    CHECK (customer_language IN ('he', 'en', 'ru'));

ALTER TABLE public.waitlist_entries
  ADD COLUMN IF NOT EXISTS customer_language text NOT NULL DEFAULT 'he'
    CHECK (customer_language IN ('he', 'en', 'ru'));

CREATE TABLE IF NOT EXISTS public.customer_appointment_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  language text NOT NULL CHECK (language IN ('he', 'en', 'ru')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, appointment_id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, appointment_id)
    REFERENCES public.appointments(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_customer_appointment_access_active
  ON public.customer_appointment_access (tenant_id, token_hash, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.sms_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  appointment_id uuid,
  event_type text NOT NULL CHECK (event_type IN (
    'appointment_confirmation', 'appointment_reminder', 'appointment_updated', 'appointment_cancelled'
  )),
  language text NOT NULL CHECK (language IN ('he', 'en', 'ru')),
  recipient_phone_encrypted text,
  message_text text NOT NULL,
  management_url text,
  encoding text NOT NULL CHECK (encoding IN ('GSM-7', 'UCS-2')),
  billable_units integer NOT NULL CHECK (billable_units >= 1),
  fits_single_unit boolean NOT NULL,
  status text NOT NULL DEFAULT 'dry_run' CHECK (status IN ('dry_run', 'blocked_length', 'queued', 'sent', 'delivered', 'failed')),
  provider_message_id text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, appointment_id)
    REFERENCES public.appointments(tenant_id, id) ON DELETE SET NULL (appointment_id)
);

CREATE OR REPLACE FUNCTION app.revoke_customer_appointment_access_on_change()
RETURNS trigger
LANGUAGE plpgsql
AS $func$
BEGIN
  IF OLD.service_id IS DISTINCT FROM NEW.service_id
     OR OLD.service_name IS DISTINCT FROM NEW.service_name
     OR OLD.customer_phone IS DISTINCT FROM NEW.customer_phone
     OR OLD.customer_phone_encrypted IS DISTINCT FROM NEW.customer_phone_encrypted
     OR OLD.start_at IS DISTINCT FROM NEW.start_at
     OR OLD.end_at IS DISTINCT FROM NEW.end_at
     OR OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE public.customer_appointment_access
       SET revoked_at = COALESCE(revoked_at, now())
     WHERE tenant_id = NEW.tenant_id AND appointment_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END
$func$;

DROP TRIGGER IF EXISTS appointments_revoke_customer_access ON public.appointments;
CREATE TRIGGER appointments_revoke_customer_access
AFTER UPDATE OF service_id, service_name, customer_phone, customer_phone_encrypted, start_at, end_at, status
ON public.appointments
FOR EACH ROW EXECUTE FUNCTION app.revoke_customer_appointment_access_on_change();

CREATE INDEX IF NOT EXISTS idx_sms_outbox_tenant_created
  ON public.sms_outbox (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sms_outbox_appointment_event
  ON public.sms_outbox (tenant_id, appointment_id, event_type, created_at DESC);

ALTER TABLE public.customer_appointment_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_appointment_access FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_appointment_access;
CREATE POLICY tenant_isolation ON public.customer_appointment_access
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_appointment_access TO app_runtime;

ALTER TABLE public.sms_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.sms_outbox;
CREATE POLICY tenant_isolation ON public.sms_outbox
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sms_outbox TO app_runtime;
