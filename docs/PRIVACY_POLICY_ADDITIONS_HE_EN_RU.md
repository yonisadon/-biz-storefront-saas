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


## Approved product decisions and concise collection notices — 2026-12-29

These decisions supersede any inconsistent wording in the earlier draft above. They are still a review draft; they do not publish or change Registry content.

### Confirmed BTime collection behavior
- A phone number is the minimum required contact detail in **all customer-facing flows**. Do not describe any current customer flow as allowing submission without a phone number.
- A customer's name may be requested, but is not mandatory in every current flow. The notice must describe it as optional wherever the actual form does not mark it as required. If a future form makes the name mandatory, update that form's notice at the same time.
- The appointment-booking form does not collect an email address. Do not list email as a field collected in that flow.
- Customer-provided phone number and relevant inquiry/appointment details are made available to the relevant business so it can identify and contact the customer, handle the request, manage the appointment and maintain its business records.
- Do not add a separate privacy-consent checkbox or a long explanatory form merely to repeat the privacy policy. Use a short contextual notice and a link to the full policy.

### Short notice beside customer forms

#### he
מספר טלפון נדרש לצורך שליחת הפנייה או ביצוע ההזמנה, כדי לאפשר לעסק לזהות אותך, ליצור איתך קשר ולטפל בבקשה. הפרטים שמסרת יועברו לעסק הרלוונטי לצורך הטיפול בפנייה או בהזמנה וניהולם. שם הלקוח עשוי להתבקש לצורך זיהוי וניהול השירות; כאשר הוא אינו מסומן כחובה, ניתן להשאירו ללא מילוי. [מדיניות פרטיות]

#### en
A phone number is required to submit an inquiry or make a booking so the relevant business can identify you, contact you and handle your request. The details you provide will be shared with that business to handle and manage the inquiry or booking. Your name may also be requested to help identify you and manage the service; if it is not marked as required, you may leave it blank. [Privacy Policy]

#### ru
Номер телефона необходим для отправки обращения или оформления записи, чтобы соответствующее предприятие могло идентифицировать вас, связаться с вами и обработать запрос. Предоставленные вами сведения будут переданы этому предприятию для обработки обращения или записи и управления ими. Имя также может запрашиваться для идентификации клиента и организации обслуживания; если поле не обозначено как обязательное, его можно не заполнять. [Политика конфиденциальности]

Implementation note: use the same short notice and policy link consistently across inquiry, appointment and waiting-list forms, adjusting only the action wording if the flow differs. Do not add an email reference to the appointment form. The form's actual required/optional field markers remain authoritative; the notice must never contradict them.

### Privacy-rights wording — corrected allocation

#### he
ניתן לפנות בבקשה לעיון במידע אישי או לתיקונו בהתאם לדין. בקשות הנוגעות למידע שנאסף ומשמש את העסק במסגרת פעילותו יש להפנות לעסק באמצעות פרטי הקשר באתר שלו. בקשות הנוגעות לחשבון BTime או למידע ש־BTime מעבדת לצרכיה ולתפעול הפלטפורמה ניתן להפנות ל־BTime באמצעות פרטי הקשר המופיעים באתר הפלטפורמה. בקשות למחיקה ייבחנו בהתאם לזכויות הקבועות בדין, למטרת העיבוד, לחובות שמירת מידע ולזכויות של אחרים; אין בכך התחייבות למחיקה בכל מקרה. BTime תסייע לעסק בטיפול בבקשות הנוגעות למידע שהוא מנהל, בהתאם לתפקידה ולהסדרים בין הצדדים.

#### en
You may request access to personal information or its correction in accordance with applicable law. Requests concerning information collected and used by a business as part of its activities should be directed to that business using the contact details on its website. Requests concerning a BTime account or information BTime processes for its own purposes and platform operations may be directed to BTime using the contact details published on the platform website. Deletion requests will be assessed in light of applicable legal rights, the purpose of processing, retention obligations and the rights of others; this does not guarantee deletion in every case. BTime will assist a business with requests relating to information it manages, according to BTime's role and the arrangements between the parties.

#### ru
Вы можете запросить доступ к персональным данным или их исправление в соответствии с применимым законодательством. Запросы в отношении информации, собранной и используемой предприятием в рамках его деятельности, следует направлять этому предприятию по контактным данным, указанным на его сайте. Запросы в отношении учетной записи BTime или информации, которую BTime обрабатывает для собственных целей и работы платформы, можно направлять в BTime по контактным данным, опубликованным на сайте платформы. Запросы на удаление рассматриваются с учетом прав, предусмотренных законом, целей обработки, обязанностей по хранению информации и прав других лиц; это не означает, что удаление гарантируется в каждом случае. BTime оказывает предприятию содействие в рассмотрении запросов, касающихся управляемой им информации, в соответствии с ролью BTime и договоренностями между сторонами.

### Publication constraints
- Keep the platform identity/contact details currently published in the Registry for this revision; do not invent a corporate entity name, registration number, postal address or new email address.
- This is a deliberate interim content choice, not confirmation that the existing brand name and email alone satisfy every statutory identification requirement. Flag the legal-entity identification point for later completion when the operator details are known.
- Keep the form notice short, inline and linked to the full policy. No oversized consent form, duplicate policy text or extra checkbox.
- Translate the full policy consistently in Hebrew, English and Russian before publishing all three language versions together.
- No Registry write, production deployment, database migration or change to PR 168 is authorized by this draft update.
