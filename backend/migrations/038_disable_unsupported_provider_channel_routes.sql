-- Disable provider accounts and routes whose channel is no longer supported.
-- Keep account and ledger rows for audit; do not delete historical inventory.
BEGIN;

UPDATE public.platform_communication_provider_accounts a
   SET enabled = false,
       updated_at = now()
  FROM public.platform_communication_providers p
 WHERE p.provider_code = a.provider_code
   AND NOT (p.supported_channels @> ARRAY[a.channel]::text[])
   AND a.enabled = true;

UPDATE public.platform_communication_provider_channel_routes r
   SET enabled = false,
       updated_at = now()
  FROM public.platform_communication_provider_accounts a
  JOIN public.platform_communication_providers p
    ON p.provider_code = a.provider_code
 WHERE r.account_id = a.id
   AND r.channel = a.channel
   AND NOT (p.supported_channels @> ARRAY[r.channel]::text[])
   AND r.enabled = true;

UPDATE public.platform_communication_provider_tenant_routes r
   SET enabled = false,
       updated_at = now()
  FROM public.platform_communication_provider_accounts a
  JOIN public.platform_communication_providers p
    ON p.provider_code = a.provider_code
 WHERE r.account_id = a.id
   AND r.channel = a.channel
   AND NOT (p.supported_channels @> ARRAY[r.channel]::text[])
   AND r.enabled = true;

COMMIT;
