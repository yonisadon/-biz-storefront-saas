-- Central configuration for monthly communication quotas by subscription plan.
-- Limits are deliberately unset/disabled until BTime chooses commercial values.
BEGIN;

CREATE TABLE IF NOT EXISTS public.platform_communication_plan_limits (
  plan_code text NOT NULL CHECK (plan_code IN ('standard', 'plus')),
  channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  enabled boolean NOT NULL DEFAULT false,
  monthly_limit integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_code, channel),
  CONSTRAINT platform_communication_plan_limit_positive
    CHECK (monthly_limit IS NULL OR monthly_limit > 0),
  CONSTRAINT platform_communication_plan_enabled_requires_limit
    CHECK (NOT enabled OR monthly_limit IS NOT NULL)
);

INSERT INTO public.platform_communication_plan_limits
  (plan_code, channel, enabled, monthly_limit)
VALUES
  ('standard', 'sms', false, NULL),
  ('standard', 'whatsapp', false, NULL),
  ('plus', 'sms', false, NULL),
  ('plus', 'whatsapp', false, NULL)
ON CONFLICT (plan_code, channel) DO NOTHING;

GRANT SELECT ON public.platform_communication_plan_limits TO app_runtime, app_superadmin;
GRANT INSERT, UPDATE, DELETE ON public.platform_communication_plan_limits TO app_superadmin;

COMMENT ON TABLE public.platform_communication_plan_limits IS
  'Super Admin controlled monthly communication limits per subscription plan and channel. Disabled with no quota until explicitly configured.';

COMMIT;
