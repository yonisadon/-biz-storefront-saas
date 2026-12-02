-- MANUAL ROLLBACK ONLY.
-- Run only when the application has been reverted to code that does not use
-- communication_outbox/customer appointment access, and before any real provider
-- delivery has been enabled. Run this before tenant-025-rollback.sql.
BEGIN;

-- Preserve CRM records while mapping the temporary system status to the
-- pre-feature cancellation status.
UPDATE public.leads SET status = 'cancelled' WHERE status = 'customer_cancelled';
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE public.leads
  ADD CONSTRAINT leads_status_check CHECK (status IN (
    'whatsapp_initiated', 'pending_approval', 'approved',
    'rejected', 'completed', 'cancelled'
  ));

CREATE OR REPLACE FUNCTION app.set_lead_retention_closed_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('rejected', 'cancelled', 'completed') THEN
      NEW.retention_closed_at := COALESCE(NEW.retention_closed_at, now());
      NEW.retention_opened_at := NULL;
    ELSE
      NEW.retention_opened_at := COALESCE(NEW.retention_opened_at, NEW.created_at, now());
      NEW.retention_closed_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IN ('rejected', 'cancelled', 'completed') THEN
    IF OLD.status NOT IN ('rejected', 'cancelled', 'completed') THEN
      NEW.retention_closed_at := now();
    END IF;
    NEW.retention_opened_at := NULL;
  ELSE
    IF OLD.status IN ('rejected', 'cancelled', 'completed') THEN
      NEW.retention_opened_at := now();
    ELSE
      NEW.retention_opened_at := COALESCE(NEW.retention_opened_at, OLD.retention_opened_at, NEW.created_at, now());
    END IF;
    NEW.retention_closed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- This rollback is intentionally for the current dry-run phase. Remove any
-- WhatsApp preview rows before restoring SMS-only NOT NULL metric constraints.
DELETE FROM public.communication_outbox WHERE channel = 'whatsapp';

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_channel_metrics_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_channel_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_encoding_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_billable_units_check;

ALTER TABLE public.communication_outbox RENAME TO sms_outbox;
ALTER TABLE public.sms_outbox DROP COLUMN IF EXISTS channel;
ALTER TABLE public.sms_outbox
  RENAME CONSTRAINT communication_outbox_encoding_check TO sms_outbox_encoding_check;
ALTER TABLE public.sms_outbox
  RENAME CONSTRAINT communication_outbox_billable_units_check TO sms_outbox_billable_units_check;
ALTER TABLE public.sms_outbox
  ALTER COLUMN encoding SET NOT NULL,
  ALTER COLUMN billable_units SET NOT NULL,
  ALTER COLUMN fits_single_unit SET NOT NULL;

COMMIT;
