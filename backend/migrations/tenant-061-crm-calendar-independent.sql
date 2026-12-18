-- CRM inquiries and calendar operations now have independent lifecycles.
-- Preserve legacy appointment service snapshots before removing the optional CRM link.
WITH legacy_items AS (
  SELECT a.tenant_id, a.id,
         jsonb_agg(
           jsonb_build_object('product_id', li.product_id, 'quantity', li.quantity)
           ORDER BY li.product_id
         ) AS items
    FROM public.appointments a
    JOIN public.lead_items li
      ON li.tenant_id = a.tenant_id
     AND li.lead_id = a.lead_id
   WHERE a.lead_id IS NOT NULL
     AND (a.service_items_snapshot IS NULL OR a.service_items_snapshot = '[]'::jsonb)
     AND li.product_id IS NOT NULL
   GROUP BY a.tenant_id, a.id
)
UPDATE public.appointments a
   SET service_items_snapshot = legacy_items.items
  FROM legacy_items
 WHERE a.tenant_id = legacy_items.tenant_id
   AND a.id = legacy_items.id;

-- Older single-service appointments may have no lead_items rows. Preserve their service ID.
UPDATE public.appointments
   SET service_items_snapshot = jsonb_build_array(
     jsonb_build_object('product_id', service_id, 'quantity', 1)
   )
 WHERE lead_id IS NOT NULL
   AND service_id IS NOT NULL
   AND (service_items_snapshot IS NULL OR service_items_snapshot = '[]'::jsonb);

-- Keep historical CRM inquiries, appointments and waitlist requests as separate records.
-- The nullable columns remain for compatibility, but no active workflow uses them as links.
UPDATE public.appointments SET lead_id = NULL WHERE lead_id IS NOT NULL;
UPDATE public.waitlist_entries SET lead_id = NULL WHERE lead_id IS NOT NULL;
