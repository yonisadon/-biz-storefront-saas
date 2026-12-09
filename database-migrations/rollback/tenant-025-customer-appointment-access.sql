-- MANUAL ROLLBACK ONLY.
-- Run after tenant-026-communication-outbox-and-customer-cancelled-crm.sql
-- has been rolled back. This removes all temporary customer appointment access
-- and dry-run communication data from this tenant database.
BEGIN;

DROP TRIGGER IF EXISTS appointments_revoke_customer_access ON public.appointments;
DROP FUNCTION IF EXISTS app.revoke_customer_appointment_access_on_change();

DROP TABLE IF EXISTS public.customer_appointment_access;
-- tenant-040/045 adds provider response deduplication with an FK to the Outbox.
-- Remove that dependent ledger before rolling the legacy Outbox table back.
DROP TABLE IF EXISTS public.communication_provider_event_ledger;
DROP TABLE IF EXISTS public.sms_outbox;

ALTER TABLE public.appointments
  DROP COLUMN IF EXISTS customer_language;
ALTER TABLE public.waitlist_entries
  DROP COLUMN IF EXISTS customer_language;

DELETE FROM public.tenant_schema_migrations WHERE version = 'tenant-025-sms-dry-run-and-customer-appointment-access.sql';

COMMIT;
