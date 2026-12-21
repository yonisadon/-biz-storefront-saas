-- Service cleanup time after the appointment; existing services retain zero buffer.
-- Apply per tenant before deploying code that reads this column.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS appointment_buffer_minutes integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.products'::regclass AND conname = 'products_appointment_buffer_check') THEN
    ALTER TABLE public.products ADD CONSTRAINT products_appointment_buffer_check
      CHECK (appointment_buffer_minutes BETWEEN 0 AND 120 AND appointment_buffer_minutes % 15 = 0);
  END IF;
END $$;
