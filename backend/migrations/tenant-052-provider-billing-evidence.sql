-- Distinguish an explicit supplier billing decision from missing billing evidence.
-- Zero billed units is not proof of a non-billable attempt unless the supplier
-- explicitly confirmed that value.
ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_billing_confirmed boolean NOT NULL DEFAULT false;

ALTER TABLE public.communication_provider_event_ledger
  ADD COLUMN IF NOT EXISTS provider_billing_confirmed boolean NOT NULL DEFAULT false;

UPDATE public.communication_outbox
   SET provider_billing_confirmed = true
 WHERE provider_billed_units > 0
   AND provider_billing_confirmed = false;

UPDATE public.communication_provider_event_ledger
   SET provider_billing_confirmed = true
 WHERE provider_billed_units > 0
   AND provider_billing_confirmed = false;

COMMENT ON COLUMN public.communication_outbox.provider_billing_confirmed IS
  'True only when the supplier explicitly supplied billing evidence, including an explicit zero-billed result. False means billing is still unknown.';
COMMENT ON COLUMN public.communication_provider_event_ledger.provider_billing_confirmed IS
  'Whether this provider event included explicit billing evidence; zero units without this flag is not proof of a non-billable attempt.';
