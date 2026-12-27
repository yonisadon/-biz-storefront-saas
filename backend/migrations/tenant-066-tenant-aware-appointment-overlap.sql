-- Tenant-scoped reserved appointment overlap.
-- A Shared database may contain multiple businesses; one tenant's booking must
-- never block another tenant's identical time range.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE public.appointments
  DROP CONSTRAINT IF EXISTS appointments_no_reserved_overlap;

ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_no_reserved_overlap
  EXCLUDE USING gist (
    tenant_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
  WHERE (status = 'reserved');

COMMENT ON CONSTRAINT appointments_no_reserved_overlap ON public.appointments IS
  'Reserved appointment ranges may overlap only across different tenants; within one tenant they are exclusive.';
