-- A UUID array cannot carry a PostgreSQL foreign key. Validate every waitlist
-- service reference against the same tenant at the database boundary instead.
CREATE OR REPLACE FUNCTION app.validate_waitlist_service_ids()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_found integer;
  v_distinct integer;
BEGIN
  IF NEW.service_ids IS NULL OR cardinality(NEW.service_ids) < 1 OR cardinality(NEW.service_ids) > 20 THEN
    RAISE EXCEPTION 'waitlist_service_ids_cardinality_invalid' USING ERRCODE = '23514';
  END IF;

  SELECT count(DISTINCT requested.service_id)::int
    INTO v_distinct
    FROM unnest(NEW.service_ids) AS requested(service_id);
  IF v_distinct <> cardinality(NEW.service_ids) THEN
    RAISE EXCEPTION 'waitlist_service_ids_must_be_unique' USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::int
    INTO v_found
    FROM unnest(NEW.service_ids) AS requested(service_id)
    JOIN public.products p
      ON p.tenant_id = NEW.tenant_id
     AND p.id = requested.service_id
     AND p.kind = 'service';

  IF v_found <> cardinality(NEW.service_ids) THEN
    RAISE EXCEPTION 'waitlist_service_ids_must_belong_to_tenant' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_waitlist_validate_service_ids ON public.waitlist_entries;
CREATE TRIGGER trg_waitlist_validate_service_ids
BEFORE INSERT OR UPDATE OF tenant_id, service_ids
ON public.waitlist_entries
FOR EACH ROW EXECUTE FUNCTION app.validate_waitlist_service_ids();

COMMENT ON FUNCTION app.validate_waitlist_service_ids() IS
  'Validates every waitlist service UUID against products.tenant_id and kind=service; required because uuid[] cannot use a composite foreign key.';
