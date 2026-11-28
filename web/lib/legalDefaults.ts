export const LEGAL_DOCS = ['terms_of_use', 'privacy_policy', 'accessibility_statement'] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];
export const isLegalDoc = (v: string): v is LegalDoc => (LEGAL_DOCS as readonly string[]).includes(v);
export const LEGAL_LAST_UPDATED = '11.11.2026';
export const LEGAL_TITLES: Record<LegalDoc, string> = {
  terms_of_use: 'תנאי שימוש',
  privacy_policy: 'מדיניות פרטיות',
  accessibility_statement: 'הצהרת נגישות',
};

/**
 * Fixed platform-provided sections shown on every storefront legal page.
 * These strings are platform-owned and are never stored in a seller's config.
 * Seller-specific additions remain in config.legal[doc].custom_text.
 */
export const LEGAL_DEFAULTS: Record<LegalDoc, string> = {
  terms_of_use: `אתר זה מופעל על ידי העסק המוצג בו, באמצעות פלטפורמת BTime.

BTime מספקת לעסק תשתית וכלים להצגת מידע, מוצרים ושירותים ולקבלת פניות ובקשות תור.

המידע על העסק, המוצרים, השירותים, המחירים, הזמינות ותנאי ההתקשרות נקבע ומפורסם על ידי העסק. בירורים, הזמנות, תשלומים, אספקה, ביטולים, אחריות והתקשרות מסחרית נעשים מול העסק, אלא אם צוין במפורש אחרת באתר.

בקשת הצטרפות לרשימת המתנה היא בקשה בלבד: היא אינה הזמנה, אינה קובעת תור, אינה שומרת מקום ביומן ואינה מבטיחה שהעסק יוכל להציע מועד. העסק יבחן את הבקשה ויצור קשר לפי שיקול דעתו.

אם בעל העסק בוחר לחבר את יומן Google שלו ל-BTime, פרטי תורים עשויים להישלח לחשבון Google המחובר כדי ליצור ולעדכן אירועים. החיבור אופציונלי, חד-כיווני בלבד, וניתן לניתוק מתוך אזור הניהול.

BTime מספקת את התשתית הטכנולוגית ואינה צד להתקשרות או לעסקה בין הלקוח לבין העסק. לשאלות בנוגע למוצר, לשירות או להזמנה יש לפנות ישירות לעסק באמצעות פרטי הקשר המופיעים באתר.

המידע הכללי בחלק זה אינו מחליף את התנאים הספציפיים של העסק, שעליו להוסיף אותם בהתאם לאופי פעילותו.

עדכונים, תחזוקה וזמינות הפלטפורמה: BTime היא שירות טכנולוגי המתפתח ומתעדכן מעת לעת. אנו עשויים להוסיף, לשנות, לשפר או להסיר תכונות, לבצע תיקוני באגים ואבטחה, לשנות ממשקים ולבצע עבודות תחזוקה. שינויים שוטפים שאינם מהותיים עשויים להיכנס לתוקף כחלק מעדכוני המערכת. כאשר שינוי מהותי צפוי להשפיע באופן משמעותי על אופן השימוש בשירות או על תכונה מרכזית, נפעל למסור לבעלי העסקים הודעה מראש באמצעי קשר או הודעה במערכת, ככל שהדבר מעשי ובהתאם לדין. במקרה של תיקון אבטחה דחוף או תקלה המחייבת פעולה מיידית, ייתכן שנידרש לבצע שינוי ללא הודעה מוקדמת, ונעדכן בהקדם האפשרי.

אנו פועלים באופן סביר לשמירה על זמינות, אבטחה ותקינות השירות, אך לא ניתן להבטיח זמינות רציפה או פעולה ללא תקלות, הפרעות, עיכובים או השבתות. ייתכנו עבודות תחזוקה מתוכננות או בלתי מתוכננות, תקלות אצל ספקי תשתית ונסיבות שאינן בשליטתנו. ככל שניתן, נשתדל לתזמן תחזוקה משמעותית מראש ולהודיע עליה. אין באמור כדי לגרוע מאחריות או מזכויות שלא ניתן להתנות עליהן לפי דין.

תקלות, ספקי תשתית וטיפול בתקלות: הפעלת BTime נשענת גם על ספקי תשתית ושירותים חיצוניים, כגון שירותי אירוח ושרתים, מסדי נתונים, רשת ואינטגרציות. BTime תפעל באופן סביר לבדיקה ולטיפול בתקלות שמקורן בקוד או במערכות שבשליטתה, תוך תעדוף לפי חומרת התקלה, היקף השפעתה ומשאבי הטיפול הזמינים. לא מובטח זמן תיקון קבוע או מועד חזרה לפעילות. כאשר מקור התקלה בתשתית או בשירות של ספק חיצוני, BTime תפעל במידה סבירה לפנייה, תיאום ומעקב מול הספק, אך תיקון התקלה וחזרת השירות תלויים גם בספק ובזמני הטיפול שלו. אין בכך כדי לגרוע מחובות או מזכויות שלא ניתן להתנות עליהן לפי דין.

תשלומים ואחריות העסק: BTime אינה מבצעת סליקת תשלומים ואינה גובה תשלום מלקוחות בשם העסק. אם העסק גובה תשלום מחוץ ל-BTime או באמצעות ספק תשלומים נפרד, העסק אחראי לגבייה, למסירת מידע ללקוח, לאבטחת אמצעי התשלום, לביטולים ולהחזרים ולכל דין החל על פעילותו.

בעל העסק אחראי לבדוק מעת לעת את פרטי העסק, המוצרים, השירותים, המחירים, ההגדרות והמסמכים שהוא מפרסם, ולעדכן אותם כאשר פעילותו או הדין מחייבים זאת. עדכוני הפלטפורמה אינם מחליפים את אחריות העסק לתוכן ולפעילותו.`,
  privacy_policy: `אתר זה מופעל על ידי העסק המוצג בו באמצעות פלטפורמת BTime.

הפלטפורמה מאפשרת לעסקים להציג מוצרים ושירותים ולקבל פניות ובקשות תור. כאשר לקוח שולח פנייה או מבקש לקבוע תור, המידע שהוא מוסר מועבר לעסק הרלוונטי וזמין לו לצורך טיפול בבקשה.

בהתאם למסלול הפנייה ולפעולה שבחר הלקוח, המידע עשוי לכלול:
- מספר טלפון – נדרש בחלק מטופסי הפנייה וקביעת התורים, ואינו נדרש בכל מסלול.
- שם וכתובת דוא"ל – אם הלקוח בוחר למסור אותם.
- פרטי הפנייה, המוצר או השירות המבוקש.
- מועד מבוקש או מועד שנקבע, כאשר מדובר בבקשת תור.
- הודעה או פרטים נוספים שהלקוח בוחר לכתוב.

הלקוח עשוי גם לבחור להצטרף לרשימת המתנה כאשר אין מועד מתאים. במקרה כזה יישמרו מספר טלפון, השירותים המבוקשים, תאריך ושעה מועדפת אחת (אם נמסרה) והערה שהלקוח בחר למסור. בקשת המתנה נפרדת מפנייה רגילה ומשריון ביומן, אינה קובעת תור ואינה מבטיחה מקום. העסק מטפל בבקשה באופן ידני; בשלב זה לא נשלחות הודעות אוטומטיות ולא מתבצע שיבוץ אוטומטי.

המידע משמש להעברת הפנייה לעסק, לניהול פניות, בקשות המתנה ותורים ולהפעלת השירותים הרלוונטיים בפלטפורמה.

במסלול קביעת תור ביומן בלבד, המידע שנשמר כולל בדרך כלל מספר טלפון, השירות או השירותים שנבחרו ומועד התור; שם וכתובת דוא״ל אינם נדרשים במסלול זה.

תקופות שמירה ומחיקה:
- פניות CRM פתוחות נמחקות בדרך כלל לאחר 60 ימים ממועד יצירתן. פניות שנסגרו, נדחו, בוטלו או הושלמו נשמרות 24 שעות לפחות ממועד הסגירה או ההשלמה ואז נמחקות בניקוי האוטומטי. אם פנייה נפתחת מחדש, היא חוזרת למסלול השמירה של פנייה פתוחה; אם תיסגר שוב, תחל תקופת שמירה חדשה של 24 שעות. המידע עשוי להימחק מוקדם יותר.
- בקשות רשימת המתנה כוללות מספר טלפון, שירותים מבוקשים, תאריך ושעה מועדפת אחת (אופציונלית) והערה אופציונלית; שם אינו חובה. בקשה ממתינה תימחק 24 שעות לאחר שחלף המועד המבוקש. בקשה שנדחתה או נקבעה ללא שריון תישמר 24 שעות לפחות ממועד שינוי הסטטוס ואז תימחק בניקוי האוטומטי.
- כאשר בקשת המתנה משובצת לתור, נוצר עבורה רישום תור נפרד ביומן. רשומת בקשת ההמתנה נסגרת עם יצירת התור ונשמרת עד 24 שעות לאחר סיום התור. רישום התור ביומן נמחק 24 שעות לאחר סיום התור.
- פרטי תור ביומן כוללים בדרך כלל מספר טלפון, שירות ומועד התור. תור שבוטל נשמר 24 שעות ממועד הביטול לפני מחיקתו.

תקופות אלה מתארות את כללי המערכת במועד העדכון; ייתכן שהמידע יימחק מוקדם יותר עקב בקשת מחיקה, צורך תפעולי או דרישה לפי דין, בכפוף לחובות שמירה החלות על העסק או על BTime.

אם בעל העסק מחבר את Google Calendar, BTime מעבירה ל-Google רק את שם השירות ואת מועד התור (שעת התחלה וסיום) לצורך יצירת, עדכון ומחיקת אירועים ביומן של בעל העסק. שם הלקוח, מספר הטלפון ופרטי קשר אחרים אינם נשלחים לאירועי Google Calendar. ההרשאה הטכנית של Google מאפשרת לאפליקציה לצפות, ליצור, לשנות ולמחוק אירועים ביומנים שבבעלות בעל העסק; בפועל BTime משתמשת בה רק לטיפול באירועים המקושרים לתורים שנוצרו ב-BTime, אינה מייבאת אירועים אחרים ואינה משתמשת ביומן לחישוב זמינות. Google מעבדת את המידע בהתאם לתנאיה ולמדיניות הפרטיות שלה.

העסק אחראי לשימוש שהוא עושה במידע שקיבל מהלקוחות, לרבות מטרות השימוש, שמירת המידע, העברתו לגורמים אחרים ומענה לבקשות לקוחות, בהתאם לדין ולמדיניות הפרטיות שלו. על העסק להוסיף בחלק המיועד לכך מידע על איסוף או שימוש נוסף במידע במסגרת פעילותו.

נכון למועד עדכון נוסח זה, הפלטפורמה אינה מבצעת סליקת תשלומים ואינה מבקשת פרטי כרטיסי אשראי במסגרת טופסי הפנייה והתורים. תשלומים שהעסק גובה בנפרד או באמצעות ספק חיצוני נמצאים באחריות העסק וספק התשלומים שלו.

עדכונים למדיניות ולשימוש במידע: הפלטפורמה מתעדכנת מעת לעת, ולכן ייתכנו שינויים באופן שבו השירותים פועלים ובמידע הנאסף או המעובד לצורך תכונות חדשות או שינויים קיימים. מדיניות זו תעודכן כאשר יחול שינוי רלוונטי, ובמסמך המעודכן יצוין מועד העדכון. כאשר שינוי מהותי נוגע למידע אישי, למטרות השימוש בו, לאופן שמירתו או לגורמים שאליהם הוא מועבר, נפעל למסור הודעה מתאימה לבעלי העסקים ולמשתמשים הרלוונטיים, ככל שנדרש לפי דין וככל שהדבר מעשי. אם הדין מחייב קבלת הסכמה או מתן אפשרות בחירה ביחס לשינוי מסוים, נפעל בהתאם לדרישה זו; עצם המשך השימוש בשירות לא ייחשב תחליף להסכמה הנדרשת לפי דין.

המידע על ספקי תשתית, שירותים חיצוניים, תקופות שמירה, העברות מידע ואמצעי אבטחה יפורט ויעודכן בהתאם לשירותים ולתהליכים הפעילים בפועל. אין לראות בתיאור זה הודעה על הפעלת אינטגרציה או תכונה שטרם הושקה. העסק אחראי לעדכן את ההשלמות שלו כאשר הוא משנה את אופן איסוף המידע או השימוש בו במסגרת פעילותו, לרבות מידע שהוא מייצא או מעביר למערכות אחרות.

לשאלות או לפניות בנושא פרטיות ומידע הנוגע לפלטפורמת BTime ניתן לפנות לכתובת: matchmakeradm1992@gmail.com.`,
  accessibility_statement: `BTime מספקת לעסקים תשתית להקמת אתרים הכוללת רכיבי נגישות בסיסיים, לרבות סרגל נגישות באתרי העסק.

אנו פועלים לשיפור הנגישות והשימושיות של הפלטפורמה. עם זאת, עצם קיומם של כלי נגישות אינו מעיד כשלעצמו שכל אתר, תוכן או רכיב עומד בכל דרישות הנגישות החלות עליו.

העסק המפעיל אתר זה אחראי לתכנים שהוא מפרסם בו ולבדיקת הנגישות של האתר בהתאם לדין החל עליו. על העסק להוסיף בחלק המיועד לכך מידע על התאמות הנגישות באתר שלו, מגבלות ידועות ודרך יצירת קשר בנושא נגישות.

לפנייה בנוגע לרכיבי הנגישות של פלטפורמת BTime ניתן לכתוב לכתובת: matchmakeradm1992@gmail.com.`,
};


