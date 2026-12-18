-- Service CRM is an optional mode of WhatsApp, never a standalone route.
-- Normalize existing businesses that previously had CRM enabled while WhatsApp was off.
UPDATE public.businesses
   SET config = jsonb_set(config, '{contact_options,services,crm_enabled}', 'false'::jsonb, true)
 WHERE jsonb_typeof(config->'contact_options') = 'object'
   AND jsonb_typeof(config #> '{contact_options,services}') = 'object'
   AND config #>> '{contact_options,services,whatsapp_enabled}' IS DISTINCT FROM 'true'
   AND config #>> '{contact_options,services,crm_enabled}' = 'true';
