-- Tenant-scoped reserved appointment overlap.
-- A Shared database may contain multiple businesses; one tenant's booking must
-- never block another tenant's identical time range.
CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $tenant_aware_overlap$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_definition
    FROM pg_constraint
   WHERE conrelid = 'public.appointments'::regclass
     AND conname = 'appointments_no_reserved_overlap';

  IF v_definition IS NULL
     OR position('tenant_id WITH =' in v_definition) = 0
     OR position('tstzrange(start_at, end_at,' in v_definition) = 0
     OR position('''[)''' in v_definition) = 0
     OR position('WITH &&' in v_definition) = 0
     OR position('status = ''reserved''' in v_definition) = 0 THEN
    ALTER TABLE public.appointments
      DROP CONSTRAINT IF EXISTS appointments_no_reserved_overlap;

    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_no_reserved_overlap
      EXCLUDE USING gist (
        tenant_id WITH =,
        tstzrange(start_at, end_at, '[)') WITH &&
      )
      WHERE (status = 'reserved');
  END IF;
END
$tenant_aware_overlap$;

COMMENT ON CONSTRAINT appointments_no_reserved_overlap ON public.appointments IS
  'Reserved appointment ranges may overlap only across different tenants; within one tenant they are exclusive.';
