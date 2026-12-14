-- Persist the provider batch/run identifier separately from per-message IDs.
-- Vibrate's SMS send endpoint returns runId first; the later delivery webhook
-- carries both runId and messageId. This keeps correlation explicit.
BEGIN;

ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS provider_run_id text;

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_provider_run
  ON public.platform_communication_dispatch_queue (provider_name, provider_run_id)
  WHERE provider_run_id IS NOT NULL;

COMMIT;
