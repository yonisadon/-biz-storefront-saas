-- A scheduled Outbox intent is relayed immediately to the central queue,
-- while the central queue's available_at preserves the actual dispatch time.
-- NULL means the existing immediate-dispatch behavior for all other events.
ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS dispatch_not_before timestamptz;

COMMENT ON COLUMN public.communication_outbox.dispatch_not_before IS
  'Optional earliest dispatch timestamp. Appointment reminders use this to enter the normal central queue immediately but remain unavailable to the Worker until their due time.';
