-- Retire obsolete preview-only states from the active communication schema.
-- Historical rows are preserved as expired records; no message is sent or queued.

UPDATE public.communication_outbox
   SET status = 'expired',
       delivery_mode = 'simulation',
       updated_at = now()
 WHERE status IN ('dry_run', 'blocked_length')
    OR delivery_mode = 'preview';

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check,
  DROP CONSTRAINT IF EXISTS communication_outbox_delivery_mode_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_status_check
    CHECK (status IN (
      'pending_dispatch',
      'queued',
      'processing',
      'simulated_sent',
      'provider_accepted',
      'sent',
      'delivered',
      'failed',
      'blocked',
      'unknown',
      'cancelled',
      'expired'
    )),
  ADD CONSTRAINT communication_outbox_delivery_mode_check
    CHECK (delivery_mode IN ('simulation', 'provider'));

COMMENT ON TABLE public.communication_outbox IS
  'Tenant-scoped operational communication outbox. Stores encrypted customer content and delivery lifecycle for the selected channel.';
COMMENT ON COLUMN public.communication_outbox.idempotency_key IS
  'Deterministic event-level key used to prevent duplicate communication records across channels.';
COMMENT ON COLUMN public.communication_outbox.delivery_mode IS
  'simulation for provider-free internal processing; provider only when a real provider integration is explicitly enabled.';
