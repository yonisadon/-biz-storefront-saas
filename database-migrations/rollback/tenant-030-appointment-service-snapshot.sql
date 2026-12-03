ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_service_items_snapshot_array;
ALTER TABLE public.appointments DROP COLUMN IF EXISTS service_items_snapshot;
