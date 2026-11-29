export const LEGAL_DOCS = ['terms_of_use', 'privacy_policy', 'accessibility_statement'] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];
export const isLegalDoc = (v: string): v is LegalDoc => (LEGAL_DOCS as readonly string[]).includes(v);
export const LEGAL_LAST_UPDATED = '11.11.2026';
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
  privacy_policy: `  privacy_policy: `אתר זה מופעל על ידי העסק המוצג בו באמצעות פלטפורמת BTime.

הפלטפורמה מאפשרת לעסקים להציג מוצרים ושירותים ולקבל פניות ובקשות תור. כאשר לקוח שולח פנייה או מבקש לקבוע תור, המידע שהוא מוסר מועבר לעסק הרלוונטי וזמין לו לצורך טיפול בבקשה.

בהתאם למסלול הפנייה ולפעולה שבחר הלקוח, המידע עשוי לכלול מספר טלפון; שם וכתובת דוא״ל אם נמסרו; פרטי הפנייה, המוצר או השירות המבוקש; מועד מבוקש או מועד שנקבע; והודעה או פרטים נוספים שהלקוח בוחר למסור.

הלקוח עשוי לבחור להצטרף לרשימת המתנה כאשר אין מועד מתאים. במקרה כזה עשויים להישמר מספר טלפון, השירותים המבוקשים, תאריך ושעה מועדפת אם נמסרו והערה אופציונלית. בקשת המתנה נפרדת מפנייה רגילה ומשיבוץ ביומן, אינה קובעת תור ואינה מבטיחה מקום. אם הלקוח נתן הסכמה לקבלת התראות Push וההתראות מופעלות, ייתכן שתישלח התראה למכשירו על עדכון בבקשה.

המידע משמש להעברת הפנייה לעסק, לניהול פניות, בקשות המתנה ותורים ולהפעלת השירותים הרלוונטיים בפלטפורמה. במסלול קביעת תור ביומן בלבד, המידע שנשמר כולל בדרך כלל מספר טלפון, השירות או השירותים שנבחרו ומועד התור; שם וכתובת דוא״ל אינם נדרשים במסלול זה.

תקופות השמירה תלויות בסוג המידע, במטרת השימוש, בהגדרות ובמדיניות השמירה הפעילה בעסק, בבקשות שהתקבלו ובחובות החלות לפי דין. מידע עשוי להישמר כל עוד הוא נדרש לטיפול בפנייה או בתור, להפעלת השירות, לתמיכה, לאבטחה, למניעת שימוש לרעה, לניהול מחלוקות ולעמידה בדרישות דין. סיום שימוש, ביטול מנוי או בקשת מחיקה אינם מבטיחים מחיקה מיידית או מלאה. מידע מסוים עשוי להישאר לתקופה נוספת ברישומי אבטחה, בתיעוד, בגיבויים או במערכות ספקים, ככל שנדרש או מותר. אין במסמך זה התחייבות לתקופת שמירה אחידה או למחיקה אוטומטית במועד קבוע. פניות CRM, תורים ובקשות רשימת המתנה הם סוגי רשומות נפרדים, ומחיקת רשומה אחת אינה בהכרח מוחקת רשומה אחרת.

עיקר נתוני המערכת וקובצי המדיה נשמרים בתשתית Railway. עם זאת, מידע עשוי לעבור עיבוד גם אצל ספקים חיצוניים: Vercel משמשת לאירוח ולהעברת בקשות בין האתר לשירותי BTime; Brevo משמשת לשליחת הודעות דוא״ל תפעוליות כגון אימות חשבון ואיפוס סיסמה; ושירותי Push של הדפדפן או מערכת ההפעלה מקבלים פרטי יעד ומידע טכני הדרושים למסירת התראות. תוכן התראות Push נשלח כשהוא מוצפן בפרוטוקול Web Push, אך פרטי יעד ומטא-נתונים טכניים עדיין עשויים להיות מעובדים על ידי ספק ההתראות.

