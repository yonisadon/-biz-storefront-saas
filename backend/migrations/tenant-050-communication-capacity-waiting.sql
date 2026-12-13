-- Tenant Outbox can retain an eligible message while the central queue
-- waits for either the business quota or platform inventory to become available.
BEGIN;

ALTER TABLE public.communication_outbox
  DROP CONSTRAINT IF EXISTS communication_outbox_status_check;

ALTER TABLE public.communication_outbox
  ADD CONSTRAINT communication_outbox_status_check
  CHECK (status IN (
    'pending_dispatch', 'queued', 'processing', 'waiting_for_capacity',
    'ready_for_provider', 'failed', 'blocked', 'cancelled', 'expired'
  ));

CREATE INDEX IF NOT EXISTS idx_communication_outbox_waiting_capacity
  ON public.communication_outbox (created_at, id)
  WHERE status = 'waiting_for_capacity';

-- Include capacity-waiting rows in the tenant monthly pending projection.
-- Use the existing lifecycle trigger so no extra scans or summary job are needed.
DO $migration$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_get_functiondef('app.refresh_communication_monthly_summary()'::regprocedure)
    INTO v_definition;
  v_definition := replace(
    v_definition,
    'status IN (''pending_dispatch'', ''queued'', ''processing'')',
    'status IN (''pending_dispatch'', ''queued'', ''processing'', ''waiting_for_capacity'')'
  );
  EXECUTE v_definition;
END
$migration$;

COMMENT ON CONSTRAINT communication_outbox_status_check
  ON public.communication_outbox IS
  'Internal Outbox lifecycle. waiting_for_capacity means eligible intent retained without quota or provider inventory reservation.';

COMMIT;
