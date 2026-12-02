-- Generalize the tenant notification ledger so SMS and WhatsApp share one
-- tenant-scoped outbox while retaining channel-specific delivery constraints.
-- Also add an explicit CRM terminal status for customer-cancelled bookings.

ALTER TABLE public.leads
  DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_status_check CHECK (status IN (
    'whatsapp_initiated', 'pending_approval', 'approved',
    'rejected', 'completed', 'cancelled', 'customer_cancelled'
  ));

-- Customer cancellation is terminal for CRM retention, like seller cancellation.
CREATE OR REPLACE FUNCTION app.set_lead_retention_closed_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('rejected', 'cancelled', 'completed', 'customer_cancelled') THEN
      NEW.retention_closed_at := COALESCE(NEW.retention_closed_at, now());
      NEW.retention_opened_at := NULL;
    ELSE
      NEW.retention_opened_at := COALESCE(NEW.retention_opened_at, NEW.created_at, now());
      NEW.retention_closed_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IN ('rejected', 'cancelled', 'completed', 'customer_cancelled') THEN
    IF OLD.status NOT IN ('rejected', 'cancelled', 'completed', 'customer_cancelled') THEN
      NEW.retention_closed_at := now();
    END IF;
    NEW.retention_opened_at := NULL;
  ELSE
    IF OLD.status IN ('rejected', 'cancelled', 'completed', 'customer_cancelled') THEN
      NEW.retention_opened_at := now();
    ELSE
      NEW.retention_opened_at := COALESCE(NEW.retention_opened_at, OLD.retention_opened_at, NEW.created_at, now());
    END IF;
    NEW.retention_closed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DO $migration$
BEGIN
  IF to_regclass('public.sms_outbox') IS NOT NULL
     AND to_regclass('public.communication_outbox') IS NULL THEN
    ALTER TABLE public.sms_outbox RENAME TO communication_outbox;
  END IF;
END;
$migration$;

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'sms';
ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_channel_check;
ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_channel_check CHECK (channel IN ('sms', 'whatsapp'));

ALTER TABLE public.communication_outbox
  ALTER COLUMN encoding DROP NOT NULL,
  ALTER COLUMN billable_units DROP NOT NULL,
  ALTER COLUMN fits_single_unit DROP NOT NULL;

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS sms_outbox_encoding_check,
  DROP CONSTRAINT IF EXISTS sms_outbox_billable_units_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_encoding_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_billable_units_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_channel_metrics_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_encoding_check
    CHECK (encoding IS NULL OR encoding IN ('GSM-7', 'UCS-2')),
  ADD CONSTRAINT communication_outbox_billable_units_check
    CHECK (billable_units IS NULL OR billable_units >= 1),
  ADD CONSTRAINT communication_outbox_channel_metrics_check
    CHECK (
      (channel = 'sms' AND encoding IS NOT NULL AND billable_units IS NOT NULL AND fits_single_unit IS NOT NULL)
      OR
      (channel = 'whatsapp' AND encoding IS NULL AND billable_units IS NULL AND fits_single_unit IS NULL)
    );

COMMENT ON TABLE public.communication_outbox IS
  'Tenant-scoped dry-run communication ledger. Channel adapters are SMS and WhatsApp; no provider delivery is enabled by this schema.';
COMMENT ON COLUMN public.communication_outbox.channel IS
  'Communication channel. Provider delivery remains disabled until separately authorized.';
