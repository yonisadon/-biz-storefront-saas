-- Preserve who cancelled an appointment so the calendar never implies
-- that a customer cancelled when the actor is unknown.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS cancelled_by text;

UPDATE public.appointments
   SET cancelled_by = 'unknown'
 WHERE status = 'cancelled' AND cancelled_by IS NULL;

ALTER TABLE public.appointments
  DROP CONSTRAINT IF EXISTS appointments_cancelled_by_check;
ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_cancelled_by_check
  CHECK (cancelled_by IS NULL OR cancelled_by IN ('customer', 'seller', 'system', 'unknown'));

COMMENT ON COLUMN public.appointments.cancelled_by IS
  'Actor responsible for the latest cancellation: customer, seller, system, or unknown for legacy rows.';