אם בעל העסק בוחר לחבר את Google Calendar, מידע מוגבל על התור – שם השירות ומועד ההתחלה והסיום – עשוי להישלח לחשבון Google המחובר לצורך יצירה, עדכון או מחיקה של אירוע הקשור לתור ב-BTime. שם הלקוח, מספר הטלפון ופרטי קשר אחרים אינם נכללים באירועי היומן לפי אופן המימוש שנבדק. החיבור אופציונלי וניתן לניתוק; Google מעבדת מידע בהתאם לתנאיה ולמדיניות הפרטיות שלה. אין בכך הצהרה שהסנכרון האוטומטי פעיל בכל עת.

ספקים חיצוניים עשויים לעבד מידע במדינות שונות ובהתאם לתנאים ולמדיניות שלהם. מיקום האחסון או העיבוד עשוי להשתנות לפי הספק, התצורה והשירות. אין להסיק מכך שכל המידע נשאר בישראל או באזור גאוגרפי מסוים. BTime משתמשת בספקים לצורך אספקת השירותים המתוארים, ולא מוכרת מידע אישי לספקים לצורכי שיווק עצמאי שלהם.

עיקר אמצעי האבטחה כוללים גיבוב סיסמאות באמצעות מנגנון ייעודי עם salt אקראי; שמירת גיבובים של טוקנים חד-פעמיים וטוקני סשן; הצפנת פריטים רגישים מסוימים, כגון קישורי ניהול קבועים, פרטי מנויי Push ואסימוני Google Calendar, באמצעות AES-256-GCM; הפרדת נתוני עסקים, בקרות גישה והרשאות לפי תפקיד. תשתית Railway מצהירה על הצפנת נתונים במנוחה ועל תקשורת מוצפנת ברשת הפרטית שלה. לא כל שדה אישי במסד הנתונים מוצפן בנפרד ברמת האפליקציה, ואין מערכת שמסוגלת להבטיח אבטחה מוחלטת.

העסק אחראי לשימוש שהוא עושה במידע שקיבל מהלקוחות, לרבות מטרות השימוש, שמירת המידע, העברתו לגורמים אחרים ומענה לבקשות לקוחות, בהתאם לדין ולמדיניות הפרטיות שלו. לקוח המבקש לעיין, לתקן או למחוק מידע שנאסף על ידי העסק יפנה תחילה לעסק באמצעות פרטי הקשר המופיעים באתר. BTime תסייע לעסק ככל שנדרש ובהתאם לתפקידה ולדין.

נכון למועד עדכון נוסח זה, הפלטפורמה אינה מבצעת סליקת תשלומים ואינה מבקשת פרטי כרטיסי אשראי במסגרת טופסי הפנייה והתורים. תשלומים שהעסק גובה בנפרד או באמצעות ספק חיצוני נמצאים באחריות העסק וספק התשלומים שלו.

לשאלות או לפניות בנושא פרטיות ומידע הנוגע לפלטפורמת BTime ניתן לפנות לכתובת: matchmakeradm1992@gmail.com.``,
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
    privacy_policy: `    privacy_policy: `This website is operated by the business presented on it through the BTime platform.

The platform allows businesses to display products and services and receive inquiries and appointment requests. When a customer submits an inquiry or requests an appointment, the information provided is transferred to the relevant business and made available to it so that it can handle the request.

Depending on the form and the action selected, information may include a phone number; a name and email address if provided; details of the inquiry or requested product or service; a requested or scheduled date and time; and any message or additional details the customer chooses to provide.

A customer may choose to join a waitlist when no suitable time is available. The request may include a phone number, requested services, one preferred date and time if provided, and an optional note. A waitlist request is separate from an ordinary inquiry and from a calendar booking; it does not create an appointment or guarantee a place. If the customer has consented to Push notifications and they are enabled, a notification about an update to the request may be sent to the customer's device.

Information is used to forward inquiries to the business, manage inquiries, waitlist requests and appointments, and operate the relevant platform features. In the calendar-only booking flow, the information generally includes a phone number, selected service or services and appointment time; a name and email address are not required in that flow.

