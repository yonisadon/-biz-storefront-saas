BEGIN;

-- app_runtime is intentionally restricted by RLS on public.businesses.
-- Expose only a boolean channel-entitlement decision, not cross-tenant rows.
CREATE OR REPLACE FUNCTION app.has_tenant_channel_entitlement(
  p_tenant_id uuid,
  p_channel text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.businesses b
      JOIN public.platform_channel_entitlements e
        ON e.tenant_id = b.id
     WHERE b.id = p_tenant_id
       AND b.status = 'active'
       AND e.channel = p_channel
       AND e.enabled = true
       AND app.is_tenant_subscription_accessible(b.id)
  )
$function$;

REVOKE ALL ON FUNCTION app.has_tenant_channel_entitlement(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_tenant_channel_entitlement(uuid, text)
  TO app_runtime, app_superadmin;

COMMIT;
