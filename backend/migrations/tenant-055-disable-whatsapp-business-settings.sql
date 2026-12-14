-- WhatsApp is not enabled for businesses until a dedicated provider adapter exists.
-- Keep legacy preference rows for auditability, but turn them off and normalize
-- the stored channel so they cannot authorize new WhatsApp Outbox messages.
UPDATE public.customer_communication_preferences
   SET channel = 'sms',
       enabled = false,
       updated_at = now()
 WHERE channel = 'whatsapp';
