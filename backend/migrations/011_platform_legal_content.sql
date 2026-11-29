BEGIN;

-- Allow platform-owned legal documents to live alongside the marketing content.
-- This is a central Registry migration; it does not touch tenant databases.
ALTER TABLE public.platform_content
  DROP CONSTRAINT IF EXISTS platform_content_content_key_check;

ALTER TABLE public.platform_content
  ADD CONSTRAINT platform_content_content_key_check
  CHECK (content_key IN ('marketing_page', 'owner_dashboard', 'legal_documents'));

COMMIT;
