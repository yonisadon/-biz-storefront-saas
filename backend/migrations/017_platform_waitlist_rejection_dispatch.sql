-- Allow the dedicated waitlist rejection event through the central metadata-only dispatch queue.

ALTER TABLE public.platform_communication_dispatch_queue
  DROP CONSTRAINT IF EXISTS platform_communication_dispatch_queue_event_type_check,
  ADD CONSTRAINT platform_communication_dispatch_queue_event_type_check
    CHECK (event_type IN (
      'appointment_confirmation',
      'appointment_reminder',
      'appointment_updated',
      'appointment_updated_by_business',
      'appointment_cancelled',
      'waitlist_rejected'
    ));
