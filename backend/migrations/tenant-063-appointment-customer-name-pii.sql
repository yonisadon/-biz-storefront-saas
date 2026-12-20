-- Store optional appointment names only as tenant-scoped AES-256-GCM ciphertext.
-- The nullable legacy column remains for safe reads of historical schema variants,
-- but the constraint prevents any new plaintext name from being persisted.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS customer_name text,
  ADD COLUMN IF NOT EXISTS customer_name_encrypted text;

DO $body$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.appointments'::regclass
       AND conname = 'appointments_customer_name_encrypted_only'
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_customer_name_encrypted_only
      CHECK (customer_name IS NULL);
  END IF;
END
$body$;
