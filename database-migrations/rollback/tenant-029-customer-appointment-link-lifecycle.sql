-- Rollback tenant-029: restore the previous capability-revocation policy.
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
UPDATE public.customer_appointment_access c
   SET expires_at = a.end_at
  FROM public.appointments a
 WHERE a.tenant_id = c.tenant_id AND a.id = c.appointment_id AND c.revoked_at IS NULL;
