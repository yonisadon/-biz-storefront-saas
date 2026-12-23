-- Snapshot each appointment's post-service buffer so changing a service later
-- does not retroactively change the time already reserved for existing appointments.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS appointment_buffer_minutes_snapshot integer NOT NULL DEFAULT 0;

-- Backfill from the service selection saved on the appointment. For combined
-- services, one cleanup period follows the combined visit: use the largest
-- configured buffer among its selected services, not the sum.
UPDATE public.appointments a
   SET appointment_buffer_minutes_snapshot = COALESCE(
     (
       SELECT MAX(COALESCE(p.appointment_buffer_minutes, 0))
         FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(a.service_items_snapshot) = 'array'
                THEN a.service_items_snapshot ELSE '[]'::jsonb END
         ) AS selected(item)
         JOIN public.products p
           ON p.id = (selected.item ->> 'product_id')::uuid
          AND p.tenant_id = a.tenant_id
     ),
     (
       SELECT p.appointment_buffer_minutes
         FROM public.products p
        WHERE p.id = a.service_id AND p.tenant_id = a.tenant_id
     ),
     0
   );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.appointments'::regclass
       AND conname = 'appointments_buffer_snapshot_check'
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_buffer_snapshot_check
      CHECK (appointment_buffer_minutes_snapshot BETWEEN 0 AND 60);
  END IF;
END $$;

-- Availability checks compare the buffered occupied range, not only treatment end_at.
-- Keep the expression identical to the overlap predicates in the booking routes.
CREATE INDEX IF NOT EXISTS idx_appointments_buffered_range
  ON public.appointments USING gist (
    tstzrange(start_at, end_at + (appointment_buffer_minutes_snapshot * interval '1 minute'), '[)')
  ) WHERE status = 'reserved';
