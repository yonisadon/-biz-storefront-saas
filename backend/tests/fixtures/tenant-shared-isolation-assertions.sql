DO $body$
DECLARE
  v_same_provider_id text := 'shared-provider-message-id';
  v_tenant_a uuid := '00000000-0000-0000-0000-000000000001';
  v_tenant_b uuid := '00000000-0000-0000-0000-000000000099';
  v_service_a uuid := '00000000-0000-0000-0000-000000000201';
  v_service_b uuid := '00000000-0000-0000-0000-000000000202';
  v_product_a uuid := '00000000-0000-0000-0000-000000000203';
  v_waitlist_id uuid;
BEGIN
  IF pg_get_indexdef('public.idx_communication_outbox_provider_message'::regclass)
       NOT LIKE '%(tenant_id, provider_name, provider_message_id)%' THEN
    RAISE EXCEPTION 'provider message uniqueness is not scoped by tenant_id';
  END IF;

  INSERT INTO public.businesses (id)
  VALUES (v_tenant_b)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.communication_outbox
    (tenant_id, channel, event_type, language, status, provider_name, provider_message_id, message_text)
  VALUES
    (v_tenant_a, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', v_same_provider_id, 'tenant A'),
    (v_tenant_b, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', v_same_provider_id, 'tenant B');

  BEGIN
    INSERT INTO public.communication_outbox
      (tenant_id, channel, event_type, language, status, provider_name, provider_message_id, message_text)
    VALUES
      (v_tenant_a, 'sms', 'appointment_confirmation', 'he', 'ready_for_provider', 'vibrate', v_same_provider_id, 'duplicate tenant A');
    RAISE EXCEPTION 'duplicate provider message ID within one tenant unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  INSERT INTO public.products (id, tenant_id, kind)
  VALUES
    (v_service_a, v_tenant_a, 'service'),
    (v_service_b, v_tenant_b, 'service'),
    (v_product_a, v_tenant_a, 'product');

  INSERT INTO public.waitlist_entries (tenant_id, service_ids)
  VALUES (v_tenant_a, ARRAY[v_service_a])
  RETURNING id INTO v_waitlist_id;

  BEGIN
    INSERT INTO public.waitlist_entries (tenant_id, service_ids)
    VALUES (v_tenant_a, ARRAY[v_service_b]);
    RAISE EXCEPTION 'cross-tenant waitlist service reference unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.waitlist_entries (tenant_id, service_ids)
    VALUES (v_tenant_a, ARRAY[v_product_a]);
    RAISE EXCEPTION 'non-service product reference unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    DELETE FROM public.products WHERE id = v_service_a;
    RAISE EXCEPTION 'service referenced by a waitlist entry was unexpectedly deleted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE public.products SET tenant_id = v_tenant_b WHERE id = v_service_a;
    RAISE EXCEPTION 'service referenced by a waitlist entry was unexpectedly transferred';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  UPDATE public.waitlist_entries
     SET service_ids = ARRAY[v_service_b]
   WHERE id = v_waitlist_id;

  RAISE EXCEPTION 'cross-tenant waitlist service update unexpectedly succeeded';
EXCEPTION
  WHEN check_violation THEN
    -- The final UPDATE must be rejected by the same tenant ownership guard.
    IF SQLERRM <> 'waitlist_service_ids_must_belong_to_tenant' THEN
      RAISE;
    END IF;
    DELETE FROM public.waitlist_entries WHERE tenant_id = v_tenant_a;
    DELETE FROM public.communication_outbox
     WHERE provider_name = 'vibrate' AND provider_message_id = v_same_provider_id;
    DELETE FROM public.products WHERE id IN (v_service_a, v_service_b, v_product_a);
    DELETE FROM public.businesses WHERE id = v_tenant_b;
END
$body$;
