-- Provider registry and cumulative provider-inventory foundation.
-- Credentials are referenced by secret name only; never store API tokens here.
-- Balances are cached on provider accounts and must be changed in the same
-- transaction as an append-only inventory event by the inventory service.

BEGIN;

CREATE TABLE IF NOT EXISTS public.platform_communication_providers (
  provider_code text PRIMARY KEY
    CHECK (provider_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  adapter_key text NOT NULL CHECK (adapter_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  supported_channels text[] NOT NULL DEFAULT ARRAY['sms']::text[]
    CHECK (cardinality(supported_channels) > 0
       AND supported_channels <@ ARRAY['sms', 'whatsapp']::text[]),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Vibrate is the first configured provider candidate. It remains disabled
-- until credentials, sender identity and the live adapter are deliberately set up.
INSERT INTO public.platform_communication_providers
  (provider_code, display_name, adapter_key, supported_channels, enabled)
VALUES ('vibrate', 'Vibrate', 'vibrate', ARRAY['sms', 'whatsapp']::text[], false)
ON CONFLICT (provider_code) DO UPDATE
  SET supported_channels = EXCLUDED.supported_channels;

-- Internal inventory-only route allows BTime to validate its own stock before
-- a live provider is connected. It does not send messages or simulate delivery.
INSERT INTO public.platform_communication_providers
  (provider_code, display_name, adapter_key, supported_channels, enabled)
VALUES ('btime_internal', 'BTime Internal Inventory', 'inventory_only', ARRAY['sms', 'whatsapp']::text[], true)
ON CONFLICT (provider_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.platform_communication_provider_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_code text NOT NULL
    REFERENCES public.platform_communication_providers(provider_code) ON DELETE RESTRICT,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  account_label text NOT NULL CHECK (length(account_label) BETWEEN 1 AND 120),
  external_account_ref text NOT NULL DEFAULT 'main'
    CHECK (length(external_account_ref) BETWEEN 1 AND 255),
  credential_reference text
    CHECK (credential_reference IS NULL OR length(credential_reference) BETWEEN 1 AND 128),
  sender_identity text
    CHECK (sender_identity IS NULL OR length(sender_identity) <= 120),
  enabled boolean NOT NULL DEFAULT false,
  currency char(3) NOT NULL DEFAULT 'ILS',
  inventory_unit_policy text NOT NULL
    CHECK (inventory_unit_policy IN ('btime_sms_segments', 'vibrate_256_chars', 'single_message')),
  available_units bigint NOT NULL DEFAULT 0 CHECK (available_units >= 0),
  reserved_units bigint NOT NULL DEFAULT 0 CHECK (reserved_units >= 0),
  consumed_units bigint NOT NULL DEFAULT 0 CHECK (consumed_units >= 0),
  purchased_units bigint NOT NULL DEFAULT 0 CHECK (purchased_units >= 0),
  low_inventory_threshold bigint NOT NULL DEFAULT 0 CHECK (low_inventory_threshold >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_code, external_account_ref, channel),
  UNIQUE (id, channel)
);

ALTER TABLE public.platform_communication_provider_accounts
  ALTER COLUMN inventory_unit_policy DROP DEFAULT;

ALTER TABLE public.platform_communication_provider_accounts
  ADD COLUMN IF NOT EXISTS provider_reported_balance_units bigint
    CHECK (provider_reported_balance_units IS NULL OR provider_reported_balance_units >= 0),
  ADD COLUMN IF NOT EXISTS provider_balance_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_balance_error_code text,
  ADD COLUMN IF NOT EXISTS provider_balance_source text
    CHECK (provider_balance_source IS NULL OR provider_balance_source IN ('provider_api', 'manual'));

-- Keep the selected provider account and its reserved units with the central
-- dispatch record. Route changes apply only to future communications.
ALTER TABLE public.platform_communication_dispatch_queue
  ADD COLUMN IF NOT EXISTS provider_account_id uuid,
  ADD COLUMN IF NOT EXISTS provider_inventory_reserved_units bigint NOT NULL DEFAULT 0
    CHECK (provider_inventory_reserved_units >= 0),
  ADD COLUMN IF NOT EXISTS provider_inventory_reservation_key text
    CHECK (provider_inventory_reservation_key IS NULL OR length(provider_inventory_reservation_key) BETWEEN 1 AND 256);

DO $body$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'platform_communication_dispatch_queue_inventory_account_check'
       AND conrelid = 'public.platform_communication_dispatch_queue'::regclass
  ) THEN
    ALTER TABLE public.platform_communication_dispatch_queue
      ADD CONSTRAINT platform_communication_dispatch_queue_inventory_account_check
      CHECK (
        (provider_account_id IS NULL AND provider_inventory_reserved_units = 0 AND provider_inventory_reservation_key IS NULL)
        OR (provider_account_id IS NOT NULL AND provider_inventory_reservation_key IS NOT NULL)
      );
  END IF;
END;
$body$;

DO $body$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'platform_communication_dispatch_queue_provider_account_fk'
       AND conrelid = 'public.platform_communication_dispatch_queue'::regclass
  ) THEN
    ALTER TABLE public.platform_communication_dispatch_queue
      ADD CONSTRAINT platform_communication_dispatch_queue_provider_account_fk
      FOREIGN KEY (provider_account_id)
      REFERENCES public.platform_communication_provider_accounts(id) ON DELETE RESTRICT;
  END IF;
END;
$body$;

CREATE TABLE IF NOT EXISTS public.platform_communication_provider_channel_routes (
  channel text PRIMARY KEY CHECK (channel IN ('sms', 'whatsapp')),
  account_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, channel)
    REFERENCES public.platform_communication_provider_accounts(id, channel) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.platform_communication_provider_inventory_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL
    REFERENCES public.platform_communication_provider_accounts(id) ON DELETE RESTRICT,
  tenant_id uuid,
  communication_id uuid,
  provider_message_id text,
  provider_run_id text,
  event_type text NOT NULL CHECK (event_type IN (
    'purchase', 'opening_balance', 'reserve', 'consume', 'release',
    'credit', 'refund', 'debit', 'purchase_reversal', 'consumption_adjustment'
  )),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 256),
  units bigint NOT NULL CHECK (units > 0),
  available_delta bigint NOT NULL DEFAULT 0,
  reserved_delta bigint NOT NULL DEFAULT 0,
  consumed_delta bigint NOT NULL DEFAULT 0,
  purchased_delta bigint NOT NULL DEFAULT 0,
  external_reference text,
  invoice_reference text,
  amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  vat_amount_minor bigint CHECK (vat_amount_minor IS NULL OR vat_amount_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'ILS',
  reason text,
  actor_platform_account_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key),
  CHECK (
    (event_type IN ('purchase', 'opening_balance')
      AND available_delta = units AND reserved_delta = 0
      AND consumed_delta = 0 AND purchased_delta = units)
    OR
    (event_type = 'reserve'
      AND available_delta = -units AND reserved_delta = units
      AND consumed_delta = 0 AND purchased_delta = 0)
    OR
    (event_type = 'consume'
      AND available_delta = 0 AND reserved_delta = -units
      AND consumed_delta = units AND purchased_delta = 0)
    OR
    (event_type = 'release'
      AND available_delta = units AND reserved_delta = -units
      AND consumed_delta = 0 AND purchased_delta = 0)
    OR
    (event_type IN ('credit', 'refund')
      AND available_delta = units AND reserved_delta = 0
      AND consumed_delta = 0 AND purchased_delta = 0)
    OR
    (event_type = 'debit'
      AND available_delta = -units AND reserved_delta = 0
      AND consumed_delta = 0 AND purchased_delta = 0)
    OR
    (event_type = 'purchase_reversal'
      AND available_delta = -units AND reserved_delta = 0
      AND consumed_delta = 0 AND purchased_delta = -units)
    OR
    (event_type = 'consumption_adjustment'
      AND available_delta = -consumed_delta
      AND reserved_delta = 0 AND abs(consumed_delta) = units
      AND purchased_delta = 0 AND consumed_delta <> 0)
  )
);

