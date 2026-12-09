-- Preserve originally reserved provider quota and supplier units after releasing
-- live reservations. This supports idempotent summaries after a cancellation,
-- terminal failure, or repeated provider callback.
ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_quota_units_reserved_total integer NOT NULL DEFAULT 0
    CHECK (provider_quota_units_reserved_total >= 0),
  ADD COLUMN IF NOT EXISTS provider_units_reserved_total integer NOT NULL DEFAULT 0
    CHECK (provider_units_reserved_total >= 0);
