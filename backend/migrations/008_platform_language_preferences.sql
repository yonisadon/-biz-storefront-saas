BEGIN;

-- The platform UI language belongs to the account, not to a browser or business locale.
ALTER TABLE public.platform_users
  ADD COLUMN IF NOT EXISTS preferred_language text NOT NULL DEFAULT 'he';

ALTER TABLE public.platform_users
  DROP CONSTRAINT IF EXISTS platform_users_preferred_language_check;
ALTER TABLE public.platform_users
  ADD CONSTRAINT platform_users_preferred_language_check
  CHECK (preferred_language IN ('he', 'en', 'ru'));

COMMIT;
