-- Add transparent notice for operational appointment SMS without overwriting unrelated legal content.
DO $migration$
DECLARE
  v_content jsonb;
  v_language text;
  v_terms text;
  v_privacy text;
  v_changed boolean := false;
BEGIN
  SELECT content INTO v_content
    FROM public.platform_content
   WHERE content_key = 'legal_documents'
   FOR UPDATE;
  IF v_content IS NULL THEN RETURN; END IF;

  FOREACH v_language IN ARRAY ARRAY['he', 'en', 'ru'] LOOP
    v_terms := CASE v_language
      WHEN 'he' THEN 'הודעות SMS תפעוליות לגבי תורים: לצורך קביעת תור וניהולו, BTime ו/או העסק עשויים לשלוח למספר הטלפון שמסרת הודעות SMS הנוגעות לאישור התור, תזכורת, שינוי או ביטול. הודעות אלה נועדו לתפעול השירות ואינן הודעות פרסומת. הודעות שיווקיות, אם יוצעו, יישלחו בנפרד ובכפוף להסכמה ולהוראות הדין.'
      WHEN 'en' THEN 'Operational appointment SMS: To book and manage an appointment, BTime and/or the business may send operational SMS messages to the phone number you provided, including appointment confirmations, reminders, changes and cancellations. These messages support the requested service and are not advertising messages. Any marketing messages, if offered, will be separate and subject to applicable consent requirements and law.'
      ELSE 'Служебные SMS о записи: для оформления и управления записью BTime и/или компания могут отправлять на указанный вами номер телефона служебные SMS, включая подтверждения, напоминания, изменения и отмены записи. Эти сообщения необходимы для предоставления запрошенной услуги и не являются рекламой. Маркетинговые сообщения, если они будут предлагаться, отправляются отдельно с учетом необходимых согласий и требований законодательства.'
    END;
    v_privacy := CASE v_language
      WHEN 'he' THEN 'הודעות SMS תפעוליות: מספר הטלפון שמסרת בעת קביעת תור עשוי לשמש גם לשליחת הודעות SMS תפעוליות הקשורות לתור, כגון אישור, תזכורת, שינוי או ביטול, מטעם BTime ו/או העסק. לצורך מסירת הודעות אלה, לאחר הפעלת שירות SMS, מספר הטלפון ונתוני ההודעה הדרושים עשויים להיות מועברים לספק תקשורת. הודעות אלה אינן הודעות שיווקיות; הודעות שיווקיות מטופלות בנפרד ובכפוף להסכמה ולהוראות הדין.'
      WHEN 'en' THEN 'Operational SMS: The phone number you provide when booking an appointment may also be used by BTime and/or the business for operational appointment SMS, such as confirmations, reminders, changes or cancellations. Once an SMS service is enabled, the phone number and message data needed for delivery may be processed by a communications provider. These are not marketing messages; marketing communications are handled separately and subject to applicable consent requirements and law.'
      ELSE 'Служебные SMS: номер телефона, указанный при записи, может использоваться BTime и/или компанией для отправки служебных SMS о записи, например подтверждений, напоминаний, изменений или отмен. После подключения SMS-сервиса номер телефона и необходимые данные сообщения могут обрабатываться оператором связи. Такие сообщения не являются маркетинговыми; маркетинговые сообщения регулируются отдельно с учетом необходимых согласий и требований законодательства.'
    END;

    IF COALESCE(v_content #>> ARRAY['documents','terms_of_use',v_language,'body'], '') <> ''
       AND position('Operational appointment SMS' IN COALESCE(v_content #>> ARRAY['documents','terms_of_use',v_language,'body'], '')) = 0
       AND position('הודעות SMS תפעוליות לגבי תורים' IN COALESCE(v_content #>> ARRAY['documents','terms_of_use',v_language,'body'], '')) = 0
       AND position('Служебные SMS о записи' IN COALESCE(v_content #>> ARRAY['documents','terms_of_use',v_language,'body'], '')) = 0 THEN
      v_content := jsonb_set(v_content, ARRAY['documents','terms_of_use',v_language,'body'],
        to_jsonb((v_content #>> ARRAY['documents','terms_of_use',v_language,'body']) || E'\n\n' || v_terms), false);
      v_changed := true;
    END IF;

    IF COALESCE(v_content #>> ARRAY['documents','privacy_policy',v_language,'body'], '') <> ''
       AND position('Operational SMS:' IN COALESCE(v_content #>> ARRAY['documents','privacy_policy',v_language,'body'], '')) = 0
       AND position('הודעות SMS תפעוליות:' IN COALESCE(v_content #>> ARRAY['documents','privacy_policy',v_language,'body'], '')) = 0
       AND position('Служебные SMS:' IN COALESCE(v_content #>> ARRAY['documents','privacy_policy',v_language,'body'], '')) = 0 THEN
      v_content := jsonb_set(v_content, ARRAY['documents','privacy_policy',v_language,'body'],
        to_jsonb((v_content #>> ARRAY['documents','privacy_policy',v_language,'body']) || E'\n\n' || v_privacy), false);
      v_changed := true;
    END IF;
  END LOOP;

  IF v_changed THEN
    v_content := jsonb_set(v_content, '{version,he}', to_jsonb('2026-12-02-sms-v1'::text), true);
    v_content := jsonb_set(v_content, '{version,en}', to_jsonb('2026-12-02-sms-v1'::text), true);
    v_content := jsonb_set(v_content, '{version,ru}', to_jsonb('2026-12-02-sms-v1'::text), true);
    UPDATE public.platform_content SET content = v_content, updated_at = now()
     WHERE content_key = 'legal_documents';
  END IF;
END
$migration$;
