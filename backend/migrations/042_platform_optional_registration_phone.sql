-- Registration phone is optional. Existing non-null numbers retain format validation.
-- Apply through the approved platform registry migration workflow before deployment.
ALTER TABLE public.platform_users ALTER COLUMN phone DROP NOT NULL;
