-- Preserve the originally reserved provider units after releasing the live reservation.
-- This supports idempotent central-summary reconciliation after a webhook retry.
ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_units_reserved_total integer NOT NULL DEFAULT 0
    CHECK (provider_units_reserved_total >= 0);
