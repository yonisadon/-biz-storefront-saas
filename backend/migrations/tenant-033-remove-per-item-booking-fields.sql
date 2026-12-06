-- Booking configuration is business-level (config.contact_options).
-- Migration 015 has already copied legacy service behavior into that configuration.
-- Remove obsolete per-product/per-service flags; appointment duration remains per service.
DROP TRIGGER IF EXISTS trg_products_booking_mode ON public.products;
DROP FUNCTION IF EXISTS app.sync_product_booking_mode();
ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_booking_mode_check,
  DROP COLUMN IF EXISTS booking_mode,
  DROP COLUMN IF EXISTS requires_appointment;