Retention depends on the type and purpose of the information, the active retention settings for the business, requests received and applicable legal obligations. Information may be kept for as long as needed to handle an inquiry or appointment, operate the service, provide support, maintain security, prevent misuse, manage disputes and comply with law. Ending use, cancelling a subscription or submitting a deletion request does not guarantee immediate or complete deletion. Some information may remain for an additional period in security logs, records, backups or provider systems where necessary or permitted. This policy does not promise one uniform retention period or automatic deletion on a fixed date. CRM inquiries, appointments and waitlist requests are separate record types; deleting one record does not necessarily delete another.

Core platform data and media files are stored on Railway infrastructure. However, information may also be processed by external providers: Vercel is used to host the website and route requests between the website and BTime services; Brevo is used to send operational emails such as account verification and password resets; and browser or operating-system Push services receive destination details and technical information needed to deliver notifications. Push notification content is sent encrypted using the Web Push protocol, but destination details and technical metadata may still be processed by the notification provider.

If the business owner chooses to connect Google Calendar, limited appointment information—the service name and appointment start and end times—may be sent to the connected Google account to create, update or delete an event associated with a BTime appointment. The customer's name, phone number and other contact details are not included in Google Calendar events under the implementation reviewed. The connection is optional and can be disconnected. Google processes information under its own terms and privacy policy. This does not mean automatic synchronization is active at all times.

External providers may process information in different countries and under their own terms and policies. Storage and processing locations may vary by provider, configuration and service. This policy does not claim that all information remains in Israel or in any particular region. BTime uses providers to deliver the described services and does not sell personal information to providers for their independent marketing purposes.

Security measures include dedicated salted cryptographic password hashing; storing hashes of one-time tokens and session tokens; AES-256-GCM encryption for certain sensitive items, such as permanent management links, Push subscription details and Google Calendar tokens; business-data separation; access controls; and role-based permissions. Railway states that its infrastructure encrypts data at rest and encrypts traffic over its private network. Not every personal-data field in the database is separately encrypted at the application level, and no system can guarantee absolute security.

The business is responsible for its use of customer information, including purposes, retention, disclosures to others and responses to customer requests, in accordance with applicable law and its own privacy policy. Customers seeking access to, correction or deletion of information collected by the business should first contact the business using the details shown on this website. BTime will assist the business as required and in accordance with its role and applicable law.

As of this policy version, the platform does not process payments or request credit-card details through inquiry or appointment forms. Payments collected separately by the business or through an external provider are the responsibility of the business and its payment provider.

For privacy questions or requests concerning the BTime platform, contact: matchmakeradm1992@gmail.com.`,`,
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
    privacy_policy: `    privacy_policy: `Этот сайт управляется представленным на нём предприятием с использованием платформы BTime.

Платформа позволяет предприятиям размещать товары и услуги, а также получать обращения и запросы на запись. Когда клиент отправляет обращение или запрашивает запись, предоставленная им информация передаётся соответствующему предприятию для обработки запроса.

В зависимости от формы и выбранного действия информация может включать номер телефона; имя и адрес электронной почты, если они указаны; сведения об обращении или запрошенном товаре либо услуге; желаемую или назначенную дату и время; а также сообщение или дополнительные сведения, которые клиент решит предоставить.

Если подходящего времени нет, клиент может выбрать вступление в лист ожидания. Запрос может включать номер телефона, запрошенные услуги, одну предпочтительную дату и время (если указаны) и необязательный комментарий. Запрос в лист ожидания отделён от обычного обращения и записи в календаре; он не создаёт запись и не гарантирует место. Если клиент дал согласие на Push-уведомления и они включены, на устройство может быть отправлено уведомление об изменении статуса запроса.

Информация используется для передачи обращений предприятию, управления обращениями, запросами листа ожидания и записями, а также для работы соответствующих функций платформы. При записи только через календарь обычно сохраняются номер телефона, выбранная услуга или услуги и время записи; имя и адрес электронной почты в этом сценарии не требуются.

Сроки хранения зависят от типа и цели обработки информации, действующих настроек хранения предприятия, полученных запросов и требований закона. Информация может храниться столько, сколько необходимо для обработки обращения или записи, работы сервиса, поддержки, безопасности, предотвращения злоупотреблений, разрешения споров и соблюдения закона. Прекращение использования, отмена подписки или запрос на удаление не гарантируют немедленного или полного удаления. Некоторые сведения могут сохраняться дополнительное время в журналах безопасности, документации, резервных копиях или системах поставщиков, если это необходимо или разрешено. Эта политика не обещает единый срок хранения или автоматическое удаление в фиксированную дату. Обращения CRM, записи и запросы листа ожидания являются отдельными типами записей; удаление одной записи не обязательно удаляет другую.

