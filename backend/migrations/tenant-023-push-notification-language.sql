-- Store seller language per device and customer language per consented target.
-- Existing subscriptions and target links keep Hebrew as a safe default.
ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'he';

ALTER TABLE public.push_subscription_targets
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'he';

ALTER TABLE public.push_subscriptions
  DROP CONSTRAINT IF EXISTS push_subscriptions_language_check;
ALTER TABLE public.push_subscriptions
  ADD CONSTRAINT push_subscriptions_language_check
  CHECK (language IN ('he', 'en', 'ru'));

ALTER TABLE public.push_subscription_targets
  DROP CONSTRAINT IF EXISTS push_subscription_targets_language_check;
ALTER TABLE public.push_subscription_targets
  ADD CONSTRAINT push_subscription_targets_language_check
  CHECK (language IN ('he', 'en', 'ru'));
