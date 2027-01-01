-- Phase 0 existing-data preflight. READ ONLY: run separately in each existing
-- tenant database with a role allowed to SELECT these tables.
-- Do not run this file as a migration. It performs no INSERT/UPDATE/DELETE/DDL.

-- 1) Migration 068: any duplicate provider message IDs that would prevent the
-- tenant-scoped unique index from being created.
SELECT tenant_id, provider_name, provider_message_id, count(*) AS duplicate_count,
       array_agg(id ORDER BY created_at) AS communication_ids
FROM public.communication_outbox
WHERE provider_name IS NOT NULL AND provider_message_id IS NOT NULL
GROUP BY tenant_id, provider_name, provider_message_id
HAVING count(*) > 1
ORDER BY duplicate_count DESC, tenant_id, provider_name, provider_message_id;

-- 2) Migration 040: compare the existing monthly summary read model with the
-- exact source aggregates used by the corrected fresh-install backfill.
-- Any returned row is a mismatch and needs investigation; this query does not
-- update or repair summaries.
WITH expected AS (
  SELECT
    tenant_id,
    date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS period_start,
    channel,
    count(*)::int AS created_count,
    count(*) FILTER (WHERE status = 'simulated_sent')::int AS simulated_count,
    count(*) FILTER (WHERE status = 'provider_accepted'
      OR provider_status IN ('accepted', 'sent', 'delivered'))::int AS provider_accepted_count,
    count(*) FILTER (WHERE status = 'delivered' OR provider_status = 'delivered')::int AS delivered_count,
    count(*) FILTER (WHERE status = 'failed')::int AS failed_count,
    count(*) FILTER (WHERE provider_status IN ('failed', 'rejected'))::int AS provider_failed_count,
    count(*) FILTER (WHERE status = 'blocked')::int AS blocked_count,
    count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count,
    coalesce(sum(simulation_units_consumed), 0)::int AS quota_units_consumed,
    coalesce(sum(provider_quota_units_reserved), 0)::int AS provider_quota_units_reserved,
    coalesce(sum(provider_quota_units_consumed), 0)::int AS provider_quota_units_consumed,
    coalesce(sum(provider_units_reserved), 0)::int AS provider_units_reserved,
    coalesce(sum(provider_billed_units), 0)::int AS provider_units_billed
  FROM public.communication_outbox
  GROUP BY tenant_id, date_trunc('month', created_at AT TIME ZONE 'UTC')::date, channel
),
comparison AS (
  SELECT
    coalesce(e.tenant_id, s.tenant_id) AS tenant_id,
    coalesce(e.period_start, s.period_start) AS period_start,
    coalesce(e.channel, s.channel) AS channel,
    e.created_count AS expected_created_count, s.created_count AS actual_created_count,
    e.simulated_count AS expected_simulated_count, s.simulated_count AS actual_simulated_count,
    e.provider_accepted_count AS expected_provider_accepted_count, s.provider_accepted_count AS actual_provider_accepted_count,
    e.delivered_count AS expected_delivered_count, s.delivered_count AS actual_delivered_count,
    e.failed_count AS expected_failed_count, s.failed_count AS actual_failed_count,
    e.provider_failed_count AS expected_provider_failed_count, s.provider_failed_count AS actual_provider_failed_count,
    e.blocked_count AS expected_blocked_count, s.blocked_count AS actual_blocked_count,
    e.cancelled_count AS expected_cancelled_count, s.cancelled_count AS actual_cancelled_count,
    e.quota_units_consumed AS expected_quota_units_consumed, s.quota_units_consumed AS actual_quota_units_consumed,
    e.provider_quota_units_reserved AS expected_provider_quota_units_reserved, s.provider_quota_units_reserved AS actual_provider_quota_units_reserved,
    e.provider_quota_units_consumed AS expected_provider_quota_units_consumed, s.provider_quota_units_consumed AS actual_provider_quota_units_consumed,
    e.provider_units_reserved AS expected_provider_units_reserved, s.provider_units_reserved AS actual_provider_units_reserved,
    e.provider_units_billed AS expected_provider_units_billed, s.provider_units_billed AS actual_provider_units_billed
  FROM expected e
  FULL OUTER JOIN public.communication_monthly_summaries s
    ON s.tenant_id = e.tenant_id
   AND s.period_start = e.period_start
   AND s.channel = e.channel
)
SELECT *
FROM comparison
WHERE expected_created_count IS DISTINCT FROM actual_created_count
   OR expected_simulated_count IS DISTINCT FROM actual_simulated_count
   OR expected_provider_accepted_count IS DISTINCT FROM actual_provider_accepted_count
   OR expected_delivered_count IS DISTINCT FROM actual_delivered_count
   OR expected_failed_count IS DISTINCT FROM actual_failed_count
   OR expected_provider_failed_count IS DISTINCT FROM actual_provider_failed_count
   OR expected_blocked_count IS DISTINCT FROM actual_blocked_count
   OR expected_cancelled_count IS DISTINCT FROM actual_cancelled_count
   OR expected_quota_units_consumed IS DISTINCT FROM actual_quota_units_consumed
   OR expected_provider_quota_units_reserved IS DISTINCT FROM actual_provider_quota_units_reserved
   OR expected_provider_quota_units_consumed IS DISTINCT FROM actual_provider_quota_units_consumed
   OR expected_provider_units_reserved IS DISTINCT FROM actual_provider_units_reserved
   OR expected_provider_units_billed IS DISTINCT FROM actual_provider_units_billed
ORDER BY tenant_id, period_start, channel;

-- 3) Migration 069: list services still referenced by waitlist entries.
-- These rows explain which services cannot currently be hard-deleted or
-- changed to another tenant/kind without first resolving the waitlist entry.
SELECT
  p.tenant_id,
  p.id AS service_id,
  p.name AS service_name,
  count(*) AS waitlist_entry_count,
  array_agg(w.id ORDER BY w.created_at) AS waitlist_entry_ids
FROM public.products p
JOIN public.waitlist_entries w
  ON w.tenant_id = p.tenant_id
 AND p.id = ANY(w.service_ids)
WHERE p.kind = 'service'
GROUP BY p.tenant_id, p.id, p.name
ORDER BY p.tenant_id, p.name;
