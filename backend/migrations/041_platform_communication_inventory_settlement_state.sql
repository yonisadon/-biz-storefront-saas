-- Durable per-message lifecycle for platform provider-inventory settlement.
-- A reservation is never cleared until the append-only ledger movement is confirmed.
ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS provider_inventory_settlement_state text NOT NULL DEFAULT 'not_reserved'
    CHECK (provider_inventory_settlement_state IN (
      'not_reserved', 'reserved', 'settlement_pending', 'settled_consumed', 'settled_released', 'manual_review'
    )),
  ADD COLUMN IF NOT EXISTS provider_inventory_settlement_last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_inventory_settlement_last_error_code text;

UPDATE public.platform_communication_dispatch_queue
   SET provider_inventory_settlement_state = 'reserved'
 WHERE provider_inventory_reserved_units > 0
   AND provider_inventory_settlement_state = 'not_reserved';

CREATE INDEX IF NOT EXISTS idx_platform_communication_inventory_settlement_recovery
  ON public.platform_communication_dispatch_queue
     (provider_inventory_settlement_state, provider_status, tenant_id, updated_at)
  WHERE provider_inventory_reserved_units > 0
    AND provider_account_id IS NOT NULL
    AND provider_inventory_settlement_state IN ('reserved', 'settlement_pending');

COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_inventory_settlement_state IS
  'Per-message provider inventory settlement: not_reserved, reserved, settlement_pending, settled_consumed, settled_released, manual_review.';
COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_inventory_settlement_last_attempt_at IS
  'Last time the append-only provider inventory ledger settlement was attempted.';
COMMENT ON COLUMN public.platform_communication_dispatch_queue.provider_inventory_settlement_last_error_code IS
  'Last bounded error code when settlement recovery failed; contains no provider payload or customer data.';
