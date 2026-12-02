-- Append-only monthly per-business communication quota grants and adjustments.
CREATE TABLE IF NOT EXISTS public.platform_business_communication_allowances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  entry_type text NOT NULL CHECK (entry_type IN ('complimentary_grant', 'paid_addon', 'adjustment')),
  quantity_delta integer NOT NULL CHECK (quantity_delta <> 0 AND quantity_delta BETWEEN -1000000 AND 1000000),
  note text CHECK (note IS NULL OR length(note) <= 500),
  reference text CHECK (reference IS NULL OR length(reference) <= 120),
  period_start date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_business_allowance_period_month_start CHECK (extract(day FROM period_start) = 1)
);
CREATE INDEX IF NOT EXISTS idx_platform_business_communication_allowances_period
  ON public.platform_business_communication_allowances (tenant_id, period_start, channel, created_at DESC);
GRANT SELECT ON public.platform_business_communication_allowances TO app_superadmin;
GRANT INSERT ON public.platform_business_communication_allowances TO app_superadmin;
COMMENT ON TABLE public.platform_business_communication_allowances IS
  'Append-only per-business monthly communication quota grants/add-ons/adjustments. Quantities are units, not money.';

-- Grants and paid add-ons must be positive; only manual adjustments may be negative.
DO $allowance_entry_sign$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.platform_business_communication_allowances'::regclass
       AND conname = 'platform_business_allowance_entry_sign'
  ) THEN
    ALTER TABLE public.platform_business_communication_allowances
      ADD CONSTRAINT platform_business_allowance_entry_sign
      CHECK (
        (entry_type IN ('complimentary_grant', 'paid_addon') AND quantity_delta > 0)
        OR entry_type = 'adjustment'
      );
  END IF;
END
$allowance_entry_sign$;