Основные данные платформы и медиафайлы хранятся в инфраструктуре Railway. Однако информация также может обрабатываться внешними поставщиками: Vercel используется для размещения сайта и передачи запросов между сайтом и сервисами BTime; Brevo используется для отправки служебных писем, например подтверждения аккаунта и сброса пароля; сервисы Push браузера или операционной системы получают адрес назначения и технические сведения, необходимые для доставки уведомлений. Содержимое Push-уведомлений отправляется в зашифрованном виде по протоколу Web Push, однако адрес назначения и технические метаданные всё равно могут обрабатываться поставщиком уведомлений.

Если владелец предприятия подключает Google Calendar, ограниченные сведения о записи — название услуги и время начала и окончания — могут передаваться в подключённый аккаунт Google для создания, обновления или удаления события, связанного с записью BTime. Имя клиента, номер телефона и другие контактные данные не включаются в события Google Calendar согласно проверенной реализации. Подключение необязательно и может быть отключено. Google обрабатывает информацию в соответствии со своими условиями и политикой конфиденциальности. Это не означает, что автоматическая синхронизация постоянно активна.

Внешние поставщики могут обрабатывать информацию в разных странах и в соответствии со своими условиями и политиками. Места хранения и обработки могут различаться в зависимости от поставщика, конфигурации и услуги. Эта политика не утверждает, что вся информация остаётся в Израиле или в каком-либо конкретном регионе. BTime использует поставщиков для предоставления описанных услуг и не продаёт персональную информацию поставщикам для их самостоятельного маркетинга.

Меры безопасности включают специализированное криптографическое хеширование паролей со случайной солью; хранение хешей одноразовых токенов и токенов сессий; шифрование AES-256-GCM некоторых конфиденциальных данных, например постоянных ссылок управления, данных подписок Push и токенов Google Calendar; разделение данных предприятий; контроль доступа и разрешения по ролям. Railway заявляет о шифровании данных в состоянии покоя и трафика в своей частной сети. Не каждое поле персональных данных в базе отдельно шифруется на уровне приложения; ни одна система не может гарантировать абсолютную безопасность.

Предприятие отвечает за использование полученной информации о клиентах, включая цели обработки, сроки хранения, передачу другим лицам и ответы на запросы клиентов, в соответствии с законом и собственной политикой конфиденциальности. Клиентам, желающим получить доступ к информации, исправить или удалить данные, собранные предприятием, следует сначала обратиться к предприятию по контактам, указанным на сайте. BTime окажет предприятию содействие в пределах своей роли и требований закона.

На дату этой редакции платформа не обрабатывает платежи и не запрашивает данные банковских карт в формах обращений и записи. Платежи, принимаемые предприятием отдельно или через внешнего поставщика, находятся в зоне ответственности предприятия и его платёжного провайдера.

По вопросам конфиденциальности и запросам, касающимся платформы BTime, обращайтесь по адресу: matchmakeradm1992@gmail.com.`,`,
    accessibility_statement: `BTime предоставляет предприятиям инфраструктуру для создания сайтов, включающую базовые компоненты доступности, в том числе панель специальных возможностей на сайтах предприятий.

Мы работаем над улучшением доступности и удобства использования платформы. Однако само наличие инструментов доступности не означает, что каждый сайт, материал или компонент автоматически соответствует всем применимым требованиям доступности.

Предприятие, управляющее этим сайтом, отвечает за опубликованные материалы и проверку доступности своего сайта в соответствии с применимым законодательством. Предприятие должно добавить в предназначенный для этого раздел информацию о мерах доступности на своём сайте, известных ограничениях и способах связи по вопросам доступности.

По вопросам, связанным с компонентами доступности платформы BTime, обращайтесь по адресу: matchmakeradm1992@gmail.com.`,
  },
};
