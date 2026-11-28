BEGIN;

-- Record the language of the legal documents actually shown and accepted.
-- Marketing preference events are not legal-document acknowledgements.
ALTER TABLE public.platform_user_consents
  ADD COLUMN IF NOT EXISTS consent_locale text;

UPDATE public.platform_user_consents
   SET consent_locale = 'he'
 WHERE consent_type IN ('terms_of_use', 'privacy_policy')
   AND consent_locale IS NULL;

ALTER TABLE public.platform_user_consents
  DROP CONSTRAINT IF EXISTS platform_user_consents_consent_locale_check;
ALTER TABLE public.platform_user_consents
  ADD CONSTRAINT platform_user_consents_consent_locale_check
  CHECK (consent_locale IS NULL OR consent_locale IN ('he', 'en', 'ru'));

COMMIT;
