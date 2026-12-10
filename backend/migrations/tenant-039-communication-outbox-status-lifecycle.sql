-- Align the tenant Outbox status constraint with the lifecycle already used by
-- the application. The original SMS table's inline CHECK survived the rename
-- in tenant-026 and only allowed dry_run/blocked_length, so current inserts
-- such as pending_dispatch could be rejected before Relay ever runs.
--
-- Keep legacy values for existing rows and allow the current/future lifecycle
-- states. Outbox 'sent' is retained only for compatibility; provider 'sent' is
-- stored in provider_status and maps to Outbox 'provider_accepted'. New code must
-- not write Outbox 'sent'. This migration changes only the CHECK constraint.

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS sms_outbox_status_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_status_check
  CHECK (status IN (
    'dry_run',
    'blocked_length',
    'expired',
    'pending_dispatch',
    'queued',
    'processing',
    'simulated_sent',
    'provider_accepted',
    'accepted',
    'sent',
    'delivered',
    'blocked',
    'failed',
    'unknown',
    'cancelled'
  ));

COMMENT ON CONSTRAINT communication_outbox_status_check
  ON public.communication_outbox IS
  'Permitted lifecycle states for tenant-local communication Outbox records. Outbox sent/accepted are legacy compatibility values; provider sent is stored in provider_status and maps to provider_accepted.';
