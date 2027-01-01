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


CREATE OR REPLACE FUNCTION app.prevent_waitlist_service_reference_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF OLD.kind = 'service'
     AND EXISTS (
       SELECT 1
         FROM public.waitlist_entries w
        WHERE w.tenant_id = OLD.tenant_id
          AND OLD.id = ANY(w.service_ids)
     ) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'service_referenced_by_waitlist_entries' USING ERRCODE = '23503';
    END IF;
    IF TG_OP = 'UPDATE'
       AND (
         NEW.id IS DISTINCT FROM OLD.id
         OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
         OR NEW.kind IS DISTINCT FROM OLD.kind
       ) THEN
      RAISE EXCEPTION 'service_referenced_by_waitlist_entries' USING ERRCODE = '23503';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS trg_products_protect_waitlist_service_refs ON public.products;
CREATE TRIGGER trg_products_protect_waitlist_service_refs
BEFORE DELETE OR UPDATE OF id, tenant_id, kind
ON public.products
FOR EACH ROW EXECUTE FUNCTION app.prevent_waitlist_service_reference_mutation();

COMMENT ON FUNCTION app.prevent_waitlist_service_reference_mutation() IS
  'Prevents hard deletion, tenant transfer or kind change of a service still referenced by waitlist_entries.service_ids.';
