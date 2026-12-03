-- Restore the tenant-029 behavior. Future cancellations will no longer revoke the link;
-- service/contact changes continue to revoke it. Links already revoked by migration 031
-- are not reactivated because the original raw customer tokens cannot be recovered.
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

DELETE FROM public.tenant_schema_migrations
 WHERE version = 'tenant-031-revoke-cancelled-appointment-links.sql';
