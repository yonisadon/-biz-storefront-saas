-- Legacy/direct API appointments may omit a phone number. The storefront UI still requires one.
-- Keep the two storage representations mutually exclusive, but allow both to be NULL.
ALTER TABLE public.appointments
  DROP CONSTRAINT IF EXISTS appointments_customer_phone_storage_present;

ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_customer_phone_storage_present
  CHECK (customer_phone IS NULL OR customer_phone_encrypted IS NULL);
