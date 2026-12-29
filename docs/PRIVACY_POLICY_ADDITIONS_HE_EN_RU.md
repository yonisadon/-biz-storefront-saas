# Privacy policy additions — draft for review
Not published. Merge into the existing platform privacy policy after legal review and verification of actual processing. Do not overwrite administrator-authored documents. Hebrew, English and Russian must be versioned and published together only after approval.

## Proposed additions to privacy policy

### he — אחסון בדפדפן
המערכת משתמשת בעוגיית התחברות חיונית (btime_session) לניהול ההתחברות ולשמירת ההרשאה במהלך השימוש. תוקפה עד שלושה ימים והיא נמחקת בעת יציאה מהחשבון. המערכת משתמשת גם באחסון מקומי בדפדפן לשמירת העדפות שפה ונגישות, ובאחסון זמני לצורך המשך תהליכים כגון הזמנה דרך WhatsApp. רכיב השירות בדפדפן שומר עמוד גיבוי כללי למצב לא מקוון. ניתן לנהל אחסון זה בהגדרות הדפדפן; חסימת רכיבים חיוניים עלולה למנוע התחברות או לפגוע בתפקוד. לפי המימוש הנוכחי לא מופעלים כלי ניתוח שיווקי או מעקב פרסומי. אם יתווספו בעתיד, נעדכן את המדיניות ונבקש הסכמה ככל שנדרש בדין.

### en — Browser storage
The service uses an essential sign-in cookie (btime_session) to maintain authentication and access during use. It lasts up to three days and is cleared on sign-out. Local browser storage also stores language and accessibility preferences; temporary session storage supports flows such as WhatsApp orders. A browser service worker stores a generic offline fallback page. You can manage this storage in browser settings; blocking essential storage may prevent sign-in or impair functionality. The current implementation does not use marketing analytics or advertising tracking. If these are introduced, we will update this policy and obtain consent where required by law.

### ru — Хранение данных в браузере
Сервис использует необходимый файл cookie для входа (btime_session), чтобы поддерживать аутентификацию и доступ во время использования. Он действует до трёх дней и удаляется при выходе из аккаунта. Локальное хранилище браузера также сохраняет настройки языка и доступности, а временное хранилище сеанса поддерживает такие процессы, как заказ через WhatsApp. Сервисный работник браузера сохраняет общую резервную страницу для автономного режима. Этими данными можно управлять в настройках браузера; блокировка необходимых данных может помешать входу или работе сервиса. В текущей реализации не используются маркетинговая аналитика или рекламное отслеживание. При их внедрении мы обновим политику и получим согласие в случаях, предусмотренных законом.

## Retention and rights — clarify existing section, not a new deletion button
### he
ניתן לעדכן או לבטל תור באמצעות האפשרויות הזמינות במערכת. ביטול תור אינו מחיקה של הרשומה. אין במערכת אפשרות למחיקה עצמית של תור על ידי לקוח. בקשות לעיון במידע אישי או לתיקונו, וכן בקשות מחיקה ככל שקיימת זכאות לכך לפי דין, יש להפנות תחילה לעסק באמצעות פרטי הקשר באתר. העסק יבחן את הבקשה בהתאם לדין, לרבות חובות שמירה וזכויות אחרים, ובסיוע BTime לפי הצורך. מחיקת פנייה או ביקורת אינה מבטיחה מחיקת כל הרשומות הנפרדות הקשורות ללקוח.
### en
You can update or cancel an appointment using the available features. Cancellation does not delete the record. Customers cannot directly delete their own appointment in the system. For access to or correction of personal information, or deletion where available under law, contact the business first using the details on its website. The business will assess the request under applicable law, including retention obligations and others' rights, with BTime's assistance as needed. Deleting an inquiry or review does not necessarily delete separate records relating to the customer.
### ru
Вы можете изменить или отменить запись с помощью доступных функций. Отмена не означает удаления записи. Клиенты не могут самостоятельно удалить свою запись в системе. По вопросам доступа к персональным данным, их исправления или удаления в предусмотренных законом случаях сначала обратитесь в компанию по контактам на её сайте. Компания рассмотрит запрос согласно применимому законодательству, включая обязанности по хранению и права других лиц, при необходимости с помощью BTime. Удаление обращения или отзыва не обязательно удаляет отдельные записи, связанные с клиентом.

## Internal implementation notes
- Preserve existing booking update/cancel behavior; no new customer self-delete button. Business management permissions remain subject to existing rules and applicable law.
- Existing seed 012 has Hebrew content and empty English/Russian placeholders; actual published administrator content is not verified. Do not treat these additions as complete translations of the full policy.
- Review section 11 notice at collection: identify controller and contact details, purpose, recipients, voluntary/required fields and consequence of refusal, access/correction rights. Existing site link and push permission do not alone establish compliance. Verify actual flows before deciding whether additional contextual notice is needed.
- Do not claim all personal data is encrypted: selected fields only; email and free-text notes intentionally outside application-level field encryption scope. Verify actual deployment separately.
- Key rotation: document a controlled recovery and re-encryption procedure before changing keys; do not replace active keys without a tested migration. No automatic rotation promised.
- No new backup or retention schedule is implemented by this document. Confirm provider retention and actual configuration before publication.
- Amendment 15 is a proposal, not a current obligation; reassess on enactment. Legal review required before publication. No production changes, migrations or changes to PR 168 storage scope.
