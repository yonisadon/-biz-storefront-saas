-- Durable, tenant-scoped business activity history. This is independent of CRM/calendar retention.
CREATE TABLE IF NOT EXISTS public.business_activity_events (
  tenant_id uuid NOT NULL DEFAULT app.current_tenant_id() REFERENCES public.businesses(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  event_type text NOT NULL CHECK (event_type IN (
    'appointment_booked',
    'appointment_created_manually',
    'appointment_booked_from_waitlist',
    'appointment_cancelled_by_customer',
    'appointment_cancelled_by_business',
    'appointment_rescheduled',
    'waitlist_requested',
    'waitlist_rejected',
    'waitlist_converted',
    'waitlist_closed_without_booking'
  )),
  actor text NOT NULL CHECK (actor IN ('customer', 'business', 'system')),
  origin text NOT NULL CHECK (origin IN ('website', 'manual', 'waitlist')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  local_date date NOT NULL,
  timezone text NOT NULL,
  appointment_id uuid,
  waitlist_entry_id uuid,
  service_name_snapshot text NOT NULL DEFAULT '',
  idempotency_key text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_business_activity_events_tenant_date
  ON public.business_activity_events (tenant_id, local_date DESC, event_type);

CREATE TABLE IF NOT EXISTS public.business_activity_monthly_summaries (
  tenant_id uuid NOT NULL DEFAULT app.current_tenant_id() REFERENCES public.businesses(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  event_type text NOT NULL,
  actor text NOT NULL,
  origin text NOT NULL,
  service_name_snapshot text NOT NULL DEFAULT '',
  event_count bigint NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, period_start, event_type, actor, origin, service_name_snapshot),
  CHECK (extract(day FROM period_start) = 1)
);

CREATE INDEX IF NOT EXISTS idx_business_activity_monthly_summaries_period
  ON public.business_activity_monthly_summaries (tenant_id, period_start DESC);

ALTER TABLE public.business_activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_activity_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.business_activity_events;
CREATE POLICY tenant_isolation ON public.business_activity_events
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT ON public.business_activity_events TO app_runtime;

ALTER TABLE public.business_activity_monthly_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_activity_monthly_summaries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.business_activity_monthly_summaries;
CREATE POLICY tenant_isolation ON public.business_activity_monthly_summaries
  FOR ALL TO app_runtime
  USING (tenant_id = app.current_tenant_id())
  WITH CHECK (tenant_id = app.current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON public.business_activity_monthly_summaries TO app_runtime;

-- The customer-cancellation notification is an additional seller Push event.
ALTER TABLE public.push_outbox
  DROP CONSTRAINT IF EXISTS push_outbox_event_type_check;
ALTER TABLE public.push_outbox
  ADD CONSTRAINT push_outbox_event_type_check CHECK (event_type IN (
    'seller.appointment_created',
    'seller.waitlist_created',
    'seller.appointment_cancelled_by_customer',
    'customer.waitlist_scheduled',
    'customer.appointment_updated',
    'customer.appointment_cancelled'
  ));
