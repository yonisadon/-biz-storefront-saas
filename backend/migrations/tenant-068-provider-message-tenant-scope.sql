-- Provider message IDs are unique within a tenant/provider namespace, not across
-- every tenant sharing one physical PostgreSQL database.
DROP INDEX IF EXISTS public.idx_communication_outbox_provider_message;

CREATE UNIQUE INDEX IF NOT EXISTS idx_communication_outbox_provider_message
  ON public.communication_outbox (tenant_id, provider_name, provider_message_id)
  WHERE provider_name IS NOT NULL AND provider_message_id IS NOT NULL;
