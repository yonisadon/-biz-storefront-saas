-- BTime is the platform that manages quotas; it is not a communication provider.
-- Retire the legacy inventory-only pseudo-provider without deleting its historical
-- accounts or ledger movements. Only external providers may be routed for delivery.

BEGIN;

UPDATE public.platform_communication_providers
   SET enabled = false,
       updated_at = now()
 WHERE adapter_key = 'inventory_only';

UPDATE public.platform_communication_provider_channel_routes r
   SET enabled = false, updated_at = now()
  FROM public.platform_communication_provider_accounts a
  JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
 WHERE r.account_id = a.id
   AND p.adapter_key = 'inventory_only';

UPDATE public.platform_communication_provider_tenant_routes r
   SET enabled = false, updated_at = now()
  FROM public.platform_communication_provider_accounts a
  JOIN public.platform_communication_providers p ON p.provider_code = a.provider_code
 WHERE r.account_id = a.id
   AND p.adapter_key = 'inventory_only';

-- The current implemented Vibrate adapter is SMS-only. WhatsApp remains a
-- future channel and must not appear as an available Vibrate route yet.
UPDATE public.platform_communication_providers
   SET supported_channels = ARRAY['sms']::text[],
       enabled = false,
       updated_at = now()
 WHERE provider_code = 'vibrate';

COMMIT;
