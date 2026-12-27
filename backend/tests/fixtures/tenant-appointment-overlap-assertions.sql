DO $appointment_overlap$
DECLARE
  v_tenant_one uuid := '00000000-0000-0000-0000-000000000101';
  v_tenant_two uuid := '00000000-0000-0000-0000-000000000102';
  v_definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_definition
    FROM pg_constraint
   WHERE conrelid = 'public.appointments'::regclass
     AND conname = 'appointments_no_reserved_overlap';

  IF v_definition IS NULL
     OR v_definition !~* 'tenant_id[[:space:]]+WITH[[:space:]]+='
     OR v_definition !~* 'tstzrange[[:space:]]*\\([[:space:]]*start_at[[:space:]]*,[[:space:]]*end_at[[:space:]]*,[[:space:]]*''\\[\\)'''
     OR v_definition !~* 'WITH[[:space:]]+&&'
     OR v_definition !~* 'WHERE[[:space:]]*\\([[:space:]]*status[[:space:]]*=[[:space:]]*''reserved'''
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'btree_gist') THEN
    RAISE EXCEPTION 'appointment overlap constraint is not tenant-aware or btree_gist is missing: %', v_definition;
  END IF;

  INSERT INTO public.appointments (id, tenant_id, customer_phone, start_at, end_at, status)
  VALUES
    ('00000000-0000-0000-0000-000000000401', v_tenant_one, '+972501111111', '2026-12-27 10:00+02', '2026-12-27 10:30+02', 'reserved'),
    ('00000000-0000-0000-0000-000000000402', v_tenant_two, '+972502222222', '2026-12-27 10:00+02', '2026-12-27 10:30+02', 'reserved');

  BEGIN
    INSERT INTO public.appointments (id, tenant_id, customer_phone, start_at, end_at, status)
    VALUES ('00000000-0000-0000-0000-000000000403', v_tenant_one, '+972501111111',
            '2026-12-27 10:15+02', '2026-12-27 10:45+02', 'reserved');
    RAISE EXCEPTION 'same-tenant overlapping appointment unexpectedly succeeded';
  EXCEPTION WHEN exclusion_violation THEN
    NULL;
  END;

  INSERT INTO public.appointments (id, tenant_id, customer_phone, start_at, end_at, status)
  VALUES ('00000000-0000-0000-0000-000000000404', v_tenant_one, '+972501111111',
          '2026-12-27 10:30+02', '2026-12-27 11:00+02', 'reserved');

  INSERT INTO public.appointments (id, tenant_id, customer_phone, start_at, end_at, status)
  VALUES ('00000000-0000-0000-0000-000000000405', v_tenant_one, '+972501111111',
          '2026-12-27 10:15+02', '2026-12-27 10:45+02', 'cancelled');
END
$appointment_overlap$;
