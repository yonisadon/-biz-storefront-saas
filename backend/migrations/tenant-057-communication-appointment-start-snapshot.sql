-- Preserve the appointment's original start time for delayed cancellation notices.
-- appointment_id may be nulled by ON DELETE SET NULL; the snapshot remains available
-- for the central worker's final eligibility check.
ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS appointment_start_at_snapshot timestamptz;

UPDATE public.communication_outbox o
   SET appointment_start_at_snapshot = a.start_at
  FROM public.appointments a
 WHERE o.appointment_id = a.id
   AND o.tenant_id = a.tenant_id
   AND o.appointment_start_at_snapshot IS NULL;

COMMENT ON COLUMN public.communication_outbox.appointment_start_at_snapshot IS
  'Appointment start timestamp captured when communication intent is created; retained if appointment FK is later set NULL.';
