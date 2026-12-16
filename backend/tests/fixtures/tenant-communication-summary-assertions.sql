-- Integration assertions for the Tenant Outbox monthly-summary triggers.
-- Use WhatsApp to isolate these rows from the legacy SMS preview fixtures.

DO $$
DECLARE
  v_tenant uuid := '00000000-0000-0000-0000-000000000001';
  v_period date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_ready_id uuid;
  v_blocked_id uuid;
  v_accepted_id uuid;
  v_rejected_id uuid;
  v_cancelled_id uuid;
  v_unknown_id uuid;
  v_unresolved_id uuid;
  v_cross_month_id uuid;
  v_unknown_count integer;
  v_deleted_count integer;
  v_legacy_ids uuid[];
  v_summary record;
  v_summary_before_retention record;
  v_summary_after_retention record;
BEGIN
  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, quota_units)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 2)
  RETURNING id INTO v_ready_id;

  UPDATE public.communication_outbox
     SET status = 'ready_for_provider'
   WHERE id = v_ready_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, quota_units)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 3)
  RETURNING id INTO v_blocked_id;

  UPDATE public.communication_outbox
     SET status = 'blocked'
   WHERE id = v_blocked_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status,
     quota_units, provider_quota_units_reserved, provider_units_reserved)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 1, 2, 4)
  RETURNING id INTO v_accepted_id;

  UPDATE public.communication_outbox
     SET status = 'ready_for_provider',
         provider_status = 'accepted',
         provider_quota_units_reserved = 0,
         provider_quota_units_consumed = 2,
         provider_units_reserved = 0
   WHERE id = v_accepted_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status,
     quota_units, provider_quota_units_reserved, provider_units_reserved)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 1, 1, 1)
  RETURNING id INTO v_rejected_id;

  UPDATE public.communication_outbox
     SET status = 'ready_for_provider',
         provider_status = 'rejected',
         provider_quota_units_reserved = 0,
         provider_units_reserved = 0
   WHERE id = v_rejected_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status,
     quota_units, provider_quota_units_reserved, provider_quota_units_reserved_total,
     provider_units_reserved, provider_units_reserved_total)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch',
     2, 2, 2, 4, 4)
  RETURNING id INTO v_cancelled_id;

  UPDATE public.communication_outbox
     SET status = 'cancelled',
         provider_quota_units_reserved = 0,
         provider_units_reserved = 0
   WHERE id = v_cancelled_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status,
     quota_units, provider_quota_units_reserved)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 1, 1)
  RETURNING id INTO v_unknown_id;

  UPDATE public.communication_outbox
     SET status = 'ready_for_provider', provider_status = 'unknown'
   WHERE id = v_unknown_id;

  SELECT unknown_count INTO v_unknown_count
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';
  IF v_unknown_count <> 1 THEN
    RAISE EXCEPTION 'Unknown provider outcome was not counted: %', v_unknown_count;
  END IF;

  UPDATE public.communication_outbox
     SET status = 'ready_for_provider',
         provider_status = 'accepted',
         provider_quota_units_reserved = 0,
         provider_quota_units_consumed = 1
   WHERE id = v_unknown_id;

  SELECT * INTO v_summary
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';

  IF NOT FOUND
     OR v_summary.created_count <> 6
     OR v_summary.pending_count <> 0
     OR v_summary.ready_for_provider_count <> 4
     OR v_summary.blocked_count <> 1
     OR v_summary.failed_count <> 0
     OR v_summary.provider_failed_count <> 1
     OR v_summary.provider_accepted_count <> 2
     OR v_summary.cancelled_count <> 1

     OR v_summary.provider_quota_units_reserved <> 0
     OR v_summary.unknown_count <> 0
     OR v_summary.provider_quota_units_consumed <> 3
     OR v_summary.provider_units_reserved <> 0 THEN
    RAISE EXCEPTION 'Tenant communication summary trigger mismatch: %', row_to_json(v_summary);
  END IF;

  INSERT INTO public.communication_provider_event_ledger
    (tenant_id, provider_name, provider_event_id, communication_id, channel,
     period_start, provider_status, response_at, provider_billed_units)
  VALUES
    (v_tenant, 'smoke-provider', 'smoke-event-1', v_accepted_id, 'whatsapp',
     v_period, 'accepted', now(), 0);

  DELETE FROM public.communication_outbox WHERE id = v_accepted_id;

  IF EXISTS (
    SELECT 1 FROM public.communication_provider_event_ledger
     WHERE tenant_id = v_tenant AND provider_name = 'smoke-provider'
       AND provider_event_id = 'smoke-event-1'
  ) THEN
    RAISE EXCEPTION 'Provider event ledger row was not cascaded with its Outbox message';
  END IF;

  -- A message created in January but accepted in February and delivered in
  -- March keeps its creation count in January while provider event counts move
  -- to the month of the actual supplier event. BTime quota stays in February,
  -- the month persisted at reservation time.
  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, provider_status,
     quota_units, provider_quota_units_reserved, provider_quota_period_start, created_at)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', NULL,
     2, 2, DATE '2025-02-01', TIMESTAMPTZ '2025-01-31 23:55:00+00')
  RETURNING id INTO v_cross_month_id;

  UPDATE public.communication_outbox
     SET status = 'ready_for_provider',
         provider_status = 'accepted',
         accepted_at = TIMESTAMPTZ '2025-02-01 00:05:00+00',
         provider_response_at = TIMESTAMPTZ '2025-02-01 00:05:00+00',
         provider_quota_units_reserved = 0,
         provider_quota_units_consumed = 2
   WHERE id = v_cross_month_id;

  UPDATE public.communication_outbox
     SET provider_status = 'delivered',
         delivered_at = TIMESTAMPTZ '2025-03-01 00:05:00+00',
         provider_response_at = TIMESTAMPTZ '2025-03-01 00:05:00+00'
   WHERE id = v_cross_month_id;

  IF NOT EXISTS (
    SELECT 1 FROM public.communication_monthly_summaries
     WHERE tenant_id = v_tenant AND channel = 'whatsapp'
       AND period_start = DATE '2025-01-01'
       AND created_count = 1 AND provider_accepted_count = 0 AND delivered_count = 0
  ) THEN
    RAISE EXCEPTION 'Cross-month message creation/provider counts were not separated in January';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.communication_monthly_summaries
     WHERE tenant_id = v_tenant AND channel = 'whatsapp'
       AND period_start = DATE '2025-02-01'
       AND provider_accepted_count = 1 AND provider_quota_units_reserved = 0
       AND provider_quota_units_consumed = 2
  ) THEN
    RAISE EXCEPTION 'Provider acceptance or BTime quota consumption was not attributed to February';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.communication_monthly_summaries
     WHERE tenant_id = v_tenant AND channel = 'whatsapp'
       AND period_start = DATE '2025-03-01' AND delivered_count = 1
  ) THEN
    RAISE EXCEPTION 'Provider delivery was not attributed to March';
  END IF;

  -- Message-level data is deleted, but the independent monthly read model must
  -- remain unchanged and continue to report the accepted message and consumed quota.
  SELECT * INTO v_summary
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';
  IF v_summary.provider_accepted_count <> 2
     OR v_summary.provider_quota_units_consumed <> 3 THEN
    RAISE EXCEPTION 'Deleting an Outbox row changed the independent monthly summary: %', row_to_json(v_summary);
  END IF;

  -- Simulate aged terminal records and verify the retention windows used by
  -- cleanup-expired-crm. A recent provider-ready row without a provider outcome
  -- remains available; unknown/submitted outcomes are retained regardless of age.
  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, provider_status, quota_units)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'ready_for_provider', 'unknown', 1)
  RETURNING id INTO v_unresolved_id;

  WITH legacy_rows AS (
    INSERT INTO public.communication_outbox
      (tenant_id, channel, event_type, language, status, provider_status, quota_units)
    VALUES
      (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'expired', NULL, 1),
      (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'expired', NULL, 1),
      (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'expired', NULL, 1),
      (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'ready_for_provider', 'accepted', 1)
    RETURNING id
  )
  SELECT array_agg(id) INTO v_legacy_ids FROM legacy_rows;

  UPDATE public.communication_outbox
     SET updated_at = now() - interval '30 days'
   WHERE id IN (v_blocked_id, v_rejected_id, v_cancelled_id, v_unknown_id, v_unresolved_id)
      OR id = ANY(v_legacy_ids);
  UPDATE public.communication_outbox SET updated_at = now() - interval '1 hour' WHERE id = v_ready_id;

  SELECT * INTO v_summary_before_retention
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';

  WITH deleted AS (
    DELETE FROM public.communication_outbox
     WHERE tenant_id = v_tenant
       AND (
         (status = 'blocked' AND updated_at <= now() - interval '24 hours')
         OR (
           status IN ('expired', 'failed', 'cancelled')
           AND updated_at <= now() - interval '7 days'
         )
         OR (
           status = 'ready_for_provider'
           AND provider_status IN ('accepted', 'sent', 'delivered', 'failed', 'rejected')
           AND updated_at <= now() - interval '7 days'
         )
       )
       AND provider_status IS DISTINCT FROM 'unknown'
       AND provider_status IS DISTINCT FROM 'submitted'
     RETURNING id
  )
  SELECT count(*)::int INTO v_deleted_count FROM deleted;

  IF v_deleted_count <> 8 THEN
    RAISE EXCEPTION 'Expected eight expired terminal Outbox rows to be deleted, got %', v_deleted_count;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.communication_outbox
     WHERE id = v_ready_id AND status = 'ready_for_provider' AND provider_status IS NULL
  ) THEN
    RAISE EXCEPTION 'A recent provider-ready row was deleted by retention';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.communication_outbox WHERE id = v_unresolved_id AND status = 'ready_for_provider' AND provider_status = 'unknown') THEN
    RAISE EXCEPTION 'An unresolved provider outcome was deleted or lost during retention';
  END IF;

  SELECT * INTO v_summary_after_retention
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';
  IF v_summary_after_retention.created_count IS DISTINCT FROM v_summary_before_retention.created_count
     OR v_summary_after_retention.provider_accepted_count IS DISTINCT FROM v_summary_before_retention.provider_accepted_count
     OR v_summary_after_retention.ready_for_provider_count IS DISTINCT FROM v_summary_before_retention.ready_for_provider_count
     OR v_summary_after_retention.blocked_count IS DISTINCT FROM v_summary_before_retention.blocked_count
     OR v_summary_after_retention.failed_count IS DISTINCT FROM v_summary_before_retention.failed_count
     OR v_summary_after_retention.cancelled_count IS DISTINCT FROM v_summary_before_retention.cancelled_count
     OR v_summary_after_retention.unknown_count IS DISTINCT FROM v_summary_before_retention.unknown_count
     OR v_summary_after_retention.provider_quota_units_consumed IS DISTINCT FROM v_summary_before_retention.provider_quota_units_consumed THEN
    RAISE EXCEPTION 'Retention changed the independent monthly summary: before %, after %',
      row_to_json(v_summary_before_retention), row_to_json(v_summary_after_retention);
  END IF;
END
$$;


-- A quota-race savepoint must roll back both the tentative Outbox row and
-- the AFTER INSERT summary-trigger write. This is the database behavior used
-- by writeCommunicationOutbox when the final concurrent quota check loses.
DO $$
DECLARE
  v_tenant uuid := '00000000-0000-0000-0000-000000000001';
  v_period date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_before integer;
  v_after integer;
BEGIN
  SELECT created_count INTO v_before
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';

  BEGIN
    INSERT INTO public.communication_outbox
      (tenant_id, channel, event_type, language, status, quota_units)
    VALUES
      (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 1);
    RAISE EXCEPTION 'simulate quota reservation race rollback';
  EXCEPTION WHEN raise_exception THEN
    NULL;
  END;

  SELECT created_count INTO v_after
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';

  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'Outbox insert rollback left a stale monthly created_count: before %, after %',
      v_before, v_after;
  END IF;
END
$$;
