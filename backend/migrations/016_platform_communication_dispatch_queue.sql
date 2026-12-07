-- Central dispatch index for channel-neutral operational communications.
-- Contains routing metadata and tenant/message references only; message bodies,
-- recipient phone numbers and customer PII stay in the tenant database.

BEGIN;

CREATE TABLE IF NOT EXISTS public.platform_communication_dispatch_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  communication_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  event_type text NOT NULL CHECK (event_type IN (
    'appointment_confirmation',
    'appointment_reminder',
    'appointment_updated',
    'appointment_updated_by_business',
    'appointment_cancelled'
  )),
  priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  locked_by text,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (tenant_id, communication_id)
);

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_pending
  ON public.platform_communication_dispatch_queue (priority DESC, available_at, created_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_tenant_pending
  ON public.platform_communication_dispatch_queue (tenant_id, available_at, created_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_expired_locks
  ON public.platform_communication_dispatch_queue (locked_until)
  WHERE status = 'processing';

-- A single cursor keeps relay scans fair when the number of tenant databases
-- grows beyond one bounded batch per scheduler tick.
CREATE TABLE IF NOT EXISTS public.platform_communication_relay_state (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_tenant_id uuid,
  last_dispatched_tenant_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.platform_communication_relay_state
  ADD COLUMN IF NOT EXISTS last_dispatched_tenant_id uuid;

INSERT INTO public.platform_communication_relay_state (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- The queue contains no customer PII. Only the backend runtime can access it.
GRANT SELECT, INSERT, UPDATE ON public.platform_communication_dispatch_queue TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.platform_communication_relay_state TO app_runtime;

COMMENT ON TABLE public.platform_communication_dispatch_queue IS
  'Central fair-dispatch index. Stores tenant/message references and delivery state only; customer PII remains in tenant databases.';
COMMENT ON TABLE public.platform_communication_relay_state IS
  'Bounded round-robin cursor for scanning tenant-local communication outboxes.';

COMMIT;
