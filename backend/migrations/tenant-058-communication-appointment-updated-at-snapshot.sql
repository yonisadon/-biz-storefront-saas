BEGIN;

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS appointment_updated_at_snapshot timestamptz;

COMMENT ON COLUMN public.communication_outbox.appointment_updated_at_snapshot IS
  'Appointment updated_at captured when the communication intent is created. The Worker uses it to suppress stale messages after any appointment edit, not only a start-time change.';

COMMIT;