-- Reservation retries are serialized by the selected account row and reuse
-- the latest active reservation for the communication; a released reservation
-- may be followed by an explicit new attempt with a new idempotency key.

CREATE INDEX IF NOT EXISTS idx_platform_communication_provider_inventory_account_created
  ON public.platform_communication_provider_inventory_events (account_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_platform_communication_provider_inventory_tenant_created
  ON public.platform_communication_provider_inventory_events (tenant_id, created_at DESC)
  WHERE tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_platform_communication_provider_inventory_provider_message
  ON public.platform_communication_provider_inventory_events (account_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

-- Worker preflight's per-tenant active-job exclusion is supported by this
-- partial index; it avoids repeatedly scanning every processing row by tenant.
CREATE INDEX IF NOT EXISTS idx_platform_communication_inventory_pending_settlement
  ON public.platform_communication_dispatch_queue (tenant_id, updated_at, communication_id)
  WHERE provider_inventory_reserved_units > 0
    AND provider_status IN ('accepted', 'sent', 'delivered', 'failed', 'rejected');

CREATE INDEX IF NOT EXISTS idx_platform_communication_queue_processing_tenant_lease
  ON public.platform_communication_dispatch_queue (tenant_id, locked_until)
  WHERE status = 'processing';

GRANT SELECT, INSERT, UPDATE ON public.platform_communication_providers TO app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.platform_communication_provider_accounts TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.platform_communication_provider_channel_routes TO app_runtime;
GRANT SELECT, INSERT ON public.platform_communication_provider_inventory_events TO app_runtime;

GRANT SELECT ON public.platform_communication_providers TO app_superadmin;
GRANT SELECT ON public.platform_communication_provider_accounts TO app_superadmin;
GRANT SELECT ON public.platform_communication_provider_channel_routes TO app_superadmin;
GRANT SELECT ON public.platform_communication_provider_inventory_events TO app_superadmin;

-- Keep the cached balances transactionally consistent with the append-only ledger.
-- A ledger insert is the only supported way to move inventory; this trigger
-- rejects any movement that would make a balance negative.
CREATE OR REPLACE FUNCTION app.apply_platform_communication_inventory_delta()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.platform_communication_provider_accounts
     SET available_units = available_units + NEW.available_delta,
         reserved_units = reserved_units + NEW.reserved_delta,
         consumed_units = consumed_units + NEW.consumed_delta,
         purchased_units = purchased_units + NEW.purchased_delta,
         updated_at = now()
   WHERE id = NEW.account_id
     AND available_units + NEW.available_delta >= 0
     AND reserved_units + NEW.reserved_delta >= 0
     AND consumed_units + NEW.consumed_delta >= 0
     AND purchased_units + NEW.purchased_delta >= 0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'provider_inventory_balance_would_be_negative'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_platform_communication_inventory_apply_delta
  ON public.platform_communication_provider_inventory_events;
CREATE TRIGGER trg_platform_communication_inventory_apply_delta
AFTER INSERT ON public.platform_communication_provider_inventory_events
FOR EACH ROW EXECUTE FUNCTION app.apply_platform_communication_inventory_delta();

COMMENT ON TABLE public.platform_communication_providers IS
  'Provider adapter registry. Provider activation is independent from account credentials and channel routing.';
COMMENT ON TABLE public.platform_communication_provider_accounts IS
  'Separate provider billing accounts, including provider sub-accounts. Credentials are referenced by secret name, never stored here.';
COMMENT ON TABLE public.platform_communication_provider_channel_routes IS
  'Admin-selected provider account per channel. SMS and WhatsApp may route to different accounts.';
COMMENT ON TABLE public.platform_communication_provider_inventory_events IS
  'Idempotent append-only provider inventory ledger. Each movement records signed balance deltas and optional tenant/message references.';

COMMIT;
