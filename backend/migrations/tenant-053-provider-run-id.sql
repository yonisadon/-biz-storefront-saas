-- Provider batch/run reference returned synchronously by the provider.
-- The individual provider_message_id is populated later from delivery events.
ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_run_id text;

CREATE INDEX IF NOT EXISTS idx_communication_outbox_provider_run
  ON public.communication_outbox (provider_name, provider_run_id)
  WHERE provider_run_id IS NOT NULL;
