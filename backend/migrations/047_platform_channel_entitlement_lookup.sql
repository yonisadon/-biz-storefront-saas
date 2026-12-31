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


-- The central communication Worker also needs the plan-derived monthly limit.
-- Return only the entitlement decision and effective limit for one tenant/channel.
CREATE OR REPLACE FUNCTION app.get_tenant_channel_communication_access(
  p_tenant_id uuid,
  p_channel text
)
RETURNS TABLE (
  entitled boolean,
  subscription_accessible boolean,
  effective_limit bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT
    COALESCE(e.enabled, false) AS entitled,
    app.is_tenant_subscription_accessible(b.id) AS subscription_accessible,
    (
      COALESCE((
        SELECT CASE WHEN l.enabled THEN l.monthly_limit ELSE 0 END
          FROM public.platform_communication_plan_limits l
         WHERE l.plan_code = COALESCE(s.plan_code, 'standard')
           AND l.channel = p_channel
      ), 0)
      + COALESCE((
        SELECT sum(a.quantity_delta)
          FROM public.platform_business_communication_allowances a
         WHERE a.tenant_id = b.id
           AND a.channel = p_channel
           AND a.period_start = date_trunc('month', now() AT TIME ZONE 'UTC')::date
      ), 0)
    )::bigint AS effective_limit
  FROM public.businesses b
  LEFT JOIN public.platform_subscriptions s ON s.tenant_id = b.id
  LEFT JOIN public.platform_channel_entitlements e
    ON e.tenant_id = b.id AND e.channel = p_channel
  WHERE b.id = p_tenant_id
$function$;

REVOKE ALL ON FUNCTION app.get_tenant_channel_communication_access(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_tenant_channel_communication_access(uuid, text)
  TO app_runtime, app_superadmin;

COMMIT;
