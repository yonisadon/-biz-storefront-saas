-- MANUAL TENANT ROLLBACK ONLY.
-- Run only after reverting application code that reads/writes customer_sms_settings.
BEGIN;
DROP TABLE IF EXISTS public.customer_sms_settings;
DELETE FROM public.tenant_schema_migrations
 WHERE version = 'tenant-027-customer-sms-settings.sql';
COMMIT;
