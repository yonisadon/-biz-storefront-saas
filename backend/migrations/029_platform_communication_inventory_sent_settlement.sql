-- Provider inventory is consumed only after a provider confirms that the
-- message was actually sent. Acceptance/queueing remains a reservation state.
BEGIN;

DROP INDEX IF EXISTS public.idx_platform_communication_inventory_pending_settlement;
CREATE INDEX IF NOT EXISTS idx_platform_communication_inventory_pending_settlement
  ON public.platform_communication_dispatch_queue (tenant_id, updated_at, communication_id)
  WHERE provider_inventory_reserved_units > 0
    AND provider_status IN ('sent', 'delivered', 'failed', 'rejected');

COMMENT ON INDEX public.idx_platform_communication_inventory_pending_settlement IS
  'Only sent/delivered outcomes consume reserved inventory; definitive failures release it. Accepted remains unresolved and reserved.';

COMMIT;
