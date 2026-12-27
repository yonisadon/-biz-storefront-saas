/**
 * Shared CRM list query.
 *
 * Keep pagination parameter types explicit: PostgreSQL otherwise resolves the
 * CASE expression's NULL branch as text, which is invalid for LIMIT/OFFSET.
 */
export const CRM_LEADS_LIST_SQL = `
  SELECT l.id, l.customer_name AS customer_name_legacy, l.customer_phone AS customer_phone_legacy,
         l.customer_name_encrypted, l.customer_phone_encrypted,
         l.customer_email, l.message, l.submission_channel, l.status,
         l.estimated_total_agorot, l.metadata, l.created_at,
         COALESCE((
           SELECT json_agg(json_build_object(
                    'name', i.item_name,
                    'unit_price_agorot', i.unit_price_agorot,
                    'quantity', i.quantity) ORDER BY i.created_at)
             FROM lead_items i WHERE i.tenant_id = app.current_tenant_id() AND i.lead_id = l.id
         ), '[]'::json) AS items,
         COALESCE((
           SELECT json_agg(json_build_object('body', n.body, 'created_at', n.created_at) ORDER BY n.created_at)
             FROM lead_notes n WHERE n.tenant_id = app.current_tenant_id() AND n.lead_id = l.id
         ), '[]'::json) AS notes
    FROM leads l
   WHERE l.tenant_id = app.current_tenant_id()
     AND ($1::text IS NULL OR l.status = $1)
     AND ($2::uuid[] IS NULL OR l.id = ANY($2::uuid[]))
   ORDER BY l.created_at DESC, l.id DESC
   LIMIT $3::bigint
  OFFSET $4::bigint
`;
