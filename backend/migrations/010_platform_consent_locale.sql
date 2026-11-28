BEGIN;

-- Record the language of the legal documents actually shown at consent time.
-- Existing rows remain marked as Hebrew because the current registration flow
-- presents the Hebrew platform documents.
ALTER TABLE public.platform_user_consents
  ADD COLUMN IF NOT EXISTS consent_locale text NOT NULL DEFAULT 'he';

ALTER TABLE public.platform_user_consents
  DROP CONSTRAINT IF EXISTS platform_user_consents_consent_locale_check;
ALTER TABLE public.platform_user_consents
  ADD CONSTRAINT platform_user_consents_consent_locale_check
  CHECK (consent_locale IN ('he', 'en', 'ru'));

COMMIT;
