-- Restore the strict phone requirement only when no appointment relies on the new optional-phone behavior.
DO $rollback$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE customer_phone IS NULL AND customer_phone_encrypted IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot restore strict appointment phone requirement: appointments without phone numbers exist. Resolve those rows before rollback.';
  END IF;

  ALTER TABLE public.appointments
    DROP CONSTRAINT IF EXISTS appointments_customer_phone_storage_present;
  ALTER TABLE public.appointments
    ADD CONSTRAINT appointments_customer_phone_storage_present
    CHECK ((customer_phone IS NOT NULL) <> (customer_phone_encrypted IS NOT NULL));
END
$rollback$;
