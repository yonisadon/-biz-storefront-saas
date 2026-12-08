-- Align the tenant Outbox status constraint with the lifecycle already used by
-- the application. The original SMS table's inline CHECK survived the rename
-- in tenant-026 and only allowed dry_run/blocked_length, so current inserts
-- such as pending_dispatch could be rejected before Relay ever runs.
--
-- Keep legacy values for existing rows and allow the current/future lifecycle
-- states. This migration changes only the CHECK constraint; it does not rewrite
-- or delete any message data.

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
  'Permitted lifecycle states for tenant-local communication Outbox records. Provider states are reserved for a separately authorized provider adapter.';
