-- Store optional customer names on appointments using the same tenant-scoped
-- AES-256-GCM envelope and field-specific AAD as the existing customer PII.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS customer_name_encrypted text;

-- A calendar appointment without CRM may legitimately have no phone number.
-- Keep plaintext and ciphertext mutually exclusive when a phone is present.
ALTER TABLE public.appointments
  DROP CONSTRAINT IF EXISTS appointments_customer_phone_storage_present;
ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_customer_phone_storage_present
  CHECK (customer_phone IS NULL OR customer_phone_encrypted IS NULL);

DO $body$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.appointments'::regclass
       AND conname = 'appointments_customer_name_storage_exclusive'
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_customer_name_storage_exclusive
      CHECK (customer_name IS NULL OR customer_name_encrypted IS NULL);
  END IF;
END
$body$;
