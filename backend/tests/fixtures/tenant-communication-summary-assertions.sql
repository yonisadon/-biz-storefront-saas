-- Integration assertions for the Tenant Outbox monthly-summary triggers.
-- Use WhatsApp to isolate these rows from the legacy SMS preview fixtures.

DO $$
DECLARE
  v_tenant uuid := '00000000-0000-0000-0000-000000000001';
  v_period date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_simulated_id uuid;
  v_blocked_id uuid;
  v_accepted_id uuid;
  v_rejected_id uuid;
  v_cancelled_id uuid;
  v_unknown_id uuid;
  v_unknown_count integer;
  v_summary record;
BEGIN
  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, delivery_mode, quota_units, simulation_units_consumed)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 'simulation', 2, 2)
  RETURNING id INTO v_simulated_id;

  UPDATE public.communication_outbox
     SET status = 'simulated_sent', simulated_at = now()
   WHERE id = v_simulated_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, delivery_mode, quota_units, simulation_units_consumed)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 'simulation', 3, 3)
  RETURNING id INTO v_blocked_id;

  UPDATE public.communication_outbox
     SET status = 'blocked', simulation_units_consumed = 0
   WHERE id = v_blocked_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, delivery_mode,
     quota_units, provider_quota_units_reserved, provider_units_reserved)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 'provider', 1, 2, 4)
  RETURNING id INTO v_accepted_id;

  UPDATE public.communication_outbox
     SET status = 'provider_accepted',
         provider_status = 'accepted',
         provider_quota_units_reserved = 0,
         provider_quota_units_consumed = 2,
         provider_units_reserved = 0
   WHERE id = v_accepted_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, delivery_mode,
     quota_units, provider_quota_units_reserved, provider_units_reserved)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 'provider', 1, 1, 1)
  RETURNING id INTO v_rejected_id;

  UPDATE public.communication_outbox
     SET status = 'failed',
         provider_status = 'rejected',
         provider_quota_units_reserved = 0,
         provider_units_reserved = 0
   WHERE id = v_rejected_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, delivery_mode,
     quota_units, provider_quota_units_reserved, provider_quota_units_reserved_total,
     provider_units_reserved, provider_units_reserved_total)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 'provider',
     2, 2, 2, 4, 4)
  RETURNING id INTO v_cancelled_id;

  UPDATE public.communication_outbox
     SET status = 'cancelled',
         provider_quota_units_reserved = 0,
         provider_units_reserved = 0
   WHERE id = v_cancelled_id;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, delivery_mode,
     quota_units, provider_quota_units_reserved)
  VALUES
    (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 'provider', 1, 1)
  RETURNING id INTO v_unknown_id;

  UPDATE public.communication_outbox
     SET status = 'unknown', provider_status = 'unknown'
   WHERE id = v_unknown_id;

  SELECT unknown_count INTO v_unknown_count
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';
  IF v_unknown_count <> 1 THEN
    RAISE EXCEPTION 'Unknown provider outcome was not counted: %', v_unknown_count;
  END IF;

  UPDATE public.communication_outbox
     SET status = 'provider_accepted',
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
     OR v_summary.simulated_count <> 1
     OR v_summary.blocked_count <> 1
     OR v_summary.failed_count <> 1
     OR v_summary.provider_failed_count <> 1
     OR v_summary.provider_accepted_count <> 2
     OR v_summary.cancelled_count <> 1
     OR v_summary.quota_units_consumed <> 2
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

  -- Message-level data is deleted, but the independent monthly read model must
  -- remain unchanged and continue to report the accepted message and consumed quota.
  SELECT * INTO v_summary
    FROM public.communication_monthly_summaries
   WHERE tenant_id = v_tenant AND period_start = v_period AND channel = 'whatsapp';
  IF v_summary.provider_accepted_count <> 2
     OR v_summary.provider_quota_units_consumed <> 3 THEN
    RAISE EXCEPTION 'Deleting an Outbox row changed the independent monthly summary: %', row_to_json(v_summary);
  END IF;
END
$$;


-- A quota-race savepoint must roll back both the tentative Outbox row and
-- the AFTER INSERT summary-trigger write. This is the database behavior used
-- by writeSimulationCommunication when the final concurrent quota check loses.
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
      (tenant_id, channel, event_type, language, status, delivery_mode, quota_units)
    VALUES
      (v_tenant, 'whatsapp', 'appointment_confirmation', 'he', 'pending_dispatch', 'simulation', 1);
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
