-- Revoke customer appointment-management links immediately on cancellation.
-- Rescheduling keeps the existing link active; changing service/contact still revokes it.
CREATE OR REPLACE FUNCTION app.revoke_customer_appointment_access_on_change()
RETURNS trigger
LANGUAGE plpgsql
AS $func$
BEGIN
  IF (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'cancelled')
     OR OLD.service_id IS DISTINCT FROM NEW.service_id
     OR OLD.service_name IS DISTINCT FROM NEW.service_name
     OR OLD.customer_phone IS DISTINCT FROM NEW.customer_phone
     OR OLD.customer_phone_encrypted IS DISTINCT FROM NEW.customer_phone_encrypted THEN
    UPDATE public.customer_appointment_access
       SET revoked_at = COALESCE(revoked_at, now())
     WHERE tenant_id = NEW.tenant_id AND appointment_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END
$func$;

-- Existing cancelled appointments from the previous lifecycle are also made read-only immediately.
UPDATE public.customer_appointment_access c
   SET revoked_at = COALESCE(c.revoked_at, now())
  FROM public.appointments a
 WHERE a.tenant_id = c.tenant_id
   AND a.id = c.appointment_id
   AND a.status = 'cancelled'
   AND c.revoked_at IS NULL;
