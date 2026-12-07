-- Add a dedicated, optional operational notification when a seller rejects a waitlist request.
-- Existing tenants receive the same enabled-by-default policy as other operational appointment messages.

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_event_type_check,
  ADD CONSTRAINT communication_outbox_event_type_check
    CHECK (event_type IN (
      'appointment_confirmation',
      'appointment_reminder',
      'appointment_updated',
      'appointment_updated_by_business',
      'appointment_cancelled',
      'waitlist_rejected'
    ));

ALTER TABLE public.customer_communication_preferences
  DROP CONSTRAINT IF EXISTS customer_communication_preferences_event_type_check,
  ADD CONSTRAINT customer_communication_preferences_event_type_check
    CHECK (event_type IN (
      'appointment_confirmation',
      'appointment_reminder',
      'appointment_updated',
      'appointment_cancelled',
      'waitlist_rejected'
    ));

INSERT INTO public.customer_communication_preferences
  (tenant_id, event_type, channel, enabled)
SELECT id, 'waitlist_rejected', 'sms', true
  FROM public.businesses
ON CONFLICT (tenant_id, event_type) DO NOTHING;

CREATE OR REPLACE FUNCTION app.create_default_customer_communication_preferences()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  INSERT INTO public.customer_communication_preferences
    (tenant_id, event_type, channel, enabled)
  VALUES
    (NEW.id, 'appointment_confirmation', 'sms', true),
    (NEW.id, 'appointment_reminder', 'sms', true),
    (NEW.id, 'appointment_updated', 'sms', true),
    (NEW.id, 'appointment_cancelled', 'sms', true),
    (NEW.id, 'waitlist_rejected', 'sms', true)
  ON CONFLICT (tenant_id, event_type) DO NOTHING;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION app.create_default_customer_communication_preferences() FROM PUBLIC;
