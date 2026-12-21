-- Reminder preferences already exist; NULL means the two-hour default.
ALTER TABLE public.customer_communication_preferences
  ADD COLUMN IF NOT EXISTS reminder_lead_minutes integer
  CHECK (reminder_lead_minutes BETWEEN 1 AND 10080);
COMMENT ON COLUMN public.customer_communication_preferences.reminder_lead_minutes IS
  'Appointment reminder lead time in minutes; NULL defaults to 120.';
