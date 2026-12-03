-- MANUAL TENANT ROLLBACK ONLY.
-- Revert application code that reads/writes appointments.cancelled_by first.
BEGIN;
ALTER TABLE public.appointments DROP CONSTRAINT IF EXISTS appointments_cancelled_by_check;
ALTER TABLE public.appointments DROP COLUMN IF EXISTS cancelled_by;
DELETE FROM public.tenant_schema_migrations
 WHERE version = 'tenant-028-appointment-cancellation-attribution.sql';
COMMIT;
