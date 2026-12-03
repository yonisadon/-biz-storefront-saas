-- Preserve the exact services and quantities used by a booking independently of CRM retention.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS service_items_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb;

UPDATE public.appointments a
   SET service_items_snapshot = COALESCE(
     (SELECT jsonb_agg(jsonb_build_object('product_id', li.product_id, 'quantity', li.quantity) ORDER BY li.product_id)
        FROM public.lead_items li
       WHERE li.tenant_id = a.tenant_id AND li.lead_id = a.lead_id AND li.product_id IS NOT NULL),
     CASE WHEN a.service_id IS NOT NULL
       THEN jsonb_build_array(jsonb_build_object('product_id', a.service_id, 'quantity', 1))
       ELSE '[]'::jsonb END
   )
 WHERE a.service_items_snapshot = '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.appointments'::regclass
       AND conname = 'appointments_service_items_snapshot_array'
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_service_items_snapshot_array
      CHECK (jsonb_typeof(service_items_snapshot) = 'array' AND jsonb_array_length(service_items_snapshot) <= 20);
  END IF;
END
$$;
