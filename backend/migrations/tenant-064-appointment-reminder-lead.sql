-- Reminder preferences already exist; NULL means the two-hour default.
ALTER TABLE public.customer_communication_preferences
  ADD COLUMN IF NOT EXISTS reminder_lead_minutes integer;

-- Normalize any experimental values from the earlier wider range before
-- enforcing the pilot range. NULL intentionally resolves to the 120-minute default.
UPDATE public.customer_communication_preferences
   SET reminder_lead_minutes = NULL
 WHERE reminder_lead_minutes IS NOT NULL
   AND reminder_lead_minutes NOT BETWEEN 30 AND 240;

ALTER TABLE public.customer_communication_preferences
  DROP CONSTRAINT IF EXISTS customer_communication_preferences_reminder_lead_minutes_check,
  ADD CONSTRAINT customer_communication_preferences_reminder_lead_minutes_check
    CHECK (reminder_lead_minutes BETWEEN 30 AND 240);

COMMENT ON COLUMN public.customer_communication_preferences.reminder_lead_minutes IS
  'Appointment reminder lead time in minutes; NULL defaults to 120. Pilot range: 30–240 minutes; values are intentionally adjustable in later product iterations.';
