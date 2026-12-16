-- Inventory movements are an audit ledger. Corrections must be recorded as
-- compensating movements; historical rows must never be edited or removed.
BEGIN;

CREATE OR REPLACE FUNCTION app.reject_platform_communication_inventory_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'platform_communication_inventory_ledger_immutable'
    USING ERRCODE = '55000';
END;
$function$;

DROP TRIGGER IF EXISTS trg_platform_communication_inventory_events_immutable
  ON public.platform_communication_provider_inventory_events;

CREATE TRIGGER trg_platform_communication_inventory_events_immutable
BEFORE UPDATE OR DELETE ON public.platform_communication_provider_inventory_events
FOR EACH ROW
EXECUTE FUNCTION app.reject_platform_communication_inventory_event_mutation();

-- Runtime and super-admin roles may read the ledger, but neither may truncate it.
REVOKE UPDATE, DELETE, TRUNCATE
  ON public.platform_communication_provider_inventory_events
  FROM app_runtime, app_superadmin;

COMMIT;
