BEGIN;

-- Keep the original administrator-authored message as the fallback while
-- storing the language selected for each recipient at send time.
ALTER TABLE public.platform_messages
  ADD COLUMN IF NOT EXISTS source_language text NOT NULL DEFAULT 'he',
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.platform_messages
  DROP CONSTRAINT IF EXISTS platform_messages_source_language_check;
ALTER TABLE public.platform_messages
  ADD CONSTRAINT platform_messages_source_language_check
  CHECK (source_language IN ('he', 'en', 'ru'));

ALTER TABLE public.platform_messages
  DROP CONSTRAINT IF EXISTS platform_messages_translations_object_check;
ALTER TABLE public.platform_messages
  ADD CONSTRAINT platform_messages_translations_object_check
  CHECK (jsonb_typeof(translations) = 'object');

ALTER TABLE public.platform_message_recipients
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'he',
  ADD COLUMN IF NOT EXISTS localized_title text,
  ADD COLUMN IF NOT EXISTS localized_body text;

ALTER TABLE public.platform_message_recipients
  DROP CONSTRAINT IF EXISTS platform_message_recipients_language_check;
ALTER TABLE public.platform_message_recipients
  ADD CONSTRAINT platform_message_recipients_language_check
  CHECK (language IN ('he', 'en', 'ru'));

COMMIT;
