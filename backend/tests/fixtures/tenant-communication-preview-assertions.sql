DO $$
DECLARE
  legacy_count integer;
  active_count integer;
  invalid_status_rejected boolean := false;
  invalid_mode_rejected boolean := false;
BEGIN
  SELECT count(*) INTO legacy_count
    FROM public.communication_outbox
   WHERE status = 'expired' AND delivery_mode = 'simulation';
  IF legacy_count <> 3 THEN
    RAISE EXCEPTION 'Expected all three legacy preview rows across both tenants to be preserved as expired simulation rows; found %', legacy_count;
  END IF;

  SELECT count(*) INTO active_count
    FROM public.communication_outbox
   WHERE status = 'pending_dispatch' AND delivery_mode = 'simulation';
  IF active_count <> 1 THEN
    RAISE EXCEPTION 'Expected the active pending row to remain unchanged; found %', active_count;
  END IF;

  BEGIN
    UPDATE public.communication_outbox SET status = 'dry_run'
     WHERE status = 'expired';
  EXCEPTION WHEN check_violation THEN
    invalid_status_rejected := true;
  END;
  IF NOT invalid_status_rejected THEN
    RAISE EXCEPTION 'The retired dry_run status is still accepted by the active constraint';
  END IF;

  BEGIN
    UPDATE public.communication_outbox SET delivery_mode = 'preview'
     WHERE status = 'expired';
  EXCEPTION WHEN check_violation THEN
    invalid_mode_rejected := true;
  END;
  IF NOT invalid_mode_rejected THEN
    RAISE EXCEPTION 'The retired preview delivery mode is still accepted by the active constraint';
  END IF;
END
$$;