/**
 * Platform-owned legal defaults translated manually for the storefront UI.
 * Seller-authored custom_text is deliberately kept separate and is never translated.
 * These are working translations and should receive legal review before being
 * treated as jurisdiction-specific legal advice or final approved terms.
 */
export const LEGAL_DEFAULTS_BY_LANGUAGE: Record<'he' | 'en' | 'ru', Record<LegalDoc, string>> = {
  he: LEGAL_DEFAULTS,
  en: {
    terms_of_use: `This website is operated by the business presented on it, using the BTime platform.

BTime provides the business with infrastructure and tools to display information, products and services and to receive inquiries and appointment requests.

Information about the business, its products, services, prices, availability and terms of engagement is determined and published by the business. Inquiries, orders, payments, delivery, cancellations, warranties and commercial arrangements are handled with the business, unless the website expressly states otherwise.

Joining a waitlist is a request only: it is not an order, does not create an appointment, does not reserve a place in the calendar and does not guarantee that the business can offer a time. The business will review the request and contact the customer at its discretion.

If the business owner chooses to connect a Google Calendar to BTime, appointment details may be sent to the connected Google account to create and update events. The connection is optional, one-way only, and can be disconnected from the management area.

BTime provides the technological infrastructure and is not a party to any engagement or transaction between the customer and the business. Questions about a product, service or order should be directed to the business using the contact details shown on the website.

The general information in this section does not replace the business-specific terms, which the business should add according to the nature of its activities.

Platform updates, maintenance and availability: BTime is a technology service that is developed and updated from time to time. We may add, change, improve or remove features, make bug and security fixes, change interfaces and perform maintenance. Routine, non-material changes may take effect as part of system updates. When a material change is expected to significantly affect use of the service or a central feature, we will make reasonable efforts to notify business owners in advance through a contact method or an in-system notice, where practical and in accordance with applicable law. In the event of an urgent security fix or an incident requiring immediate action, a change may need to be made without prior notice; we will provide an update as soon as reasonably possible.

We make reasonable efforts to maintain the availability, security and proper operation of the platform, but continuous or error-free service cannot be guaranteed. Planned or unplanned maintenance, infrastructure-provider incidents and circumstances beyond our control may cause interruptions, delays or outages. Where possible, we will try to schedule significant maintenance in advance and provide notice. Nothing in this section limits rights or responsibilities that cannot be excluded under applicable law.

Incidents, infrastructure providers and support: BTime relies on external infrastructure and service providers, including hosting and server services, databases, networks and integrations. BTime will make reasonable efforts to investigate and address incidents originating in code or systems under its control, prioritizing them according to severity, impact and available resources. No fixed repair time or restoration deadline is guaranteed. If an incident originates in a third-party infrastructure or service, BTime will make reasonable efforts to contact, coordinate with and follow up with the provider, but resolution and restoration also depend on that provider and its response times. Nothing in this section limits rights or obligations that cannot be excluded by law.

Payments and business responsibility: BTime does not process payments and does not collect payments from customers on behalf of the business. If the business collects payment outside BTime or through a separate payment provider, the business is responsible for collection, customer disclosures, payment-method security, cancellations, refunds and compliance with applicable law.

The business owner is responsible for periodically checking and updating the business details, products, services, prices, settings and documents published on the website whenever its activities or applicable law require an update. Platform updates do not replace the business's responsibility for its content and operations.`,
    privacy_policy: `This website is operated by the business presented on it through the BTime platform.

The platform allows businesses to display products and services and receive inquiries and appointment requests. When a customer submits an inquiry or requests an appointment, the information provided is transferred to the relevant business and made available to it so that it can handle the request.

Depending on the inquiry flow and the action selected by the customer, the information may include:
- Phone number — required in some inquiry and appointment forms, but not in every flow.
- Name and email address — if the customer chooses to provide them.
- Details of the inquiry and the requested product or service.
- A requested or scheduled date and time, where an appointment is involved.
- A message or other details the customer chooses to provide.

A customer may also choose to join a waitlist when no suitable time is available. In that case, the phone number, requested services, one preferred date and time (if provided) and an optional note may be stored. A waitlist request is separate from an ordinary inquiry and from a calendar reservation; it does not create an appointment or guarantee a place. The business handles the request manually; at this time, no automatic messages are sent and no automatic scheduling takes place.

The information is used to transfer the inquiry to the business, manage inquiries, waitlist requests and appointments, and operate the relevant platform services.

In the calendar-only appointment flow, the information generally stored includes the phone number, selected service or services and appointment time; a name and email address are not required in that flow.

Retention and deletion periods:
- Open CRM inquiries are generally deleted 60 days after creation. Inquiries that are closed, rejected, cancelled or completed are retained for at least 24 hours after closure or completion and are then deleted by the automated cleanup process. If an inquiry is reopened, it returns to the open-inquiry retention process; if it is closed again, a new 24-hour period begins. Information may be deleted earlier.
- Waitlist requests include a phone number, requested services, one preferred date and time (optional) and an optional note; a name is not required. A waiting request is deleted 24 hours after its requested date and time has passed. A rejected request or one scheduled without a calendar reservation is retained for at least 24 hours after its status changes and is then deleted by automated cleanup.
- When a waitlist request is converted into an appointment, a separate appointment record is created in the calendar. The waitlist record is closed when the appointment is created and is retained until 24 hours after the appointment ends. The calendar appointment record is deleted 24 hours after the appointment ends.
- Calendar appointment details generally include a phone number, service and appointment time. A cancelled appointment is retained for 24 hours after cancellation before deletion.

These periods describe the system rules as of the date of this notice. Information may be deleted earlier due to a deletion request, operational need or legal requirement, subject to retention obligations applicable to the business or BTime.

If the business owner connects Google Calendar, BTime sends Google only the service name and appointment time (start and end) to create, update and delete events in the business owner's calendar. The customer's name, phone number and other contact details are not sent to Google Calendar events. Google's technical authorization allows the application to view, create, modify and delete events in calendars owned by the business owner; in practice, BTime uses it only to handle events linked to appointments created through BTime, does not import other events and does not use the calendar to calculate availability. Google processes information in accordance with its own terms and privacy policy.

The business is responsible for its use of customer information, including the purposes of use, retention, disclosure to other parties and responses to customer requests, in accordance with applicable law and its own privacy policy. The business should add information in the designated section about any additional collection or use of information in its activities.

As of the date of this text, the platform does not process payments and does not request credit-card details through inquiry or appointment forms. Payments collected separately by the business or through an external provider are the responsibility of the business and its payment provider.

Updates to this policy and use of information: The platform is updated from time to time, so the way services operate and the information collected or processed for new or existing features may change. This policy will be updated when a relevant change occurs, and the updated document will state its revision date. Where a material change concerns personal information, the purposes for which it is used, its retention or the parties to whom it is disclosed, we will make reasonable efforts to provide an appropriate notice to the relevant business owners and users, where required by law and practical. If the law requires consent or a choice for a particular change, we will follow that requirement; continued use of the service is not a substitute for consent required by law.

Information about infrastructure providers, external services, retention periods, data transfers and security measures will be described and updated according to the services and processes actually in use. This text does not represent that an integration or feature that has not yet launched is active. The business is responsible for updating its own additions when it changes how it collects or uses information, including information it exports or transfers to other systems.

For questions or requests concerning privacy and information relating to the BTime platform, contact: matchmakeradm1992@gmail.com.`,
    accessibility_statement: `BTime provides businesses with infrastructure for creating websites that includes basic accessibility components, including an accessibility toolbar on business websites.

We work to improve the accessibility and usability of the platform. However, the mere presence of accessibility tools does not by itself mean that every website, item of content or component complies with every applicable accessibility requirement.

The business operating this website is responsible for the content it publishes and for checking the accessibility of its website in accordance with the laws applicable to it. The business should add, in the designated section, information about the accessibility adjustments on its website, known limitations and how to contact it regarding accessibility.

For inquiries about BTime platform accessibility components, contact: matchmakeradm1992@gmail.com.`,
  },
  ru: {
    terms_of_use: `Этот сайт управляется представленным на нём предприятием с использованием платформы BTime.

BTime предоставляет предприятию инфраструктуру и инструменты для размещения информации, товаров и услуг, а также для получения обращений и запросов на запись.

Информацию о предприятии, его товарах, услугах, ценах, доступности и условиях взаимодействия определяет и публикует само предприятие. Вопросы, заказы, платежи, доставка, отмены, гарантии и коммерческие отношения регулируются непосредственно между клиентом и предприятием, если на сайте прямо не указано иное.

Заявка на вступление в лист ожидания является только запросом: она не является заказом, не создаёт запись, не резервирует время в календаре и не гарантирует, что предприятие сможет предложить подходящее время. Предприятие рассмотрит запрос и свяжется с клиентом по своему усмотрению.

Если владелец предприятия решит подключить Google Calendar к BTime, сведения о записи могут передаваться в подключённый аккаунт Google для создания и обновления событий. Подключение необязательно, работает только в одном направлении и может быть отключено в панели управления.

BTime предоставляет технологическую инфраструктуру и не является стороной договорённостей или сделок между клиентом и предприятием. По вопросам о товаре, услуге или заказе следует обращаться непосредственно к предприятию по контактным данным, указанным на сайте.

Общая информация в этом разделе не заменяет специальные условия предприятия, которые оно должно добавить с учётом характера своей деятельности.

Обновления платформы, обслуживание и доступность: BTime — это технологический сервис, который периодически развивается и обновляется. Мы можем добавлять, изменять, улучшать или удалять функции, исправлять ошибки и проблемы безопасности, менять интерфейсы и проводить техническое обслуживание. Обычные несущественные изменения могут вступать в силу в рамках обновлений системы. Если существенное изменение, как ожидается, заметно повлияет на использование сервиса или ключевую функцию, мы приложим разумные усилия, чтобы заранее уведомить владельцев предприятий доступным способом связи или сообщением в системе, когда это практически возможно и требуется законом. При срочном исправлении безопасности или инциденте, требующем немедленных действий, изменение может быть внесено без предварительного уведомления; мы сообщим об этом при первой разумной возможности.

Мы предпринимаем разумные усилия для поддержания доступности, безопасности и надлежащей работы платформы, однако не можем гарантировать непрерывную работу без ошибок. Плановое или внеплановое обслуживание, сбои у инфраструктурных поставщиков и обстоятельства вне нашего контроля могут вызывать перебои, задержки или недоступность сервиса. По возможности мы будем заранее планировать существенное обслуживание и уведомлять о нём. Ничто в этом разделе не ограничивает права или обязанности, которые нельзя исключить по применимому законодательству.

Инциденты, инфраструктурные поставщики и поддержка: работа BTime также зависит от внешних инфраструктурных и сервисных поставщиков, включая хостинг и серверы, базы данных, сети и интеграции. BTime будет предпринимать разумные усилия для проверки и устранения инцидентов, возникших в коде или системах под нашим контролем, с учётом серьёзности, масштаба воздействия и доступных ресурсов. Фиксированный срок исправления или восстановления не гарантируется. Если источник инцидента находится в инфраструктуре или сервисе стороннего поставщика, BTime предпримет разумные усилия для обращения к нему, координации и контроля решения, однако устранение проблемы и восстановление сервиса также зависят от поставщика и сроков его реакции. Ничто в этом разделе не ограничивает права и обязанности, которые нельзя исключить по закону.

Платежи и ответственность предприятия: BTime не обрабатывает платежи и не принимает оплату от клиентов от имени предприятия. Если предприятие принимает оплату вне BTime или через отдельного платёжного провайдера, оно отвечает за приём платежей, информирование клиентов, безопасность платёжных средств, отмены, возвраты и соблюдение применимого законодательства.

Владелец предприятия обязан периодически проверять и обновлять сведения о предприятии, товарах, услугах, ценах, настройках и документах, опубликованных на сайте, когда этого требуют его деятельность или применимое законодательство. Обновления платформы не заменяют ответственность предприятия за собственный контент и деятельность.`,
    privacy_policy: `Этот сайт управляется представленным на нём предприятием с использованием платформы BTime.

Платформа позволяет предприятиям размещать товары и услуги, а также получать обращения и запросы на запись. Когда клиент отправляет обращение или запрашивает запись, предоставленная им информация передаётся соответствующему предприятию и становится доступной ему для обработки запроса.

В зависимости от формы обращения и выбранного клиентом действия информация может включать:
- Номер телефона — обязателен в некоторых формах обращений и записи, но не во всех сценариях.
- Имя и адрес электронной почты — если клиент решит их указать.
- Сведения об обращении и запрошенном товаре или услуге.
- Желаемую или назначенную дату и время, если речь идёт о записи.
- Сообщение или другие сведения, которые клиент решит предоставить.

Если подходящего времени нет, клиент также может выбрать вступление в лист ожидания. В этом случае могут сохраняться номер телефона, запрошенные услуги, одна предпочтительная дата и время (если указаны), а также необязательный комментарий. Запрос в лист ожидания отделён от обычного обращения и от бронирования в календаре; он не создаёт запись и не гарантирует место. Предприятие обрабатывает такой запрос вручную; на данный момент автоматические сообщения не отправляются и автоматическое назначение времени не выполняется.

Информация используется для передачи обращения предприятию, управления обращениями, запросами листа ожидания и записями, а также для работы соответствующих функций платформы.

В сценарии записи только через календарь обычно сохраняются номер телефона, выбранная услуга или услуги и время записи; имя и адрес электронной почты в этом сценарии не требуются.

Сроки хранения и удаления:
- Открытые обращения CRM обычно удаляются через 60 дней после создания. Закрытые, отклонённые, отменённые или завершённые обращения хранятся не менее 24 часов после закрытия или завершения, после чего удаляются автоматической очисткой. Если обращение открыто повторно, для него снова применяется срок хранения открытого обращения; после повторного закрытия начинается новый 24-часовой период. Информация может быть удалена раньше.
- Запросы листа ожидания включают номер телефона, запрошенные услуги, одну предпочтительную дату и время (необязательно) и необязательный комментарий; имя не является обязательным. Ожидающий запрос удаляется через 24 часа после истечения указанной даты и времени. Отклонённый запрос или запрос, назначенный без бронирования в календаре, хранится не менее 24 часов после изменения статуса, а затем удаляется автоматической очисткой.
- Когда запрос листа ожидания преобразуется в запись, в календаре создаётся отдельная запись. Запись листа ожидания закрывается при создании записи и хранится до истечения 24 часов после окончания встречи. Запись в календаре удаляется через 24 часа после окончания встречи.
- Данные записи в календаре обычно включают номер телефона, услугу и время записи. Отменённая запись хранится 24 часа после отмены, а затем удаляется.

Эти сроки описывают правила системы на дату настоящего уведомления. Информация может быть удалена раньше по запросу на удаление, по операционной необходимости или в силу закона, с учётом обязательств по хранению, применимых к предприятию или BTime.

Если владелец предприятия подключает Google Calendar, BTime передаёт Google только название услуги и время записи (начало и окончание) для создания, обновления и удаления событий в календаре владельца. Имя клиента, номер телефона и другие контактные данные не передаются в события Google Calendar. Техническое разрешение Google позволяет приложению просматривать, создавать, изменять и удалять события в календарях, принадлежащих владельцу предприятия; фактически BTime использует его только для работы с событиями, связанными с записями, созданными через BTime, не импортирует другие события и не использует календарь для расчёта доступности. Google обрабатывает информацию в соответствии со своими условиями и политикой конфиденциальности.

Предприятие отвечает за использование полученной информации о клиентах, включая цели использования, хранение, передачу другим лицам и ответы на запросы клиентов, в соответствии с законом и собственной политикой конфиденциальности. Предприятие должно добавить в предназначенный для этого раздел сведения о любом дополнительном сборе или использовании информации в рамках своей деятельности.

На дату составления этого текста платформа не обрабатывает платежи и не запрашивает данные банковских карт в формах обращений и записи. Платежи, которые предприятие принимает отдельно или через внешнего провайдера, находятся в зоне ответственности предприятия и его платёжного провайдера.

Обновления политики и использование информации: платформа периодически обновляется, поэтому способы работы сервисов и информация, собираемая или обрабатываемая для новых или существующих функций, могут меняться. При соответствующих изменениях политика будет обновляться, а в обновлённом документе будет указана дата редакции. Если существенное изменение касается персональных данных, целей их использования, сроков хранения или лиц, которым они передаются, мы приложим разумные усилия для предоставления соответствующего уведомления владельцам предприятий и затронутым пользователям, когда это требуется законом и практически возможно. Если закон требует согласия или предоставления выбора в отношении определённого изменения, мы будем соблюдать это требование; продолжение использования сервиса не заменяет согласие, требуемое законом.

Сведения об инфраструктурных поставщиках, внешних сервисах, сроках хранения, передаче данных и мерах безопасности будут указываться и обновляться в соответствии с фактически используемыми сервисами и процессами. Этот текст не означает, что интеграция или функция, которая ещё не запущена, уже действует. Предприятие отвечает за обновление собственных дополнений при изменении способов сбора или использования информации, включая данные, которые оно экспортирует или передаёт в другие системы.

По вопросам конфиденциальности и информации, относящейся к платформе BTime, обращайтесь по адресу: matchmakeradm1992@gmail.com.`,
    accessibility_statement: `BTime предоставляет предприятиям инфраструктуру для создания сайтов, включающую базовые компоненты доступности, в том числе панель специальных возможностей на сайтах предприятий.

Мы работаем над улучшением доступности и удобства использования платформы. Однако само наличие инструментов доступности не означает, что каждый сайт, материал или компонент автоматически соответствует всем применимым требованиям доступности.

Предприятие, управляющее этим сайтом, отвечает за опубликованные материалы и проверку доступности своего сайта в соответствии с применимым законодательством. Предприятие должно добавить в предназначенный для этого раздел информацию о мерах доступности на своём сайте, известных ограничениях и способах связи по вопросам доступности.

По вопросам, связанным с компонентами доступности платформы BTime, обращайтесь по адресу: matchmakeradm1992@gmail.com.`,
  },
};
