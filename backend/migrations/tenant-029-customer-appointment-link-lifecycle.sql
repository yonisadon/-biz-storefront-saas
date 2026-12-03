-- Preserve customer appointment links after rescheduling and cancellation.
-- The capability remains scoped to the same appointment; customer actions still
-- require status='reserved'. Set a maximum access expiry of 90 days after the appointment ends. The plan's appointment-retention policy may delete the appointment and its capability earlier. The plan's appointment-retention policy may delete the appointment and its capability earlier.
CREATE OR REPLACE FUNCTION app.revoke_customer_appointment_access_on_change()
RETURNS trigger
LANGUAGE plpgsql
AS $func$
BEGIN
  IF OLD.service_id IS DISTINCT FROM NEW.service_id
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

-- Existing links expire at appointment end. Extend only still-active capabilities
-- so customers can reopen a cancelled/completed appointment confirmation page.
UPDATE public.customer_appointment_access c
   SET expires_at = a.end_at + interval '90 days'
  FROM public.appointments a
 WHERE a.tenant_id = c.tenant_id
   AND a.id = c.appointment_id
   AND c.revoked_at IS NULL
   AND c.expires_at < a.end_at + interval '90 days';
