-- Retire simulation as an active delivery mode. Existing queue rows keep
-- their internal queue state; delivery_mode is now descriptive provider intent.
BEGIN;
UPDATE public.platform_communication_dispatch_queue
   SET delivery_mode = 'provider', updated_at = now()
 WHERE delivery_mode = 'simulation';
COMMIT;
