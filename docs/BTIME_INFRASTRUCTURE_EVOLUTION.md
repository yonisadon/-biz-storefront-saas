# BTime — תכנון אחסון עסקים: Shared DB ו-Dedicated DB

עודכן: 24.12.2026  
סטטוס: **סקירת קוד ותצורה מתקדמת; תכנון בלבד. אין אישור למימוש או לשינוי ייצור.**

## 1. מטרת המסמך והחלטות שאושרו

הפרויקט התחיל מצורך תשתיתי חשוב: לאפשר **Dedicated DB נפרד לכל עסק**, ולנהל את מסדי הנתונים האלה בגמישות על פני כמה שרתי PostgreSQL וספקים. זו עדיין אפשרות רציונלית וחשובה ב-BTime, במיוחד לעסקים שזקוקים להפרדה פיזית, לבידוד תפעולי או למשאבים ייעודיים.

כעת מתווסף לתכנון גם **Shared DB**: מסד משותף לנתוני כמה עסקים, כדי לאפשר צמיחה יעילה וחסכונית יותר. לכן אין כאן החלפה של Dedicated DB או ויתור על ההפרדה הפיזית, אלא תמיכה בשני מצבי אחסון במקביל. ברירת המחדל המתוכננת לעסקים חדשים היא Shared DB, בעוד Dedicated DB נשאר אפשרות מלאה לפי צורך. בנוסף נשמרת היכולת לפזר מסדי נתונים בין כמה שרתי PostgreSQL ולהעביר עסק בין שרתים, ובהמשך לנייד גם את ה-Registry וה-Backend לספקים אחרים.

### עקרון מנחה — שתי אפשרויות, לא פשרה באבטחה

- Dedicated DB הוא הפרדה פיזית אמיתית בין מסדי הנתונים של עסקים שונים, והוא נשאר מסלול נתמך ולא פתרון זמני.
- Shared DB הוא אפשרות אחסון נוספת, שבה ההפרדה היא לוגית ומאובטחת ברמת PostgreSQL והיישום. הוא יופעל כברירת מחדל רק לאחר השלמת ההתאמות והוכחת הבידוד בבדיקות.
- בחירת Shared DB אינה נובעת מהנחה שהמידע העסקי פחות נפרד; היא בחירה תפעולית-כלכלית שמותר לאמץ רק אם מנגנוני הבידוד עומדים בדרישות.
- אם לא ניתן להוכיח בידוד מלא או אם מתגלה מגבלה מהותית, אין להעביר את העסק ל-Shared DB; Dedicated DB נשאר חלופה תקינה.
- אין להעביר עסקים קיימים אוטומטית בעקבות שינוי ברירת המחדל.

### החלטת אחסון מחייבת

יש שני מצבי אחסון בלבד:

1. **Shared DB — ברירת המחדל:** כל העסקים החדשים נשמרים באותו מסד נתונים משותף ובאותן טבלאות עסקיות. כל רשומה משויכת לעסק באמצעות `tenant_id`, והגישה מבודדת באמצעות Tenant Context, RLS ואילוצים מתאימים.
2. **Dedicated DB — אפשרות לפי צורך:** עסק נשמר במסד נתונים נפרד משלו. מסד זה יכול להיות באחד משרתי PostgreSQL הרשומים במערכת.

ה-Shared DB הוא מסד נתונים משותף, לא טבלה אחת לכל המערכת: לכל סוג מידע נשארת הטבלה הייעודית שלו (למשל appointments, customers, products), ובה נשמרים נתוני עסקים רבים עם `tenant_id`.

### החלטות תשתית שנשמרות

1. Registry נשאר מקור האמת לזהות העסק ולמיקום נתוניו.
2. Registry יכול להיות בשרת PostgreSQL נפרד או באחד השרתים הקיימים; הוא אינו חייב להיות באותו מסד עם נתוני העסקים.
3. ממשיכים לתמוך ברישום וניהול של כמה שרתי PostgreSQL/ספקים.
4. ברירת המחדל לעסק חדש תהיה **Shared DB**. בחירת Dedicated DB לעסק מסוים תתאפשר רק דרך הגדרה ניהולית מורשית.
5. שינוי ברירת המחדל ישפיע על עסקים חדשים בלבד ולא ישנה מיקום או מצב אחסון של עסקים קיימים.
6. שומרים על Provisioning, ניהול, מיגרציות, העברה ומחיקה של Dedicated DB.
7. מתכננים מיגרציה מבוקרת לעסק קיים מ-Dedicated DB ל-Shared DB, ובהמשך גם בכיוון ההפוך.
8. Backend ו-Frontend נשארים משותפים. הלוגיקה העסקית אינה אמורה לדעת באיזה מצב אחסון נמצא העסק.

### גבולות והבהרות

- `Shared DB` ו-`Dedicated DB` הם שני מצבי אחסון. מספר שרתי PostgreSQL הוא ציר נפרד: אפשר להוסיף שרתים ולחלק ביניהם Shared DBs או Dedicated DBs לפי התכנון.
- ב-Dedicated DB, לכל עסק יש מסד אחד בשרת PostgreSQL אחד בכל רגע; לא מפצלים מסד של עסק בין שרתים.
- Registry הוא מקור האמת למיפוי עסק → מצב אחסון → שרת → מסד נתונים.
- Admin הוא ממשק ותהליך ניהולי, לא שרת או מסד נתונים נפרד.
- Provider, PostgreSQL server/service ו-Database הם שלוש רמות שונות. כמה databases באותו שירות אינם כמה שרתים.
- Redis ושירותים שאינם PostgreSQL אינם חלק מהשינוי הזה.
- אחסון מדיה נשאר שכבה נפרדת; אין להעביר קבצים או לשנות Storage driver במסגרת שינוי מודל PostgreSQL.
- אין לשנות התנהגות עסקית, UX, תורים, זמינות, Waitlist, הודעות, תזכורות, מכסות, תמחור או retention במסגרת שינוי האחסון.
- המסמך הוא תכנון בלבד. הוא אינו אישור לשינוי קוד, להרצת מיגרציה, ליצירת/איפוס שרת או להעברת נתונים בייצור.

**כלל הכרעה:** סעיף זה הוא ההחלטה העדכנית. סעיפים מאוחרים במסמך שמתארים הקצאת שרת ו-Tenant DB נפרד מתייחסים למסלול Dedicated DB בלבד, אלא אם צוין אחרת.

## 2. מצב קיים — ממצאי קוד

### 2.1 מסדי הנתונים והניתוב

- לכל עסק קיים PostgreSQL database נפרד בשם biz_<tenant-id>.
- Registry מחזיק כיום את app.tenant_databases עם tenant_id ו-database_name בלבד. אין database_server_id.
- backend/src/db.ts מחבר את Registry דרך APP_DATABASE_URL, קורא database_name ומרכיב את כתובת Tenant מאותו connection profile.
- כל Tenant pools משתמשים כיום באותו שרת/פרופיל חיבור. מטמון ה-pools מזוהה לפי database_name בלבד.
- קיימת הפרדה לוגית בין Registry לבין מסדי העסקים, אך בפועל הם משתמשים כיום באותו שירות PostgreSQL ראשי.
- withTenant כבר משמש את רוב מסלולי הנתונים העסקיים. הוא מבצע lookup, מחבר ל-Tenant DB, מתחיל transaction ומגדיר app.current_tenant באופן transaction-local. אם אין מיפוי תקין, הוא נכשל ולא חוזר ל-Registry.
- יש לשמר את fail-closed, את בדיקת ההתאמה בין tenant_id לשם מסד הנתונים ואת הגדרת tenant context/RLS.

### 2.2 חיבורי Registry והרשאות

- APP_DATABASE_URL משמש כיום את Registry runtime.
- SUPERADMIN_DATABASE_URL משמש לחיבורי Registry מורשים.
- DATABASE_ADMIN_URL משמש לפעולות admin על מסדי העסקים, כולל יצירה, מיגרציות, שינויי הרשאות ומחיקה.
- הקוד והתצורה הנוכחיים מניחים שחיבורים אלה נמצאים באותו שירות PostgreSQL. בפרט migrate-platform-registry.ts דורש ש-DATABASE_ADMIN_URL ו-SUPERADMIN_DATABASE_URL יהיו באותו host ו-port.
- בתכנון החדש חייבים להפריד בין Registry runtime, Registry admin, Tenant runtime ו-Tenant admin, גם אם בחלק מהסביבות הם יפנו לאותו שירות פיזי.

### 2.3 מסלולי יצירת עסק

קיימים שני מסלולים נפרדים:
- הרשמה עצמית: backend/src/provisioning.ts, שמופעל מ-backend/src/routes/auth.ts.
- יצירה באדמין: מימוש נפרד בתוך backend/src/routes/admin.ts.

שניהם יוצרים רשומת Registry, יוצרים Tenant DB, טוענים tenant-schema.sql, מריצים Tenant migrations, מאתחלים נתונים ורושמים מיפוי. שניהם כוללים מנגנון פיצוי במקרה כשל, לרבות ניסיון למחוק DB שנוצר והשארת עסק suspended ומיפוי להתאוששות אם הניקוי נכשל.

אין להניח שמסלול אחד קורא לשני. יש לשמור את ההבדלים העסקיים וההרשאתיים, ולשתף רק את שירות התשתית המשותף.

### 2.4 מסלולים ישירים נוספים ל-Tenant DB

החיפוש הממוקד אחר new pg.Client, new pg.Pool, connectionString, APP_DATABASE_URL ו-DATABASE_ADMIN_URL מצא חיבורים ישירים שאינם עוברים דרך withTenant. התאמת db.ts לבדה לא תספיק.

ב-backend/src/routes/admin.ts נמצאו חיבורים ישירים עבור:
- הצגת פרטי Outbox/תקשורת ומצב ספק.
- בדיקת שימוש בפועל לפני הפחתת מכסת הודעות.
- שינוי סטטוס עסק ב-Registry ובעותק העסק ב-Tenant.
- יצירת עסק באדמין.
- מחיקת עסק, איסוף media keys וביצוע DROP DATABASE.
- רישום, אימות והסרת דומיינים ב-Registry וב-Tenant.

ה-helper getTenantDatabase מחזיר כיום database_name בלבד. הוא יצטרך להחזיר server_id יחד עם database_name.

מסלולי Registry ישירים נוספים:
- routes/auth.ts — חשבונות, sessions, אימות והרשאות.
- routes/platformContent.ts — תוכן פלטפורמה ופרטי קשר של super-admin, בשני Pools.
- routes/brevoWebhook.ts — עדכון סטטוס הודעות מערכת ב-Registry.
- routes/vibrateWebhook.ts — איתור אירוע תקשורת ב-Registry ועדכון ה-Tenant דרך שכבת התקשורת.
- communicationRunner.ts — Registry בלבד לצורך בדיקת עבודה צפויה והפעלת ה-API.

### 2.5 שירותים ותהליכי רקע

| רכיב | המצב הנוכחי | התאמה נדרשת |
|---|---|---|
| communicationQueue / communicationOutbox | תור מרכזי ב-Registry, נתוני Outbox ב-Tenant דרך withTenant | לשמר תור, מכסות, נעילות, retry, reconciliation ו-idempotency; לנתב לכל Tenant לפי server_id. |
| communicationRunner | בודק Registry ומעיר את ה-API כשיש עבודה; אינו קורא תוכן Tenant בעצמו | לעדכן Registry bootstrap; לא להוסיף גישה ישירה ל-Tenant ללא צורך. |
| crmCommunicationRunner | שירות נפרד שמפעיל את מנגנון התקשורת ואת ניקוי CRM | לוודא שכל child process מקבל את פרופילי החיבור לכל שרת. |
| cleanup-expired-crm.ts | מתחבר ל-Registry ומרכיב חיבורי Tenant מכתובת יחידה; preflight לכל העסק לפני מחיקה | לבחור שרת לפי mapping, לשמר dry-run, retention, locks, preflight ו-retry. |
| mediaCleanup.ts | נעילת Registry, מעבר על עסקים פעילים, withTenant ומחיקת קבצים דרך Storage | לנתב Tenant לפי שרת; לשמר נעילות והתאוששות storage/DB. |
| pushRecovery.ts / pushService.ts | סריקת מיפויים ב-Registry ועיבוד Tenant | לבדוק recovery, נעילות וניתוב לכל שרת. |
| sync-google-calendar.ts | סורק Registry ומפעיל processGoogleCalendarJobs לכל Tenant | להתאים ל-resolver הרב-שרתי. |
| googleCalendarService.ts | פעולות Tenant עוברות דרך withTenant | לשמר OAuth, job lifecycle ו-idempotency. |
| businessActivity.ts | נרשם בתוך transaction של Tenant | לשמר אטומיות עם הפעולה העסקית. |
| Vibrate webhook | מזהה run ב-Registry ומעדכן את התקשורת | לשמר mapping, retry ואי-כפילות. |

תזמונים והתנהגות קיימים אינם משתנים במסגרת הפרויקט. בין היתר:
- API מפעיל media cleanup כל 24 שעות.
- runner נפרד מפעיל תקשורת וניקוי CRM; ניקוי CRM מתוזמן כיום ב-22:00 וב-23:00 UTC, עם התאמה לשעה מקומית לפי הגדרות.
- communication runner מפעיל worker/relay לפי התזמונים וה-wakeups הקיימים.
- Push recovery נשאר event-driven; סריקת 24 שעות מלאה כבויה כיום.
- שירות Google Calendar ב-Railway מוגדר כרגע עם פקודת start שמדפיסה שהסנכרון מושהה. אין להניח שהוא פעיל בפרודקשן.

### 2.6 סקריפטים תפעוליים

| קובץ | הנחת שרת יחיד כיום | דרישה עתידית |
|---|---|---|
| scripts/migrate-tenant-schemas.ts | DATABASE_ADMIN_URL יחיד לכל Tenant | לסרוק Registry, לפתור server_id, לקבץ לפי שרת, לבצע preflight/postflight ולדווח לכל עסק. |
| scripts/migrate-platform-registry.ts | Registry admin נבנה מ-DATABASE_ADMIN_URL ונדרש אותו host/port כמו Registry | חיבור Registry admin עצמאי שאינו תלוי בשרת Tenant. |
| scripts/cleanup-expired-crm.ts | APP_DATABASE_URL משמש גם להרכבת Tenant URL | להשתמש בשרת הממופה לכל עסק. |
| scripts/backfill-customer-pii-indexes.ts | בונה Tenant URL מכתובת יחידה | לנתב לפי שרת; לשמר מפתחות הצפנה/HMAC וטרנזקציה לכל עסק. אין להריץ backfill אוטומטית בעקבות העברה. |
| scripts/grant-lead-delete.ts | DATABASE_ADMIN_URL יחיד | לבצע grants מול שרת כל Tenant ולדווח פרטנית. |
| scripts/migrate-tenants-to-databases.ts | כלי legacy להעברת נתונים ממודל ישן, שרת יחיד | אינו כלי להעברה בין שרתים; יש להגביל/לתעד אותו ולא להשתמש בו במקום כלי ההעברה החדש. |
| scripts/sync-google-calendar.ts | Registry scan ו-withTenant | לוודא שה-resolver החדש פועל גם בתהליך CLI. |
| scripts/process-push-outbox.ts / process-communication-relay.ts | משתמשים ב-db.ts ובשכבת השירות | להתאים דרך resolver משותף, ללא חיבור עצמאי לפי כתובת יחידה. |
| scripts/issue-token.ts / bootstrap-superadmin.ts | Registry בלבד | להעביר ל-Registry bootstrap עצמאי. |

### 2.7 מיגרציות ו-workflows

מנגנון Tenant migrations ב-tenantMigrations.ts אינו תלוי ספק: הוא מקבל חיבור למסד יחיד, קורא קבצים ממוספרים ומנהל ledger. הבעיה היא בחירת החיבור ובסריקה המבצעית.

קיימים שני workflows ידניים שמתחברים לסביבה אמיתית:
- tenant-schema-migrations.yml — משתמש כיום ב-DATABASE_ADMIN_URL יחיד ובחיבור Registry.
- platform-registry-migrations.yml — workflow נפרד ל-Registry, עם אישור גיבוי או אישור מפורש להמשיך ללא גיבוי.

קיימים גם workflows של smoke/integration על PostgreSQL זמני יחיד:
- backend-build.yml, web-build.yml.
- crm-postgres-integration.yml, business-lifecycle-integration.yml.
- platform-registry-migration.yml.
- tenant-customer-reviews-migration.yml, tenant-service-contact-modes.yml, tenant-communication-migration.yml, tenant-buffer-migration.yml, tenant-web-push-migration.yml, tenant-contact-flow-migration.yml.
- platform-accessibility.yml.

בדיקות smoke אלה מאמתות SQL, schema, constraints ו-idempotence על DB זמני. הן אינן מוכיחות פעולה מול שני PostgreSQL services עצמאיים. גם business-lifecycle-integration.yml משתמש כיום בשירות PostgreSQL זמני אחד.

אין workflow פריסה של Railway/Vercel שנמצא בסריקה. הגדרות הספקים נבדקו בנפרד לקריאה בלבד, אך לא נבדקו Secrets או ערכיהם.

### 2.8 השלמת מיפוי מסלולי Platform Admin

נסרקו כל הגדרות ה-routes בקובץ backend/src/routes/admin.ts (3,336 שורות בגרסה שנבדקה), וכן כל האזכורים של חיבורי DB בקובץ. המיפוי הבא הוא לפי התנהגות, ולא כל endpoint מחייב שינוי:

| מסלולים | טיפול נדרש |
|---|---|
| communication-inventory, channel-entitlements, retention-policies, overview, messages, platform-content | פעולות Registry; לשמר את החיבור העצמאי ל-Registry. לא להעביר אוטומטית לשרת Tenant. |
| communication-queue (רשימה, פרטים, retry, reconcile) | נתוני תור ב-Registry לצד קריאות Tenant ישירות בפרטי הודעה; לנתב את קריאות ה-Tenant לפי mapping מלא. |
| businesses/:id/communication-allowances, communication-usage, communication-queue/retry | לשמר בדיקת שימוש לפני שינוי מכסה; קריאת Tenant לפי השרת המשויך. כשל בשרת אינו מצדיק הפחתת מכסה. |
| businesses (יצירה ורשימה) | יצירה בשרת שנבחר וננעל; רשימה תציג server_id ושם שרת. אין שינוי שרת לעסקים קיימים בעת שינוי default. |
| management-link, owner-email-verification, subscription | לשמר את מסלול Registry הקיים; לבדוק תלות עקיפה לפני שינוי. |
| businesses/:id/status | עדכון Registry ו-Tenant; להשתמש בשרת המשויך ולתעד כשל חלקי. |
| deletion-requests ו-businesses/:id/deletion-request | בקשה וסקירה ב-Registry; execute אוסף מדיה ומוחק DB. לשמור snapshot של שרת ומסד ולבצע רק מולו. |
| businesses/:id/domains, verify, delete | פעולות משולבות Registry ו-Tenant; לבחור שרת לפי mapping ולשמר סדר ו-retry. |
| platform-media | אחסון פלטפורמה נפרד; אין שינוי driver במסגרת הפרויקט. |

נקודות חיבור ישיר ל-Tenant בקובץ שנבדק: פרטי תקשורת ומכסה (סביב שורות 1157, 1375, 1474, 1716), הקמה (2053–2200), סטטוס (2397), מחיקה (2673–2867), ודומיינים (2929–3047). המספרים הם הפניה לגרסה שנבדקה בלבד; לפני מימוש יש לאמת מול main.

ה-helper getTenantDatabase מחזיר כיום שם מסד בלבד. יש להחליפו בפתרון משותף שמחזיר mapping מלא, ולבחור חיבור runtime/admin בהתאם לפעולה. אין להחליף כל חיבור Registry בחיבור Tenant. בדיקות הקבלה יכללו שני עסקים בשרתים שונים, פעולות אדמין על כל אחד, כשל בשרת אחד והוכחה שהשני ממשיך לפעול.

## 3. מצב תשתית בפועל — Railway ו-Vercel

### 3.1 Railway — נבדק לקריאה בלבד

נבדקה סביבת production בפרויקט Railway שבו נמצאו שירותי BTime. לא נקראו ערכי Secrets, לא הורצו SQL מול נתוני Tenant ולא בוצעו שינויים.

| שירות | תצורה שנצפתה | משמעות |
|---|---|---|
| API -biz-storefront-saas | GitHub main, root /backend, start: node dist/src/server.js, replica אחד, sleep פעיל, Volume ב-/data | יש להתאים Registry ו-Tenant connections; לבדוק cold start ו-storage מקומי. |
| Postgres | PostgreSQL 18 standalone, Volume נפרד, 5GB | שירות מסד הנתונים הראשי שנצפה. |
| btime-temp-backup-postgres | PostgreSQL 18 standalone, Volume נפרד, 5GB, אותו אזור | השירות אינו ריק; נצפו בו נתוני Registry ומיפויי Tenant. אין לאפס או להסב אותו לפני זיהוי מלא ואימות שחזור. |
| crm-retention-cleanup | replica אחד, start: npm run start:crm-communication-runner | runner נפרד שחייב לקבל Registry bootstrap ופרופילי Tenant. |
| btime-google-calendar-worker | replica אחד, start נוכחי: echo 'Google Calendar sync is paused' | הסנכרון מושהה לפי פקודת ההפעלה שנצפתה. |

מצב גיבויים שנצפה:
- במסד הראשי PITR כבוי ואין schedule לגיבויים מחזוריים.
- נמצאה רשומת גיבוי ידני אחת למסד הראשי מתאריך 13.12.2026, עם תאריך תפוגה 12.01.2027.
- במסד הנוסף PITR כבוי, אין schedule ולא נמצאו גיבויי Volume.
- לפי הבהרת בעל המערכת, השירות הנוסף שימש בעבר כמעין גיבוי לצורך בדיקה. זו אינה הוכחה לגיבוי עדכני או בר-שחזור. לא הוכח שהנתונים בו זהים לנתוני הראשי.
- אין לאפס, למחוק, לשנות credentials או ליצור Tenant בשירות הנוסף במסגרת הסקירה.

ב-API נצפו שמות משתני סביבה APP_DATABASE_URL, DATABASE_ADMIN_URL, SUPERADMIN_DATABASE_URL וגם DATABASE_URL. ערכי המשתנים לא נפתחו. בשירות CRM runner נצפו APP_DATABASE_URL ומשתני wakeup; בשירות Google Calendar נצפו APP_DATABASE_URL ומשתני OAuth. יש לברר בהמשך את הקשרים בין המשתנים בלי לחשוף סודות.

API מחזיר כרגע /health עם ok בלבד. אין בכך הוכחה שכל מסדי הנתונים זמינים. ה-API ו-PostgreSQL מוגדרים עם sleep; יש לבדוק readiness והתאוששות של Registry ושל כל שרת Tenant בנפרד.

### 3.2 Vercel — נבדק לקריאה בלבד

- פרויקט biz-storefront-saas מקושר למאגר yonisadon/-biz-storefront-saas, Next.js, Node 24.x.
- ה-deployment האחרון שמופיע כ-production במצב READY.
- הדומיין המרכזי שמופיע הוא btime-app.vercel.app.
- נמצאו משתני production בשם API_URL, NEXT_PUBLIC_API_URL ו-PLATFORM_HOSTS. ערכיהם לא נפתחו.
- נמצאו משתני Preview רבים המוגדרים לפי branch. ההערות שלהם מציינות שהם מתחברים ל-Production API לצורך בדיקה חזותית בלבד, ואוסרות פעולות כתיבה.
- לכן Vercel Preview אינו סביבת אינטגרציה מבודדת. בדיקות multi-server הכוללות יצירה, שינוי או מחיקה חייבות לרוץ מול Backend ו-DB מבודדים, ו-Preview חייב להצביע אליהם במפורש.
- אין להשתמש ב-Production API לצורך בדיקות כתיבה של התשתית החדשה.

## 4. ארכיטקטורת היעד

### 4.1 מודל Registry

נדרש מודל נתונים שמפריד בין שרתים לבין מיפויי עסקים:

1. טבלת שרתי PostgreSQL מרכזית עם server_id יציב, שם תצוגה, provider, מצב enabled/disabled, metadata תפעולי ו-reference ל-Secrets חיצוניים.
2. הגדרת שרת ברירת מחדל לעסקים חדשים.
3. מיפוי Tenant שמכיל tenant_id, database_server_id ו-database_name.
4. אפשרות לנהל כמה שרתים במקביל. שינוי default אינו משנה mapping קיים.
5. אין לשמור passwords, connection strings או credentials ב-Registry.

יש להגדיר בנפרד:
- Registry runtime connection.
- Registry admin connection.
- לכל שרת PostgreSQL: Tenant runtime connection.
- לכל שרת PostgreSQL: Tenant admin connection.

ה-bootstrap של Registry חייב להיות חיצוני ל-Registry עצמו, למשל משתנה סביבה ייעודי או secret manager. כך אפשר להעביר Registry בלי להזדקק למידע שנמצא רק בתוכו.

### 4.2 Provider adapter ו-connection resolver

כל הקוד העסקי ימשיך לקרוא ל-withTenant(tenantId). שכבת resolver משותפת תבצע:

1. lookup ב-Registry של database_server_id ו-database_name.
2. אימות שהשרת קיים, פעיל ומוגדר.
3. שליפת פרופיל חיבור מתאים מתוך Secrets חיצוניים.
4. בחירת runtime או admin credential לפי הפעולה.
5. יצירה/שליפה של pool מתאים.
6. fail-closed אם המיפוי, השרת או החיבור אינם זמינים. אין fallback לשרת ברירת מחדל או למסד אחר.

מפתח pool cache חייב לכלול server_id + database_name + סוג החיבור/role. כיום הוא לפי database_name בלבד, ולכן עלול להחזיק חיבור ישן לשרת המקור בזמן cutover של אותו Tenant.

יש לשמור על מגבלת pool, eviction, timeout, retry רק לפני תחילת callback עסקי, RLS context ו-close/recreate לכל pools בעת מעבר או שינוי תצורה. אין להפעיל retry על callback/transaction שכבר התחיל או על COMMIT שתוצאתו אינה ידועה.

### 4.3 ברירת מחדל והקצאה באדמין

- מנהל יכול לרשום/להפעיל/להשבית שרתים ולהגדיר שרת ברירת מחדל.
- לכל עסק חדש אפשר לבחור שרת; אם לא נבחר שרת, משתמשים ב-default הפעיל.
- בחירת שרת ננעלת בתחילת provisioning ונשמרת ב-operation record. כשל בשרת שנבחר אינו גורם ל-fallback אוטומטי.
- שינוי default משפיע רק על עסקים חדשים.
- העברת עסק קיים אינה שינוי שדה רגיל. היא עוברת בכלי העברה מבוקר בלבד.
- UI יציג שם שרת, מצב וכמות עסקים משויכים, אך לעולם לא connection strings או credentials.

### 4.4 Provisioning — תהליך מלא

שני ה-flows נשארים נפרדים מבחינה עסקית: הרשמה עצמית ויצירה באדמין. שניהם משתמשים בשירות תשתית משותף:

1. המסלול העסקי מבצע את האימותים והבדיקות הייחודיים לו.
2. נבחר שרת Tenant פעם אחת: בחירה מפורשת באדמין או default פעיל.
3. נפתחת פעולת provisioning עם מזהה idempotency ושרת יעד קבוע.
4. נוצרת רשומת עסק ב-Registry במצב suspended.
5. מתחברים ל-Tenant admin של השרת שנבחר.
6. יוצרים DB בשם שנגזר מ-tenant UUID, מבצעים grants ומוודאים שה-DB נמצא בשרת הנכון.
7. מתקינים tenant-schema.sql ומריצים את כל Tenant migrations הנדרשות.
8. מאתחלים נתוני עסק, הגדרות ברירת מחדל, Push settings ונתונים נוספים הקיימים היום.
9. רושמים/מאשרים את mapping של tenant_id + server_id + database_name.
10. משלימים owners, access tokens, subscription/trial, audit ונתוני Registry לפי ה-flow העסקי.
11. מבצעים postflight: חיבור runtime, קריאה/כתיבה בסיסית, schema version, RLS ונתוני חובה.
12. רק אחרי שכל השלבים הצליחו העסק הופך ל-active.

כשל:
- אין transaction אטומי בין Registry לשרת Tenant.
- יש לשמור state/step בכל פעולת provisioning כדי ש-retry יהיה idempotent.
- אם CREATE DATABASE נכשל עם תוצאה לא ידועה, מבררים את מצב המשאב באותו שרת יעד. אין ליצור DB בשרת אחר.
- compensation מנסה לנקות רק את המשאבים שנוצרו באותה פעולה ובאותו שרת.
- אם cleanup או בירור נכשלים, משאירים עסק suspended עם mapping ונתוני recovery. לא מוחקים mapping שמאפשר למצוא משאב לא נקי.
- לעולם לא מציגים הצלחה או מאפשרים פעילות של עסק חלקי.
- בודקים כשל אחרי יצירת DB, באמצע schema/migrations, באתחול, ברישום mapping ובהפעלה.

### 4.5 בקשות Admin על עסק קיים

כל מסלול Admin שמגיע ל-Tenant חייב לקבל mapping מלא ולא database_name בלבד. בפרט:
- הצגת Outbox ונתוני שימוש.
- הפחתת מכסות אחרי בדיקת שימוש.
- שינוי סטטוס עסק בשני הצדדים.
- רישום/אימות/הסרת דומיין.
- מחיקת עסק.
- פעולות תמיכה/תחזוקה נוספות.

פעולות שמשנות גם Registry וגם Tenant אינן transaction אחד. יש לשמר את סדר הפעולות, idempotency, audit ו-recovery הקיימים ולהגדיר מהו מצב ביניים תקין בכל כשל.

### 4.6 Tenant migrations

- Registry הוא מקור רשימת כל ה-Tenants.
- סורקים את כל המיפויים, כולל עסקים suspended אם נדרשת להם אותה גרסת schema.
- מקבצים לפי server_id ובוחרים Tenant admin profile מתאים.
- מבצעים preflight לכל היעדים לפני תחילת שינוי: זמינות שרת, mapping, schema prerequisites, ledger, roles, capacity וגיבוי/אישור.
- מריצים migrations לפי ledger בכל Tenant DB, עם concurrency מוגבל לכל שרת.
- מבצעים postflight, כולל בדיקות RLS, schema version וטבלאות נדרשות.
- דוח תוצאה כולל server, tenant, database, migrations שהוחלו, גרסת schema, משך, שגיאות ויכולת retry.
- שרת לא זמין אינו מדולג בשקט. כשל ב-Tenant אחד חייב להופיע בדוח; אין להכריז שכל העסקים עודכנו אם אחד נכשל.
- יש לשמר אישור גיבוי או אישור מפורש חד-פעמי להמשיך ללא גיבוי.
- יש לתכנן expand/contract או תאימות לאחור כך שקוד משותף לא ידרוש schema חדש לפני שכל ה-Tenants הרלוונטיים מוכנים.

### 4.7 Registry migrations

- Registry migrations רצות פעם אחת על Registry הפעיל בלבד.
- חיבור Registry admin חייב להיות עצמאי מחיבורי Tenant admin.
- יש להסיר את ההנחה ש-DATABASE_ADMIN_URL ו-SUPERADMIN_DATABASE_URL חייבים להיות באותו host/port.
- יש לשמר migration ledger, advisory lock, preflight, אישור גיבוי ו-postflight.
- כל רכיב שמתחבר ל-Registry חייב להשתמש ב-bootstrap החיצוני: API, auth, platformContent, webhooks, runner, provisioning, scripts ו-GitHub Actions.

### 4.8 מחיקת עסק

1. פתיחת בקשת מחיקה לפי התהליך הקיים.
2. הקפאת העסק ועצירת כתיבות חדשות.
3. בעת אישור/נעילת הבקשה שומרים snapshot של server_id ו-database_name, כדי שהמחיקה לא תשתמש ב-default או במיפוי לא נכון.
4. מוודאים שאין תוצאות תקשורת/ספק לא מוכר או מכסות/הזמנות פתוחות שדורשות reconciliation.
5. אוספים media keys מתוך Tenant ושומרים manifest ב-Registry.
6. מבצעים backup מאומת של ה-DB בשרת הנכון, לפי מדיניות המחיקה.
7. מבטלים integrations לפי מדיניות קיימת, כולל Google OAuth.
8. מוחקים media objects דרך Storage ומוודאים הצלחה.
9. מבצעים DROP DATABASE רק בשרת שמופיע ב-snapshot, אחרי אימות זהות השרת והמסד.
10. מסיימים את מחיקת רשומות Registry וה-audit.
11. במקרה כשל משאירים בקשה ומידע שמאפשר retry/recovery. אין להסיר מידע שמאפשר לאתר משאב שנותר.

### 4.9 העברת Tenant בין שרתים

העברה היא workflow נפרד, לא שינוי mapping ידני:

1. dry-run שמציג מקור, יעד, נפח, גרסאות, זמן משוער, dependencies, downtime ויכולת rollback.
2. אימות יעד, credentials, capacity, גיבוי ושחזור.
3. יצירת DB יעד והתקנת schema/migrations תואמות.
4. העתקת הנתונים והאובייקטים הנדרשים למסד, לרבות schema, sequences, indexes, constraints, triggers, functions, grants, roles, RLS, migration ledger והגדרות.
5. אימות ספירות/סכומים, קשרים, sequences, RLS, הרשאות, הצפנת PII, נתוני תקשורת, תזכורות, quotas ו-media references.
6. עצירת כתיבות לעסק, API, workers, webhooks, cleanup ו-jobs; drain של פעולות פעילות.
7. סנכרון אחרון ואימות שאין כתיבה למקור.
8. cutover של mapping ב-Registry.
9. invalidate/close pools בכל מופעי API ו-worker, ולוודא שכל הקריאות מגיעות ליעד.
10. בדיקות קריאה/כתיבה ופעילות מלאה.
11. שמירת המקור ללא כתיבה וללא מחיקה עד תום חלון אימות ואישור.
12. rollback לפני כתיבות חדשות יכול להחזיר mapping למקור. אחרי כתיבות ביעד נדרש reconciliation או העתקה חזרה; אין להציג rollback כאוטומטי.

### 4.10 ניידות Registry

- ניידות Registry תיבדק רק אחרי הוכחת Tenant חדש בשרת שני והעברת Tenant קיים.
- מתחילים מ-clone מבודד של Registry, לא מ-Registry הייצור.
- מבצעים inventory של טבלאות, sequences, functions, triggers, extensions, roles, grants, RLS ותהליכים חיצוניים.
- מעדכנים bootstrap ב-API, runner, auth, platformContent, webhooks, scripts ו-workflows של הסביבה המבודדת.
- בודקים read/write, migrations, cold start, failover ו-rollback מול clone.
- העברת Registry production היא פרויקט cutover נפרד, עם גיבוי מאומת ואישור מפורש.

### 4.11 אחסון מדיה

- storage.ts מגדיר Storage abstraction של put/get/remove עם local ו-S3-compatible drivers.
- media keys כוללים tenant prefix, ו-media_assets ב-Tenant שומר storage_key.
- העלאה יוצרת תחילה רשומת מעקב למחיקה ב-Tenant, מעלה את התמונה ואת OG variant, ורק אז מקשרת אותה לרשומה העסקית. יש לשמר את הסדר ואת מנגנון הניקוי במקרה כשל.
- media cleanup משתמש ב-Registry lock, withTenant ו-Storage. מחיקת עסק אוספת keys לפני DROP.
- מעבר Tenant DB אינו מחייב מעבר מדיה. מעבר ספק אחסון או כלל ה-Backend הוא מסלול נפרד: העתקה, checksum, בדיקת כמות ונגישות, שמירת keys/URLs, מעבר קריאות וכתיבות, ורק לאחר אימות מחיקת המקור.
- בתצורת Railway שנצפתה יש Volume מקומי ב-/data ושם המשתנה LOCAL_STORAGE_DIR. ערך STORAGE_DRIVER בפועל לא נבדק. לא משנים storage במסגרת שלב PostgreSQL.

## 5. ממשק ניהול נדרש

ב-web/app/platform-admin/page.tsx לא נמצא כיום:
- מסך לרישום/ניהול שרתי DB.
- בחירת default server.
- בחירת שרת בעת יצירת עסק.
- הצגת server_id/שם שרת ברשימת עסקים.
- מסלול להעברת עסק קיים.

יש להוסיף:
1. מסך שרתים עם שם, provider, מצב, כמות עסקים ו-default; ללא Secrets.
2. בדיקת חיבור/health לשרת עם תוצאה ברורה.
3. הגדרת default server שמשפיעה רק על עסקים חדשים.
4. בחירת שרת בזרימת יצירת עסק באדמין.
5. הצגת השרת הנוכחי בכרטיס עסק.
6. פעולת העברת עסק שמפעילה workflow מבוקר ולא מעדכנת mapping ישירות.
7. שמירת server_id ו-database_name ב-snapshot של בקשת מחיקה.
8. API עם הרשאות super-admin ואימות server IDs בצד השרת. אין לסמוך על בחירה שמגיעה מה-Frontend.

### 5.1 מפת קבצים לפי חבילת שינוי

זו מפת העבודה הראשונית לפי הקוד שנמצא. היא אינה אישור לשנות את הקבצים; לפני כל PR יש לבצע diff מול main ולוודא שלא השתנה המבנה.

| חבילת שינוי | קבצים מרכזיים | מה משתנה |
|---|---|---|
| Registry schema | backend/migrations/000_tenant_registry.sql וקובצי Registry migration חדשים | טבלת שרתים, default server, server_id במיפוי Tenant, אינדקסים/constraints ו-backfill לשרת הקיים. |
| Connection configuration | backend/src/config.ts, backend/.env.example | Registry bootstrap חיצוני, פרופילי Tenant runtime/admin לכל שרת, TLS ו-validation של הגדרות. |
| Resolver/pools | backend/src/db.ts, backend/src/tenant.ts | lookup של server_id + database_name, connection resolver, pool cache, fail-closed ו-invalidation. |
| Provisioning | backend/src/provisioning.ts, backend/src/routes/auth.ts, backend/src/routes/admin.ts | שירות תשתית משותף, server selection קבוע, state/idempotency ו-compensation; שמירת flows נפרדים. |
| Tenant migrations | backend/src/tenantMigrations.ts, backend/scripts/migrate-tenant-schemas.ts | שמירת מנגנון migration per DB, בחירת admin connection לפי שרת, grouping, reports ו-retry. |
| Registry migrations | backend/scripts/migrate-platform-registry.ts, .github/workflows/platform-registry-migrations.yml | Registry admin עצמאי; הסרת בדיקת same host/port; bootstrap נפרד. |
| Admin API | backend/src/routes/admin.ts, backend/src/routes/platformContent.ts | התאמת כל חיבור Tenant ישיר, תצוגת שרת, server management API ו-snapshot למחיקה. |
| Admin UI | web/app/platform-admin/page.tsx | ניהול שרתים, default, בחירה בהקמה, תצוגת שרת לעסק והפעלת העברה מבוקרת. |
| תקשורת ותהליכי רקע | backend/src/communicationQueue.ts, communicationOutbox.ts, communicationRunner.ts, crmCommunicationRunner.ts, pushRecovery.ts, pushService.ts, mediaCleanup.ts, businessActivity.ts, appointmentReminderScheduling.ts, googleCalendarService.ts | לוודא שכל קריאה ל-Tenant משתמשת ב-resolver; לשמור תזמונים, quotas, retries ו-idempotency. |
| Webhooks | backend/src/routes/brevoWebhook.ts, backend/src/routes/vibrateWebhook.ts | Registry bootstrap עצמאי וניתוב Tenant לפי mapping. |
| Scripts | backend/scripts/cleanup-expired-crm.ts, backfill-customer-pii-indexes.ts, grant-lead-delete.ts, migrate-tenants-to-databases.ts, sync-google-calendar.ts, process-push-outbox.ts, process-communication-relay.ts, issue-token.ts, bootstrap-superadmin.ts | התאמת כל חיבור, grants ו-Registry bootstrap; סימון legacy scripts שאינם כלי transfer. |
| CI/workflows | כל 14 ה-workflows המפורטים בסעיף 2.7 | CI עם Registry ושני PostgreSQL services; migrations לפי שרת; הפרדה בין smoke test לבין deployment. |
| בדיקות | backend/tests, backend/integration-tests ו-workflow fixtures | unit, integration, failure injection, lifecycle, RLS, migration, deletion ו-transfer. |

### 5.2 גבולות בין חבילות העבודה

- אין לבצע שינוי resolver לפני שמודל Registry ו-backfill מתוכננים יחד.
- אין לשנות provisioning לפני שקיים resolver שמסוגל לחבר לשרת שנבחר.
- אין לשנות את Admin UI כך שיציג בחירת שרת לפני שה-API מאמת ומקבע server_id בצד השרת.
- אין להעביר Tenant לפני שכל השירותים, ה-workers, ה-webhooks, ה-scripts וה-migrations יודעים לפתור את השרת שלו.
- אין להפעיל multi-server production לפני שה-CI בודק שני PostgreSQL services עצמאיים.
- אם המימוש יתבצע ב-PR אחד, יש לשמור commits/changesets לוגיים לפי החבילות, כך שניתן יהיה לבדוק, לתעד ולבצע rollback בלי לאבד את סדר התלויות.

## 6. תוכנית ביצוע ואימות — שערים מחייבים

### שלב 0 — השלמת inventory ותנאי סביבה

- לסיים את הסריקה הסטטית של כל נקודות חיבור PostgreSQL, scripts, workers, workflows ו-Admin routes.
- לאמת את תכולת btime-temp-backup-postgres, מועד העדכון האחרון, תלות פעילה ויכולת שחזור. לפי בעל המערכת הוא שימש בעבר כמעין גיבוי לצורך בדיקה; אין להשתמש בו או לאפסו ללא אישור.
- לבדוק מדיניות גיבוי ושחזור לכל שרת. אין לאפס או להשתמש בשרת הנוסף עד שיש אישור מפורש.
- לאמת ערכי סביבה בלי לחשוף Secrets, מגבלות connections, sleep, replicas, health checks ו-storage path.
- להגדיר סביבת CI מבודדת עם Registry ושני PostgreSQL services עצמאיים.

**שער יציאה:** מיפוי מלא, גיבוי ושחזור מאומתים, והחלטה מפורשת אם ואיך ניתן להשתמש בשרת השני.

### שלב 1 — מודל Registry ו-bootstrap

- להוסיף מודל שרתי DB ומיפוי server_id.
- backfill לכל העסקים הקיימים לשרת הנוכחי.
- להגדיר Registry bootstrap חיצוני וחיבורי runtime/admin נפרדים.
- לשמור על תאימות לאחור ועל מצב שרת יחיד.

**שער יציאה:** כל mapping קיים תקין, כל רכיבי Registry מתחברים למיקום הנכון, ואין שינוי בהתנהגות העסקית.

### שלב 2 — resolver ו-pool lifecycle

- resolver יחיד ל-Tenant runtime ול-Tenant admin.
- pool key לפי server + database + role.
- timeout, bounded retries, eviction, close/recreate ו-cache invalidation.
- fail-closed ללא fallback.
- בדיקות unit/integration ל-mapping חסר, server disabled, server unavailable, cold start, pool collision ו-cutover.

**שער יציאה:** כל בקשות Tenant מגיעות למסד הנכון, ללא חיבור למסד אחר או ל-Registry.

### שלב 3 — provisioning לשני המסלולים

- להתאים owner provisioning ו-admin provisioning לשירות התשתית המשותף.
- לשמור בחירת שרת קבועה לכל פעולת הקמה.
- לבדוק הצלחה וכשל בכל שלב, compensation, retry, suspended recovery ו-idempotency.
- להריץ שני מסלולי הקמה בסביבת בדיקה כאשר Registry בשרת הראשון ו-Tenant בשרת השני.

**שער יציאה:** עסק חדש נוצר ופועל במלואו בשרת השני בשני מסלולי ההקמה.

### שלב 4 — שירותים, Admin, scripts ו-workflows

- להתאים את כל חיבורי Admin הישירים.
- להתאים תקשורת, תזכורות, CRM cleanup, media cleanup, Push, Google Calendar, webhooks ו-business activity.
- להתאים grants/backfills/migration scripts וכל כלי תפעול.
- להרחיב workflows של build, integration ו-migrations.
- לבדוק failure isolation: שרת אחד לא זמין ועסקים בשרת אחר ממשיכים לפעול.

**שער יציאה:** כל השירותים והתהליכים נבדקו מול שני שרתי PostgreSQL עצמאיים.

### שלב 5 — Tenant migrations ו-deletion

- Tenant migration workflow מקבץ לפי שרת ומפיק דוח לכל עסק.
- Registry migration workflow משתמש ב-Registry admin עצמאי.
- מחיקת עסק משתמשת ב-server snapshot הנכון.
- לבדוק גיבוי, restore, retry, deletion ו-recovery.

**שער יציאה:** אפשר לנהל גרסאות, מיגרציות ומחיקה לכל Tenant ללא הנחת שרת יחיד.

### שלב 6 — העברת Tenant קיים

- dry-run, copy, validation, freeze, final sync, cutover, pool invalidation, verification ו-rollback.
- לבחור עסק בדיקה מתאים בלבד.
- להשאיר מקור עד אישור.
- אין העברה של עסק חי בלי אישור מפורש.

**שער יציאה:** עסק קיים הועבר, כל הנתונים אומתו, וכל התהליכים פועלים ביעד.

### שלב 7 — ניידות Registry

- לבצע clone מבודד.
- לבדוק את כל צרכני Registry וה-bootstrap.
- רק לאחר הצלחה לשקול תוכנית נפרדת להעברת Registry production.

**שער יציאה:** ניידות Registry הוכחה בסביבה מבודדת; העברת production דורשת אישור נפרד.

### שלב 8 — מימוש עתידי של ניידות Backend/Storage

- ניידות Backend, קבצים, volumes, domains, environment variables ו-storage תתוכנן ותיבדק בנפרד.
- אין לשנות אותם כחלק מהשלב הראשון של multi-server PostgreSQL.

## 7. בדיקות קבלה שחייבות להופיע

- יצירת עסק בהרשמה עצמית ובאדמין לשרת השני.
- בחירת default, שינוי default, והוכחה שעסקים קיימים אינם זזים.
- הקמה מקבילה של עסקים בשרתים שונים.
- API read/write, auth, management token, public slug/domain ו-Admin.
- שירותים, זמינות, תורים, Waitlist, CRM, הודעות, תזכורות, quotas, Push ו-Google Calendar.
- webhook שמעדכן Tenant בשרת השני.
- ניקוי CRM, media cleanup, Push recovery ו-scripts.
- Registry migration פעם אחת; Tenant migrations לכל עסק בכל שרת.
- כשל שרת אחד בזמן שעסקים בשרת האחר ממשיכים לפעול.
- cold start, connection timeout, pool eviction, restart ו-cache invalidation בכל replicas.
- כשל באמצע provisioning, migration, deletion ו-transfer; retry ללא כפילויות.
- RLS, tenant context, encryption/PII, permissions, grants ו-no fallback.
- מעבר Tenant קיים, ספירות/סכומים, sequences, constraints, RLS ופעילות מלאה.
- rollback לפני ואחרי כתיבות חדשות.
- אין הודעה שנשלחה פעמיים, מכסה שנצרכה פעמיים, נתונים שנמחקו או Tenant שנשאר פעיל חלקית.

## 8. גבולות, סיכונים והחלטות פתוחות

### לא משנים במסגרת הפרויקט

- UI/UX עסקי או חוויית לקוח.
- לוגיקת זמינות, תורים, Waitlist, ביטולים ובאפרים.
- ספקי הודעות, WhatsApp/SMS, תזכורות, quotas או billing.
- Redis.
- Storage driver, media URLs או מיקום קבצים.
- מבנה פריסת Frontend/Backend מעבר למה שנדרש ל-bootstrap וחיבורי DB.

### פתוח לפני מימוש

1. **השירות PostgreSQL הנוסף ב-Railway:** לפי הבהרת בעל המערכת מ-23.12.2026, זהו שרת ששימש בעבר כמעין גיבוי לצורך בדיקה. אין לראות בו גיבוי עדכני או מאומת. לפני שימוש או איפוס יש לאמת מה נשמר בו, מועד העדכון האחרון, תלות פעילה ויכולת שחזור, ולקבל אישור מפורש.
2. **גיבויים:** להגדיר גיבוי מחזורי ותרגול restore לכל שרת. כרגע PITR כבוי ואין schedules בשני שירותי PostgreSQL שנבדקו.
3. **Secrets:** להחליט איך מנהלים server connection profiles באופן מאובטח ב-Railway/secret manager וב-GitHub Actions, בלי לשמור סודות ב-Registry.
4. **Connection capacity:** להגדיר pool limits ו-concurrency לפי מספר שרתים ו-Tenants, כדי לא להכפיל connections ללא בקרה.
5. **Health/readiness:** להגדיר health נפרד ל-API, Registry ולכל שרת Tenant, בלי להפיל מערכת שלמה בגלל שרת Tenant יחיד.
6. **Admin UX:** להגדיר בדיוק הרשאות, תצוגת שרתים, בחירת default, בחירת שרת בהקמה ותהליך העברה.
7. **Deletion snapshot:** להחליט אם server_id ננעל בעת פתיחת בקשת המחיקה או בעת אישורה, ולחסום העברה בזמן בקשת מחיקה פתוחה.
8. **Storage:** לאמת את STORAGE_DRIVER ו-LOCAL_STORAGE_DIR בפועל; מעבר מדיה נשאר פרויקט נפרד.
9. **Registry bootstrap:** לבחור שם משתנה/מקור הגדרה קבוע, ולוודא שכל רכיבי API, workers, scripts ו-workflows משתמשים בו.

## 9. סטטוס הסקירה והעבודה

### הושלם בסקירה סטטית

- מודל הנתונים הנוכחי והפער בין DB נפרד לבין שרת נפרד.
- שני מסלולי provisioning.
- resolver ו-pool cache.
- חיבורי Admin הישירים, לרבות תקשורת, מכסות, סטטוס, מחיקה ודומיינים.
- workers, שירותי רקע, scripts, webhooks ו-migrations.
- קובצי CI/workflows שנמצאו במאגר.
- תצורת Railway בפועל: שירותים, replicas, sleep, volumes, שני PostgreSQL services ומצב גיבויים.
- תצורת Vercel בפועל: פרויקט, production deployment, domains וגבולות Preview מול Production API.
- ממשק Platform Admin והפערים לניהול שרתים.
- Storage abstraction ותהליך העלאה/מחיקה של מדיה.

### עדיין לא הושלם

- מעבר סופי על כל מסלולי Admin והוכחה שאין עוד חיבור ישיר שלא מופיע במפת הרכיבים.
- אימות תכולה, עדכניות ותלויות של PostgreSQL הנוסף; תפקידו ההיסטורי כגיבוי בדיקה הובהר על ידי בעל המערכת.
- בדיקת restore אמיתית של גיבוי.
- אימות ערכי משתני סביבה ו-Secrets מול הספקים. ערכים סודיים לא נקראו.
- בדיקות runtime/integration מול שני PostgreSQL services עצמאיים.
- אימות כל worker ו-script בריצה.
- בדיקות capacity, health/readiness ו-cache invalidation.
- אישור סופי של תוכנית implementation ו-rollback.

### מה בוצע בפועל עד כה

העבודה עד כה היא קריאת קוד ותצורה ועדכון תיעוד בלבד. לא שונו קבצי קוד, לא נוצרו או נמחקו שירותים, לא שונו Secrets, לא הורצו מיגרציות, לא שונו מסדי נתונים ולא הועברו נתונים. בדיקת Railway ו-Vercel הייתה לקריאה בלבד.

המסמך הזה הוא בסיס לתכנון ולהערכת היקף. לפני מימוש יש לסגור את הפערים הפתוחים, לאשר את התכנון הסופי ולבצע את העבודה ב-PR/branch ייעודי. כל מיגרציה לסביבה אמיתית תישאר שלב נפרד עם קישור Workflow ואישור מפורש של המשתמש.


## 10. מטריצת כיסוי עסקית מקצה לקצה

רשימת תרחישים נדרשת לאימות לפני מימוש ופריסה. זו רשימת בדיקות מתוכננת, לא הצהרה שהבדיקות כבר הורצו. בכל תחום יש למפות מסלול UI/API, מסדי Registry/Tenant, שירותי רקע, תוצאה צפויה וראיית בדיקה.

| תחום | תרחישים לכיסוי |
|---|---|
| לקוח עסקי | דף הבית, הרשמה, הקמה עצמית, כניסה, יציאה, שחזור גישה ופעילות שוטפת |
| לקוח קצה | דף עסק, שירותים, זמינות, קביעת תור, שינוי, ביטול, רשימת המתנה וקישורים קיימים |
| ניהול עסק | שירותים, שעות פעילות, באפרים, תורים ידניים, עריכה, ביטול, CRM, הגדרות ולקוחות |
| Platform Admin | רשימת עסקים, צפייה בפרטים, יצירה, עדכון, סטטוס, מנוי, מכסות, דומיינים, בקשת מחיקה ומחיקה |
| הודעות | יצירה, outbox, תור מרכזי, ספק, webhook, מכסות, תזכורות, retry, כשל ו-expiry |
| Push | הרשמה, שיוך עסק, outbox, שליחה, recovery, retry וניקוי |
| תמונות | העלאה, הצגה, החלפה, OG, מחיקה, cleanup ומחיקת עסק |
| אוטומציות | ניקוי CRM ומדיה, תזכורות, runners, jobs, migrations ופעילות לאחר restart |
| Google Calendar | חיבור וניתוק, sync, יצירה, שינוי וביטול תור, retries ותהליכי רקע |

### צירי בדיקה משותפים
- Registry בשרת A ועסק בשרת B; עסק נוסף בשרת A.
- עסק חדש לאחר שינוי default, ללא הזזת עסקים קיימים.
- לכל מסלול: הצלחה, כשל, retry, restart, עסק מושבת ומחיקה בתהליך.
- לאחר העברת עסק: קישורים קיימים, פעולות משתמש, פעולות Admin, workers ו-webhooks.
- מניעת כפילות הודעות, מכסות ופעולות; שמירת ההתנהגות העסקית הקיימת.
- לכל תרחיש יש לתעד קבצים ונתיבים בפועל, תלויות, סטטוס (מופה / נדרש בירור / נבדק), ותוצאת בדיקה. אין לסמן נבדק ללא הרצה מתועדת.


## 11. כללי הרחבה לפיתוחים עתידיים

התשתית מיועדת גם לפיצ'רים שטרם נבנו, ולא רק להתאמת הקוד הקיים. זהו חוזה פיתוח מחייב לתכנון ולסקירת כל שינוי עתידי.

### חוזה גישה לנתונים
- כל פעולה עסקית מקבלת tenant_id ומבצעת גישה למסד דרך resolver משותף; אין לקבע host, database name או הנחה שכל העסקים באותו שרת.
- מידע גלובלי שייך ל-Registry רק כאשר הוא אכן גלובלי. נתוני עסק נשמרים ב-Tenant; יש לתעד את גבולות האחריות ואת מקור האמת.
- קוד חדש לא בוחר שרת לפי default עבור עסק קיים. אין fallback למסד אחר בעת תקלה.
- כל חיבור חדש, pool, cache, worker או integration חייב לתמוך בכמה שרתים ובניתוק/חידוש חיבור לאחר שינוי mapping.
- אין להניח שפעולה ב-Registry וב-Tenant היא transaction אטומי אחד. יש להגדיר idempotency, טיפול בכשל, recovery ומניעת כפילויות.
- credentials נשארים מחוץ לנתונים העסקיים; יש להפריד runtime/admin ולתעד תלות בתצורה בלי לחשוף סודות.

### תהליכי רקע ואינטגרציות חדשות
- כל job, webhook, תזמון או אירוע חדש יגדיר כיצד מזהים tenant, מאתרים את השרת הנוכחי ומטפלים בעסק מושבת או בהעברה.
- יש לתכנן retry, תיעוד, מניעת כפילויות, ניקוי ומכסות לפי הצורך; אין לשמור כתובת שרת ישנה כמקור אמת.
- כל נתון חדש ייכלל לפי הצורך ב-backup/restore, בהעברת עסק, במחיקת עסק ובמדיניות retention. יש לציין במפורש חריגים.
- מדיה ושירותים חיצוניים נשארים מאחורי שכבות ההפשטה המתאימות; אין להניח שספק מסוים הוא חלק קבוע מהלוגיקה העסקית.

### מיגרציות ותאימות
- כל שינוי schema יגדיר אם הוא Registry או Tenant, ויכלול ledger, בדיקות, פריסה מדורגת ותאימות לגרסאות קיימות.
- אין להניח שכל מסדי העסקים שודרגו באותו רגע. יש לתכנן תאימות בין גרסאות API, workers ו-schema.
- פיצ'ר חדש ייבדק לפחות עם שני שרתי Tenant עצמאיים ו-Registry נפרד, כולל כשל של שרת אחד.
- יש לבדוק יצירה, פעילות, שינוי, מחיקה והעברה של עסק כאשר הפיצ'ר החדש מושפע מהם.

### Definition of Done לפיצ'ר חדש
1. מיפוי נתונים, תהליכים, תלות ב-Registry/Tenant ושירותי רקע.
2. בדיקת התאמה למספר שרתים ולמיקום Registry עצמאי.
3. בדיקות הצלחה, כשל, retry, restart ובידוד בין עסקים.
4. עדכון מיגרציות, גיבוי/שחזור, העברה ומחיקה לפי הצורך.
5. עדכון המסמך הזה ומטריצת הכיסוי יחד עם שינוי הקוד.
6. אישור מפורש לכל פעולה בסביבת ייצור; אין לפרוס או להריץ מיגרציה כחלק אוטומטי מסקירת תכנון.

## 12. סיכום שער התכנון

הארכיטקטורה ומטריצת הכיסוי מתועדות; זו אינה הוכחה שכל התרחישים הורצו. לפני מימוש יש להשלים את ההצלבה הפרטנית של מסלולי הקוד מול המטריצה, לסגור את ההחלטות הפתוחות בסעיף 8, ולאשר סביבת בדיקות מבודדת ותוכנית rollback. יש להפריד בין בדיקה סטטית, בדיקת אינטגרציה ותוצאה בפועל. השרת הנוסף הקיים אינו יעד מאושר לשימוש או לאיפוס. אין שינוי בקוד או בייצור במסגרת עדכון תיעוד זה.


## 13. הצלבה נוספת מול main — 24.12.2026

סקירה סטטית נוספת של מסלולים מרכזיים. אין כאן הרצת בדיקות או אישור מוכנות לייצור. נקודת הייחוס: main ב-commit e70fbc861cd772913fedae1f37532bf690761e8f.

| תחום | ממצא בקוד | דרישת התאמה / בדיקה |
|---|---|---|
| Registry וניתוב | db.ts: lookup לפי database_name בלבד; tenant.ts משתמש ב-Registry | להרחיב mapping ו-pool לפי server_id ולשמר הפרדה בין Registry ל-Tenant. |
| הקמת עסק | provisioning.ts ו-routes/admin.ts כותבים mapping ומטפלים בכשלי הקמה | גם נתיב הכשל וה-recovery חייבים לשמר את שרת היעד, לא רק את שם המסד. |
| מחיקה | admin.ts שומר database_name ו-storage_keys בבקשת מחיקה | להוסיף snapshot של שרת היעד ולבדוק מחיקה לאחר שינוי default או ניסיון העברה. |
| לקוח קצה | routes/public.ts משתמש ב-withTenant לתוכן, זמינות, תורים ופעולות לקוח | לבדוק קישורים קיימים ופעילות לאחר מעבר שרת; לא לשנות לוגיקה עסקית. |
| ניהול עסק | routes/manage.ts ו-catalog.ts משתמשים ב-withTenant; manage כולל גם גישה ל-Registry | להצליב נתונים משני הצדדים באותו עסק ולבדוק שהמידע מגיע מהשרת הנכון. |
| תורים ורשימת המתנה | routes/appointments.ts ו-waitlist.ts יוצרים תזכורות ואירועי Push | לבדוק יצירה, שינוי, ביטול והמרה בשרת השני, כולל תזכורת מעודכנת ומניעת כפילות. |
| הודעות | communicationQueue.ts משתמש בתור מרכזי; communicationRunner.ts בודק עבודה ב-Registry | לבדוק מעבר מה-Registry ל-Tenant הנכון, outbox, מכסות, תוצאות ספק ו-retry. |
| Push | pushService.ts משלב Registry ו-withTenant; pushRecovery.ts סורק מיפויים | לבדוק enqueue, dispatch ו-recovery לאחר restart או מעבר שרת. |
| מדיה | mediaCleanup.ts סורק מיפויי Registry ומשתמש ב-withTenant | לבדוק העלאה, החלפה, ניקוי ומחיקה בלי שינוי מיקום המדיה במסגרת מעבר DB. |
| Google Calendar | routes/googleCalendar.ts ו-googleCalendarService.ts משתמשים ב-withTenant | לבדוק חיבור, sync, עדכון וביטול; שירות ה-worker שנצפה ב-Railway מושהה, לכן בדיקת ריצה עדיין נדרשת. |
| ניקויים | crmCommunicationRunner.ts מתזמן ניקוי; mediaCleanup ו-Push recovery תלויים ב-Registry | לבדוק כל runner מול שני שרתים, עסק מושבת, כשל שרת ו-restart. |

### תנאי קבלה נוספים להצלבה
- לכל מסלול יש לזהות בנפרד את פעולות Registry ואת פעולות Tenant; שימוש ב-withTenant כשלעצמו אינו הוכחה לתמיכה בריבוי שרתים.
- להוסיף בדיקות משולבות לפעולה עסקית שיוצרת גם הודעה, Push, תזכורת או משימת סנכרון; לא להסתפק בבדיקת CRUD בודדת.
- לבדוק שפעולה שנוצרה לפני העברה ומעובדת אחריה נפתרת לפי המיפוי העדכני, תוך שמירת idempotency.
- יש להשלים מעבר פרטני על יתר נקודות החיבור הישיר, scripts ו-workflows ולתעד לכל אחת ממצא ותוצאת בדיקה. אין לסמן כיסוי מלא על סמך חיפוש טקסט בלבד.
- פיתוח עתידי יוסיף תרחישים למטריצה לפני מיזוג, ולא יעקוף את שכבת הניתוב המשותפת.


## 14. הצלבת scripts ו-workflows מול main

נבדקה רשימת backend/scripts וכל 15 קובצי .github/workflows ב-main (אותה נקודת ייחוס בסעיף 13). ממצאים סטטיים בלבד; לא הורצו scripts או workflows.

| רכיב | ממצא | התאמה נדרשת |
|---|---|---|
| migrate-tenant-schemas.ts | בונה URL לכל Tenant מתוך DATABASE_ADMIN_URL | לבחור פרופיל admin לפי server_id; preflight ודוח לכל שרת ועסק. |
| migrate-platform-registry.ts | דורש כיום host/port זהים ל-Registry ול-Tenant admin | להפריד את הדרישה בהתאם למודל החדש ולשמר אישור גיבוי. |
| migrate-tenants-to-databases.ts | כלי legacy שיוצר מסדים ומיפויים | לא להשתמש בו ככלי transfer; להתאים לשרת יעד מפורש או להשבית הפעלה עד התאמה. |
| cleanup-expired-crm.ts | בונה כתובת Tenant מתוך APP_DATABASE_URL | לבחור שרת לפי mapping; לשמר לוחות זמנים, retention ובידוד כשל. |
| backfill-customer-pii-indexes.ts | בונה כתובת Tenant מתוך Registry URL | להתאים resolver לכל שרת ולשמר בדיקות מקדימות. |
| grant-lead-delete.ts | משתמש ב-DATABASE_ADMIN_URL יחיד | לבחור admin לפי שרת העסק; לא לשנות הרשאות בשרת אחר. |
| bootstrap-superadmin.ts, issue-token.ts | משתמשים ב-Registry | לשמר bootstrap עצמאי ולוודא שאינם תלויים בשרת Tenant. |
| process-communication-relay.ts, process-push-outbox.ts, sync-google-calendar.ts | מפעילים שירותי עיבוד קיימים | לבדוק את השירותים הנקראים ואת כל שרתי ה-Tenant, לא רק את הסקריפט. |
| generate-web-push-keys.ts | יצירת מפתחות | אין שינוי עסקי מתוכנן; לא להריץ כחלק מהסקירה. |

### Workflows

- platform-registry-migrations ו-tenant-schema-migrations הם מסלולי הפעלה ידניים נפרדים. יש להתאים secrets/config, preflight, דוחות ואישור גיבוי; לא להפעיל במסגרת הסקירה.
- platform-registry-migration הוא workflow בדיקה נפרד (singular), ולא מסלול המיגרציה הידני לייצור.
- business-lifecycle-integration ו-crm-postgres-integration משתמשים כיום בשירות PostgreSQL בדיקה אחד כל אחד. נדרש להוסיף תרחיש Registry ושני שרתי Tenant עצמאיים, כולל כשל של אחד מהם.
- tenant-communication-migration, tenant-buffer-migration, tenant-contact-flow-migration, tenant-customer-reviews-migration, tenant-service-contact-modes, tenant-web-push-migration בודקים מיגרציות ספציפיות עם fixtures. יש לשמר את הבדיקות הקיימות ולהוסיף בדיקות routing נפרדות; בדיקת SQL לבדה אינה הוכחת multi-server.
- ci, backend-build, web-build, platform-accessibility: לשמר בדיקות build/lint ונגישות; להוסיף בדיקות חוזה התשתית ב-CI בלי לחבר לייצור.
- יש לבדוק בכל workflow את תנאי ההפעלה, יעד הסודות, מניעת הרצה מקבילה והפרדה בין preview, test ו-production לפני שינויו.

### מסקנת ההצלבה

נמצאו תלות ישירה בכתובת שרת יחיד בסקריפטים ומגבלת same-host במיגרציית Registry. אלה נקודות מימוש מפורשות, לא תקלות שתוקנו כעת. כל שינוי עתידי חייב לעבור גם על scripts ו-workflows ולא רק על API. עדיין נדרש אימות פרטני של מסלולי כשל, תלויות עקיפות ובדיקות ריצה בסביבה מבודדת.


## 15. מסלולי כשל בהקמת עסק — הצלבה פרטנית

מקור: backend/src/provisioning.ts, provisionBusinessForOwner, ב-main. סקירה סטטית בלבד.

- כיום חיבור היצירה והחיבור למסד החדש נגזרים מ-DATABASE_ADMIN_URL יחיד. יש לבחור יעד פעם אחת בתחילת ההקמה ולשמר server_id לאורך כל השלבים, גם אם ברירת המחדל משתנה במקביל.
- מסלול catch מנסה DROP DATABASE גם כאשר CREATE DATABASE הסתיים בכשל תקשורת ותוצאתו אינה ידועה. יש לשמר את שרת היעד המקורי ולוודא בעלות על המשאב לפני ניקוי.
- אם הניקוי נכשל, הקוד משמר כיום tenant_id ו-database_name ומשאיר את העסק suspended. במודל החדש חובה לשמר גם server_id וסטטוס התאוששות, ולבדוק שהמיפוי נשמר גם כאשר כתיבת Registry נכשלת.
- במקרה של כשל בתהליך השלמת ההקמה או בתוצאת COMMIT לא ודאית, יש לבדוק את מצב ה-Registry בפועל לפני פעולת ניקוי הרסנית. אין להניח שחריגה מקומית מוכיחה שה-commit לא בוצע.
- יש להצליב גם את מסלול ההקמה הידני ב-Admin וליישם חוזה זהה בשני המסלולים.

### תרחישי קבלה נדרשים
1. כשל לפני יצירת מסד; כשל לאחר CREATE DATABASE; כשל במהלך schema או migrations; כשל לפני ואחרי commit.
2. שינוי default במהלך הקמה; כשל שרת B כאשר A זמין; כשל Registry בעת שמירת מידע להתאוששות.
3. ניקוי נכשל ולאחר מכן recovery: אין פגיעה בעסק אחר, אין מעבר אוטומטי לשרת אחר, ואין הפעלה של עסק חלקי.
4. יש לתעד מצב Registry ומצב Tenant בכל שלב ולבדוק ניסיונות חוזרים ללא כפילות.

לא הורצו פעולות, לא שונה קוד ולא בוצע תיקון בפועל. אלה דרישות תכנון ובדיקות שטרם אומתו בריצה.


## 16. חוזה resolver, מיפוי Registry ומחיקת עסק

הצלבה סטטית מול:
- backend/src/db.ts
- backend/src/tenant.ts
- backend/migrations/000_tenant_registry.sql
- backend/src/routes/admin.ts (יצירה ידנית ומחיקה מאושרת)

### ממצאים

1. טבלת app.tenant_databases מכילה כיום tenant_id ו-database_name בלבד. אין server_id או הפניה לרשומת שרת מנוהלת.
2. poolForTenant מאחזר database_name בלבד, ו-connectionStringForDatabase בונה את החיבור מתוך APP_DATABASE_URL. לכן כל Tenant מנותב כיום לאותו PostgreSQL endpoint.
3. tenantPools ממופה לפי databaseName בלבד. לאחר הוספת כמה שרתים, מפתח המטמון חייב לכלול מזהה שרת יציב יחד עם database_name; שינוי endpoint/credentials מחייב גם מדיניות invalidation וסגירת pools בטוחה.
4. בדיקת תקינות המיפוי הנוכחית משווה database_name לתבנית הנגזרת מ-tenant_id. בדיקה זו טובה נגד הפניה למסד של עסק אחר, אך אינה מאמתת שהשרת שייך לרשומת שרת פעילה ומאושרת. יש לשמר את בדיקת הבעלות ולהוסיף אימות server_id ומצב השרת.
5. tenant.ts פותר slug, domain ו-token מול Registry בלבד ומעביר tenantId ל-withTenant. זהו גבול הפרדה נכון לשימור: resolver הציבורי נשאר Registry-first, ורק שכבת withTenant פותרת את יעד ה-Tenant.
6. נתיב יצירת עסק ידני ב-routes/admin.ts מקים מסד דרך DATABASE_ADMIN_URL יחיד, שומר mapping, ומפעיל את העסק דרך עדכוני סטטוס נפרדים. הוא חייב לקבל server target מפורש מהגדרת ברירת המחדל בעת תחילת הפעולה, ולשמר אותו בכל שלבי ה-provisioning וה-compensation.
7. מחיקת עסק מאושרת שומרת כיום database_name בלבד בבקשת המחיקה, בודקת pg_database מול חיבור Registry, מתחברת ל-Tenant ובסוף מבצעת DROP דרך DATABASE_ADMIN_URL יחיד. במודל רב-שרתים כל שלוש הפעולות חייבות להשתמש בשרת ששויך לעסק; בדיקת קיום מסד בשרת Registry אינה תקפה כאשר ה-Tenant נמצא בשרת אחר.
8. יש לשמר את מנגנוני ההגנה הקיימים במחיקה: אישור גיבוי, advisory lock, בדיקת הודעות/שריונות פתוחים, איסוף מדיה, ביטול OAuth, manifest לפני מחיקה ורישום audit. הרחבת מיקום המסד אינה סיבה לעקוף או להחליש אותם.
9. בקשת מחיקה חייבת לשמור snapshot של server_id לצד database_name לפני תחילת הפעולות ההרסניות. אם העסק הועבר לאחר פתיחת בקשת המחיקה, יש להגדיר במפורש אם המחיקה פועלת על המיקום הנוכחי בלבד או עוצרת ודורשת רענון manifest; אין להשתמש ב-default החדש.

### תנאי קבלה

- שני עסקים בעלי אותו database_name בשני שרתי PostgreSQL שונים אינם חולקים pool.
- שינוי default אינו משנה יעד של עסק קיים, provisioning שכבר החל או בקשת מחיקה שכבר אושרה.
- שרת Tenant לא זמין: פעולות העסק נכשלות באופן סגור; אין ניסיון בשרת אחר ואין fallback ל-Registry.
- מחיקה בשרת B כאשר Registry בשרת A בודקת קיום, קוראת נתוני Tenant ומוחקת רק בשרת B.
- העברה בזמן בקשת מחיקה/בזמן provisioning נעצרת או מתואמת באמצעות lock/version check, ללא שימוש ביעד מיושן.
- בדיקות resolver מכסות slug, custom domain ו-management token ומוודאות שכולם מגיעים לאותו tenantId ולשרת הנכון.

לא בוצעו שינויים בקוד או במסדי נתונים. הממצאים הם תכנון נדרש; כל תרחישי הקבלה עדיין דורשים מימוש והרצה.


## 17. סקריפטי מיגרציה, workers ותהליכי רקע — תלות במיקום Tenant

הצלבה סטטית מול:
- backend/scripts/migrate-tenants-to-databases.ts
- backend/scripts/migrate-tenant-schemas.ts
- backend/src/db.ts
- backend/src/communicationQueue.ts

### ממצאים

1. migrate-tenant-schemas.ts קורא tenant_id,database_name מה-Registry, אך מתחבר לכל Tenant באמצעות DATABASE_ADMIN_URL יחיד. גם preflight וגם apply/postflight חייבים לפתור server_id לכל Tenant ולהתחבר לשרת המתאים. יש לשמר את עקרון ה-preflight הגלובלי: לא להתחיל להחיל migrations לפני שכל היעדים נבדקו.
2. migrate-tenants-to-databases.ts הוא סקריפט העברת נתונים היסטורי שמניח שרת admin יחיד, מדלג על עסקים שכבר ממופים, ומבצע CREATE/DROP באותו שרת. אין להרחיב אותו אוטומטית למעבר בין שרתים בלי workflow ייעודי, snapshot/verification, נעילה, מעבר מיפוי אטומי ויכולת rollback.
3. סקריפט העברת הנתונים הנוכחי מעתיק רשומות מטבלאות מוגדרות בסדר FK, אך אינו מהווה מנגנון מלא להעברת Tenant קיים בין שרתי PostgreSQL. מעבר כזה חייב לכלול את כל סכמת Tenant, נתונים, sequences, extensions/roles/grants, migration ledger, אינדקסים, RLS, triggers, פונקציות, נתוני קבצים/אחסון ותלויות חיצוניות; נדרשת השוואת ספירות/בדיקות שלמות לפני cutover.
4. db.ts הוא נקודת הניתוב המשותפת ל-withTenant. תהליכי רקע המשתמשים ב-withTenant (לרבות relay של Outbox) ירוויחו מניתוב לפי המיפוי העדכני ב-Registry, אך יש לבדוק התנהגות בזמן מעבר: בקשות שכבר מחזיקות pool/transaction לשרת הישן יכולות להמשיך עד סיום. לכן cutover דורש השהיית כניסת עבודות חדשות, drain של transactions/jobs, החלפת mapping ו-version check, ואז פתיחת התנועה.
5. מפתח tenantPools הנוכחי הוא database_name בלבד. במודל החדש יש להשתמש ב-(server_id,database_name, connection_generation או endpoint_version). לאחר cutover יש לנקז ולסגור pools ישנים באופן מתואם; אין לסגור pool פעיל באמצע transaction.
6. Relay התקשורת שומר ב-Registry הפניה tenant_id/communication_id, והנתונים עצמם נשארים ב-Outbox המקומי. זהו פיצול נכון שיש לשמר. Worker מרכזי שמבקש לעבד Tenant חייב לפתור בכל פעם את מיקומו הנוכחי דרך resolver יחיד, ולא לשמור connection string ישן בתוך queue/wakeup.
7. יש להבחין בין תור מרכזי לבין עבודת Tenant מקומית: מיקום התור המרכזי נקבע לפי Registry; מיקום Outbox/appointments/CRM נקבע לפי tenant_id -> server_id. העברת Tenant אינה מעבירה את רשומות התור המרכזי, אך חייבת לשמר את הקישור וה-idempotency מול ה-Outbox.
8. כל workflow של migrations/backup/restore/maintenance חייב לקבל רשימת יעדים מ-Registry ולבצע פעולה בשרת של כל Tenant, ולא להניח ש-DATABASE_ADMIN_URL יחיד מספיק. Credentials לא יישמרו ב-tenant mapping; ה-Registry ישמור server_id, והסודות ינוהלו בנפרד.

### חוזה מעבר Tenant בין שרתים (נדרש לפני מימוש)

1. Acquire tenant-scoped migration lock/version; לסמן Tenant כ-migrating ולהפסיק זמנית פעולות כתיבה/dispatch.
2. Drain בקשות פעילות, transactions, workers, scheduled jobs ו-relay מקומי; להגדיר timeout והתנהגות אם drain לא הושלם.
3. ליצור יעד בשרת החדש באמצעות provisioning מאובטח והרצת schema/migrations באותה גרסה.
4. להעתיק snapshot עקבי של כל הנתונים והאובייקטים; לשמור mapping ישן פעיל עד שהיעד עבר אימות.
5. לבצע validation: סכמות וגרסאות migration, ספירות/סכומים, constraints, indexes, sequences, RLS, grants, extensions, triggers, פונקציות, קבצים ו-reference integrity.
6. לבצע cutover קצר ומבוקר: עדכון Registry אטומי ל-server_id החדש עם generation חדש; אין שלב שבו mapping חסר או מצביע ליעד חלקי.
7. לרענן/לנקז pools ישנים, לחדש workers ולוודא שכל פעולות הקריאה/כתיבה פונות ליעד החדש.
8. לשמור מקור ישן במצב read-only/מבודד לתקופת rollback מוגדרת. rollback מחייב עצירת כתיבות ביעד החדש וסנכרון/הכרעה של כל כתיבה שבוצעה מאז cutover; אין להחזיר mapping בלבד וליצור אובדן נתונים.
9. למחוק את המקור רק לאחר חלון אימות ואישור מפורש, וגיבוי שנבדק.

### תנאי קבלה

- כל migration preflight/apply/postflight פועל מול השרת הנכון לכל Tenant.
- worker שנכנס לפני cutover אינו כותב לשרת הישן לאחר שה-cutover הושלם; או שהוא נכלל במנגנון drain/lease שמונע זאת.
- worker שמופעל מחדש אחרי cutover פותר מיקום חדש מה-Registry.
- wakeup/queue מכילים מזהי Tenant ו-message בלבד, לא כתובת שרת/מסד שעלולה להתיישן.
- שני תהליכי מעבר מקבילים לאותו Tenant נחסמים; מעברים לעסקים שונים יכולים להתבצע בנפרד תחת מגבלות עומס.
- rollback מוכיח שמירת כתיבות ולא רק החזרת connection string.
- אין להריץ migrations או maintenance על שרת שאינו תואם למיפוי Registry המאומת.

לא שונו קוד, workflows, secrets או מסדי נתונים. סעיף זה מתעד פערים ותנאי תכנון; נדרש מימוש ובדיקות ייעודיים.


## 18. גיבוי ושחזור, health checks ובידוד תקלות בין שרתי PostgreSQL

### ממצאי סקירת המצב הקיים

1. בסריקת עץ המאגר ב-branch `main` לא נמצאו סקריפטים או workflows ייעודיים ליצירת גיבוי PostgreSQL, לייצוא Tenant, לשחזור Registry/Tenant או לאימות שחזור. בבדיקת Railway לקריאה בלבד שתועדה בסעיף 3 נצפה גיבוי ידני יחיד למסד הראשי מתאריך 13.12.2026, ללא PITR וללא schedule; בשרת PostgreSQL הנוסף לא נצפה גיבוי. לכן יש גיבוי ידני נקודתי שנצפה, אך אין מדיניות גיבוי מחזורית או הוכחת restore. אין להסיק מהיעדר workflow במאגר שאין פעולות גיבוי ידניות/ספקיות מחוץ לקוד.
2. workflows של Registry ושל Tenant migrations מבקשים אישור ידני `backup_confirmed` / `TENANT_MIGRATION_BACKUP_CONFIRMED`. האישור הוא משתנה קלט/secret בלבד; ה-workflow אינו יוצר backup, אינו בודק מזהה backup, אינו מוודא גיל/שלמות, ואינו מבצע restore test. קיימת גם אפשרות חריגה מפורשת להמשיך ללא גיבוי, עם אישור נפרד. יש לשמר את מנגנון האישור החריג אך להפרידו בבירור מאימות גיבוי אמיתי.
3. `backend/src/server.ts` חושף `GET /health` שמחזיר `{ ok: true }` ללא בדיקת Registry או Tenant DB. זהו לכל היותר liveness בסיסי, ולא readiness או בדיקת תקינות של שרתי הנתונים.
4. `backend/src/config.ts` מגדיר `APP_DATABASE_URL` יחיד ו-`DATABASE_SSL` גלובלי; `SUPERADMIN_DATABASE_URL` ו-`DATABASE_ADMIN_URL` הם משתנים אופציונליים לתהליכים ייעודיים. אין כרגע מודל runtime של endpoints/credentials נפרדים לפי server_id.
5. `backend/src/db.ts` יוצר Registry pool יחיד מ-`APP_DATABASE_URL`, ובונה Tenant connection string על ידי החלפת שם המסד באותו URL. לכן כל ה-Tenant DBs נמצאים בפועל באותו host/credential/SSL configuration. שגיאות pool נרשמות ללוג; אין health state נפרד לכל שרת, circuit breaker, או מדיניות בידוד/הגבלת עומס לפי שרת.
6. `tenantPools` מוגבל ל-100 pools ובכל Tenant pool יש עד 2 connections, אך המפתח הוא database_name בלבד. במודל מרובה שרתים יש להחיל את מגבלת pool וה-eviction לפי זהות endpoint מלאה, ולא לאפשר ששני שרתים עם אותו database_name ישתפו pool.
7. `backend/scripts/migrate-tenant-schemas.ts` קורא את tenant_id/database_name מה-Registry ומתחבר לכל Tenant דרך DATABASE_ADMIN_URL יחיד. גם preflight וגם apply/postflight חייבים להשתמש ב-server_id ולפתור credentials דרך שכבת server catalog. ה-workflow הנוכחי מקבל שני secrets גלובליים בלבד.
8. Communication runner משתמש ב-Registry המרכזי לבדיקת התור ולהפעלת API באמצעות HTTP; הוא אינו פותח Tenant DBs בעצמו. זהו גבול טוב לשימור: ה-Registry וה-queue המרכזי יכולים להישאר זמינים גם כאשר שרת Tenant מסוים אינו זמין, אך פעולות Tenant התלויות באותו שרת ייכשלו באופן ממוקד ויידחו/יטופלו מחדש לפי סוג העבודה.
9. אין במאגר workflow ייעודי לניטור זמינות של כל שרתי PostgreSQL או endpoint אדמיניסטרטיבי שמציג server-level health. בדיקת `/health` הקיימת אינה יכולה לזהות Registry outage או Tenant server outage.

### דרישות תכנון לגיבוי ושחזור במודל מרובה שרתים

1. לכל שרת PostgreSQL יש להגדיר מדיניות backup משלו: תדירות, retention, הצפנה, מיקום/ספק אחסון, RPO ו-RTO, הרשאות, בעלות תפעולית והתראה על כשל.
2. לכל גיבוי יש לשמור metadata שניתן לאמת: server_id, database_name או Registry scope, זמן יצירה, מזהה ספק, סוג גיבוי, נקודת שחזור/PITR אם קיימת, מצב השלמה, checksum/אימות ספק וגרסת schema/migration רלוונטית. אין לשמור credentials בתוך metadata.
3. יש להבחין בין גיבוי של Registry לבין גיבוי Tenant. גיבוי Registry חייב לכלול את מיפויי server_id, גרסאות/דורות mapping, server catalog והפניות credentials, אך לא את הסודות עצמם. יש לתכנן התאמה בין נקודת הזמן של Registry לבין הגיבויים של Tenant DBs כדי לא ליצור mapping למסד שלא ניתן לשחזר.
4. יש להגדיר restore workflow נפרד ל-Registry ול-Tenant, עם יעד שחזור מפורש ומבודד. שחזור לא ידרוס production כברירת מחדל ולא יפרסם mapping פעיל לפני בדיקות תקינות.
5. הצלחת backup אינה מוכיחה יכולת שחזור. יש לבצע restore drills תקופתיים לסביבת בדיקה מבודדת, לבדוק חיבור, schema/migration ledger, constraints, indexes, RLS/grants, נתונים חיוניים ויכולת האפליקציה לעבוד מול היעד המשוחזר.
6. לפני migration workflow יש לאמת backup מתאים לשרת ולמסד הספציפיים שנכללים בריצה, ולא להסתפק בדגל כללי. אם backup verification אינו זמין אוטומטית, יש לתעד אישור ידני מפורש עם backup identifier, timestamp, scope ותוצאת restore drill/בדיקת ספק.
7. מעבר בין ספקים מחייב שגם גיבוי ושחזור יהיו provider-neutral. אין להסתמך על פקודת Railway או על יכולת proprietary יחידה כחוזה היחיד; אפשר להשתמש ב-adapters לספקים שונים מאחורי ממשק אחיד.

### דרישות health, ניטור ובידוד תקלות

1. להפריד בין liveness של תהליך לבין readiness של שירות:
   - liveness: התהליך חי ומסוגל לענות.
   - readiness: Registry זמין, סכמת Registry הנדרשת קיימת, והאפליקציה יכולה לקבל עבודה.
   - Tenant server health: מצב נפרד לכל שרת, בלי לדרוש שכל שרתי ה-Tenant יהיו זמינים כדי שה-API כולו ייחשב ready.
2. להוסיף בדיקת חיבור קלה לכל server endpoint ול-Registry, עם timeout קצר, סטטוס last_success/last_failure, latency וקוד שגיאה מנורמל. אין לחשוף כתובות connection string, שמות משתמש, credentials או פרטי לקוחות ב-health API ציבורי.
3. להציג ב-Platform Admin מצב לכל שרת: enabled/disabled, reachable/unreachable/degraded, זמן בדיקה אחרון, latency, מספר מסדים/עסקים משויכים ומצב pool/connection pressure. מידע מפורט והרצת פעולות יוגבלו למנהלים מורשים ויירשמו ב-audit log.
4. כשל בשרת Tenant אחד לא יגרום ל-fallback לשרת אחר ולא יפגע בגישה למסדי Tenant בשרתים אחרים. יש להחזיר שגיאה זמנית ממוקדת, לתעד server_id, ולהשתמש ב-retry מוגבל וב-backoff רק לפעולות בטוחות/idempotent.
5. Registry הוא dependency מרכזי: אם הוא אינו זמין, אין אפשרות לפתור מיפוי Tenant באופן אמין. יש להיכשל סגור עבור פעולות Tenant ולא להשתמש ב-cache ישן או ב-default server כתחליף. יש לנטר Registry בנפרד ולהגדיר התראה בעדיפות גבוהה.
6. יש להוסיף הגנות עומס לפי שרת: connection limits, pool budgets, bounded retries, circuit breaker/temporarily unhealthy state, queue backpressure ו-recovery probing. כשל של שרת אחד לא צריך לגרום ל-retry storm או למיצוי חיבורים בשרתים אחרים.
7. כל מדד/לוג צריך לכלול server_id ו-tenant_id רק כאשר הדבר בטוח ונחוץ; להימנע מ-PII ו-connection strings. יש להגדיר alerts על כשלי חיבור, עלייה ב-latency, pool exhaustion, replication/backup lag וכשלי backup/restore.
8. health check אינו אמור לנסות לבצע write במסדי Tenant או ליצור תנועה כבדה. בדיקות כתיבה/קריאה עמוקות יבוצעו ב-synthetic test מבודד ובתדירות מבוקרת.

### השלכות על מימוש עתידי ותנאי קבלה

- Server catalog יכיל endpoint identity ו-reference ל-secret נפרד; Registry mapping יקשר Tenant ל-server_id ול-database_name ול-generation.
- שכבת connection factory תפתור credentials ו-SSL לפי server_id ותנהל pools לפי (server_id, database_name, generation), עם מגבלות משאבים לכל שרת.
- workflow של tenant migrations, backup, restore ו-maintenance יקבל scope מפורש ויפתור את השרת של כל Tenant מה-Registry; לא יהיה שימוש ב-DATABASE_ADMIN_URL יחיד עבור כלל ה-Tenants.
- תהליך גיבוי/שחזור יתמוך ב-Registry בנפרד, ב-Tenant יחיד ובאצווה מבוקרת; יפיק audit trail ויאמת את היעד לפני כל שינוי.
- בדיקת כשל יזומה: להפיל/לחסום זמנית שרת Tenant אחד ולוודא שעסקים עליו מקבלים כשל מבוקר, עסקים בשרתים אחרים ממשיכים לפעול, וה-Registry/queue המרכזיים נשארים עצמאיים.
- בדיקת Registry outage: לוודא שאין שימוש ב-mapping ישן/ברירת מחדל ושפעולות Tenant נכשלות סגור; לאחר התאוששות, routing חוזר לעבוד בלי mapping שגוי.
- בדיקות backup/restore יכללו שחזור לשרת אחר/ספק אחר, כדי להוכיח ניידות ולא רק שחזור בתוך אותו ספק.
- אין להגדיר migration כ-"backup verified" אלא אם קיים evidence מזוהה לגיבוי בר-שחזור עבור ה-scope המדויק של הריצה, או שהופעלה חריגת no-backup מפורשת ומתועדת.

### מסקנה

הקוד הנוכחי כולל liveness בסיסי, retry מוגבל לחלק מחיבורי PostgreSQL, והפרדה לוגית טובה בין Registry queue לבין Tenant work. עם זאת, אין עדיין שכבת ניהול רב-שרתית, ניטור ברמת שרת, health/readiness מלא, או תהליך גיבוי/שחזור שניתן לאמת מתוך המאגר. אלה דרישות תשתית מהותיות לפני הפעלת Tenant DBs על שרתים שונים; אין להסיק מהיעדרם במאגר שאין גיבויים שמסופקים מחוץ לקוד.

לא שונו קוד, workflows, secrets או מסדי נתונים. סעיף זה מתעד ממצאים ודרישות תכנון בלבד.


## 19. אחסון מדיה וקבצים — ניידות בין ספקים והפרדה משרת PostgreSQL

### ממצאי סקירת המצב הקיים

1. `backend/src/storage.ts` כבר מגדיר ממשק `Storage` עם פעולות `put/get/remove`, ומימושים ל-S3-compatible object storage ול-disk מקומי. זו נקודת הפשטה טובה לשימור, אך בחירת driver נעשית פעם אחת בזמן עליית התהליך לפי `STORAGE_DRIVER`; אין כרגע ניהול של מספר storage providers או buckets במקביל.
2. מימוש S3 משתמש ב-`S3Client` עם endpoint, region, bucket ו-access keys מתוך environment variables גלובליים. אין catalog של storage targets, אין credential reference לפי מזהה, ואין שיוך storage target לעסק. לכן החלפת ספק אפשרית ברמת configuration מסוימת, אך לא ניתן כיום להעביר עסקים/קבצים בין כמה ספקים באופן מנוהל.
3. מימוש disk מקומי כותב תחת `LOCAL_STORAGE_DIR`. הוא תלוי בנפח filesystem שמחובר לתהליך/שרת, ולכן אינו פתרון ניידות או HA בפני עצמו. יש להגדיר במפורש אם local storage מיועד רק לפיתוח/בדיקות או שיש לו גיבוי, persistence ויכולת שיתוף בין replicas בסביבת production.
4. מפתחות אובייקטים כוללים tenant_id: `<tenant_id>/<asset_id>.jpg` וכן וריאנט OG. זהו naming scheme טוב לשמירת namespace עסקי, ויש לשמר אותו בעת מעבר ספק. אין להסיק מכך שהאובייקטים עצמם נמצאים באותו שרת או באותו מסד של העסק.
5. נתוני המדיה ומפתחות האחסון מנוהלים בטבלת `media_assets` בתוך Tenant DB; מחיקת קבצים נעשית דרך `mediaCleanup.ts` לאחר סימון `deleted_at`. תהליך הניקוי קורא את רשימת ה-Tenants מה-Registry, עובר עליהם דרך `withTenant`, ומוחק אובייקטים מה-storage driver הגלובלי. לכן מעבר Tenant בין שרתי DB אינו מעביר אוטומטית את קובצי המדיה, והעברת storage provider חייבת לשמר התאמה בין רשומות המדיה למפתחות הקבצים.
6. תהליך הניקוי שומר את רשומות המעקב כאשר מחיקת storage נכשלת, ומבצע מחיקה סופית של הרשומה רק לאחר שה-storage אישר את המחיקה. יש לשמר התנהגות זו ואת ה-idempotency בעת הוספת adapters או מעבר בין ספקים.
7. נתיב `GET /media/:tenantId/:file` קורא מה-storage הגלובלי לפי tenant prefix ומגיש תמונות עם cache ארוך ו-immutable. מעבר ספק חייב לשמר URL/נתיב ציבורי יציב או לכלול redirect/compatibility layer; אין לשנות את מפתחות האובייקטים באופן שמנתק תמונות שכבר פורסמו.
8. אין במאגר כלי ייעודי לסריקת inventory של אובייקטים, העתקת bucket, אימות checksum בין מקור ליעד, dual-read/dual-write או cutover/rollback של storage provider.

### דרישות תכנון לניידות Storage

1. להוסיף Storage catalog נפרד מ-PostgreSQL server catalog. כל storage target יקבל מזהה יציב, provider/driver, endpoint, region, bucket/container, מצב enabled, מאפייני capabilities ו-reference ל-secret. אין לשמור access keys ב-Registry mapping או בנתוני Tenant.
2. להגדיר בחירה ברמת מערכת או ברמת Tenant רק אם קיימת דרישה עסקית אמיתית ל-storage שונה לעסקים שונים. ברירת המחדל ל-storage חדש תשפיע על העלאות חדשות בלבד; שינוי default לא יזיז קבצים קיימים. שיוך עסק ל-storage target צריך להיות מפורש וניתן לביקורת.
3. להרחיב את שכבת Storage כך שתוכל לקבל storage target context לפי Tenant, או לקבל provider instance דרך resolver. אין להסתמך על משתני סביבה גלובליים בלבד כאשר מספר targets פעילים במקביל.
4. לשמר tenant prefix במפתחות, להגדיר policy של encryption at rest/in transit, ACL/public access, content type, checksum, retention ו-versioning לפי היכולות של כל ספק. יש לתעד אילו capabilities נדרשות מכל adapter.
5. לבנות כלי inventory ומעבר: לסרוק את כל רשומות `media_assets` ואת המפתחות הפעילים, להשוות מול האובייקטים בפועל, להעתיק מקור ליעד, לאמת גודל/checksum/content type, ולייצר דו"ח של missing/orphaned/duplicate objects.
6. בזמן מעבר storage יש להשתמש ב-state machine מפורש: source פעיל, יעד בהעתקה, validation, cutover, תקופת rollback, ואז cleanup. עד cutover כל קריאה תמשיך לעבוד מהמקור; אחרי cutover יש לוודא שכל האובייקטים קיימים ביעד. rollback דורש להבטיח שכל העלאות/מחיקות שנעשו מאז cutover משתקפות במקור או ניתנות לשחזור.
7. יש להגדיר מדיניות dual-write או change journal עבור העלאות/מחיקות בזמן העתקה, כדי שלא ייווצרו קבצים חסרים או resurrected files. אין לבצע מעבר על ידי שינוי bucket בלבד כאשר יש אובייקטים קיימים.
8. יש לשמור URL ציבורי יציב דרך MEDIA_BASE_URL או CDN/domain layer. שינוי provider פנימי לא אמור לחייב שינוי בכל רשומת מוצר/אתר או לשבור cache URLs.
9. גיבוי PostgreSQL וגיבוי Object Storage הם שני scopes שונים. Restore של Tenant DB בלי שחזור/זמינות של האובייקטים שאליהם הוא מפנה אינו restore מלא של העסק. יש לבדוק התאמה בין snapshot DB לבין snapshot/version של storage.
10. מחיקת עסק חייבת להמשיך למחוק את כל האובייקטים מכל storage target שאליו העסק שויך, ורק לאחר הצלחה מאומתת להסיר את מסד הנתונים/המיפוי. במקרה של כשל partial deletion יש לשמר manifest ויכולת retry, ולא לאבד את המידע על ה-storage target או bucket המקורי.

### תנאי קבלה

- אפשר להפעיל לפחות שני storage targets שונים במקביל, ולנתב העלאה/קריאה/מחיקה ל-target הנכון לפי מיפוי מפורש.
- כשל ב-storage target אחד לא גורם למחיקה או קריאה מ-target אחר כברירת מחדל; אין fallback שקט שעלול להציג קובץ של Tenant אחר או להסתיר כשל.
- מעבר storage כולל inventory, checksum validation, מעקב אחרי שינויים בזמן העתקה, cutover, rollback ו-audit log.
- Restore מלא של עסק כולל Tenant DB, Registry mapping, object storage וקישורים חיצוניים רלוונטיים.
- מחיקת Tenant ושגרת media cleanup פועלות מול storage target של אותו Tenant גם לאחר שינוי default או מעבר ספק.
- URL ציבורי נשאר יציב או שמוגדרת תאימות מפורשת לכתובות ישנות.

### מסקנה

ל-BTime קיימת התחלה טובה של abstraction לאחסון קבצים, אך המימוש הנוכחי הוא storage driver גלובלי יחיד ולא מערכת multi-provider. ניידות backend עתידית מחייבת להתייחס ל-Object Storage כרכיב תשתית עצמאי עם catalog, credential references, שיוך Tenant, תהליך migration ו-restore משלו. העברת PostgreSQL בלבד אינה מעבירה את המדיה.

לא שונו קוד, workflows, secrets או מסדי נתונים. סעיף זה מתעד ממצאים ודרישות תכנון בלבד.


## 20. Backend portability, identity, OAuth, secrets and public URLs

### ממצאי סקירת המצב הקיים

1. `backend/src/config.ts` מרכז את הגדרות ה-Backend ב-environment variables. קיימים כיום משתנים גלובליים ל-Registry ול-Tenant DB (`APP_DATABASE_URL`, `SUPERADMIN_DATABASE_URL`, `DATABASE_ADMIN_URL`) וכן מפתחות הצפנה, OAuth, email, push ו-storage. אין שכבת secret manager abstraction או versioned configuration catalog בתוך המאגר.
2. `backend/src/routes/auth.ts` מנהל sessions בטבלאות Registry (`platform_sessions`) ושומר בדפדפן cookie בשם `btime_session` עם HttpOnly, SameSite=Lax ו-Secure ב-production. ה-cookie אינו מוגדר עם Domain מפורש ולכן הוא host-only. מעבר דומיין של הפלטפורמה עלול לדרוש התחברות מחדש; העברת Backend תוך שמירת אותו origin יכולה לשמר sessions כל עוד Registry, cookie settings ו-session records נשמרים.
3. ה-session token עצמו אינו נשמר ב-Registry כטקסט גלוי אלא hash שלו. עם זאת, טבלת sessions ב-Registry היא מקור האמת לאימות. אם Registry משוחזר מנקודת זמן שונה או לא מועבר באופן עקבי, sessions יכולים להתבטל או להופיע כלא תקפים. יש להתייחס ל-session continuity כדרישת migration נפרדת ולא להניח שהיא מובטחת רק משמירת ה-cookie.
4. כתובות verify-email, password-reset, public business, management links וכתובות דומות נבנות באמצעות `PUBLIC_BASE_URL`. שינוי ערך זה משנה קישורים חדשים, אך קישורים שכבר נשלחו נשארים תלויים בדומיין הישן. יש לשמר redirect/alias בדומיין הישן למשך תקופת תאימות מתאימה, או להגדיר מדיניות תפוגה/הנפקה מחדש.
5. Google Calendar OAuth משתמש ב-`GOOGLE_OAUTH_REDIRECT_URI` וב-`GOOGLE_OAUTH_CLIENT_ID/SECRET`. כתובת callback חייבת להיות רשומה בצד Google Cloud Console. שינוי hostname או ספק Backend מחייב עדכון redirect URI והיערכות ל-callbacks שכבר התחילו. אין לבצע cutover לפני בדיקת OAuth round-trip בסביבת staging.
6. Google OAuth state חתום ב-HMAC באמצעות `GOOGLE_OAUTH_STATE_SECRET`; ה-code verifier ו-access/refresh tokens נשמרים מוצפנים במסד Tenant באמצעות AES-256-GCM עם `GOOGLE_TOKEN_ENCRYPTION_KEY`. מפתח חסר/שונה ימנע אימות state קיים או פענוח tokens קיימים. יש לשמר מפתחות אלה לאורך מעבר ולתכנן rotation עם key versioning ויכולת פענוח של גרסאות קודמות.
7. מפתחות נוספים כוללים `MANAGEMENT_TOKEN_ENCRYPTION_KEY` לקישורי ניהול הניתנים לשחזור, `PUSH_SUBSCRIPTION_ENCRYPTION_KEY` ו-`PUSH_CAPABILITY_HMAC_KEY` ל-Web Push, וכן `CUSTOMER_PII_ENCRYPTION_KEY` ו-`CUSTOMER_PII_SEARCH_HMAC_KEY` להצפנת מידע אישי ו-blind indexes. אלה אינם סודות שניתן להחליף באופן שרירותי בעת redeploy. אובדן מפתח יכול לגרום לאובדן גישה למידע מוצפן או לחוסר יכולת לבצע חיפוש עקבי.
8. יש להפריד בין מפתחות הצפנה לבין מפתחות חתימה/HMAC, ולתעד לכל אחד owner, purpose, algorithm, key version, consumers, rotation procedure ו-recovery/escrow policy. אין לשמור מפתחות בתוך Registry או Tenant DB; יש לשמור secret references במערכת ניהול סודות.
9. `backend/src/domain.ts` מנרמל hostname, אך schema `business_domains` שומר domain ו-is_verified/is_primary בלבד. אין במאגר מנגנון DNS provider, יצירה/עדכון רשומות DNS, אימות אוטומטי מול ספק דומיינים או ניהול TLS certificates. יש להתייחס ל-DNS, certificate issuance/renewal ו-domain routing כתשתית חיצונית שצריך להגדיר מחדש בעת מעבר ספק.
10. `backend/src/routes/googleCalendar.ts` מבצע קריאות ישירות ל-Google OAuth, token endpoint, userinfo, revoke ו-Calendar API. זהו integration חיצוני שאינו תלוי ב-Railway, אך תלוי ב-egress HTTPS, DNS, זמן מערכת תקין, redirect URI ומפתחות זהות. יש להבטיח שהסביבה החדשה מאפשרת outbound HTTPS ומגדירה timeouts/retries מתאימים.
11. workflows של `backend-build`, `web-build` ו-`ci` מבצעים התקנה, audit, build, lint ובדיקות. הם אינם מבצעים deploy ל-Railway או ל-Vercel ואינם מתעדים deployment manifest, rollback או promotion בין סביבות. לכן פרטי deployment בפועל מנוהלים מחוץ ל-workflows שנבדקו, ויש לאסוף ולתעד אותם לפני מעבר ספק.
12. `backend/.env.example` מתעד את שמות המשתנים והסברים, אך הוא אינו inventory של הערכים בפועל, לא מזהה אילו secrets מוגדרים בכל סביבה ולא מאמת התאמה בין API, workers ו-jobs. נדרש environment inventory מאובטח ללא חשיפת ערכים.

### דרישות ניידות ושימור זהות

1. ליצור inventory של כל environment variables לכל workload: API, communication runner, CRM runner, migration jobs, scheduled tasks ו-web. לכל משתנה יש לתעד אם הוא public config, secret, provider-specific setting או key material, באילו סביבות הוא קיים ומה תלותיו.
2. להפריד בין configuration לבין secret storage. לשמור secrets ב-secret manager של הספק או במערכת חיצונית provider-neutral, ולהשתמש ב-secret references/identifiers. אין להעתיק secrets לתיעוד, Git, logs או Registry.
3. להגדיר key lifecycle: יצירה, אחסון, גיבוי מאובטח, versioning, rotation, overlap period, re-encryption/backfill, rollback ו-revocation. כל נתון מוצפן יכלול או יקושר ל-key version כדי לאפשר פענוח מבוקר לאחר rotation.
4. בעת מעבר Backend יש להעביר/לשחזר את כל המפתחות הנדרשים לפני פתיחת traffic. יש לבצע בדיקות decrypt/verify על נתוני staging מייצגים (ללא חשיפת ערכים) עבור management tokens, Google tokens, push subscriptions ו-Customer PII.
5. לשמר את Registry ואת טבלאות sessions/tokens לאורך cutover או להגדיר מדיניות מפורשת של session invalidation והתחברות מחדש. אין להעתיק רק את ה-Backend ולצפות ש-sessions ימשיכו לפעול ללא Registry.
6. להחזיק stable public origin ככל האפשר. אם חייבים לשנות דומיין, יש לתכנן redirects, cookie re-auth, CORS, email links, management links, media URLs, OAuth callback allowlist ו-webhook destinations.
7. לנהל Google OAuth redirect URI כ-resource של deployment: לכל סביבה URI משלה, עם callback ישן פעיל בתקופת מעבר אם נדרש. יש לבדוק התחברות, refresh token, sync, disconnect ו-revoke לפני ואחרי cutover.
8. להפריד דומיינים של Frontend, API ו-media אם כך מוגדר בפועל; לתעד DNS zone owner, רשומות, TTL, TLS issuer, certificate renewal, custom-domain verification ו-routing. אין להניח ש-Vercel/Railway הם חלק מהותי מהדומיין או מהאפליקציה.
9. להגדיר deployment contract provider-neutral: build artifact/container image, runtime version, start command, health/readiness probes, environment injection, persistent storage, network access, scaling, scheduled jobs, logs/metrics, secrets, migrations, rollback ו-release version.
10. deployment של API ו-workers צריך להיות מתואם עם schema compatibility. יש להגדיר סדר rollout/rollback שמונע מצב שבו worker חדש פועל מול schema ישנה או API ישן מול migration לא תואמת.
11. להגדיר webhook inventory: provider, target URL, authentication secret, retry semantics, event idempotency, expected response, IP restrictions אם קיימות, ופעולות לעדכון URL בעת מעבר ספק. יש לכלול Brevo/Vibrate וכל integration נוסף שמתגלה.
12. לאפשר תקופת coexistence שבה הישן והחדש רצים במקביל אך רק deployment אחד מקבל אחריות ל-jobs לא idempotent. יש למנוע שליחת הודעות כפולה, sync כפול ל-Google, או הפעלה כפולה של cleanup/schedulers.

### תנאי קבלה

- ניתן לפרוס Backend בספק חלופי עם אותו Registry, Tenant DBs ו-Object Storage בלי לשנות את קוד ה-business logic או לחשוף secrets.
- כל מפתחות ההצפנה/חתימה ניתנים לשחזור מסודר, מזוהים לפי version ונבדקו מול נתונים מוצפנים קיימים לפני cutover.
- login/session, email verification, password reset, management links ו-business public URLs עובדים או שיש מדיניות re-auth/redirect מתועדת.
- Google OAuth round-trip, token refresh, calendar sync ו-disconnect עובדים בסביבה החדשה.
- DNS/TLS ו-custom domains נבדקו כולל domain verification ו-certificate renewal; אין תלות בכתובת זמנית של ספק.
- כל webhook מעודכן ומאומת, וכל worker/scheduler מופעל פעם אחת בלבד בזמן coexistence.
- CI/build/deployment/rollback מתועדים כשלבים נפרדים, עם release version ויכולת rollback ללא שינוי mapping שגוי או אובדן נתונים.

### מסקנה

הקוד כולל הפרדה טובה יחסית של זהות משתמשים ב-Registry ושל נתוני Tenant, אך continuity של המערכת תלויה גם במפתחות הצפנה, ב-session store, ב-public URLs, ב-OAuth redirect URIs ובתשתית DNS/TLS. מעבר ספק אינו רק העתקת PostgreSQL ופריסת קונטיינר: יש לשמר או לחדש בצורה מבוקרת את כל הזהויות, המפתחות והכתובות החיצוניות. תהליכי CI שנבדקו מאמתים build/tests בלבד ואינם מהווים deployment/rollback plan.

לא שונו קוד, workflows, secrets או מסדי נתונים. סעיף זה מתעד ממצאים ודרישות תכנון בלבד.


## 21. Frontend/API proxy, webhooks ו-workloads חיצוניים

### ממצאי סקירת המצב הקיים

1. `web/app/api/[...path]/route.ts` משמש proxy של Next.js ל-Backend לפי `API_URL`. דפדפן פונה ל-origin של ה-Frontend, וה-proxy מעביר את הבקשה ל-Backend, כולל cookie, authorization (למעט נתיב admin), forwarded IP ו-host. ה-proxy גם מחזיר Set-Cookie מה-Backend. זהו boundary חשוב לשימור: מעבר API לא מחייב בהכרח שינוי URL בדפדפן, כל עוד ה-Frontend proxy נשאר יציב ומוגדר לכתובת Backend החדשה.
2. `web/lib/api.ts` משתמש ב-`API_URL` לקריאות server-side, ומעביר host/origin לפי request כדי לתמוך ב-custom domains. יש לוודא שבסביבת Frontend חלופית forwarded headers מוגדרים באופן מהימן, ושאין אפשרות ללקוח לזייף host שמשמש ל-resolver. יש לשמר את ההבחנה בין host ציבורי לבין כתובת origin של הפלטפורמה.
3. ה-proxy מוגבל ל-body של 11MB ומעביר multipart content-type כפי שהתקבל. מעבר לשרת/edge platform אחר חייב לשמר upload size, streaming/body handling, timeout, request cancellation, no-store ו-Set-Cookie. מגבלת request body או timeout שונה אצל ספק חדש עלולה לשבור העלאת תמונות/מדיה גם אם ה-Backend תקין.
4. ה-proxy משתמש ב-retry helper לבקשות זמניות. יש לוודא שה-retry לא גורם לביצוע כפול של פעולות POST שאינן idempotent. בעת מעבר ספק יש לשמר idempotency keys והתנהגות retry קיימת, ולא להוסיף retry גורף לכל בקשה.
5. Communication runner הוא workload נפרד שמתחבר ל-Registry דרך `APP_DATABASE_URL` ומעיר את ה-API דרך `COMMUNICATION_API_URL` עם `COMMUNICATION_RECOVERY_TOKEN`. הוא אינו פותח Tenant DBs ישירות. בעת מעבר Backend יש לעדכן API URL ו-secret באופן מתואם, ולוודא שרק runner פעיל אחד אחראי על אותו schedule או שקיימים locks/idempotency שמונעים כפילויות.
6. `scripts/process-push-outbox.ts` מפעיל את push recovery כתהליך חד-פעמי, פותח Registry/Tenant pools וסוגר אותם בסיום. יש לתעד מי מפעיל אותו, באיזו תדירות, באיזה deployment environment ומה מונע הרצות חופפות. אין להניח שהוא מופעל אוטומטית רק משום שהקוד קיים.
7. `scripts/sync-google-calendar.ts` סורק את כל ה-Tenants הפעילים ב-Registry, ומפעיל `processGoogleCalendarJobs` לכל עסק. הוא תלוי ב-Registry וב-resolver של Tenant, ובמשתני Google OAuth הגלובליים. במודל multi-server הוא חייב לפתור server_id עדכני לכל Tenant דרך `withTenant`, לכלול timeout/isolation לפי Tenant ולהימנע מ-failure של עסק אחד שעוצר את כל הסריקה.
8. Brevo webhook משתמש ב-`SUPERADMIN_DATABASE_URL` ומעדכן סטטוסי הודעות בפלטפורמה/Registry. Vibrate webhook מאמת HMAC על raw body עם timestamp בחלון של 5 דקות ומעדכן את ה-communication record המתאים. יש לשמר את raw-body signature verification, timestamp tolerance, event idempotency, provider message/run identifiers וניתוב לרשומה הנכונה לאחר cutover.
9. כתובות webhook הן endpoints חיצוניים שמוגדרים גם בלוחות הספקים. מעבר Backend או API domain מחייב עדכון כתובות ב-Brevo/Vibrate, בדיקת אימות חתימה ותקופת חפיפה שבה endpoint ישן עדיין מקבל events שכבר נשלחו. אין לשנות webhook URL בלי לתכנן retries של ספקים ואירועים מאוחרים.
10. Web Push משתמש ב-VAPID public/private keys וב-subject, ושולח ישירות ל-endpoints של דפדפנים/Push services באמצעות HTTPS. subscriptions וה-secrets מוצפנים במסדי Tenant. מעבר ספק אינו מחייב ספק Push חיצוני חדש, אך דורש שימור VAPID identity והמפתחות; החלפת VAPID key ללא תהליך migration עלולה לנתק subscriptions קיימים.
11. Jobs ו-schedulers אינם כולם חלק מאותו API process: media cleanup רץ בתוך API process, communication recovery מופעל דרך runner נפרד, ו-push/Google Calendar מופעלים בסקריפטים ייעודיים. יש לבנות inventory מדויק של כל process, schedule, owner, concurrency/lock, retry ו-shutdown behavior לפני מעבר deployment.
12. חלק מהתזמונים ידועים מבדיקת התצורה החיה שתועדה בסעיפים 2.5 ו-3 (למשל CRM cleanup בשעות 22:00 ו-23:00 UTC, media cleanup בתוך ה-API כל 24 שעות, ו-Google Calendar worker שמושהה). עם זאת, אין במאגר manifest מלא שמגדיר את כל ה-cron/script invocations; יש לאמת כל schedule מול הגדרות Railway/Vercel בפועל ולא להסיק תדירות/זמינות מתוך קיום script בלבד.

### דרישות תכנון ל-cutover של Frontend/API/workers

1. לשמר Frontend origin ונתיבי `/api/*` ככל האפשר; להעביר רק את `API_URL` ב-Frontend proxy ל-Backend החדש לאחר בדיקת staging.
2. להגדיר trust boundary ל-forwarded headers: רק proxy מהימן רשאי לקבוע original host/client IP. Backend לא יסתמך על header שניתן לזייף ישירות מהאינטרנט.
3. להגדיר contract אחיד ל-API proxy: body limits, upload streaming, timeouts, response headers, cookies, CORS, no-store, abort propagation ו-retry semantics.
4. למפות כל workload בנפרד: API, communication runner, CRM cleanup runner, media cleanup, push recovery, Google Calendar sync, tenant/platform migrations ו-webhooks. לכל אחד להגדיר deployment artifact, environment, schedule, singleton/locking, health, logs ו-shutdown.
5. בזמן coexistence להפעיל API חדש במצב שאינו מקבל jobs חיצוניים/cron עד שה-cutover מוכן. להעביר schedules בצורה אטומית או באמצעות distributed lease; אין להפעיל שני runners במקביל ללא idempotency/lock מוכחים.
6. להגדיר webhook migration: להוסיף endpoint חדש, לאמת אותו, לעדכן ספק, לקבל זמנית events בשני endpoints לפי אותו idempotency key, ולסגור endpoint ישן רק אחרי חלון retry/late-delivery מוגדר.
7. לשמר VAPID keys, push encryption/HMAC keys ו-subscriptions. אם נדרשת החלפת VAPID identity, יש לתכנן re-subscription מפורש ללקוחות ולא להציג זאת כהעברת שרת שקופה.
8. לכל script חד-פעמי/cron יש להוסיף preflight של Registry, scope, server mapping ו-lock; לסגור pools גם בכשל ולייצר exit code שניתן לניטור.
9. לבצע בדיקות end-to-end אחרי cutover: login/session cookie, public booking, manage actions, uploads, email verification, password reset, webhook callbacks, SMS status, push delivery, Google Calendar sync ו-media cleanup.
10. לשמור API old endpoint פעיל לתקופת rollback, אך למנוע ממנו להמשיך לבצע side effects אחרי שהמערכת החדשה קיבלה ownership. rollback צריך להחזיר גם routes, schedules, webhooks ו-queue ownership ולא רק DNS.

### תנאי קבלה

- ה-Frontend יכול לעבור ל-Backend חדש באמצעות שינוי configuration בלבד, תוך שמירה על same-origin API paths ו-cookies.
- forwarded host/client IP מתקבלים רק מגורם proxy מהימן, ו-custom-domain resolution נשאר תקין.
- כל workload מתועד עם owner, schedule, concurrency/lock, credentials ו-health signal.
- אין שני runners פעילים שמבצעים אותה עבודה לא-idempotent בזמן cutover.
- webhooks ממשיכים לקבל אירועים מאוחרים/חוזרים ללא double processing, וחתימות נבדקות באותה רמת אבטחה.
- Web Push ממשיך לפעול עם אותו VAPID identity, או שקיים תהליך re-subscription מוסכם.
- העלאות, בקשות API, cookies, callbacks ו-timeouts נבדקו תחת מגבלות ספק ה-Frontend/Backend החלופי.

### מסקנה

הארכיטקטורה כבר כוללת proxy ברור בין Frontend ל-Backend וגבולות נפרדים לחלק מה-runners וה-webhooks. אלה מאפשרים מעבר ספק מדורג, אך רק אם מתייחסים לכל workload כיחידת deployment עצמאית ושומרים על ownership יחיד של jobs. מעבר API בלבד בלי להעביר schedules, webhook destinations, VAPID identity ו-forwarded-host trust עלול ליצור תקלות שקטות או side effects כפולים.

לא שונו קוד, workflows, secrets או מסדי נתונים. סעיף זה מתעד ממצאים ודרישות תכנון בלבד.


## 22. Runtime packaging, process topology, custom-domain routing ו-Registry centrality

### ממצאי סקירת המצב הקיים

1. `backend/package.json` ו-`web/package.json` מגדירים Node.js 22.x. Backend מופעל באמצעות `node dist/src/server.js`; Frontend הוא Next.js 15 עם `next start`. לא נמצאו במאגר Dockerfile, docker-compose, Procfile, Railway manifest, Vercel deployment manifest או Nixpacks config. לכן פרטי build/start/deploy בפועל אינם מוגדרים באופן מלא ב-repository ויש לאמתם מול הגדרות הפרויקטים אצל הספקים.
2. Backend scripts כוללים API, CRM/communication runner, migrations, cleanup, push recovery, communication relay ו-Google Calendar sync. קיום script ב-package.json אינו מעיד שהוא מופעל ב-production. יש למפות לכל script את ה-service/cron בפועל, את תדירותו ואת מקור ה-environment variables.
3. `backend/src/db.ts` משתמש ב-`APP_DATABASE_URL` עבור ה-Registry pool, ומפיק כיום Tenant connection strings מאותו URL על ידי החלפת database name. זה מאשר שהמימוש הנוכחי תלוי ב-host יחיד; במודל החדש APP_DATABASE_URL יישאר Registry endpoint בלבד, ו-Tenant resolver יקבל endpoint ו-credentials לפי server_id.
4. `backend/src/tenant.ts` פותר public requests לפי slug או custom host. Custom host נקרא מ-`x-original-host`, `x-forwarded-host` או `host`, ולאחר normalization נבדק מול `app.resolve_tenant_by_domain` ב-Registry. לכן Registry הוא מקור האמת גם ל-domain routing, ולא רק למיפוי Tenant DB.
5. `backend/migrations/000_tenant_registry.sql` יוצר ב-Registry את `app.tenant_databases` עם tenant_id/database_name בלבד, וכן central `public.business_domains` ו-function `app.resolve_tenant_by_domain`. Tenant DBs מכילים גם business_domains, אך resolver הציבורי קורא את הטבלה המרכזית. במעבר Registry יש לשמר את central domain table/function והרשאותיהם; העתקת Tenant DBs בלבד לא תשמר custom domains.
6. Domain resolution תלוי ב-forwarded host שהגיע מה-proxy. אם Backend נחשף ישירות או proxy חדש מעביר headers באופן שונה, יש סיכון ל-host spoofing או לניתוב Tenant שגוי. יש להגדיר trusted proxy boundary ולבדוק custom domains דרך ה-Frontend/API proxy בפועל.
7. `APP_DATABASE_URL` משמש גם scripts/runner מסוימים להתחברות ל-Registry. יש לשמור על המשמעות הזאת לאחר multi-server: אין להפוך אותו ל-default Tenant server URL ואין להשתמש בו כדי לנחש את מיקום Tenant.
8. `SUPERADMIN_DATABASE_URL` מופיע ב-auth/Brevo webhook עבור Registry operations; יש להחליט אם הוא נשאר credential נפרד ל-Registry או מאוחד דרך Registry connection factory. בכל מקרה, מעבר שרת Registry צריך לעדכן באופן מתואם את כל ה-workloads שמשתמשים בו.
9. `DATABASE_SSL` הוא כרגע flag גלובלי עם `rejectUnauthorized: false` כאשר TLS מופעל. ב-provider-neutral architecture יש להגדיר TLS policy/certificate verification לפי server endpoint, ולא להניח שכל ספק דורש אותה התנהגות. שימוש ב-`rejectUnauthorized: false` אינו אימות תעודה מלא ויש לבחון מעבר ל-CA validation כאשר ספקי היעד תומכים בכך.
10. אין במאגר service manifest שמפריד בין API ו-workers או מגדיר memory/CPU, replicas, concurrency, persistent volumes, graceful shutdown, startup/readiness probes ו-network policy. אלה פרטי תפעול שחייבים להיות מתועדים לפני מעבר ל-provider אחר.

### דרישות תכנון והשלמות

1. להוסיף deployment inventory חיצוני ומבוקר לכל service: service name, source repo/branch, build command, start command, runtime version, env refs, network dependencies, persistent volumes, health probe, scaling, schedule, owner ו-rollback version.
2. להגדיר Backend runtime artifact אחיד (למשל container image או build artifact מתועד) שניתן להריץ אצל ספקים שונים. יש להפריד בין build פעם אחת לבין configuration per environment.
3. להגדיר API, CRM runner, communication runner ו-cron jobs כ-workloads נפרדים עם startup/shutdown contract. כל job חד-פעמי צריך לסגור pools גם בכשל ולהחזיר exit code מדיד.
4. להגדיר Registry connection factory ייעודי שמשרת auth, platform admin, domain resolver, communication queue ו-workflows. Tenant connection factory יפתור server_id מתוך Registry ויבנה pool לשרת המתאים. אין להשתמש ב-`APP_DATABASE_URL` כ-fallback ל-Tenant.
5. להרחיב את Registry schema כך שיכלול server catalog ו-Tenant mapping עם server_id/generation, תוך שמירת central domain resolution. שינויי schema חייבים להיות backward-compatible בזמן rollout של גרסאות API/workers.
6. להגדיר trusted proxy configuration מפורש. יש להסיר/להתעלם מ-forwarded headers שמגיעים ממקורות לא מהימנים, ולבדוק ש-custom-domain resolver אינו מאפשר בחירת Tenant על בסיס host מזויף.
7. להגדיר TLS per endpoint עם אימות תעודה, CA bundle או provider-specific TLS options. אין להסתמך על flag גלובלי יחיד לכל Registry ולכל Tenant server.
8. להגדיר startup preflight לכל service: config validation, Registry connectivity, required schema/version, secret availability ו-storage connectivity. API liveness יישאר נפרד מ-readiness.
9. לאסוף ולתעד את הגדרות Railway/Vercel בפועל (כולל variables, domains, cron/schedules, persistent volumes ו-deploy triggers) בלי להעתיק ערכי secrets למסמך. אין לבצע שינוי בפרויקטים או להציג את המצב החיצוני כמאומת לפני קריאה מפורשת של הגדרותיהם.
10. להגדיר runbook ל-Registry migration: לעצור/להשהות writes רלוונטיים, לגבות ולשחזר Registry, לוודא domain routing, sessions, server catalog, tenant mappings, queue pointers ו-audit history, לבצע cutover ולבדוק כל service.
11. להגדיר acceptance test שבו custom domain של עסק בשרת Tenant B נפתר דרך Registry בשרת A, והבקשה מגיעה ל-Tenant DB בשרת B; בדיקה נוספת תוודא שכשל שרת B אינו משפיע על עסק בשרת C.

### תנאי קבלה

- כל runtime service ו-scheduled script מזוהים עם הגדרות deployment אמיתיות, ולא רק package scripts.
- ניתן להריץ את ה-API וה-workers אצל ספק חלופי מאותו artifact, עם configuration ו-secrets נפרדים.
- Registry הוא endpoint עצמאי; כל Tenant DB נפתר לפי server_id מה-Registry ללא fallback.
- custom-domain resolver נשאר ב-Registry, מקבל host רק מ-proxy מהימן ומנתב לעסק הנכון ללא תלות במיקום Tenant DB.
- TLS policy מוגדרת לכל endpoint, וה-connection factory תומך בהבדלי ספקים.
- Registry migration שומרת domain routing, sessions, queue references, mappings ו-audit data.
- אין שינוי בפרודקשן או ב-deployment settings כחלק מסקירה זו.

### מסקנה

ה-Registry הוא צומת מרכזי רחב יותר ממסד משתמשים: הוא אחראי גם ל-domain resolution, session/auth, queue references, tenant placement ופעולות Platform. לכן יש לתכנן אותו כרכיב עצמאי עם חיבור, גיבוי, ניטור ו-runbook משלו. במקביל, repository אינו מתאר במלואו את ה-deployment topology של Railway/Vercel; נדרש inventory של ההגדרות החיות לפני שנוכל לאשר שתוכנית המעבר מכסה את כל ה-runtime בפועל.

לא שונו קוד, workflows, secrets, deployment settings או מסדי נתונים. סעיף זה מתעד ממצאים ודרישות תכנון בלבד.


## 23. ביקורת עקביות וסגירת פערי תיעוד — 24.12.2026

בוצעה הצלבה בין סעיפי הבסיס 1–14 לבין ההרחבות 15–22, כדי לוודא שהממצאים החדשים אינם סותרים החלטות שאושרו או את מצב הספקים שנבדק.

### הבהרות עקביות

1. PostgreSQL multi-server הוא השלב הראשון. Backend portability, שינוי ספק Frontend, DNS/TLS ו-Object Storage מתועדים כהיערכות עתידית נפרדת בלבד; הם אינם חלק ממימוש שלב PostgreSQL הראשון. אין להרחיב את scope המימוש בלי אישור נפרד.
2. ה-Registry נשאר עצמאי מבחינה לוגית ויכול להישאר בשירות PostgreSQL הנוכחי, גם כאשר Tenant DBs יתחילו להיווצר בשרת שני. אין להעביר את Registry כחלק מבדיקת Tenant ראשון בשרת השני.
3. השירות `btime-temp-backup-postgres` אינו מאושר כיעד בדיקה או כגיבוי. בבדיקה החיה הקודמת נצפו בו נתוני Registry ומיפויי Tenant; אסור לאפס, לשנות credentials, ליצור בו Tenant או להפעיל עליו תהליך עד לקבלת אישור מפורש לאחר inventory ו-restore verification.
4. הגיבוי הידני שנצפה ב-Railway למסד הראשי בתאריך 13.12.2026 הוא evidence נקודתי בלבד. הוא אינו מחליף גיבוי מחזורי, PITR או תרגול restore; ובוודאי אינו מוכיח שהשרת הנוסף הוא גיבוי עדכני.
5. Storage abstraction קיים בקוד, אך Storage multi-provider אינו חלק משלב PostgreSQL הראשון. בשלב זה יש להשאיר storage driver, bucket, media URLs ונתיבי קבצים ללא שינוי; רק לוודא שהעברת Tenant DB אינה מנתקת את הפניות המדיה.
6. תזמוני cleanup/runner שכבר נבדקו נשארים ללא שינוי: media cleanup רץ מתוך API כל 24 שעות; CRM cleanup מופעל דרך runner נפרד בלוחות הזמנים המתועדים; Push recovery נשאר event-driven והסריקה המחזורית המלאה כבויה; Google Calendar worker שנצפה מושהה. כל התאמת multi-server חייבת לשמר את התזמונים והמצב בפועל, לא להפעיל מחדש תהליך מושהה.
7. `APP_DATABASE_URL` נשאר חיבור Registry runtime. `SUPERADMIN_DATABASE_URL` נשאר חיבור Registry מורשה לפי השימושים הקיימים. `DATABASE_ADMIN_URL` יחיד אינו מספיק לאחר multi-server עבור פעולות Tenant admin; נדרשת הפרדה ל-Registry admin ול-Tenant admin לפי server_id.
8. אין fallback מ-Tenant DB לא זמין לשרת אחר, ל-Registry או ל-default server. Registry הוא מקור האמת היחיד למיקום Tenant; אם Registry אינו זמין, פעולות Tenant נכשלות סגור.
9. העברת Tenant בין שרתים ושחזור Tenant הם תהליכים שונים: transfer מחייב snapshot עקבי, final sync, cutover ו-reconciliation; restore מחייב בחירת נקודת שחזור והכרעה לגבי Registry mapping ונתוני storage. אין להשתמש ב-rollback mapping כתחליף לשחזור נתונים.
10. שינוי default server משפיע על provisioning חדש בלבד. הוא אינו מעביר עסקים קיימים, אינו משנה server_id של עסק קיים ואינו משנה את היעד של פעולת מחיקה/מיגרציה שכבר התחילה.

### סטטוס ראיות לפי סוג בדיקה

| סוג ראיה | מה ידוע | מה עדיין לא הוכח |
|---|---|---|
| קוד ו-schema | נסקרו resolver, pools, provisioning, Admin, migrations, workers, webhooks, Storage, auth ו-domain routing | לא הורצו בדיקות multi-server מול שני שרתי PostgreSQL עצמאיים |
| Railway/Vercel | קיימת בדיקת תצורה חיה לקריאה בלבד המתועדת בסעיף 3; נצפו services, domains, volumes, sleep, backup status ופקודות start | לא נקראו ערכי Secrets; לא בוצע restore; לא נבדקו כל schedules/runtime jobs מקצה לקצה |
| CI/workflows | נסקרו workflows שנמצאו במאגר והנחות החיבור שלהם | לא הורצו workflows מול production; בדיקות PostgreSQL הזמניות אינן מוכיחות multi-server |
| גיבוי ושחזור | נצפה גיבוי ידני אחד למסד הראשי; אין PITR/schedule כפי שנצפה | אין restore drill מוכח, אין backup policy לכל server ואין הוכחה שהשרת הנוסף הוא גיבוי |
| ניידות Backend/Storage | זוהו גבולות API proxy, env vars, keys, OAuth, webhooks ו-Storage abstraction | לא בוצעה פריסה לספק חלופי ולא הוגדר deployment manifest provider-neutral |

### תנאים שעדיין חוסמים מעבר מתכנון למימוש

- השלמת inventory של כל חיבורי DB הישירים, לרבות כל routes ו-scripts שעדיין לא הוכח שהם מכוסים במלואם.
- אימות מצב PostgreSQL הנוסף והחלטה מפורשת על שימושו; אין להשתמש בו לפני אישור.
- יצירת סביבת בדיקה מבודדת עם Registry בשרת הראשון ושני PostgreSQL services עצמאיים, או בחירת שרת בדיקה אחר שאושר.
- גיבוי בר-שחזור ל-Registry ולכל Tenant server, כולל תרגול restore.
- החלטה על server catalog, secret references, server_id/generation, pool budgets, TLS policy ו-health/readiness.
- מימוש ובדיקות ל-provisioning בשני המסלולים, Admin, deletion, migrations, workers, scripts ו-webhooks.
- הוכחת failure isolation ו-no fallback.
- אישור סופי של הארכיטקטורה ותוכנית rollout/rollback לפני שינוי קוד.

### מצב העבודה

הסקירה והתיעוד בענף זה בלבד. לא בוצעו שינויי קוד, migrations, SQL, secrets, Railway/Vercel settings, provisioning, deletion או data transfer. אין לראות בסיום סעיפים 15–23 אישור שהמערכת מוכנה ל-multi-server או לייצור; זהו תיעוד של ממצאים, דרישות ותנאי קבלה שעדיין מחייבים מימוש ובדיקה.


## 24. אימות חוזר של PostgreSQL ב-Railway — נתוני DB, גיבויים וקיבולת (24.12.2026)

בוצעה בדיקה חיה לקריאה בלבד של שני שירותי PostgreSQL ב-production באמצעות תצוגת database diagnostics ורשימת volume backups. לא נפתחו connection strings, סיסמאות או ערכי Secrets; לא הורץ SQL, לא נוצר/שוחזר/נמחק backup ולא בוצע שינוי שירות.

### PostgreSQL ראשי — `Postgres`

- PostgreSQL 18, standalone, שירות יחיד, region `europe-west4-drams3a`.
- Volume בגודל 5,000MB, בשימוש כ-279MB לפי מדידת Railway בזמן הבדיקה.
- PITR כבוי; אין backup schedule (daily/weekly/monthly).
- נמצאה רשומת backup ידני אחת: `Pre-Security-Patch Backup`, נוצר ב-13.12.2026, גודל מדווח כ-265MB, תפוגה 12.01.2027. זהו backup קיים שניתן לזהות בממשק Railway, אך לא בוצע restore drill ולכן יכולת השחזור בפועל לא הוכחה.
- מגבלות runtime שנצפו: עד 4 vCPU ו-2GB RAM; חיבורי PostgreSQL מוגדרים עד 500.

### PostgreSQL נוסף — `btime-temp-backup-postgres`

- PostgreSQL 18, standalone, שירות יחיד, באותו region `europe-west4-drams3a`.
- Volume נפרד בגודל 5,000MB, בשימוש כ-226MB לפי מדידת Railway בזמן הבדיקה.
- PITR כבוי; אין backup schedule; לא נמצאו volume backups.
- מגבלות runtime שנצפו: עד 0.5 vCPU ו-0.5GB RAM; חיבורי PostgreSQL מוגדרים עד 500.
- diagnostics מציגים גם במסד זה נתוני Registry, לרבות עסקים, sessions ו-Tenant mappings. מספר הרשומות בטבלאות Registry מרכזיות אינו זהה לזה שנצפה במסד הראשי (למשל מספר רשומות businesses שונה). לכן אין לראות בו replica מאומתת, גיבוי עקבי או סביבת בדיקה ריקה.
- שני המסדים אינם חולקים volume; עצם הימצאותם באותו Railway project/region אינה מספקת replication או consistency.

### משמעות והחלטות מחייבות

1. השרת הנוסף אינו גיבוי מוכח: לא נמצאו לו backups, PITR או schedules, והתוכן שלו אינו זהה בתצפית למצב Registry במסד הראשי.
2. אין להשתמש בשרת הנוסף כיעד ל-Tenant חדש, לאפס אותו, למחוק ממנו נתונים, לשנות credentials או לשחזר אליו backup לפני inventory מלא ואישור מפורש. הוא מכיל נתונים קיימים שצריך להבין ולשמר.
3. אין לבצע restore של ה-backup הידני היחיד למסד הראשי במסגרת סקירה זו. restore יוצר/מחליף תשתית ומחייב תוכנית נפרדת, יעד מבודד ואישור מפורש.
4. backup ידני אחד אינו מספק RPO רציף; PITR כבוי ואין schedule. יש להחליט על מדיניות backup/PITR נפרדת לכל שרת, ולבצע restore drill לפני שמגדירים אחד מהם כיעד migration או כבסיס ל-recovery.
5. קיבולת השרת הנוסף נמוכה משמעותית מזו של השרת הראשי. גם לאחר אישור השימוש בו, בדיקות ביצועים/עומס אינן מייצגות השוואה הוגנת עד שיוגדרו משאבים מתאימים. בדיקת correctness/failure isolation יכולה להתבצע בנפרד, בתנאי שהשרת אושר ונוקה/הוכן באופן מבוקר.
6. שני השירותים משתמשים ב-PostgreSQL 18 ובאותו region, אך עדיין מדובר בשני שירותים עצמאיים עם volumes נפרדים. אין להסיק מכך שהם שני providers שונים או אזורי כשל שונים.
7. תאריך יצירת deployment אינו תאריך snapshot של הנתונים. אין להסיק את גיל הנתונים במסד הנוסף מ-last deployment בלבד; נדרש לבדוק timestamps/תכולה בצורה מבוקרת לפני קביעה מתי הוא עודכן לאחרונה.

לא בוצעו שינויים. ממצאי הסעיף הם תצפיות בזמן אמת ב-24.12.2026 בלבד ועשויים להשתנות.


## 25. אימות חוזר של Vercel — Production, Preview וכתובות API (24.12.2026)

בוצעה בדיקה חיה לקריאה בלבד של פרויקט Vercel `biz-storefront-saas`. לא נקראו ערכי environment variables, לא שונו Domains/Variables/Deployments ולא הופעלה פריסה.

### ממצאים

1. הפרויקט מחובר ל-`yonisadon/-biz-storefront-saas`, framework הוא Next.js, runtime Node.js `24.x`.
2. ה-production deployment האחרון שנצפה הוא במצב `READY`, על branch `main`, commit `e70fbc861cd772913fedae1f37532bf690761e8f` (PR #166). אין להסיק מכך שה-Backend באותו commit או שה-deployment עבר בדיקת end-to-end מול DB.
3. שלושת הדומיינים המחוברים לפרויקט שנצפו ואומתו: `btime-app.vercel.app`, `yonibiztest.runs-at.dev`, `biz-storefront-saas.vercel.app`. פרטי DNS/TLS פנימיים וערכי routing לא שונו.
4. ב-production קיימים משתני `API_URL`, `NEXT_PUBLIC_API_URL`, `PLATFORM_HOSTS`. הערכים לא נפתחו. יש לשמר את ההפרדה בין כתובת API server-side, כתובת ציבורית אם נעשה בה שימוש ב-client, ורשימת hosts שמזוהים כפלטפורמה.
5. נצפו 35 environment variable entries בפרויקט: שלושה משתני production ו-32 משתני Preview branch-scoped. אין להסיק שמדובר ב-35 ערכים שונים; חלקם זוגות של `API_URL` ו-`NEXT_PUBLIC_API_URL` לענפים שונים.
6. הערות ה-Preview variables מציינות שהן מיועדות ל-visual QA בלבד ומתחברות ל-Production API. הן אוסרות פעולות כתיבה, booking, waitlist, הודעות, שינוי הגדרות, יצירת חשבונות/עסקים ופעולות destructive. לכן Preview אינו סביבת DB/API מבודדת, גם כאשר ה-Frontend נפרס מ-branch אחר.
7. יש לשמר את ההגנה הזו בכל branch-scoped Preview. בדיקות תשתית שכוללות יצירה, כתיבה, migrations, transfer או deletion חייבות להשתמש בסביבה מבודדת עם API ו-Registry/DBs נפרדים, ולא ב-Production API.
8. הגנת SSO של הפרויקט מופעלת עבור כל deployments למעט custom domains לפי הגדרת הפרויקט שנצפתה. יש לקחת זאת בחשבון בעת תכנון בדיקות browser/automation, אך לא לשנות הגדרות הגנה כחלק מסקירת PostgreSQL.
9. יש לוודא שכל custom domain של BTime ממשיך לשרת את אותו Frontend origin לאחר שינויי Backend. ה-API proxy מאפשר להחליף upstream דרך configuration, אך יש לאמת זאת עם cookies, forwarded host ו-custom-domain resolution.
10. אין להשתמש ב-`NEXT_PUBLIC_API_URL` כתחליף ל-proxy בלי בדיקת השפעתו על CORS, cookies, authentication וחשיפת כתובת Backend. הזרימה הנוכחית דרך `/api/*` same-origin היא boundary חשוב שיש לשמר.

### מסקנה

Vercel Preview מחובר בכוונה ל-Production API לצורך בדיקות חזותיות בלבד. זו מגבלת בטיחות קריטית לתוכנית multi-server: אין לבצע דרך Preview פעולות כתיבה או בדיקות אינטגרציה על נתוני production. סביבת multi-server חייבת להיות מבודדת ב-Backend וב-PostgreSQL, ורק אז ניתן לחבר אליה Preview ייעודי.

לא בוצעו שינויים ב-Vercel, Domains, environment variables או deployments.


### סיכון בטיחות נוסף ב-Preview

ההערות על משתני Preview מתארות שימוש read-only, אך הן אינן מנגנון אכיפה טכני. בקוד ה-Frontend proxy שנבדק, `web/app/api/[...path]/route.ts` מעביר cookie ו-authorization ל-Backend ומייצא GET/POST/PATCH/PUT/DELETE. לא נמצאה בבדיקה זו הפרדה שמבטיחה ש-Preview יכול לבצע רק קריאות GET או שמשתמש Preview מקבל role read-only ב-Backend. לכן:
- יש להתייחס לכל Preview שמחובר ל-Production API כאל ממשק בעל פוטנציאל לבצע פעולות production, ולא להסתמך על comment בלבד.
- אין לבצע פעולות כתיבה דרך Preview גם אם הכוונה היא רק QA חזותי.
- לפני שימוש ב-Preview עבור QA מול Production, יש לשקול guardrail טכני ייעודי (למשל API read-only principal או proxy policy שמונע methods/paths משני צדדים), אך שינוי כזה מחוץ להיקף הסקירה ודורש אישור נפרד.


## 26. הצלבת שמות Environment Variables ב-Railway מול חוזה הקוד (24.12.2026)

בוצעה הצלבה לקריאה בלבד בין `variableNames` של שירותי Railway לבין `backend/src/config.ts`, `backend/.env.example` וקובצי ה-runner. ערכי משתנים לא נפתחו ולא הועתקו.

### API service

- קיימים שמות: `APP_DATABASE_URL`, `SUPERADMIN_DATABASE_URL`, `DATABASE_ADMIN_URL`, `DATABASE_URL`, `LOCAL_STORAGE_DIR`, `MEDIA_BASE_URL`, `PUBLIC_BASE_URL`, מפתחות PII/management/push, Google OAuth, Brevo API key, communication recovery token, וכן flags בשם `PROCEED_WITHOUT_BACKUP` ו-`TENANT_MIGRATION_ALLOW_WITHOUT_BACKUP`.
- `DATABASE_SSL` אינו מופיע ברשימת המשתנים. ב-`config.ts` ברירת המחדל היא `false`; לכן הקוד אינו מפעיל TLS דרך משתנה זה בסביבה שבה הוא חסר. נדרש לאמת מול תצורת PostgreSQL/רשת ולהגדיר TLS policy מפורשת לכל Registry/Tenant endpoint. אין להסיק שהחיבור מוצפן רק משום ששירות PostgreSQL משתמש ב-image בשם postgres-ssl.
- `STORAGE_DRIVER` אינו מופיע, וברירת המחדל בקוד היא `local`. קיימת הגדרת `LOCAL_STORAGE_DIR`, אך ערכה לא נפתח; לכן לא הוכח שהנתיב אכן נמצא בתוך Volume ה-API שמחובר ב-`/data`. יש לאמת התאמה לפני כל restart/migration של API או מעבר ספק.
- שמות `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` אינם מופיעים ב-service variables. בהתאם לברירת המחדל, אין ראיה ש-S3 driver מוגדר בשירות זה.
- `VIBRATE_WEBHOOK_SECRET` ו-`BREVO_WEBHOOK_TOKEN` אינם מופיעים ברשימת המשתנים של API. הקוד מתייחס אליהם כאל optional; ללא secret מתאים, webhook authentication לא יוכל לפעול כרגיל. יש להתייחס לכך כמצב תצורה שדורש אישור מול מצב האינטגרציה העסקי, ולא להוסיף/לשנות secrets במסגרת הסקירה.
- שמות `PROCEED_WITHOUT_BACKUP` ו-`TENANT_MIGRATION_ALLOW_WITHOUT_BACKUP` לא נמצאו ב-schema של `config.ts` שנבדק. ייתכן שהם נצרכים על ידי workflow/תהליך חיצוני או נשארו משימוש קודם; יש לאתר את מקורם והשימוש בהם לפני הסרה. אין להסיר אותם אוטומטית.

### CRM/communication runner

- קיימים שמות `APP_DATABASE_URL`, `COMMUNICATION_API_URL`, `COMMUNICATION_RECOVERY_TOKEN`, `COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS`, `COMMUNICATION_WORKER_INTERVAL_MS`, `CRM_CLEANUP_LOCAL_HOUR`, `CRM_CLEANUP_TIMEZONE`.
- לא מופיעים `DATABASE_SSL` או פרופילי Tenant server נפרדים. ב-runner code ברירת המחדל של `DATABASE_SSL` היא false; לאחר multi-server יש לספק Registry connection ו-resolver/credentials לכל server_id, בלי לשמור URL ישן או לחבר כל Tenant דרך Registry host.
- השירות מוגדר עם replica יחיד ו-restart policy ALWAYS. יש לשמר singleton/locks/idempotency כאשר מעבירים workload לספק אחר.

### Google Calendar worker

- קיימים שמות `APP_DATABASE_URL` ומשתני Google OAuth/state/encryption ו-`MEDIA_BASE_URL`.
- פקודת start החיה שנצפתה היא `echo 'Google Calendar sync is paused'`, עם restart policy NEVER. לכן השירות קיים ומוגדר, אך אינו מפעיל כרגע את סקריפט הסנכרון.
- אין להפעיל אותו מחדש כחלק מהתאמת multi-server ללא אישור עסקי ותוכנית בדיקות נפרדת.

### השלכות ותנאי קבלה

1. להגדיר Registry TLS בנפרד מכל Tenant server; לא להשתמש ב-`DATABASE_SSL` גלובלי אם נדרשות הגדרות CA/SSL שונות בין ספקים.
2. לוודא שכל endpoint מאמת תעודת TLS לפי יכולות הספק. אם נשארים זמנית עם `rejectUnauthorized: false`, לתעד זאת כחריג אבטחתי מודע ולא כברירת מחדל רצויה.
3. לאמת שה-`LOCAL_STORAGE_DIR` בפועל נמצא בתוך Volume מתמיד, ולבדוק כתיבה/קריאה אחרי restart. אין לקרוא את הערך הסודי או לשנות אותו במסגרת הסקירה.
4. למפות כל environment variable לשירות ול-consumer בקוד, לזהות unused/missing/duplicate variables ולשמור inventory ללא ערכים.
5. לא להסיק שאינטגרציית webhook פעילה רק משום שקוד endpoint קיים; לאמת secret/provider configuration מול בעל המערכת לפני שינוי.
6. לשמר את מצב Google Calendar worker כמושהה עד החלטה נפרדת.
7. לפני מעבר ספק, לוודא שכל service מקבל רק את הסודות וה-connection profiles הנדרשים לו, ולא העתק של כלל secrets לכל workload.

לא בוצעו שינויים ב-Railway או בקוד. ממצאים אלה מבוססים על שמות משתנים בלבד; ערכיהם לא נקראו.


## 27. מצב תפעולי חי של Railway production — 24.12.2026

בוצעה בדיקת status לקריאה בלבד לכל חמשת השירותים בסביבת production, בחלון 24 השעות האחרונות. לא בוצעו restart, redeploy או פעולות תחזוקה.

| שירות | מצב שנצפה | הערה |
|---|---|---|
| `-biz-storefront-saas` (API) | Sleeping | deployment במצב SLEEPING; אין alerts או כשלי deployment בחלון שנבדק. |
| `Postgres` | Online, replica אחת פעילה | אין alerts או כשלי deployment בחלון שנבדק. |
| `btime-temp-backup-postgres` | Online, replica אחת פעילה | השירות חי, אך כאמור אינו backup מאומת ואינו יעד מאושר. |
| `crm-retention-cleanup` | Online, replica אחת פעילה | אין alerts או כשלי deployment בחלון שנבדק. |
| `btime-google-calendar-worker` | מצב שירות Online, אך 0/1 replicas running | פקודת start היא echo שמודיעה שהסנכרון מושהה; אין לראות בו worker פעיל. |

- סיכום Railway: 5 שירותים נבדקו, 0 שירותים עם alerts פעילים, 0 deployments שנכשלו/קרסו בחלון 24 השעות, ואין staged/pending work בסביבה.
- מצב Sleeping של ה-API הוא הגדרת sleep ולא כשל deployment. עם זאת, יש לכלול cold start וזמני התעוררות בבדיקות readiness ו-timeout.
- סטטוס Online של שירות Google Calendar אינו הוכחה ל-worker פעיל; יש לבדוק replica count ו-start command ולא רק state כללי.
- בדיקת status זו אינה בדיקת HTTP/DB end-to-end ואינה מוכיחה שכל עסק או Tenant DB זמין.

לא בוצעו שינויים בשירותים. זהו צילום מצב תפעולי בזמן הבדיקה בלבד.


## 28. מיפוי חיבורי PostgreSQL ישירים מחוץ ל-withTenant — סריקה ממוקדת (24.12.2026)

הסריקה בוצעה מול `main` ב-commit `e70fbc861cd772913fedae1f37532bf690761e8f`, בחיפוש `new pg.Pool`, `new pg.Client`, `new Pool`, `DATABASE_ADMIN_URL`, `APP_DATABASE_URL`, `SUPERADMIN_DATABASE_URL` ובניית connection string ל-Tenant. הממצאים להלן הם נקודות החיבור הישירות שנמצאו בקבצים שנבדקו; יש לבצע סריקה חוזרת מול ה-commit העדכני לפני מימוש.

### 28.1 חיבורי Registry ישירים — להשאיר מופרדים

| קובץ | מקור/תפקיד | התאמה נדרשת |
|---|---|---|
| `backend/src/db.ts` | `APP_DATABASE_URL` ל-Registry; כיום גם מרכיב ממנו Tenant URL | Registry נשאר עצמאי. רק חיבור Tenant משתנה ל-resolver לפי server_id. |
| `backend/src/routes/auth.ts` | `SUPERADMIN_DATABASE_URL`, חשבונות/session/auth | Registry בלבד; לשמר. |
| `backend/src/routes/brevoWebhook.ts` | `SUPERADMIN_DATABASE_URL`, מצב webhook | Registry בלבד; לשמר. |
| `backend/src/routes/platformContent.ts` | `APP_DATABASE_URL` לתוכן ו-`SUPERADMIN_DATABASE_URL` לפרטי קשר | שני חיבורי Registry; לשמר ולהבטיח ששניהם מצביעים ל-Registry. |
| `backend/src/communicationRunner.ts` | `config.registryDatabaseUrl`, בדיקות read-only | Registry בלבד; אין לו גישת Tenant ישירה, לשמר. |
| `backend/scripts/bootstrap-superadmin.ts` | `SUPERADMIN_DATABASE_URL` | Registry bootstrap בלבד; לשמר. |
| `backend/scripts/migrate-platform-registry.ts` | Registry + admin URL שמותאם לאותו Registry DB; כרגע דורש אותו host/port | להגדיר Registry-admin connection נפרד. אין לגזור אותו מ-Tenant-admin כללי. |

### 28.2 חיבורי Tenant ישירים ב-Platform Admin

`backend/src/routes/admin.ts` (3,336 שורות בגרסה שנסרקה) מכיל חיבורי Registry רבים. אלה נשארים ב-Registry: הרשאות/session, תורים מרכזיים, מכסות, מלאי ספק, מנויים, תוכן, audit, בקשות מחיקה ודומיינים מרכזיים. חיבורי Tenant הישירים שנמצאו:

| אזור בקובץ | שימוש נוכחי | שינוי נדרש |
|---|---|---|
| `getTenantDatabase` (סביב שורה 283) | מחזיר `database_name` בלבד | להחליף ב-resolver שמחזיר mapping מלא: tenant_id, server_id, database_name, generation/status. |
| Communication Queue/Outbox (סביב 1151–1160) | קריאת Outbox דרך `DATABASE_ADMIN_URL` | לפתור שרת עסק לפי mapping; להפריד בין תור מרכזי ב-Registry ל-Outbox ב-Tenant. |
| פרטי תקשורת (סביב 1323–1480) | פתיחת Tenant Client להצגת Outbox/פרטי הודעה | לנתב לפי server_id; כשל שרת חייב להיכשל סגור. |
| אימות שימוש לפני הפחתת מכסה (סביב 1715–1717) | קריאת Tenant ישירה | אם Tenant לא זמין, אין להפחית מכסה או להציג שימוש כאילו אומת. |
| יצירה באדמין (סביב 2038–2200) | Registry + admin יחיד; CREATE/GRANT/migrations וכתיבת mapping | לבחור ולנעול יעד פעם אחת; לבצע את כל הפעולות וה-rollback באותו server_id; לשמור server_id ב-Registry. |
| שינוי סטטוס (סביב 2391–2403) | עדכון Registry וגם business row ב-Tenant | להתחבר לשרת המשויך ולשמר טיפול בכשל חלקי/retry. |
| בקשת/ביצוע מחיקה (סביב 2634–2867) | קריאת Outbox/מדיה/OAuth, בדיקת pg_database ו-DROP דרך admin יחיד | לשמור snapshot של server_id + database_name + generation בבקשת המחיקה; כל בדיקות הקיום, הקריאות וה-DROP מול אותו שרת. אם mapping השתנה — לעצור ולדרוש הכרעה. לשמר את כל בדיקות הבטיחות הקיימות: גיבוי, locks, הודעות/שריונות לא מוכרעים, media manifest, OAuth revocation ו-audit. |
| דומיינים (סביב 2922–3047) | כתיבה גם ל-Registry וגם לעותק Tenant | לפתור server_id בכל פעולה; לשמר סדר כתיבה, תיקון partial writes ו-idempotency. |

בדיקת `pg_database` במסלול מחיקה חייבת להתבצע מול שרת העסק. שם DB תקין לבדו אינו מזהה את השרת ואינו מספיק לביצוע DROP.

### 28.3 סקריפטים תפעוליים עם חיבור Tenant ישיר

| קובץ | מצב נוכחי | דרישה רב-שרתית |
|---|---|---|
| `backend/scripts/migrate-tenant-schemas.ts` | Registry מ-`SUPERADMIN_DATABASE_URL`; כל Tenant דרך `DATABASE_ADMIN_URL` יחיד | לקרוא server_id לכל mapping, לבצע preflight גלובלי לפני כל apply, להתחבר ל-admin endpoint המתאים, ולשמר postflight/RLS. |
| `backend/scripts/cleanup-expired-crm.ts` | Registry מ-`APP_DATABASE_URL`; בונה Tenant URL מאותו endpoint | לנתב כל Tenant לפי server_id. לשמר preflight לכל העסקים לפני מחיקה, dry-run, retention, locks, retry, וכולל עסקים מושעים במסלול תקשורת. |
| `backend/scripts/backfill-customer-pii-indexes.ts` | Registry מ-`APP_DATABASE_URL`; Tenant URL נבנה מאותו endpoint | לנתב לפי server_id; לשמר מפתחות הצפנה/HMAC, בדיקות schema/counts ואימות. לא להריץ אוטומטית עקב transfer. |
| `backend/scripts/grant-lead-delete.ts` | Registry מ-`SUPERADMIN_DATABASE_URL`; admin יחיד ו-Tenant Client לכל mapping | לבצע GRANT דרך admin endpoint של כל שרת Tenant, לא להניח host אחיד. |
| `backend/scripts/migrate-tenants-to-databases.ts` | כלי legacy חד-שרת: CREATE DB, העתקת רשימת טבלאות קבועה וכתיבת mapping | אינו כלי להעברה בין שרתים. אין להרחיב או להשתמש בו כ-transfer workflow; יש לחסום/לתעד שימוש בסביבה רב-שרתית עד כלי ייעודי. |
| `backend/scripts/migrate-platform-registry.ts` | privileged Registry connection שנגזר מ-`DATABASE_ADMIN_URL`, ודורש same host/port | להשתמש ב-Registry-admin endpoint ייעודי שאינו תלוי ב-Tenant-admin. |
| `backend/scripts/bootstrap-superadmin.ts` | Registry בלבד | נשאר Registry בלבד. |

### 28.4 בדיקות אינטגרציה

- `backend/integration-tests/communicationQueue.integration.ts` משתמש ב-`APP_DATABASE_URL` לבדיקת Registry/queue.
- `backend/integration-tests/platformAuth.integration.ts` יוצר Registry ו-Tenant DB מאותו URL בסביבת בדיקה.
- `crmLeadsQuery.integration.ts` ו-`businessActivity.integration.ts` משתמשים במשתני TEST ייעודיים.
- אלה אינם חיבורי Runtime. יש להוסיף Harness מבודד שבו Registry נמצא בשרת A ו-Tenant בשרת B, ולוודא שאין fallback לכתובות production.

### 28.5 חוזה החיבורים הנדרש

אין להשתמש ב-`DATABASE_ADMIN_URL` יחיד לכל פעולות PostgreSQL. יש להפריד במפורש בין ארבעה תפקידים:

1. **Registry runtime** — חיבור אפליקטיבי רגיל לשרת Registry בלבד.
2. **Registry admin** — חיבור privileged לשרת Registry בלבד עבור Registry migrations/bootstrap ופעולות admin ב-Registry.
3. **Tenant runtime** — חיבור למסד ולשרת שנפתרו מהמיפוי העדכני של העסק.
4. **Tenant admin** — חיבור privileged לשרת של העסק עבור CREATE/GRANT/DROP/migrations ופעולות admin ישירות.

Server catalog צריך להחזיק server_id יציב, provider/service identity, logical name, endpoint/secret reference, TLS/CA policy, enabled/maintenance state, capabilities, connection limits/pool budget ו-health state. `app.tenant_databases` ישמור server_id ומידע mapping בלבד — לא credentials. אין להחזיר credentials ללקוח או ללוגים.

### 28.6 דרישות בטיחות ובדיקות קבלה

- אין fallback ל-Registry, ל-default או ל-Tenant אחר אם השרת המשויך אינו זמין.
- כל פעולה דורשת mapping מלא ומאומת; server_id חסר, generation לא תואם או server disabled עוצרים את הפעולה.
- פעולות destructive חייבות להשתמש ב-snapshot של server_id + database_name + generation. אין להסיק server_id משם DB.
- שינוי default באמצע provisioning אינו משנה את היעד שנבחר. שינוי server assignment בזמן deletion/migration חייב להפעיל lock או conflict.
- יש לבדוק שני עסקים בשני שרתים: כל מסלולי Admin, Outbox ומכסות, סטטוס, דומיינים, cleanup, backfill, grants, migrations, workers ו-deletion.
- יש לבדוק כשל מלא של שרת אחד כשהשני ממשיך לעבוד, וכן כשל באמצע CREATE/DROP/COMMIT, Registry unavailable ו-recovery.
- pool cache key יכלול לפחות server_id, database_name ו-generation/endpoint version; pool ישן לא יקבל עסקאות חדשות לאחר cutover וייסגר רק אחרי drain.
- להוסיף CI/checklist שסורק `new pg.Pool`, `new pg.Client`, `new Pool`, משתני DB ויצירת connection strings, ומחייב סיווג לכל חיבור חדש.

### מסקנה

המעבר ל-multi-server אינו שינוי נקודתי ב-`db.ts`. נדרשת התאמה בשלוש שכבות: Tenant resolver/pools; Platform Admin/provisioning/deletion; סקריפטים תפעוליים ומיגרציות. חיבורי Registry הישירים יכולים להישאר עצמאיים, אך כל חיבור Tenant ישיר חייב לקבל server_id ופרופיל חיבור מתאים. עד להשלמת ההתאמות ובדיקות multi-server מבודדות, אין להפעיל Tenant על שרת PostgreSQL שני.

הסקירה והתיעוד בלבד. לא בוצעו שינויי קוד, SQL, migrations, secrets, Railway/Vercel, provisioning, deletion או העברת נתונים.


### 28.7 השלמת חיבורי Registry קטנים ו-workflows קיימים

- `backend/scripts/issue-token.ts` יוצר token דרך `SUPERADMIN_DATABASE_URL` בלבד. זהו Registry admin operation, לא Tenant DB connection; יש להשאירו מול Registry ולוודא שההרשאות/credentials שלו ייעודיים ל-Registry.
- `.github/workflows/tenant-schema-migrations.yml` מעביר כיום ל-script רק `DATABASE_ADMIN_URL` יחיד ו-`SUPERADMIN_DATABASE_URL`. הוא אינו יכול למקד migrations לפי server_id. ביעד multi-server נדרש workflow שמספק Registry credentials ו-server catalog/secret references מאובטחים, וה-script עצמו יפתור כל Tenant לשרת הנכון. אין להכניס את כל connection strings ל-log או ל-artifacts.
- `.github/workflows/platform-registry-migrations.yml` משתמש כיום באותם שמות secrets (`DATABASE_ADMIN_URL`, `SUPERADMIN_DATABASE_URL`). יש להפריד Registry-admin secret מ-Tenant-admin credentials כדי שמיגרציית Registry לא תהיה תלויה בשרת Tenant.
- `.github/workflows/platform-registry-migration.yml` הוא smoke test מול PostgreSQL service זמני יחיד (postgres:16). הוא בודק migrations/idempotence ל-Registry, אך אינו מוכיח Registry ו-Tenant בשני שרתים עצמאיים.
- לכן נדרשים שני סוגי CI נפרדים: Registry migration tests; ו-multi-server integration tests עם שני PostgreSQL services זמניים, כאשר Registry ב-A ו-Tenant ב-B. בדיקות אלה צריכות לכלול provisioning, resolver, Admin direct connections, migrations ו-failure isolation.


## 29. Workers, webhooks ותהליכי רקע — בדיקת נתיב Tenant בזמן multi-server (24.12.2026)

הבדיקה בוצעה מול `main` ב-commit `e70fbc861cd772913fedae1f37532bf690761e8f`. נבדקו מסלולי Communication Relay/Worker, Push Recovery, Media Cleanup, Google Calendar, Vibrate/Brevo webhooks, OAuth callback, ונתיב האחסון. המיקוד הוא האם תהליך מגיע לנתוני Tenant דרך resolver משותף או פותח חיבור DB עצמאי.

### 29.1 ממצאים לפי תהליך

| תהליך | מקור רשימת העסקים/העבודה | גישה לנתוני Tenant | מצב נוכחי והתאמה נדרשת |
|---|---|---|---|
| Communication Relay / targeted wakeups | Registry: `platform_communication_relay_wakeups` | `relayTenantCommunicationOutbox` קורא ל-`withTenant(tenantId)`; התור המרכזי נשאר ב-Registry | מבנה מתאים עקרונית. לאחר הוספת server_id ל-resolver, כל wakeup יגיע לשרת הנוכחי של העסק. יש לעצור/לנקז wakeups בזמן transfer, ולשמר generation/lease והתאוששות. |
| Communication Worker | Registry: `platform_communication_dispatch_queue` claims jobs לפי tenant_id ו-lease | `prepareCommunicationDispatch` ומסלולי reconciliation משתמשים ב-`withTenant(job.tenant_id)` ל-Outbox העסקי | מתאים עקרונית אך רגיש במיוחד להעברה: worker עשוי לבצע כמה טרנזקציות Registry/Tenant נפרדות ולהמשיך לספק חיצוני. בזמן transfer יש לחסום claim חדש לעסק, להמתין לסיום/expiry של leases, לוודא שלא נותר provider dispatch פעיל, ולהשאיר reconciliation אפשרי לאחר cutover. |
| Vibrate webhook | Registry: חיפוש `tenant_id, communication_id` לפי `provider_run_id` בתור המרכזי | `recordCommunicationProviderResponse` ו-refund נכנסים ל-`withTenant(tenantId)` | אין חיבור Tenant עצמאי. Webhook שמגיע בזמן transfer חייב להמתין/להיכשל retryably עד שהמיפוי והנתונים ביעד עקביים; לאחר cutover עליו לעדכן את ה-Outbox בשרת החדש. אין לאבד provider event או לבצע settlement כפול. |
| Brevo webhook | Registry: `SUPERADMIN_DATABASE_URL`, עדכון `platform_message_recipients` | אין גישת Tenant | Registry-only; אינו תלוי בשרת Tenant. יש לשמור את חיבור Registry מופרד. |
| Push Recovery | Registry: סריקת `app.tenant_databases` + עסקים פעילים | `processPushOutboxForTenant` ו-`processPushOutboxEvent` משתמשים ב-`withTenant` | מתאים עקרונית. הסריקה עוברת על tenant IDs בלבד. יש לעצור recovery לעסק בזמן העברה ולנקז ניסיונות שליחה פעילים; לאחר מכן להריץ recovery מול המיפוי החדש. כרגע סריקת 24 שעות אינה מופעלת בשרת; קיים script חד-פעמי בלבד. |
| Media Cleanup | Registry: סריקת Tenant IDs לעסקים פעילים | בחירת media rows ומחיקת metadata דרך `withTenant`; מחיקת אובייקטים דרך Storage abstraction | Tenant DB routing מתאים עקרונית; האחסון נשאר גלובלי ואינו עובר עם DB בשלב 1. יש לנקז cleanup טרנזקציות לפני transfer כדי שלא יימחק object בזמן העתקת/אימות metadata. ה-scheduler רץ בתהליך API כל 24 שעות. |
| Google Calendar sync | Registry: script סורק Tenant IDs פעילים | `processGoogleCalendarJobs`, token refresh ועדכון job status משתמשים ב-`withTenant` | מתאים עקרונית מבחינת routing. ה-worker ב-Railway כרגע paused; אין להפעילו כחלק מהמעבר. אם יופעל בעתיד, יש לנקז jobs פעילים ולוודא external idempotency מול Google לפני cutover. |
| Google OAuth callback | Tenant ID מתוך state חתום; OAuth state נצרך/נשמר דרך `withTenant` | כל קריאה/כתיבה ל-OAuth state ו-connection דרך `withTenant` | callback יכול להגיע בזמן transfer. יש לשמור את tenant_id וה-state, להחזיר retry בטוח בכשל זמני, ולבצע cutover רק לאחר ניקוז callbacks/טרנזקציות או להבטיח שהנתונים הועתקו באופן עקבי. אין להכניס server endpoint ל-state החתום; השרת נפתר ב-Registry בזמן callback. |
| Appointment reminders | תזכורת נכתבת ל-Tenant Outbox בתוך הטרנזקציה העסקית; dispatch מתבצע דרך התור המרכזי | `scheduleAppointmentReminder` מקבל את db transaction הקיים; Worker/Relay ניגשים בהמשך דרך `withTenant` | אין worker נפרד שמתחבר ל-DB. יש לכלול Outbox ותור מרכזי בהעתקה/consistency checks ולנקז dispatch בזמן transfer, כדי שלא תישלח תזכורת כפולה/ישנה. |
| Media delivery | URL מכיל tenantId + asset filename; `routes/media.ts` קורא Storage ישירות | אין PostgreSQL query בזמן GET media | אינו תלוי בשרת Tenant. נשען על Storage גלובלי ו-key prefix של tenant. שינוי שרת DB לא אמור לשנות URL או object key. |

### 29.2 תובנות תפעוליות

1. **ה-Registry queue הוא control plane, לא מאגר נתוני העסק.** Communication dispatch jobs ו-wakeups מחזיקים tenant_id ו-reference ל-communication_id; גוף ההודעה וסטטוס Outbox נשארים ב-Tenant DB. Transfer חייב לשמור את הקשר בין שני הצדדים.
2. **אין pinning של server_id ב-job כרגע.** זה רצוי עבור עבודה רגילה: ניסיון חדש צריך לפתור את המיפוי העדכני. אבל job שכבר claimed אינו יכול להמשיך באופן חופשי בזמן cutover. נדרש tenant transfer state/lock שמונע claim חדש, ומנגנון drain שממתין לעבודה קיימת.
3. **אין transaction חוצה Registry/Tenant.** תהליכי Communication מבצעים עדכונים בשני הצדדים בנפרד ומסתמכים על idempotency, leases ו-reconciliation. אין לשנות את הסדר/הנחות האלה כחלק מהוספת server_id בלי תכנון נפרד.
4. **Webhook חיצוני אינו נשלט על ידי pause של worker.** Vibrate יכול לשלוח delivery/failure event בזמן transfer. יש לשמור אפשרות retry, לא לאבד event, ולא לאפשר עדכון Tenant ישן אחרי cutover.
5. **יש תהליכים שמבצעים כמה withTenant נפרדים.** למשל Push Recovery בוחר IDs בטרנזקציה אחת ומעבד כל event בטרנזקציה אחרת; Google Calendar claim, קריאת Google ועדכון job נעשים בשלבים נפרדים. לכן בדיקת in-flight צריכה לכלול גם external calls ו-leases, ולא רק חיבורי DB פתוחים.
6. **Locks הקיימים אינם Transfer Locks.** advisory locks של Media Cleanup ו-Push Recovery מונעים ריצה כפולה של אותו תהליך, אך אינם נועלים עסק יחיד מול migration. Communication leases מגנים על job ולא על כל Tenant. נדרש מנגנון ייעודי ברמת Tenant.
7. **Suspension אינה תחליף ל-transfer state.** Push בודק סטטוס עסק לפני dispatch, אך לא כל תהליכי הרקע חולקים אותו gate; העברה צריכה מצב מפורש שמכסה API writes, workers, webhooks, callbacks ו-admin operations.

### 29.3 חוזה Transfer הנדרש לתהליכי רקע

לפני שינוי Registry mapping לעסק:

- לסמן Tenant כ-`migrating` ב-Registry באמצעות lock/version אטומי; למנוע provisioning, שינויי Admin, בקשות עסקיות חדשות ו-claim של jobs חדשים עבור העסק.
- לעצור/לסנן targeted Relay wakeups ו-Communication Worker claims לעסק. אין לעצור בהכרח את ה-worker הגלובלי לעסקים אחרים.
- להמתין ל-Communication jobs שכבר ב-`processing` ול-leases שלהם; לוודא שלא מתבצעת שליחה חיצונית פעילה. עבור provider status לא ודאי יש לבצע reconciliation לפי המדיניות הקיימת לפני החלטת cutover, או להשאיר את ה-Tenant בהמתנה.
- לנקז Push deliveries, Media Cleanup, Google Calendar jobs/OAuth callbacks וטרנזקציות API קיימות. Google Calendar נשאר paused בשלב הנוכחי.
- לשמור webhook events שמגיעים בזמן החלון באמצעות retry מצד הספק או inbox מרכזי durable; לא לאשר event כמעובד אם עדכון ה-Tenant נכשל.
- לבצע snapshot/copy עקבי של כל נתוני Tenant, כולל Outbox, push, OAuth, reminders, ledgers ו-migration ledger; לשמר IDs ו-idempotency keys.
- לבצע cutover אטומי של `server_id + generation`; לאחר מכן כל ניסיון חדש פותר את השרת החדש. יש למנוע כתיבה לשרת הישן ולוודא שכל pool/transaction ישן נוקז.
- לחדש jobs/wakeups/processing מול השרת החדש. Reconciliation חייב לזהות פערים בין Registry queue לבין Tenant Outbox בלי ליצור הודעה או חיוב כפולים.
- להשאיר את מקור הנתונים הישן מבודד/read-only עד השלמת בדיקות; rollback מחייב reconciliation של כל writes/events שנוצרו ביעד החדש.

### 29.4 בדיקות קבלה ייעודיות ל-workers ול-webhooks

- Communication Relay: wakeup קיים בזמן העברה, generation מתעדכן, lease פג, worker נכשל לפני/אחרי כתיבת Outbox, ואין איבוד או כפילות.
- Communication Worker: job pending/processing/waiting_for_capacity, provider response unknown, webhook sent/delivered/failed שמגיע לפני/אחרי cutover, settlement/refund, וכל מכסות ה-BTime והספק.
- Push: event pending/processing, retry, subscription disable/consent revoke, והעברה באמצע recovery.
- Media: cleanup מחזיק row lock ומחכה ל-Storage; transfer ממתין לסיום; media URL/key נשארים זהים.
- Google Calendar: job claimed, token refresh, external request הצליח אך DB commit נכשל, callback OAuth בזמן transfer. אין להפעיל את ה-worker בייצור כחלק מבדיקה זו.
- Failure isolation: שרת Tenant A לא זמין בעוד Tenant B ממשיך לעבוד; כל עבודה של A נשארת retryable ואינה נשלחת ל-B או ל-Registry.
- Observability: לוגים/metrics יכללו tenant_id, server_id, mapping generation, worker/job ID ופעולת transfer — ללא connection strings, tokens, PII או תוכן הודעות.

### מסקנה

במסלולי Workers/Webhooks שנבדקו לא נמצא חיבור PostgreSQL עצמאי חדש ל-Tenant מחוץ לשכבת `withTenant`; רובם משתמשים בגבול הנכון. עם זאת, המוכנות להעברה אינה נובעת מכך בלבד: jobs ו-webhooks פועלים על פני כמה טרנזקציות ולעיתים side effects חיצוניים. לכן נדרש Transfer Lock/State ייעודי ברמת Tenant, drain של leases ועבודות פעילות, retry durable ל-webhooks ו-cutover אטומי עם generation. ה-Registry נשאר control plane; נתוני העסק נשארים במסד Tenant שלו.

הסקירה והתיעוד בלבד. לא בוצעו שינויי קוד, workers, schedules, secrets, SQL, migrations, Railway/Vercel או פעולות על מסדי נתונים.


## 30. חוזה גיבוי ושחזור רב-שרתים

### 30.1 יחידות שחזור
יש לתכנן שלוש יחידות שחזור נפרדות: Tenant יחיד, Registry, ושרת שלם. גיבוי שרת אינו בהכרח מאפשר שחזור עסק יחיד ישירות. יש לתכנן שחזור ליעד מבודד ובדיקת עקביות לפני החזרה לשירות.

### 30.2 התאמה בין Registry לנתוני העסק
- לכל גיבוי עסק יש לתעד tenant_id, server_id, database_name, mapping generation, זמן הגיבוי וגרסת schema.
- יש לשמר התאמה בין Registry queue, Tenant Outbox, מכסות ופעולות חיצוניות. שחזור DB לא מבטל הודעות שכבר נשלחו או פעולות שבוצעו אצל ספק.
- שחזור Registry בלבד עלול להחזיר מיפוי ישן לאחר transfer; אין להפעיל אוטומטית את המיפויים ששוחזרו בלי reconciliation מול מצב השרתים.
- יש לתעד בנפרד מדיה ואחסון; גיבוי PostgreSQL אינו גיבוי לקבצי המדיה.

### 30.3 תהליך שחזור מבוקר
1. לזהות את היקף האירוע ואת נקודת השחזור הרצויה.
2. לשחזר לסביבה מבודדת ולא לדרוס את המקור.
3. לאמת schema, migration ledger, נתונים, sequences, קשרים, מדיה ומיפוי עסק.
4. לבדוק פעולות חיצוניות ותורים שכבר בוצעו מאז נקודת הגיבוי, ולמנוע שליחה או חיוב כפולים.
5. לקבל אישור מפורש לפני החלפת מיפוי או החזרת נתונים לייצור.
6. לבצע cutover מבוקר עם generation חדש, ניקוז עבודה פעילה ובדיקות קבלה.
7. לשמור את המקור עד אישור תקינות ותוכנית rollback המתחשבת בכתיבות חדשות.

### 30.4 מדיניות תפעולית שטרם הוכרעה
נדרשת החלטה על RPO/RTO לכל סוג שחזור, תדירות גיבוי, retention, מיקום גיבויים נפרד, עלות, אחריות ובדיקות שחזור תקופתיות. אין להציג ערכים אלה כמוגדרים לפני אישור. יש לתעד תוצאות restore drill בפועל ולא להסתפק בקיום גיבוי.

### 30.5 מצב נוכחי והגבלות
לפי הסקירה בסעיף 24, בשרת הראשי נצפה גיבוי ידני יחיד ללא restore drill מאומת; בשרת המשני לא נצפו גיבויים. אין להסיק מכך יכולת שחזור מוכחת. השרת המשני אינו יעד בדיקה מאושר, ואין לאפסו או לשחזר אליו ללא אישור מפורש. בשלב הראשון ה-Registry והייצור נשארים במקומם; בדיקת עסק חדש על שרת שני תתבצע רק לאחר אישור יעד נקי ומבודד.

## 31. סדר ביצוע ושערי אישור

1. לסיים מסמך החלטות וגבולות: Stage 1 הוא PostgreSQL רב-שרתים בלבד; אין שינוי התנהגות עסקית, אחסון או ספק הודעות.
2. להכין מימוש נפרד לקטלוג שרתים, Registry mapping ו-resolver; ברירת המחדל לעסקים חדשים בלבד, ללא fallback.
3. להתאים provisioning, Admin, migrations וסקריפטים; בדיקות אוטומטיות עם Registry בשרת A ו-Tenant בשרת B.
4. להכין תהליך transfer מבוקר, לרבות עצירת עבודה, drain, cutover ו-reconciliation. אין להפעיל העברה בייצור במסגרת בדיקת provisioning.
5. להשלים בדיקות קבלה לכל המסלולים העסקיים, תהליכי הרקע והכשל המבודד; סקירת אבטחת מידע ייעודית היא שער נפרד שטרם הושלם.
6. לאחר אישור מפורש ליעד בדיקה נקי, לבדוק עסק חדש בשרת השני כאשר Registry נשאר במקור. השרת המשני הקיים אינו מאושר לשימוש או איפוס.
7. כל מיזוג, migration, שינוי תשתית או העברת עסק בייצור דורשים אישור מפורש נפרד.

### 31.1 גבולות סקירה ומצב החלטות
הסקירה עד כה מתמקדת בארכיטקטורת multi-server ותלויותיה, ולא מהווה אישור מוכנות לשוק של כלל BTime. מיפוי מפתחות והפרדת מסדים אינו תחליף לסקירת אבטחה מלאה. לא הושלמה סקירת אבטחת מידע מערכתית; אין לסמן אותה כתקינה או סגורה.

המשתמש הבהיר כי כרגע לא יוקם מנגנון גיבוי חדש. מדיניות retention ו-RTO/RPO הוזכרה כהסבר לעתיד בלבד, לא כמשימה מאושרת. אין לבצע שינוי בגיבויים קיימים.

המסמך הוא תכנון בלבד. לא בוצעו שינויי קוד, מיגרציות, נתונים או תשתית.

## 32. סקירת אבטחת מידע — ממצאי קוד, פערי הוכחה ושערי חסימה (24.12.2026)

הסקירה סטטית מול קוד main והמיגרציות. לא בוצעו בדיקות חדירה, לא נפתחו ערכי secrets ולא בוצעו שאילתות הרשאות ב-PostgreSQL החי. הממצאים מתארים מה הקוד מנסה לאכוף ומה עדיין לא הוכח בפריסה.

### 32.1 בידוד Tenant ו-RLS

**ממצאים חיוביים**
- backend/src/db.ts: withTenant פותח transaction, מגדיר app.current_tenant באמצעות set_config(..., true), ומבצע COMMIT/ROLLBACK לפני שחרור החיבור. כך ה-context transaction-local ואינו אמור לדלוף לשימוש הבא ב-pool.
- backend/migrations/tenant-schema.sql: app_runtime מוגדר NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS. טבלאות Tenant מרכזיות מוגדרות ENABLE + FORCE RLS עם policy הקושר tenant_id ל-app.current_tenant_id().
- public.access_tokens מוגנת ב-RLS ללא policy ל-app_runtime; הגישה מיועדת דרך פונקציות resolver ולא SELECT ישיר.
- tenant-022 מצמצמת ארבע policies לתפקיד app_runtime במקום PUBLIC.
- פונקציות resolver מרכזיות שנבדקו משתמשות ב-SECURITY DEFINER וב-search_path קבוע.

**פערים/חסימות**
- withTenant אינו מבצע SET ROLE app_runtime; חיבור Tenant נגזר מ-APP_DATABASE_URL. לא נבדק username בפועל. לכן לא הוכח שה-runtime בפריסה מתחבר כ-app_runtime ולא כבעלים/superuser/תפקיד BYPASSRLS. אם החיבור הוא בתפקיד עוקף RLS, FORCE RLS לא יגן מפניו. זהו שער אבטחה חוסם.
- app_superadmin מוגדר BYPASSRLS במכוון. יש לאמת שהוא משמש רק בנתיבי Super Admin, עם credentials נפרדים, ואינו משמש בנתיבי לקוח/בעל עסק.
- tenantRlsPostflight.ts בודק רשימת טבלאות ידועה מראש, FORCE RLS ומדיניות צפויה. הוא אינו מוכיח שכל טבלה חדשה עם נתוני Tenant נכללה, ואינו בודק role identity, memberships, owner, superuser/BYPASSRLS או grants מלאים. נדרש postflight שמגלה אוטומטית טבלאות ו-partitioned tables עם tenant_id, מסווג חריגים, ובודק role attributes והרשאות.
- DB נפרד לכל Tenant הוא גבול בידוד נוסף, אך אינו תחליף להרשאות DB נכונות או לבדיקת RLS.
- tenant-schema.sql יוצר roles עם סיסמאות placeholder CHANGE_ME_* רק אם role חסר. יש לוודא שתהליך provisioning אינו משאיר credentials אלה בשימוש ושסיסמאות roles מנוהלות מחוץ ל-bootstrap. מצב roles החי לא נבדק.

### 32.2 חיבורי PostgreSQL, TLS והרשאות

- config.ts מגדיר DATABASE_SSL כברירת מחדל false.
- כאשר TLS מופעל, חיבורי PostgreSQL בקוד משתמשים ב-rejectUnauthorized:false. לכן אין אימות CA/hostname מלא דרך הגדרה זו.
- בבדיקת שמות משתני Railway לא נמצא DATABASE_SSL בשירות API או CRM runner. אין בכך הוכחה שאין הצפנה ברשת של Railway, אך אין הוכחה שהאפליקציה אוכפת TLS מאומת מקצה לקצה.
- נדרשת הפרדה בין Registry runtime, Registry admin, Tenant runtime ו-Tenant admin. אין לשתף credentials בעלי הרשאות DDL/BYPASSRLS עם runtime.
- כל server entry עתידי חייב לכלול TLS/CA policy, role identity ו-secret reference משלו; אין לשמור credentials במיפוי Tenant או בלוגים.

### 32.3 הצפנה, PII ומפתחות

- customerPiiCrypto.ts משתמש ב-AES-256-GCM עם nonce אקראי ו-AAD הכולל tenant_id, entity ו-field; מפתח HMAC לחיפוש נפרד.
- FIELD_CONTEXTS מגביל שדות נתמכים. נדרש data inventory לכל עמודה רגישה, כולל legacy, טבלאות הודעות, exports ולוגים. קיום helper אינו מוכיח שכל נתיב כתיבה משתמש בו.
- decryptCustomerPii מאפשר fallback לערך legacy כאשר ciphertext חסר. לכן יש להוכיח שכל נתוני העבר הועברו ושאין נתיבי כתיבה חדשים ל-plaintext לפני הצהרה על הצפנה מלאה.
- managementTokenCrypto.ts מצפין management token ב-AES-256-GCM עם version v1; נדרש key version/rotation ושמירת מפתחות קודמים בזמן מעבר.
- pushCrypto.ts, googleCalendarService.ts ו-customerPiiCrypto.ts משתמשים במפתחות שונים למטרות שונות. יש לשמר אותם בכל backend/worker שצריך לפענח מידע; מעבר DB אינו מעתיק מפתחות.
- נדרשת תוכנית rotation מדורגת: key id/version ב-ciphertext, קריאה זמנית עם מפתח קודם, כתיבה עם חדש, re-encryption/backfill, אימות ורק אז הסרת הישן. אין לבצע rotation במסגרת multi-server ללא אישור נפרד.

### 32.4 זהות, sessions, הרשאות API ו-Webhooks

- auth.ts משתמש ב-scrypt לסיסמאות; session token אקראי נשמר כ-SHA-256 digest ב-Registry; cookie מוגדר HttpOnly ו-SameSite=Lax, וב-production גם Secure. תוקף session בקוד שלושה ימים; verification/reset tokens נשמרים hashed ותוקפם מוגבל.
- קיימים rate limits ל-login, registration, resend ו-verify, וכן rate limit כללי. נדרשת בדיקת account enumeration, reset abuse, session revocation, multi-device ו-CSRF בכל פעולות state-changing.
- admin.ts פותר Super Admin לפי session ו-role. נדרש לבדוק כל route בנפרד: authentication, authorization לפי role, tenant scope ופעולות destructive עם audit trail.
- Vibrate webhook מאמת HMAC על raw body, משווה timing-safe ודוחה timestamp מחוץ לחלון של חמש דקות. נדרשת בדיקת replay/idempotency בסביבת בדיקה.
- Brevo webhook ונתיבי recovery פנימיים דורשים סקירה של token handling, rotation, replay, rate limits וחשיפת endpoint.
- trustProxy=true ו-forwarded host/IP משמשים מאחורי Railway/Vercel. יש לאמת שה-proxy boundary מוגדר נכון ושכותרות forwarded אינן ניתנות לזיוף מנתיב ישיר.
- Vercel Preview מחובר ל-Production API לפי סעיף 25; הערות read-only אינן guard טכני. עד guard שנבדק, אין לבצע כתיבות דרך Preview.

### 32.5 מדיה, קבצים ולוגים

- catalog.ts מגביל העלאה לקובץ יחיד עד 10MB ומעביר תמונות דרך image processing; media.ts מגביל שמות/תבניות UUID ומוסיף nosniff ו-CSP.
- מדיה נגישה ב-URL ציבורי לפי tenant prefix; יש לוודא שאין מסמכים או קבצים פרטיים במסלול הציבורי.
- נדרשת בדיקה של metadata/EXIF, decompression bombs, parser limits, MIME sniffing, SSRF דרך URL חיצוני, הרשאות Storage ומחיקה.
- לוגים חייבים להימנע מ-session tokens, management URLs, OAuth tokens, PII, message bodies, raw webhook bodies ו-connection strings. קיים redaction חלקי ב-URL serializer; נדרש audit לכל logger ו-worker.

### 32.6 שערי אבטחה לפני מעבר multi-server

1. לאמת בפועל את זהות ה-DB role של APP_DATABASE_URL/Tenant runtime בכל סביבה: app_runtime או תפקיד runtime שקול עם NOBYPASSRLS, ללא superuser וללא owner privileges.
2. לאמת בנפרד Registry runtime/admin ו-Tenant admin; לבדוק rolsuper, rolbypassrls, rolcreaterole, memberships, grants ובעלות.
3. להרחיב RLS postflight לגילוי אוטומטי של כל טבלת Tenant, policies, FORCE RLS, roles וחריגים מאושרים.
4. לבצע integration tests עם שני Tenants ושני שרתי PostgreSQL, כולל גישה ללא tenant context, context שגוי, pool reuse, admin role ו-failure isolation.
5. להשלים TLS verification לכל endpoint.
6. להשלים inventory PII ולהוכיח שכל נתיבי write/read, export, webhook ו-worker משתמשים בהצפנה הנכונה.
7. לבדוק routes רגישים, session lifecycle, CSRF, rate limits, webhooks, uploads, SSRF, logs ו-Preview write guard.
8. לבצע סקירת אבטחה ייעודית ובדיקות מבוקרות בסביבה מבודדת לפני הצגת אישור אבטחה.

**סטטוס אבטחה:** קיימים מנגנוני הגנה משמעותיים בקוד, אך אבטחת מידע מערכתית אינה סגורה. סעיפים 1–3 הם חסמי אימות קריטיים; עד שיוכחו, אין לאשר את RLS כגבול בידוד פעיל בפריסה.

## 33. סיכום מערכת, פערים ותוכנית סגירה

### 33.1 מה נסקר עד כה

| תחום | היקף הסקירה | מצב |
|---|---|---|
| Registry ו-Tenant DB | מיפוי, resolver, pools, provisioning, deletion | נסקר; נדרשת התאמת multi-server |
| Admin ופעולות ישירות | חיבורי Tenant ישירים, quota, Outbox, domains, deletion | נתיבים מרכזיים נסקרו; נדרש server-aware routing |
| migrations ו-CI | scripts, preflight/postflight, workflows | נסקר; CI דו-שרתים חסר |
| Booking ו-Waitlist | זרימות עסקיות, זמינות, המרות, עדכונים וביטולים | כללי מערכת ותנאי בדיקה תועדו; נדרשת רגרסיה מלאה אחרי שינוי resolver |
| CRM ו-retention | cleanup, קשרים, תורים וחיבורי DB | תהליכים מרכזיים נסקרו; נדרשת רגרסיה |
| הודעות ותזכורות | Outbox, queue, quota, providers, reminders, webhooks | נתיבי רקע נסקרו; נדרשות בדיקות transfer ו-idempotency |
| Push ו-Google Calendar | workers, OAuth, tokens ו-jobs | נסקרו; Google worker נשאר paused |
| Media/Storage | העלאה, cleanup, URL ואחסון גלובלי | נסקר; לא חלק משלב 1 |
| Auth/Identity | accounts, sessions, password/token flows | סקירת קוד חלקית; לא audit מלא |
| אבטחת מידע | RLS, roles, encryption, TLS, API, logs, uploads | סקירת קוד ראשונית; פתוח וחוסם אישור |
| Railway/Vercel | שמות משתנים, שירותים, deployments ו-Preview | נבדקו לקריאה בלבד; לא בוצעה בדיקת E2E |
| גיבויים | מצב קיים וגבולות שחזור | אין משימה להקים מנגנון גיבוי חדש כרגע; אין לשנות מצב קיים |

### 33.2 פערים שנותרו לסגירה

- אימות role identity והרשאות בפועל ב-PostgreSQL, בלי חשיפת סיסמאות.
- הרחבת RLS postflight לכיסוי אוטומטי של schema עתידי.
- השלמת סקירת אבטחה לכל endpoints והזרימות הרגישות.
- הצלבת כל migration/table מול RLS/grants, כולל פונקציות וטריגרים.
- בדיקת TLS מאומת לכל שרת DB.
- בדיקות multi-server אוטומטיות ו-failure isolation.
- רגרסיה מלאה של תהליכים עסקיים לאחר החלפת resolver.
- אימות CI/tests עדכני לפני הצעת מיזוג; אין להניח שקיימות בדיקות פעילות רק משום שקובצי workflow קיימים.

### 33.3 סדר העבודה מכאן

A. השלמת audit סטטי: מיפוי כל טבלאות, policies, grants, functions, triggers, routes, שימוש ב-secrets ושדות מידע רגיש; תיעוד ללא שינוי קוד.

B. אימות הרשאות בסביבת בדיקה מבודדת: role/RLS ו-TLS; אין לבצע כתיבות או בדיקות חיות בייצור.

C. השלמת design review: הצלבה עם כל התהליכים העסקיים, סגירת סתירות והקפאת חוזה ארכיטקטוני.

D. מימוש בשלבים נפרדים ורק לאחר אישור: server catalog + Registry mapping; resolver/pools; provisioning/Admin/scripts; multi-server tests; ולבסוף transfer.

E. בדיקת שרת שני רק לאחר אישור מפורש של יעד נקי ומבודד. אין להשתמש או לאפס את btime-temp-backup-postgres ללא אישור נפרד.

### 33.4 גבולות והצהרת מצב

המסמך מרכז סקירה ארכיטקטונית רחבה, אך אינו תחליף לאישור אבטחה, בדיקות עומס, בדיקות חדירה או בדיקת end-to-end. לא הוקם מנגנון גיבוי חדש ולא הוגדרה כרגע מדיניות גיבוי חדשה. לא בוצעו שינויי קוד, SQL, migrations, secrets, נתונים, Railway או Vercel. כל מימוש, מיזוג או פעולה בייצור דורשים אישור מפורש.


## 34. השלמת הצלבת migrations חדשים מול RLS postflight

בהצלבה ממוקדת של migrations 059 ו-060 מול backend/src/tenantRlsPostflight.ts נמצאו ארבע טבלאות Tenant חדשות שמוגדרות עם ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY ו-policy ל-app_runtime במיגרציות, אך אינן מופיעות במערך rlsExpectations של postflight:

- public.customer_reviews
- public.customer_review_reports
- public.business_activity_events
- public.business_activity_monthly_summaries

המשמעות אינה שהטבלאות בהכרח חשופות: המיגרציות שלהן כן יוצרות RLS ו-policy. הפער הוא שבדיקת ה-postflight הקיימת לא תיכשל אם בעתיד policy/FORCE יוסר או ייפגם באחת מהן, כי היא אינה בודקת אותן. זהו ממצא קונקרטי שמחזק את הצורך בגילוי אוטומטי של כל טבלת Tenant ולא ברשימה ידנית בלבד.

מיגרציות 063–066 שנבדקו מוסיפות/משנות עמודות קיימות ב-appointments, customer_communication_preferences, communication_outbox ו-products; לא זוהתה בהן יצירת טבלת Tenant חדשה. יש להמשיך להצליב את יתר שרשרת המיגרציות לפני סגירת audit.

לא שונה קוד או SQL; זהו ממצא תיעודי בלבד.

## 35. הצלבת מיגרציות Tenant מול RLS ו-postflight — הרחבה

הושלמה בדיקה ממוקדת של tenant-schema.sql ושל שרשרת migrations 001–066, בדגש על כל CREATE TABLE חדש ועל מסלול RLS.

### 35.1 תמונת מצב

- ה-schema הבסיסי מגדיר RLS + FORCE RLS ל-businesses, business_domains, access_tokens ולטבלאות הליבה; access_tokens ללא policy ל-app_runtime בכוונה.
- migrations 002, 004, 006, 008, 009, 013, 018, 024, 025, 027, 034, 035, 040, 059 ו-060 כוללות הגדרת RLS מפורשת לטבלאות החדשות או לטבלאות שנוצרו בהן.
- migrations 003 ו-010–012/014–017/019–023/026/028–033/036–039/041–058 שנבדקו הן בעיקר הרחבות, שינויי מבנה, אינדקסים, פונקציות או triggers לטבלאות שכבר קיימות; לא זוהתה בהן יצירת טבלת Tenant חדשה ללא טיפול RLS נלווה.
- טבלאות Push שנוצרו ב-013 מוגנות שם; שמות חלקן שונו ב-018, ויש לוודא שבסוף השרשרת נשמרו policies ו-FORCE RLS גם לאחר rename.
- sms_outbox שנוצרה ב-025 עם RLS שונתה בהמשך ל-communication_outbox; יש לאמת את מצב ה-policy לאחר כל rename/upgrade בפועל.

### 35.2 פערי כיסוי ב-tenantRlsPostflight.ts

בהשוואה ל-schema ולשרשרת המיגרציות, רשימת rlsExpectations אינה כוללת לפחות את הטבלאות הבאות, אף שהן Tenant-scoped ומוגדרות עם RLS במקור:

- lead_customer_search_grams — מוגדרת ב-tenant-schema וגם ב-tenant-024.
- communication_provider_event_ledger — מוגדרת ב-tenant-040.
- communication_monthly_summaries — מוגדרת ב-tenant-040.
- customer_reviews ו-customer_review_reports — מוגדרות ב-tenant-059.
- business_activity_events ו-business_activity_monthly_summaries — מוגדרות ב-tenant-schema וגם ב-tenant-060.

לכן היעדרן מ-postflight אינו הוכחה שהטבלאות חשופות; ה-migrations מגדירות להן RLS. הפער הוא שהבדיקה האוטומטית אינה תופסת regression עתידי בהגנה שלהן.

נמצאו גם מגבלות במנגנון הבדיקה:
- חיבור pg_class מסנן relkind = 'r' בלבד ולכן אינו מכסה partitioned tables (relkind = 'p') אם יתווספו בעתיד.
- בדיקת policy נשענת על LIKE למחרוזת current_tenant_id ולא מאמתת AST/ביטוי מדויק, פקודת policy, permissive/restrictive או היעדר policy נוסף שמרחיב גישה.
- בדיקת roles @> app_runtime מאמתת שה-role מופיע, אך לא בהכרח שה-policy מוגבלת רק אליו.
- אין בדיקה של role attributes, role memberships, table owner, grants, sequence/function privileges או default privileges.

### 35.3 מסקנת אבטחה

לא נמצאה בבדיקת המיגרציות הממוקדת טבלה חדשה שנוצרה במיגרציה ונשארה ללא RLS במוצהר. עם זאת, ה-postflight אינו מכסה את כל הטבלאות והמאפיינים, ולכן אינו שער אבטחה מלא. אין להסיק ממנו שה-schema כולו מאובטח.

המשימה הנדרשת היא להפוך את postflight לגילוי אוטומטי של כל relation tenant-scoped, כולל partitioned tables, ולבדוק RLS/FORCE, policies, role scope, owner, grants, sequences, functions וחריגים מאושרים. יש להוסיף את שבע הטבלאות לעיל לכל הפחות גם כפתרון ביניים מפורש.

הבדיקה נעשתה סטטית בקוד ובמיגרציות בלבד; לא הורצו SQL או migrations, ולא נבדק מצב ה-DB החי.

## 36. Registry — הרשאות, גבולות אמון ו-Security Definer

נבדקו migrations 000–006 של Registry, לצד auth.ts, tenant.ts ונתיבי Admin.

### 36.1 מודל ההגנה שונה מזה של Tenant DB
- ב-Tenant DB ההפרדה נשענת על DB נפרד לעסק, RLS/FORCE RLS ותפקיד app_runtime.
- ב-Registry המרכזי migrations 000–006 אינן מגדירות RLS לטבלאות Registry. ההגנה מבוססת בעיקר על GRANT/REVOKE לפי תפקיד, פונקציות SECURITY DEFINER וגבולות API.
- לכן אין להחיל את מסקנות Tenant RLS על Registry. נדרש audit נפרד של כל טבלת Registry, כל תפקיד וכל query ישיר.
- app.tenant_databases נותנת ל-app_runtime SELECT בלבד ול-app_superadmin כתיבה; זה תואם את עקרון runtime read / admin write, אך במודל multi-server יש להוסיף server_id/generation ולוודא שאין דרך לשנות mapping דרך runtime.
- platform_users, platform_sessions, platform_email_tokens, platform_business_owners, platform_subscriptions, business_deletion_requests ו-platform_audit_log נשללות מ-PUBLIC ומ-app_runtime ומוענקות ל-app_superadmin לפי migration 001.
- platform_content מאפשרת SELECT ל-app_runtime; כתיבת תוכן והודעות שמורה ל-app_superadmin. platform_retention_policies ו-platform_channel_entitlements מוגדרות גם הן עם grants מפורשים ומצומצמים.

### 36.2 פונקציות SECURITY DEFINER
- פונקציות resolver ל-slug/domain/token, בדיקת נגישות subscription, authorize_tenant_management ופעולות onboarding/plan משתמשות ב-SECURITY DEFINER עם search_path קבוע ל-pg_catalog, public.
- הרשאות EXECUTE נשללות מ-PUBLIC ומוענקות לתפקידים מוגדרים; יש לשמר זאת בכל migration/שחזור/שרת Registry חדש.
- חלק מהפונקציות מקבלות tenant_id כפרמטר ומאפשרות ל-app_runtime לקבל מידע/לבצע פעולה בהקשר tenant נתון. בפרט complete_tenant_onboarding(uuid) מעדכנת לפי UUID שהועבר לה, וההרשאה ניתנת ל-app_runtime. יש לוודא שה-API קורא לה רק לאחר אימות בעלות/tenant scope; לשקול הגבלת הפונקציה ל-context מאומת או API wrapper צר יותר.
- אין להוסיף פונקציות SECURITY DEFINER חדשות ללא search_path קבוע, REVOKE EXECUTE FROM PUBLIC, grants מינימליים, בדיקת owner ו-review של כל SQL פנימי.

### 36.3 פערי אימות Registry
- אין postflight מקביל שמוודא אוטומטית את grants/role attributes/owners/sequence privileges/function EXECUTE עבור Registry.
- לא הוכח מה הם grants בפועל של public.businesses, public.business_domains וכל הטבלאות המרכזיות בכל סביבה. migrations חלקיות מגדירות grants לטבלאות מסוימות, אך לא קיימת כרגע מטריצת הרשאות מלאה ומאומתת לכל טבלה.
- לא נבדקו בפועל memberships של app_runtime/app_superadmin, בעלות אובייקטים, superuser/BYPASSRLS או חיבורי השירותים.
- במעבר ל-Registry נפרד/ספק אחר, יש להקים roles ו-grants באופן מפורש ואחיד, לא להסתמך על grants ברירת מחדל של ספק או על בעלות מקרית של המשתמש שיצר את הטבלה.

### 36.4 דרישות קבלה
1. לבנות מטריצת Registry מלאה: טבלה/sequence/function, owner, grants ל-PUBLIC/app_runtime/app_superadmin, שימושים בקוד ומטרת גישה.
2. להוכיח ש-app_runtime אינו יכול לכתוב platform identity, subscriptions, tenant placement, audit או provider routing.
3. להוכיח ש-app_superadmin אינו משמש במסלולי runtime רגילים וש-credentials מופרדים.
4. לבדוק כל SECURITY DEFINER: search_path, owner, execute grants, קלט tenant_id, side effects וחשיפת מידע.
5. להוסיף Registry permission postflight ולהריץ אותו ב-CI ובכל Registry חדש/מיגרציה.
6. להוסיף בדיקות שליליות: runtime SELECT/INSERT/UPDATE/DELETE לכל משפחת טבלאות, ניסיון לשנות tenant mapping, קריאה לפונקציות עם tenant_id זר, וגישה ל-session/token tables.
7. ב-multi-server, לשמור את Registry כמקור סמכות יחיד למיפוי Tenant; runtime רשאי לקרוא placement אך לא לשנותו.

הבדיקה היא סטטית. לא הורצו שאילתות grants/roles ב-Registry החי ולא בוצעו ניסיונות גישה.

## 37. Registry API, Admin authentication ו-session review

### 37.1 Admin authentication boundary
- admin.ts מחיל preHandler על כל /api/admin ומאמת או Bearer token מול SUPERADMIN_API_TOKEN באמצעות timingSafeEqual, או session פעיל ב-Registry עבור משתמש super_admin שאינו disabled.
- זהו guard מרכזי חיובי, אך SUPERADMIN_API_TOKEN הוא credential חלופי בעל הרשאות Admin רחבות. נדרש לוודא שהוא מוגבל לשימושים תפעוליים נדרשים, שמור ב-secret manager, אינו משמש בדפדפן, אינו נחשף בלוגים/CI, ניתן לסיבוב, ומוגן באמצעות rate limit/monitoring. אין לקרוא או לשנות את ערכו במסגרת הסקירה.
- resolveSuperAdminActor משייך פעולות למשתמש כאשר session קיים; כאשר נעשה שימוש ב-API token, actor הוא ערך כללי ללא user id. יש לוודא שה-audit log עדיין מזהה מקור/מערכת, ושאין פעולות רגישות ללא attribution מספק.
- קיימות בדיקות אינטגרציה שמוודאות ש-Admin דוחה משתמש אנונימי ובעל עסק רגיל; יש לוודא שהן מכסות את כל route families ואת שני מנגנוני האימות.

### 37.2 Account sessions ו-password flows
- auth.ts משתמש ב-scrypt עם salt אקראי ופרמטרים קבועים, ומשווה hash באמצעות timingSafeEqual.
- session token אקראי נשמר כ-SHA-256 digest ב-Registry; cookie HttpOnly, SameSite=Lax, וב-production Secure; תוקף שלושה ימים.
- logout מוחק את ה-session הנוכחי; reset password צורך את כל reset tokens הפתוחים ומוחק את כל ה-sessions של המשתמש. Forgot-password מחזיר תשובה אחידה שאינה מגלה אם החשבון קיים, וקישורי reset מוגבלים ל-30 דקות.
- login/register/forgot/reset מוגבלים ב-rate limit נקודתי. יש לבדוק גם rate limit לפי חשבון/כתובת IP מאחורי proxy, ניסיונות distributed, ויכולת ניטור brute force.
- ה-cookie מוגדר SameSite=Lax, אך לא נמצאה ב-server.ts הגנת CSRF מרכזית או בדיקת Origin/Referer מפורשת. אין לקבוע מכך שקיימת חולשה ניתנת לניצול: SameSite ו-CORS מספקים שכבות הגנה שונות. יש לבצע threat-model ובדיקות דפדפן מבוקרות לכל פעולות שינוי מצב, לרבות Admin, account settings ו-business management.

### 37.3 Registry ללא RLS — משמעות תפעולית
Registry מכיל נתונים חוצי עסקים מטבעו, ולכן היעדר RLS אינו בהכרח פגם. עם זאת, הוא מגדיל את החשיבות של least-privilege grants. יש לבנות מטריצת הרשאות מלאה ולבדוק כל שאילתת Registry ישירה בקוד מול התפקיד שבו היא רצה. אין להניח ש-APP_DATABASE_URL ו-SUPERADMIN_DATABASE_URL מייצגים roles נכונים רק על סמך שמות המשתנים.

### 37.4 בדיקות קבלה נוספות
1. בדיקות route-by-route לאימות Admin, לרבות owner session, super_admin session, bearer token, token חסר/שגוי/מבוטל ו-session revoked.
2. אימות שה-Bearer token אינו מתקבל בנתיבי public/auth ואינו נרשם בלוגים.
3. בדיקות CSRF מבוקרות לכל פעולות POST/PUT/PATCH/DELETE עם cookie session, כולל origin זר ו-subdomain.
4. בדיקות reset token חד-פעמי, פקיעה, replay, שינוי סיסמה וביטול sessions בכל המכשירים.
5. בדיקת attribution לכל פעולת Admin, כולל שימוש ב-API token, ויכולת לקשר audit event ל-actor אמיתי או service identity.
6. בדיקת rate limiting מאחורי proxy והגדרת trustProxy מול כתובות proxy מורשות בלבד.

הסקירה היא סטטית. לא בוצעו ניסיונות login, CSRF, brute force או שימוש ב-Admin token; לא נקראו secrets ולא שונו הגדרות.


## 38. Customer PII encryption — field coverage, legacy data and key lifecycle

נבדקו `customerPiiCrypto.ts`, נתיבי Public/Manage/Appointments/Waitlist, `communicationOutbox.ts`, המיגרציות `tenant-024-customer-pii-encryption.sql` ו-`tenant-063-appointment-customer-name-pii.sql`, וכן `backfill-customer-pii-indexes.ts` ובדיקות היחידה.

### 38.1 המנגנון הקריפטוגרפי הקיים
- ערכי PII מוגנים ב-AES-256-GCM עם מפתח 32-byte, nonce אקראי של 12 bytes ו-authentication tag של 16 bytes.
- ה-ciphertext כולל prefix/version `btime-pii:v1:`; ה-AAD קושר כל ערך ל-`tenant_id`, לטבלה ולשדה. לכן העתקת ciphertext לעסק אחר או לשדה אחר אמורה להיכשל בפענוח.
- המימוש מגביל את ההצפנה ל-whitelist של הקשרים מוגדרים, ונכשל סגור אם המפתח חסר/שגוי או אם ה-ciphertext פגום.
- קיימים unit tests ל-round-trip בעברית/אנגלית, nonce שונה, הפרדה בין Tenant/field, זיהוי שינוי ciphertext, מפתח חסר/שגוי וקריאות legacy.
- זהו מנגנון קריפטוגרפי סביר ברמת הקוד, אך הוא אינו מוכיח שהנתונים החיים כבר מוצפנים או שכל מסלולי הכתיבה משתמשים בו.

### 38.2 מיפוי הכיסוי שנמצא בקוד
| מקור/טבלה | שדות | כתיבה חדשה שנבדקה | קריאה |
|---|---|---|---|
| `leads` | `customer_name`, `customer_phone` | Public route כותב ל-`*_encrypted` ומשאיר עמודות plaintext כ-NULL | Manage/CRM מפענחים לצורך הצגה וחיפוש |
| `appointments` | שם וטלפון לקוח | יצירת תור ידנית וזרימות תורים משתמשות ב-encryption helper | לוח השנה מפענח לפני החזרת הנתונים לעסק |
| `waitlist_entries` | שם וטלפון לקוח | בקשת המתנה ציבורית כותבת ciphertext; הטלפון מקבל גם blind index | מסך ניהול/בדיקת כפילויות מפענחים לפי הצורך |
| `communication_outbox` | טלפון נמען, תוכן הודעה, management URL | `communicationOutbox.ts` מצפין את שלושת השדות לפני INSERT | Worker/Admin מפענחים רק לצורך שליחה או תצוגה מורשית |
| `lead_customer_search_grams` | HMAC tokens | נבנים ממידע מפוענח לצורך חיפוש CRM | חיפוש משווה tokens ואז מפענח מועמדים |

### 38.3 ממצא חשוב: הצפנת נתונים היסטוריים אינה מוכחת
- `tenant-024` מוסיפה עמודות ciphertext ומשאירה את עמודות ה-plaintext הישנות לתאימות/rollback. ה-constraints של `leads` מונעים שמירה כפולה באותו שדה, אך אינם מחייבים שכל רשומה תהיה מוצפנת.
- ב-`waitlist_entries` ובטלפון של `appointments` ה-constraint בודק שיש בדיוק אחד משני הייצוגים — plaintext או ciphertext. הוא אינו מחייב שהייצוג יהיה ciphertext, ולכן רשומות ישנות יכולות להישאר plaintext.
- `decryptCustomerPii` מקבלת במפורש ערך legacy plaintext כאשר עמודת ciphertext ריקה. זו תאימות מכוונת, אבל המשמעות היא שהמערכת ממשיכה לתמוך בקריאת PII לא מוצפן.
- `backfill-customer-pii-indexes.ts` אינו backfill של הצפנה: הוא קורא/מפענח את השם והטלפון הקיימים, בונה HMAC search tokens ל-Leads ו-phone lookup hash ל-Waitlist, ומאמת את האינדקסים. הוא אינו מעדכן את `customer_name_encrypted` או `customer_phone_encrypted` ואינו מאפס את עמודות ה-plaintext.
- בבדיקת המיגרציות והסקריפטים שנמצאו לא אותר תהליך שמצפין באופן גורף את נתוני ה-Leads, ה-Waitlist והטלפון ההיסטוריים ב-Appointments. לכן אין כרגע בסיס לקביעה שכל נתוני הלקוחות הקיימים מוצפנים. נדרש בירור/מדידה read-only של שיעור הרשומות עם plaintext, ciphertext או שניהם, לפני שמחליטים על backfill נפרד.
- `tenant-063` מוסיפה הגנה שמחייבת `appointments.customer_name IS NULL` עבור כתיבות חדשות ומשאירה עמודת legacy לקריאה. יש לוודא מראש את התאמתה לנתונים קיימים בכל Tenant; הסקירה הסטטית אינה מוכיחה שהמיגרציה הורצה או שהנתונים החיים עומדים בתנאי.

### 38.4 מידע רגיש שאינו מכוסה כרגע באותו מנגנון
- ב-`leads` השדות `customer_email` ו-`message` נשמרים בכתיבה שנבדקה כטקסט רגיל.
- ב-`waitlist_entries` השדה `note` נשמר כטקסט רגיל.
- שדות טקסט חופשי יכולים להכיל פרטים אישיים גם אם הם לא מוגדרים כשם/טלפון. צריך להחליט ולתעד האם הם מוגדרים כ-PII, האם נדרשת הצפנה, ומה ההשפעה על חיפוש, תמיכה, retention וייצוא. אין להרחיב הצפנה אוטומטית בלי תכנון של השימושים בהם.
- `decryptCommunicationPii` מחזירה ערך plaintext ישן כפי שהוא כדי לתמוך ברשומות Legacy של ה-Outbox. לכן גם כאן יש להפריד בין כתיבות חדשות מוצפנות לבין נתונים היסטוריים שטרם אומתו.

### 38.5 Blind indexes ומחיר הפרטיות
- חיפוש CRM משתמש ב-HMAC-SHA256 עם מפתח נפרד, tenant ID ו-purpose; הטלפון ב-Waitlist משתמש ב-HMAC מדויק. כך אין צורך לשמור את ערך החיפוש הגלוי בעמודת האינדקס.
- HMAC אינו הצפנה הפיכה, אבל ה-index עדיין מידע רגיש: הוא מאפשר התאמות/שוויון, ותבניות החיפוש עשויות לחשוף מידע על חפיפה בין רשומות. יש להחיל עליו את אותה הגנת Tenant/RLS והרשאות כמו על נתוני המקור.
- שינוי מפתח ה-HMAC מחייב בנייה מחדש של האינדקסים; שינוי מפתח ההצפנה מחייב פענוח עם המפתח הישן והצפנה מחדש. אין כרגע מזהה key-id נפרד לכל רשומה או מנגנון מלא של dual-key rotation בקוד שנבדק.

### 38.6 תנאי קבלה להשלמת נושא ההצפנה
1. להפיק מיפוי שדות PII מלא לפי טבלה, כולל free-text, email, phone, names, message bodies ו-management links.
2. למדוד לכל Tenant את מספר הרשומות ב-plaintext בלבד, ciphertext בלבד, שניהם או ללא ערך — בלי להציג ערכי לקוחות עצמם.
3. לאמת שכל נתיבי הכתיבה/עדכון/המרה/ייבוא/בדיקה שומרים ciphertext בלבד בשדות שהוגדרו כמוצפנים.
4. להחליט במפורש אם וכיצד מצפינים את היסטוריית הנתונים; לא למחוק plaintext לפני אימות פענוח, חיפוש, אינדקסים ויכולת rollback.
5. להגדיר key versioning, rotation, rollback ותהליך re-index ל-HMAC; לשמר את המפתחות בכל API/worker/שרת Tenant רלוונטי בעת מעבר תשתית.
6. להוסיף בדיקות אינטגרציה לכל זרימת יצירה/עדכון/המרה ולוודא שאין PII plaintext ב-DB, ב-API logs או ב-error payloads.
7. להוסיף postflight שמוודא את תנאי ההצפנה ברמת ה-DB, בנפרד מבדיקת RLS.

הבדיקה סטטית בקוד ובמיגרציות. לא נקראו ערכי לקוחות, לא הורצו שאילתות על נתוני הייצור, לא בוצע backfill ולא שונו מפתחות.

## 39. Media uploads and public delivery — security boundaries

נבדקו `server.ts`, `routes/catalog.ts`, `routes/media.ts`, `routes/admin.ts`, `images.ts` ו-`storage.ts`.

### 39.1 העלאת תמונות של עסק
- נתיבי העלאת תמונות מנוהלים תחת `manageRoutes`, שמבצע תחילה resolve של management token לעסק; פעולות מוצר/גלריה משתמשות ב-`withTenant(req.tenantId)` כדי לקשור את המטא-דאטה למסד העסק.
- Fastify multipart מוגדר עם מגבלה גלובלית של קובץ יחיד, עד 10MB ועד 5 שדות. נתיבי העלאה מוסיפים rate limit של 20 בקשות בדקה.
- `images.ts` מזהה את סוג הקובץ מתוך התוכן ולא סומך על סיומת או MIME שהדפדפן מסר; מתקבלים JPEG/PNG/WebP בלבד. GIF/קבצים מונפשים נדחים, מגבלת pixels מגינה מפני decompression bombs, ו-Sharp מסובב לפי EXIF ומייצר JPEG חדש. לפי תיעוד המימוש, metadata כגון EXIF/GPS מוסר בתהליך.
- שם הקובץ המקורי מנוקה ונשמר כ-metadata בלבד; מפתח האחסון נוצר מ-UUID יחד עם tenant_id ולא משם הקובץ שסיפק המשתמש.
- נשמרת רשומת media_assets במצב pending/deleted לפני העלאה לאחסון, כדי לאפשר cleanup אם תהליך העלאה או שיוך נכשל. יש להמשיך לבדוק את כל מסלולי retry/orphan cleanup.

### 39.2 העלאת מדיה של הפלטפורמה
- `POST /platform-media` נמצא תחת Admin guard; מגבלת גוף 9MB, בדיקת MIME מותר, גודל בפועל עד 8MB, אימות פורמט באמצעות Sharp ומגבלת 40 מיליון pixels. התמונה עוברת rotate/resize/ייצוא מחדש ל-JPEG לפני שמירה.
- הקובץ נשמר ב-namespace ייעודי לפלטפורמה ולא תחת tenant ID עסקי.
- בדיקה זו אינה מאמתת את הרשאות Bucket/S3 או את הגדרות ה-volume בפועל.

### 39.3 מסירת מדיה ציבורית
- `GET /media/:tenantId/:file` הוא endpoint ציבורי ללא session/token. הוא מאפשר רק UUID ושמות קבצים מוגדרים (JPEG/OG PNG), ומרכיב storage key מתוך tenantId ו-filename מאומתים; אין קבלת נתיב קובץ חופשי.
- התמונות של חנות עסקית נועדו להיות ציבוריות ולכן זהו גבול מוצרי מכוון, לא endpoint למסמכים פרטיים. כל מי שמחזיק URL תקף יכול לבקש את התמונה. אין להשתמש במנגנון זה בעתיד למסמכי לקוח, קבצים פרטיים או מסמכים שדורשים הרשאה.
- התשובות מקבלות cache ציבורי immutable לשנה. יש לקחת זאת בחשבון במחיקה/החלפה: מחיקת אובייקט מהאחסון אינה מבטיחה שכל CDN/browser cache יפסיק להציג עותק שכבר נשמר.
- ה-endpoint אינו מבצע lookup ב-`media_assets` לפני מסירת האובייקט; הוא מסתמך על UUID אקראי, tenant prefix והעובדה שה-storage key אינו נתיב חופשי. נדרש לוודא שמחיקת assets ו-orphan cleanup אינם משאירים אובייקטים לא רצויים נגישים לאורך זמן.

### 39.4 תשתית האחסון — פערים שנותרו
- `storage.ts` תומך ב-local וב-S3-compatible storage; Stage 1 של multi-Postgres אינו אמור לשנות את Storage.
- קוד S3 אינו מגדיר במפורש Server-Side Encryption, bucket policy, public-access block או lifecycle; אין להסיק מהקוד אם ה-Bucket פרטי/מוצפן בפועל. נדרשת בדיקת הגדרות ספק read-only לפני קביעה.
- במצב local, הקבצים נשמרים תחת `LOCAL_STORAGE_DIR`; כבר נמצא במיפוי הסביבה שהנתיב/volume המתמשך לא אומתו. אם הנתיב אינו volume מתמשך, קיים סיכון לאובדן מדיה בפריסה/החלפת instance.
- מחיקת S3 בודקת partial failures ומעלה שגיאה אם ספק מחזיר שגיאות פר-אובייקט — הגנה חיובית שמאפשרת להשאיר תהליך מחיקה retryable.

### 39.5 תנאי קבלה
1. לאמת ב-live את סוג ה-Storage הפעיל, מיקום הנתונים, persistence, הרשאות Bucket, encryption-at-rest ו-public access settings בלי לחשוף credentials.
2. להגדיר במפורש שמדיה storefront היא ציבורית; ליצור מסלול נפרד ומאומת לכל סוג מדיה פרטית עתידי.
3. לבדוק upload limits, תוכן מזויף עם MIME שגוי, קובץ פגום, תמונה ענקית, EXIF/GPS, קובץ מונפש, path traversal ו-rate limits.
4. לבדוק כשל בין DB record ל-upload, כשל ב-OG variant, orphan cleanup, מחיקה חלקית ו-cache לאחר החלפת תמונה.
5. לוודא ש-media cleanup, business deletion ו-Tenant transfer שומרים על אותו tenant prefix ועל עקביות DB/object storage.

הבדיקה סטטית. לא הועלו קבצים, לא ניגשנו ל-Bucket או ל-volume ולא שונתה תצורת אחסון.


## 40. Seller management links and customer appointment capabilities

נבדקו `managementTokenCrypto.ts`, `customerAppointmentAccess.ts`, `tenant.ts`, `auth.ts`, `public.ts`, מיגרציות Registry 004 ו-Tenant 025/029/031, וכן קטעי integration tests רלוונטיים.

### 40.1 קישור ניהול של העסק
- קישור הניהול הוא bearer credential ארוך: נוצרים 32 bytes אקראיים (256-bit entropy); במסד Registry נשמר SHA-256 לצורך אימות, ובנוסף ciphertext AES-256-GCM כדי לאפשר הצגה מחדש של אותו קישור למשתמש מורשה.
- ה-DB אינו שומר את הטוקן הגלוי, אך הוא כן שומר עותק מוצפן שלו. לכן הגנת המפתח `MANAGEMENT_TOKEN_ENCRYPTION_KEY` חשובה לא פחות מהגנת ה-Registry.
- `tenant.ts` מחשב hash בצד השרת ושולח ל-Registry רק את ה-hash. ה-Registry resolver מאמת token hash, revocation, expiry ו-subscription access.
- לעסק שעדיין לא שויך לבעלים, הקישור הקבוע לבדו ממשיך להספיק לניהול. לאחר שיוך העסק לחשבון, הפונקציה `authorize_tenant_management` דורשת גם session פעיל של אותו owner, מאומת, לא disabled ובעל role מתאים.
- קיימים מסלולים ליצירה, שיוך והצגה מחדש של הקישור; לפני הצגה מחדש מפענחים את העותק המוצפן ומשווים שוב את ה-hash השמור.
- `extractManagementTokenFromUrl` מגבילה שיוך קישור ל-origin של `PUBLIC_BASE_URL`, לנתיב `/manage/<token>` וללא query/hash/credentials בכתובת.

### 40.2 קישור ניהול לקוח של תור
- נוצר טוקן אקראי של 12 bytes (96-bit entropy); במסד Tenant נשמר רק SHA-256 digest, לא הטוקן עצמו.
- הטוקן מוגבל ל-appointment יחיד, לא מעניק הרשאות seller, ונבדק יחד עם tenant context, expiry ו-revocation.
- תוקף הקישור נקבע ל-90 יום לאחר סיום התור. שינוי מועד התור שומר על הקישור הקיים ומעדכן את תאריך התפוגה; שינוי שירות/פרטי קשר מבטל אותו.
- המיגרציה 031 משנה את התנהגות ה-trigger כך שביטול תור מבטל מיד את פעולות הלקוח, אך שינוי מועד לבדו אינו מבטל את הקישור. הדבר תואם את integration test שבודק שקישור נשאר פעיל לאחר reschedule.
- לאחר ביטול, GET עדיין מאפשר דף סיום מצומצם שמציג מצב ביטול, אך מסתיר פרטי שירות/מועד/שפה; פעולות POST נשארות חסומות. בדיקות האינטגרציה בודקות זאת.
- קישור לקוח הוא capability: מי שמחזיק בכתובת יכול לבצע את הפעולות המוגדרות לאותו תור עד expiry/revocation. לכן אסור לכלול בו פרטי לקוח או להשתמש בו כתחליף לאימות בעל העסק.

### 40.3 הגנות חיוביות נוספות
- `server.ts` מצנזר את נתיב ה-token של `/api/manage/<token>`, `/customer-appointments/<token>` ו-`/t/<slug>/<token>` מתוך URL serializer של בקשות.
- נתיבי Manage מוסיפים `Cache-Control: no-store` ו-`Referrer-Policy: no-referrer`, כדי לצמצם שמירת דפי ניהול והעברת token דרך Referer.
- טבלאות `access_tokens` ו-`customer_appointment_access` נשענות על hash verifier ולא על token גלוי; טבלת customer access מוגנת ב-RLS/FORCE RLS לפי migration 025.
- session של בעל העסק נבדק בנוסף לקישור הניהול אחרי שהעסק נתבע/שויך, כך שקישור ישן שנחשף אינו מספיק לבדו לאחר association.

### 40.4 פערי אימות שנותרו
1. לוודא ב-live ש-`MANAGEMENT_TOKEN_ENCRYPTION_KEY` מוגדר, נשמר באופן יציב בכל API/worker שזקוק לו, ואינו נחשף ב-logs/CI. לא נבדק ערכו.
2. להגדיר תהליך versioning/rotation למפתח: פורמט ההצפנה הנוכחי הוא v1, ללא key-id נפרד או AAD ייעודי; rotation מחייב תמיכה בפענוח גרסאות ישנות והצפנה מחדש של `encrypted_token`.
3. לבדוק שכל עמודי ה-Frontend שמכילים token בנתיב משתמשים במדיניות Referrer מתאימה ושאין analytics/third-party resources שמקבלים את הנתיב המלא.
4. לאמת rate limiting וניטור על ניסיונות כושלים של customer appointment capabilities. האנטרופיה גבוהה, אך לא נמצאה בסקירה זו מגבלת route ייעודית מעבר ל-rate limit הגלובלי.
5. לבדוק תרחישי revoke/expiry/claim/owner-session באופן אינטגרטיבי, כולל קישור ישן לאחר association, שינוי owner, ביטול תור, שינוי שירות/טלפון ו-reschedule חוזר.
6. להוסיף בדיקות שלא מוחזר טוקן או hash ב-API responses, logs, audit events או error details.

הסקירה היא סטטית בקוד ובמיגרציות ובקריאת בדיקות קיימות. לא נוצרו/בוטלו קישורים, לא נעשה שימוש בטוקנים חיים ולא נבדקו secrets.


## 41. Frontend token handling, API proxy logs and customer-facing data exposure

נבדקו `web/app/api/[...path]/route.ts`, `web/app/biz/[slug]/page.tsx`, נתיבי ההפניה של קישורי לקוח, `CustomerAppointmentManager.tsx`, `web/next.config.ts`, `backend/src/server.ts`, `backend/src/routes/public.ts` ו-`backend/src/routes/manage.ts`.

### 41.1 ממצא בעדיפות גבוהה — ה-API proxy עלול לכתוב טוקנים ל-Vercel logs
- ב-`web/app/api/[...path]/route.ts`, במקרה של כשל fetch לשרת ה-API, ה-catch מבצע `console.error` עם `path.join('/')`.
- ה-path כולל את מקטעי הנתיב שהתקבלו מהדפדפן. לכן בקשה כמו `/api/manage/<seller-token>/...` או `/api/biz/<slug>/customer-appointments/<customer-token>/...` עלולה להכניס את הטוקן הגולמי לרשומת שגיאה ב-Frontend/Vercel logs.
- החרגה קיימת רק לנתיב Brevo webhook; אין redaction מקביל ל-management token או ל-customer appointment token בלוגר של ה-proxy.
- זהו ממצא קונקרטי בקוד, אך לא הוכחה שטוקן מסוים כבר נכתב ללוגים או נחשף למישהו. נדרש לבדוק מדיניות גישה ושמירה של Vercel logs ולסרוק לוגים קיימים בצורה מבוקרת בלי להעתיק/להציג ערכי טוקנים.
- תנאי תיקון לפני Production sign-off: הלוגר צריך לתעד route template/קטגוריה בלבד, או להשחיר token segments לפני כתיבה; להוסיף regression tests לשני סוגי הטוקנים ולוודא שגם query strings ו-error objects אינם מכילים credentials.

### 41.2 הגנות שכבר קיימות בדפדפן וב-Backend
- דף `/manage/<token>` מוגדר dynamic, בודק מבנה token, מגדיר `robots: noindex/nofollow` ו-`referrer: no-referrer`. `next.config.ts` מוסיף לנתיב זה `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow` ו-`X-Frame-Options: DENY`.
- `manageRoutes` ב-Backend מוסיף `Cache-Control: no-store` ו-`Referrer-Policy: no-referrer` לכל תגובות אזור הניהול.
- קישור לקוח `/biz/:slug/appointment/:token` וקיצור `/t/:slug/:token` מפנים ל-`/biz/:slug?manage=:token`. עמוד החנות מזהה את הטוקן, מסמן noindex ומגדיר referrer no-referrer; הוא מציג את רכיב ניהול התור במקום קטלוג/ביקורות.
- `CustomerAppointmentManager` שולח בקשות עם `cache: no-store`; בקשות שמכילות את token הלקוח מוגדרות גם עם `referrerPolicy: no-referrer`.
- ה-API proxy מחזיר `cache-control: no-store` לכל תשובותיו, ואינו מעביר Browser Authorization header לנתיב Admin.
- Backend Fastify logger משחיר נתיבים מוכרים של management, appointment, customer-appointment ו-short token; אבל ההגנה הזו אינה מכסה את לוגר ה-Next proxy שתואר בסעיף 41.1.

### 41.3 מגבלות שנותרו סביב URL של קישור לקוח
- טוקן הלקוח נמצא בנתיב המקורי, ואז מועתק ל-query string `?manage=` של עמוד החנות. הגדרת no-referrer מפחיתה העברה לשרתים אחרים דרך Referer, אך אינה מוחקת את הטוקן מהכתובת, מהיסטוריית הדפדפן או מכל מערכת לוגים של שכבת Frontend.
- ב-`next.config.ts` לא נמצאה מדיניות headers מפורשת ל-`/biz/:slug`; עמוד זה משתמש ב-`revalidate = 0`, אך יש לוודא בנפרד את Cache-Control בפועל ב-HTTP response ואת התנהגות Browser/CDN.
- ב-`CustomerAppointmentManager` בקשות לנתיב token מוגדרות no-referrer, אך בקשות זמינות חודש/יום אינן נושאות את הטוקן. זו הפרדה נכונה: מידע הזמינות הציבורי אינו צריך capability.
- אפשר לשקול בעתיד החלפת redirect ל-query token במנגנון URL fragment או handoff קצר שמנקה את הכתובת לאחר אימות, אך זה שינוי מוצר/ארכיטקטורה נפרד שדורש בדיקת refresh, deep-link, history, accessibility ותמיכה בקישורים קיימים. אין לבצע שינוי כזה במסגרת הסקירה.

### 41.4 חשיפת נתוני לקוח דרך API
- Public storefront payload נבנה בנפרד מ-CRM. במסלול ניהול תור ציבורי GET מוחזרים שם העסק, מצב התור ופרטי השירות/מועד רק כשה-capability פעיל; לא מוחזרים שם או טלפון של הלקוח. לאחר ביטול מוחזר מצב סיום מצומצם.
- CRM Leads API מחזיר לבעל העסק פרטי שם/טלפון מפוענחים, email/message ו-notes. זו חשיפה עסקית מכוונת באזור הניהול, שמוגנת על ידי management-token resolver ובמקרה של עסק משויך גם owner session. יש לבדוק אותה עם שני עסקים כדי להוכיח שאין cross-tenant access.
- נתוני email/message ב-Leads ו-note ב-Waitlist נשארים plaintext לפי מסלולי הכתיבה שנבדקו; הממצא כבר נרשם בסעיף 38. אין להסיק מכך שהם חשופים לציבור — הם מוצגים ב-CRM המוגן.
- בדיקות integration קיימות בודקות ש-GET של קישור לקוח שבוטל אינו מחזיר service_name, service_items, start_at, end_at, timezone, language או customer_phone, ושהפעולות נחסמות. יש להוסיף בדיקה מקבילה שמוודאת שאין שדות CRM/PII לא צפויים גם בקישור פעיל.

### 41.5 פעולות אימות לפני סגירה
1. לתקן את redaction ב-Next API proxy ולהוסיף בדיקות שמדמות כשל upstream עם token בנתיב ומוודאות שהלוג אינו מכיל אותו.
2. לבדוק Vercel request/build/runtime logs והרשאות צפייה, ולוודא שלא נרשמו טוקנים בעבר. לא לקרוא/לשמור ערכי credentials עצמם.
3. לבדוק בפועל response headers עבור `/manage/<token>`, `/biz/<slug>?manage=<token>`, redirect routes ו-`/api/*`; לא להסתפק ב-Metadata בלבד.
4. להוסיף no-store/referrer policy מפורש לנתיבי customer-capability אם בדיקת ה-HTTP אינה מראה הגנה מספקת.
5. לבצע בדיקות הרשאות cross-tenant ל-CRM, ל-Manage API ול-customer appointment capability, כולל קישור עסק לא משויך לעומת עסק משויך לבעלים.
6. לבדוק שאין token או PII ב-analytics, error reporting, browser console, client-side telemetry או third-party scripts.

הסקירה סטטית בקוד ובבדיקות. לא נוצרו בקשות כשל מול Production, לא נבדקו לוגים חיים, לא נקראו פרטי לקוחות ולא שונו קוד או הגדרות.


## 42. Backend request logging, Google OAuth callback and operational token issuance

הרחבת סקירת הלוגים מעבר ל-Frontend proxy: נבדקו `backend/src/server.ts`, `backend/src/routes/googleCalendar.ts`, `backend/src/provisioning.ts`, `backend/scripts/issue-token.ts`, `backend/src/email.ts` וחיפושי שימושי logger בקוד.

### 42.1 ממצא בעדיפות גבוהה — OAuth callback query אינו עובר redaction
- Google OAuth callback מקבל ב-query את `code`, `state` ולעיתים `error`. `code` הוא authorization code חד-פעמי; `state` מכיל state חתום ו-nonce.
- Fastify request serializer רושם `req.url) לאחר הפעלת `redactUrl`, אך פונקציית redaction הקיימת משחירה נתיבי token בלבד ואינה מסירה query parameters כגון `code`, `state`, `access_token`, `refresh_token` או `token`.
- לכן callback request עלול להכניס את ה-OAuth authorization code וה-state ללוגי ה-API. זה ממצא בקוד, לא הוכחה שערכים כאלה נשמרו בלוגים חיים.
- ההגנות הקיימות: state חתום ומאומת, nonce נשמר ב-DB כ-hash, ה-state נמחק/נצרך פעם אחת, code verifier נשמר מוצפן, והחלפת code נעשית עם PKCE. הגנות אלה מצמצמות שימוש לרעה אך אינן סיבה לרשום callback credentials בלוג.
- תנאי תיקון: request serializer צריך להסיר query string או לאפשר רק allowlist של query parameters שאינם רגישים. יש להוסיף tests ל-callback עם code/state ולוודא שאף ערך לא מופיע בלוג.

### 42.2 סקריפט הנפקת קישור ניהול
- `backend/scripts/issue-token.ts` מדפיס ל-stdout את קישור הניהול המלא לאחר יצירת token חדש, עם הנחיה לשמור אותו באופן בטוח.
- זו התנהגות מכוונת של כלי תפעולי, לא לוגר אוטומטי. אבל stdout עלול להישמר ב-CI logs, shell history, session recording או מערכת terminal משותפת.
- יש להגדיר נוהל שימוש: הרצה ידנית בסביבה מאובטחת בלבד, לא כחלק מ-GitHub Actions או runner ששומר output; הרשאות מינימליות, העברה לבעל העסק בערוץ מאובטח, ואי-העתקת URL ל-ticket/chat/log.
- לבדוק גם האם הנפקת token חדש מבטלת את הקודם, ומהו תהליך revoke/rotation במקרה שהקישור נחשף.

### 42.3 סקירת שגיאות ולוגים נוספים
- ה-Backend error handler מחזיר ללקוח `internal_error` בשגיאות 500 ואינו מחזיר stack trace. הוא כותב את אובייקט השגיאה ללוג; יש לבדוק בהמשך שגיאות DB/Provider בפועל ולוודא שאינן מכילות query parameters או payloads רגישים.
- כמה מסלולים רושמים אובייקטי Error מלאים, למשל כשלי Google Calendar sync, כשלי מחיקת מדיה, ושליחת verification email. בבדיקה הסטטית לא נמצא שהקוד מוסיף במפורש body של לקוח או token להודעות אלה, אבל לא ניתן להבטיח שכל ספריית HTTP/Provider error אינה כוללת פרטי בקשה.
- סקריפטי cleanup/backfill שנבדקו מדפיסים ספירות ומזהי Tenant/DB לצורכי תפעול; לא נמצאה בהם הדפסה מכוונת של שמות/טלפונים של לקוחות. יש לשמור על כך בבדיקות עתידיות.
- `web/lib/api.ts` רושם endpoint של storefront וסטטוס backend, ולא מקבל token של לקוח או בעל עסק במסלול שנבדק.

### 42.4 תנאי קבלה מאוחדים ללוגים
1. להפסיק לרשום query string מלא ב-Fastify request serializer; להשתמש ב-path ללא query או ב-allowlist קשיחה.
2. לתקן את Next API proxy לפי סעיף 41.1 כך ש-token segments לעולם לא ייכתבו ללוג.
3. להגדיר logger policy מרכזית: לא לרשום Authorization, Cookie, query secrets, OAuth codes/state, PII, message bodies, encrypted/plaintext credentials או management URLs.
4. להוסיף בדיקות אוטומטיות שמזריקות ערכי canary לכל סוג credential ובודקות שאינם מופיעים ב-log output.
5. לבדוק גישה ושמירה של Vercel/Railway logs, בלי לייצא או להציג סודות; אם נמצא exposure אמיתי, לבצע revoke/rotation מסודר לפי סוג הטוקן.
6. להגדיר נוהל בטוח ל-`issue-token.ts` ולכל פקודה שמדפיסה credentials ל-stdout.

לא נפתחו לוגים חיים ולא נבדקו secrets. לא הופעל Google OAuth, לא הונפק token ולא בוצע שינוי קוד/תשתית.



## 43. Webhook security, replay handling and provider-event consistency

נבדקו `backend/src/routes/vibrateWebhook.ts`, `backend/src/routes/brevoWebhook.ts`, `backend/src/communicationOutbox.ts`, `backend/src/server.ts`, מיגרציות Registry ובדיקות Vibrate.

### 43.1 Vibrate — הגנות קיימות ונקודות אימות
- ה-Webhook שומר את גוף הבקשה כ-raw bytes ומאמת HMAC-SHA256 על timestamp + body, עם השוואה timing-safe וחלון של 300 שניות. אימות מתבצע לפני JSON parsing ולפני חיפוש הודעה ב-Registry.
- נבדקים גם event name, message ID בכותרת מול ה-body, גרסת API, אורך מזהים ופורמט occurredAt. אירועי test מזוהים ואינם משנים הודעה.
- התאמת runId מתבצעת ב-Registry לפי provider_name + provider_run_id + channel, ורק כאשר נמצאה התאמה יחידה. לאחר מכן נשלח עדכון ל-Tenant Outbox דרך `withTenant(tenantId)`.
- מזהה האירוע נגזר מ-provider message ID + status. `recordCommunicationProviderResponse` מוסיף אותו ל-`communication_provider_event_ledger` עם unique key של tenant/provider/event; כפילות אינה נספרת פעמיים, והתנגשות של אותו event ID מול communication אחר גורמת לשגיאה.
- פונקציות סטטוס מגינות מפני חזרה לאחור במעברי lifecycle, והן מתחשבות ב-response timestamp. קיימות בדיקות לחתימה, raw body, חתימה שגויה, timestamp ישן, correlation חסר, test event וזיכוי quota.
- פער בדיקה: שדה `final` מתקבל ב-payload אך אינו משמש להחלטה. יש לוודא מול חוזה Vibrate האם intermediate/final events יכולים להגיע באותו status, האם status זהה יכול לייצג אירועים שונים, והאם event ID המבוסס על messageId+status מספיק לכל סוגי האירועים.
- פער בדיקה נוסף: אין בבדיקות שנבדקו כיסוי מלא לסדרי אירועים הפוכים, retries אחרי cutover בין שרתי Tenant, ולמצב שבו כתיבת ה-ledger הצליחה אך פעולה משלימה/settlement נכשלה. יש לבדוק שהכול באותה טרנזקציית Tenant ושניסיון חוזר מתנהג נכון.

### 43.2 Brevo — פערי אימות ואמינות
- אימות Brevo מבוסס על השוואה timing-safe של טוקן סודי שמועבר כנתיב `/api/webhooks/brevo/:token`. אין בקוד שנבדק אימות חתימה על גוף האירוע או timestamp/replay window.
- הטוקן בנתיב הוא credential. ה-Fastify redaction מכסה את נתיב Brevo, אך עדיין יש לוודא שהוא אינו נרשם ב-Railway ingress/proxy logs, ב-monitoring חיצוני או ב-provider configuration exports. עדיף בעתיד header-based secret או מנגנון חתימה אם Brevo תומך בכך.
- ה-Webhook קורא event name ו-provider message ID, אך אינו מבצע schema validation מלאה, אינו שומר raw event/ledger ואינו מזהה event ID ייחודי. אירוע חוזר עשוי לעדכן שוב את אותה רשומה; אין לכך בהכרח השפעה כספית, אך חסרה עקיבות ואפשרות audit של אירועי ספק.
- עדכון Registry מתבצע לפי `email_provider_message_id = $1` בלבד. לא נמצאה במיגרציה שנבדקה הגבלת UNIQUE על העמודה; אם יש יותר מרשומה אחת עם אותו provider ID, ה-UPDATE עשוי לשנות כמה רשומות. יש לבדוק uniqueness בפועל ובמיגרציות לפני קביעה אם זה סיכון פעיל.
- אין הגנה מפורשת מפני regression בסדר האירועים: אירוע `delivered`/ `opened` מעדכן ל-`accepted`, ואירוע bounce/spam מאוחר יותר יכול להגדיר `failed`; גם אירוע `delivered` מאוחר יכול להחזיר `accepted` אחרי failure. נדרשת מדיניות lifecycle חד-כיוונית ואירועי ספק נשמרים עם זמן/מזהה.
- בדיקות Brevo ייעודיות לא נמצאו בנתיבים שנבדקו. יש להוסיף בדיקות ל-token חסר/שגוי, malformed body, event כפול, אירועים out-of-order, provider ID שאינו קיים או אינו unique, ועדכון שלא חוצה בין recipients.
- Brevo משתמש ב-Registry pool דרך `SUPERADMIN_DATABASE_URL`, ולא ב-Tenant DB. זה נכון עבור platform message recipients, אך יש להבטיח שה-connection role מוגבל לטבלאות Registry הרלוונטיות.

### 43.3 Rate limiting והגנת עומס
- `server.ts` מתקין rate limiter גלובלי של 120 בקשות לדקה, ובנוסף קיימת הגבלה מקומית מחמירה יותר על בקשת Waitlist ציבורית (5 לשעה).
- אין בנתיבי ה-Webhook שנבדקו הגבלת route ייעודית, ואין להניח שההגבלה הגלובלית מספיקה ל-endpoints ציבוריים, token-bearing או provider callbacks.
- יש לבדוק כיצד plugin מזהה client IP מאחורי Railway proxy, האם `trustProxy: true` בטוח רק מול proxy מהימן, והאם כל השרתים/replicas חולקים rate-limit store. Rate limiter בזיכרון של replica יחיד אינו הגנה אחידה בפריסה אופקית.
- נדרשת מטריצת rate limits לפי סוג פעולה: login/register/reset, public booking, waitlist, customer capability, manage token, admin API, media upload, webhooks ו-internal recovery. אין להוסיף rate limit שמונע מספק לגיטימי לבצע retries; Webhooks צריכים גם idempotency ותשובות retry נכונות.
- אין כרגע הוכחה לניצול או עקיפת rate limit. זהו פער כיסוי/אימות שצריך להיסגר בבדיקות.

### 43.4 תנאי קבלה לאבטחת Webhooks
1. להגדיר לכל ספק authentication, replay window, event ID, idempotency, schema validation ו-retry semantics.
2. לשמור event ledger לכל ספק, עם unique key יציב, payload metadata מצומצם ולא רגיש, תוצאת עיבוד וזמן קליטה.
3. להבטיח שעדכון סטטוס הוא monotonic לפי state machine מוגדר, ושאירוע מאוחר אינו מחזיר מצב סופי אחורה.
4. לאמת provider message/run ID מול רשומה יחידה ומצופה; כשל התאמה אינו מעדכן רשומות אחרות.
5. לבדוק חתימות, duplicate delivery, retries, out-of-order, clock skew, malformed payloads ו-failure בין Registry ל-Tenant.
6. להגדיר rate limiting ותצפיתיות שאינן חושפות token, phone, message body או פרטי לקוח.
7. להבטיח שכל עדכון Tenant מתבצע דרך resolver של ה-Registry, ולא דרך default server או חיבור DB גלובלי.

לא נשלחו Webhooks לספקים חיים, לא נפתחו secrets ולא בוצעו שינויים בקוד או בתשתית. הממצאים מבוססים על קוד, מיגרציות ובדיקות קיימות.

## 44. Webhooks and multi-server Tenant placement — required routing contract

הרחבה של סעיפים 28–29: יש להתייחס ל-Webhooks כאל כניסה חיצונית למערכת שמגיעה בזמן לא צפוי, לרבות בזמן העברת Tenant בין שרתים.

### 44.1 הפרדת Registry מול Tenant
- אירוע Brevo של הודעות פלטפורמה מעדכן את `platform_message_recipients` ב-Registry ולכן אינו תלוי במיקום Tenant DB.
- אירוע Vibrate מאותר תחילה ב-Registry דרך `platform_communication_dispatch_queue`, שמחזיק tenant_id ו-communication_id. לאחר מכן עדכון Outbox מתבצע ב-Tenant DB באמצעות `withTenant(tenantId)`.
- זו חלוקה נכונה לשמר: Registry הוא מקור האמת למיקום העסק ולמיפוי provider event אל tenant_id; תוכן ההודעה ו-Outbox נשארים ב-Tenant DB.
- אין לשמור ב-provider webhook payload כתובת DB, server_id שהתקבל מהספק, connection string או endpoint. הספק אינו מקור סמכות למיקום Tenant.

### 44.2 התנהגות בזמן העברת עסק
- Webhook יכול להגיע לפני/אחרי cutover, להיכשל זמנית או להישלח שוב. לכן correlation lookup צריך להחזיר tenant_id בלבד, ואז resolver עדכני יפתור server_id + database_name + generation.
- אין להשתמש ב-server_id שנשמר ב-cache של worker או ב-default server. אין לבצע fallback לשרת אחר כאשר ה-Tenant אינו נמצא.
- בזמן transfer lock, webhook צריך להישמר/להמתין ל-retry או להיכנס ל-inbox מרכזי עמיד, ולא להיכשל באופן שמאבד אירוע. אם ספק מבצע retry רק לזמן מוגבל, יש לשקול durable ingress inbox ב-Registry לפני ביצוע פעולת Tenant.
- יש להגדיר באופן חד-משמעי האם webhook בזמן transfer מקבל 2xx רק לאחר שהאירוע נשמר durable ב-Registry, או מחזיר 5xx כדי שהספק ינסה שוב. אין להחזיר הצלחה לפני שיש אחריות מתועדת לעיבוד.
- לאחר cutover, event ledger/idempotency חייבים להמשיך לזהות אירוע שכבר עובד בשרת המקור, כדי שלא יבוצעו שוב עדכון סטטוס או settlement/credit.
- תהליך transfer חייב לנקז פעולות in-flight או להשהות עיבוד, ולבצע reconciliation בין Registry dispatch queue לבין Tenant Outbox לפני resume.

### 44.3 דרישות תכנון להמשך
1. להוסיף generation/version למיפוי Tenant ב-Registry; כל פעולת Tenant חדשה תפתור mapping עדכני ותשתמש ב-pool key הכולל server_id + database_name + generation.
2. להגדיר Transfer State שמונע worker חדש/dispatch נוסף ל-Tenant בזמן cutover, אך מאפשר קבלת Webhooks בצורה durable.
3. לשקול Registry webhook inbox אחיד לכל הספקים: provider, event_id, received_at, tenant_id (אם זוהה), payload hash, payload מצומצם/מוצפן לפי צורך, processing status, retry count ו-last_error_code. אין לשמור payload רגיש ללא צורך.
4. להפריד בין אימות ספק, קליטת אירוע, correlation ב-Registry, ועיבוד Tenant; כך אפשר לבצע retry בכל שלב ללא כפילות.
5. להבטיח ש-Registry ו-Tenant admin/runtime connection profiles יהיו נפרדים גם עבור Webhooks; הרשאת webhook אינה אמורה לקבל הרשאת superadmin כללית.
6. להוסיף integration test עם שני PostgreSQL servers: לשלוח אירוע לפני cutover, בזמן transfer ואחריו; לוודא שהאירוע נרשם פעם אחת בלבד, הסטטוס וה-quota נכונים, ואין גישה לשרת הלא נכון.
7. להוסיף בדיקות provider event replay אחרי מעבר, כולל אירוע שהגיע לשרת המקור אך ה-retry הגיע אחרי שהמיפוי כבר הוחלף.

הדרישות האלה הן תכנון עתידי, לא מימוש קיים. הן לא משנות את שלב הבדיקה הראשוני: Registry נשאר בשרת המקורי, Tenant בדיקה יוקם רק בשרת השני לאחר אישור מפורש, ולא משתמשים בשרת המשני הקיים או מאפסים אותו.


## 45. Tenant resolution, custom-domain host headers and proxy trust boundary

נבדקו `backend/src/tenant.ts`, `backend/src/server.ts`, `web/app/api/[...path]/route.ts` ו-`backend/migrations/000_tenant_registry.sql`.

### 45.1 מנגנון זיהוי Tenant
- Public route לפי slug מאמת פורמט slug ואז פותר tenant_id דרך Registry function `app.resolve_tenant_by_slug`.
- Public route לפי custom domain משתמש ב-`resolveByHost`, שמעדיף את `x-original-host`, אחר כך `x-forwarded-host`, ולבסוף `host`; הוא מנרמל hostname ומבצע lookup ב-`app.resolve_tenant_by_domain`.
- פונקציית Registry מחזירה Tenant רק לדומיין verified ולעסק active. ה-Registry הוא מקור האמת, ולא טבלת domain מקומית ב-Tenant DB.
- Seller Manage route מאמת מבנה token, מחשב SHA-256, פותר Tenant דרך Registry, ואז קורא `app.authorize_tenant_management` עם hash של session cookie. עסק שטרם נתבע מאפשר token; עסק שכבר נתבע דורש session של בעל העסק. ה-API אינו מסתמך על tenant_id שמגיע מהדפדפן.
- אלה גבולות תכנון נכונים לשמר גם לאחר multi-server: resolve identity פעם אחת מול Registry, ולאפשר ל-`withTenant(tenantId)` לפתור את server placement העדכני.

### 45.2 נקודת אמון שדורשת אימות — forwarded host
- ב-Backend מוגדר `trustProxy: true`. המשמעות היא ש-Fastify מסתמך על forwarded headers לצורך מידע proxy כגון client IP ו-protocol. יש לוודא שה-Backend מקבל תעבורה רק דרך שכבת proxy מהימנה, או שה-proxy מסיר/מחליף headers חיצוניים לפני העברתם.
- ה-Next API proxy מעביר ל-Backend את `x-forwarded-host` שנקרא מהבקשה (או את `host`), אך אינו מעביר `x-original-host`.
- מנגד, `resolveByHost` ב-Backend מקבל `x-original-host` אם הוא קיים. לכן בקשה ישירה ל-Backend, אם ה-endpoint נגיש מבחוץ, עשויה לבחור hostname דרך header שהלקוח סיפק. לא הוכח שה-endpoint חשוף באופן שמאפשר זאת או שקיימת פגיעה בפועל; נדרש לאמת את מסלול החשיפה ואת התנהגות Railway ingress.
- ההשפעה האפשרית מוגבלת לנתיבים שנרשמו תחת `/api/site` (public routes) ולא נותנת כשלעצמה הרשאת Manage/Admin. עם זאת, אם ניתן לזייף host, בקשות ציבוריות כגון booking/waitlist/lead עשויות להיות משויכות ל-Tenant של דומיין אחר, ולכן זה עדיין גבול אבטחה/שלמות נתונים שחשוב לאמת.
- אין להסיק ש-`Host` או `X-Forwarded-Host` מהלקוח הם הוכחת בעלות על דומיין. רק מיפוי verified ב-Registry מוכיח שהדומיין משויך לעסק; שכבת ingress צריכה להוכיח שה-host שהגיע אליה הוא ה-host המקורי האמין.

### 45.3 תנאי אימות ותיקון אפשרי
1. לאמת אם Railway API public domain נגיש ישירות, אילו proxies יכולים להגיע אליו, והאם ניתן לשלוח אליו `x-original-host`/ `x-forwarded-host` שרירותיים.
2. לבדוק ב-Production-like test את אותו request דרך Vercel proxy, ישירות ל-Backend, ודרך custom domain; לוודא שכל נתיב מזהה אותו Tenant צפוי.
3. להגדיר trust boundary יחיד: Backend יקבל forwarded-host רק מ-proxy מהימן שמוחק headers חיצוניים ומייצר אותם מחדש, או ישתמש ב-host header מאומת/חתום. אין להסתמך על header arbitrary.
4. להגביל גישת רשת ל-Backend כך שרק Vercel/ingress מורשה יוכל להגיע אליו, אם הדבר מתאים לארכיטקטורת הפריסה; אין לבצע שינוי firewall או domain לפני אישור.
5. להוסיף tests שמנסים spoof של host headers, כולל שני עסקים עם custom domains שונים, ולוודא שלא ניתן ליצור booking/waitlist/lead תחת Tenant אחר באמצעות header מזויף.
6. לשמר הפרדה: custom domain resolution נשאר Registry-only; אחרי זיהוי tenant_id, כל גישה לנתוני Tenant עוברת דרך resolver מרובה השרתים עם server_id + generation. אין להשתמש ב-host header כדי לבחור DB endpoint.

הממצא מסומן כ-`verification required`, לא כ-vulnerability confirmed. לא בוצעו בקשות ל-Production, לא נשלחו headers מזויפים, ולא שונו DNS, ingress, firewall או קוד.


## 46. Customer appointment capability and public endpoint authorization

נבדקו `backend/src/customerAppointmentAccess.ts`, נתיבי `customer-appointments` ב-`backend/src/routes/public.ts`, יצירת תורים ב-`public.ts` ו-`appointments.ts`, Waitlist, Auth ו-rate limit registrations.

### 46.1 הפרדת הרשאות בין לקוח, עסק ו-Platform
- קישור לקוח לתור משתמש ב-token אקראי של 12 bytes (96-bit entropy), מקודד base64url. ה-Tenant DB שומר SHA-256 בלבד. זהו token נפרד לחלוטין מ-Management token של העסק ומ-Push capability.
- ה-token משמש רק תחת route של עסק: `/api/biz/:slug/customer-appointments/:token`. קודם מתבצע resolve של slug ל-tenant_id דרך Registry, ואז השאילתה מחייבת `c.tenant_id = app.current_tenant_id()` ומצמידה token hash לתור יחיד.
- GET מחזיר פרטי עסק/תור ושירות רק כאשר ה-capability בתוקף והתור reserved; אינו מחזיר שם/טלפון לקוח. אחרי ביטול התגובה מצומצמת.
- פעולות POST של cancel/update דורשות token לא revoked ולא expired, תור reserved שטרם הסתיים, ונועלות את רשומת capability והתור. הן אינן מפעילות הרשאות Manage של העסק.
- במבנה הזה token של עסק אחר אינו אמור לעבוד תחת slug של Tenant אחר: גם אם hash תואם, תנאי tenant_id מונע התאמה חוצת Tenant. נדרשת בדיקת integration מפורשת עם שני עסקים כדי להוכיח זאת.
- פעולות ניהול עסק מוגנות בנפרד ב-`resolveByToken`, עם owner session לאחר claim. Admin routes מוגנות ב-super_admin session או Bearer token; ה-Frontend proxy אינו מעביר Bearer token לנתיב Admin. אלה גבולות נפרדים שיש לשמר.

### 46.2 Rate limits שנמצאו
- Auth: register/resend verification/forgot/reset מוגבלים ל-5 בקשות ב-15 דקות; verify-email ל-10 ב-15 דקות; login ל-10 ב-15 דקות; claim-business ל-5 ב-15 דקות.
- Public booking מוגבל ל-5 בקשות בדקה; Waitlist ל-5 בשעה; reviews ל-3 בשעה; report review ל-5 בשעה.
- Customer appointment capability GET/cancel/update לא מציגים route-specific rate limit בקוד שנבדק, ולכן הם נשענים על global 120/min. זה אינו מוכיח חולשה לנוכח 96-bit entropy, אבל דורש בדיקת עומס וניסיון ניחוש מבוקר בסביבת test, במיוחד לפעולות POST יקרות.
- Manage token routes, Admin routes ו-Webhooks נשענים על הגבלה כללית אלא אם יש override נוסף. יש לבדוק שה-global limiter מופעל בפועל לכל plugin nested ושהמפתח הוא client identity אמין מאחורי proxy.
- Media GET מוגדר במפורש `rateLimit: false`, עם הערה שזה נדרש ל-Next Image Optimizer שמגיע מכתובת IP אחת. זה מובן תפעולית אך משאיר endpoint ציבורי ללא Fastify rate limit; יש לוודא CDN/cache, הגבלת bandwidth, הגנה מפני hotlinking/abuse ומדדי נפח. אין להסיק שניתן לחסום לפי IP בלי לפגוע בטעינת תמונות לגיטימית.
- אין בקטעי הקוד שנבדקו הוכחה שה-rate limiter משתמש ב-shared store בין replicas. בפריסה אופקית יש לוודא שהמגבלות אינן מתאפסות בכל replica וש-proxy IP אינו ניתן לזיוף.

### 46.3 תנאי בדיקה
1. שני Tenant DBs: לנסות token של תור בעסק A תחת slug של עסק B ולוודא 404/אין שינוי; לבדוק GET, cancel ו-update.
2. לבדוק token expired/revoked, token malformed, replay אחרי cancel, reschedule חוזר, ופעולה בו-זמנית משני clients.
3. לוודא שלא מוחזרים customer name/phone, internal IDs מיותרים, notes או CRM fields בתגובת capability.
4. להוסיף rate limit ייעודי/מדורג ל-capability actions לפי צורך, בלי לפגוע בלקוחות לגיטימיים; להגדיר מדיניות נפרדת ל-GET לעומת POST.
5. לבדוק global rate limiter תחת proxy אמיתי ובכמה replicas, כולל spoof של X-Forwarded-For.
6. לבדוק endpoint media GET תחת CDN/optimizer, ולהוסיף הגנת abuse ברמת edge אם נדרש, בלי לשבור cache ציבורי.
7. לוודא ש-rate-limit errors ו-access logs אינם כוללים raw capability tokens או PII.

### 46.4 השלכה לתשתית מרובת שרתים
- Customer capability token אינו צריך להכיל server_id או DB endpoint. הוא נשאר hash ב-Tenant DB, ומיקום ה-Tenant נפתר בכל בקשה דרך Registry.
- בזמן העברת Tenant, token צריך להמשיך לפעול לאחר העתקת רשומת capability והחלפת mapping; אין ליצור token חדש רק בגלל שינוי שרת.
- transfer validation חייבת להשוות מספר capabilities, token hashes, expiry/revocation state ו-FK ל-appointment, בלי להציג/לייצא raw tokens.
- בקשות פעילות בזמן cutover חייבות להסתיים או להיכשל בצורה retry-safe; לא לאפשר ל-request שכבר פתר mapping ישן לכתוב לשרת המקור אחרי שהמיפוי הוחלף, אלא אם הוא חלק מתהליך drain מבוקר.
- ה-API proxy והקישורים הציבוריים נשארים זהים מבחינת URL. העברת Tenant אינה משנה slug, custom domain או token.

לא בוצעו ניסיונות ניחוש, לא נשלחו בקשות ל-Production ולא נוצרו/בוטלו קישורי לקוח. הסקירה סטטית בלבד.


## 47. Business lifecycle — provisioning, ownership, domains, suspension and deletion under multi-server placement

נבדקו `backend/src/provisioning.ts`, `backend/src/routes/admin.ts`, `backend/src/routes/auth.ts`, `backend/src/db.ts`, `backend/src/tenant.ts`, `backend/src/storage.ts` ו-`backend/src/googleCalendarService.ts`.

### 47.1 ממצא מרכזי — יצירה היא לא כל מחזור החיים
- קיימים שני מסלולי יצירה: יצירה על ידי Super Admin ב-`admin.ts`, ויצירה על ידי בעל עסק ב-`provisioning.ts`. שניהם משתמשים ב-`DATABASE_ADMIN_URL` יחיד ומפיקים database name מתוך tenant UUID.
- בשני המסלולים נוצר business ב-Registry במצב suspended, נוצר DB, נטענים schema ומיגרציות, נוצר business row ב-Tenant, נוצרים נתוני ברירת מחדל/קישור ניהול, נרשם mapping, ורק לאחר מכן העסק מופעל. זהו סדר פרסום בטוח שכדאי לשמר.
- ב-`app.tenant_databases` נשמרים כרגע tenant_id + database_name בלבד. אין server_id, connection profile reference או generation.
- לכן גם אם נרחיב רק את מסלול ה-provisioning לשרת נוסף, יתר פעולות החיים עדיין יבחרו את השרת היחיד שמוגדר ב-`DATABASE_ADMIN_URL`. multi-server אינו שלם עד שכל מסלול Tenant Admin פותר server_id דרך Registry.
- מסקנה: יש לבנות שירות תשתיתי משותף ל-Registry admin lookup, Tenant runtime pool ו-Tenant admin connection. אסור שכל route/script ימציא חיבור משלו לפי env גלובלי.

### 47.2 מחיקת עסק — חסם מפורש למצב Registry ו-Tenant בשרתים שונים
- בקשת מחיקה נשמרת ב-Registry. טבלת `business_deletion_requests` כוללת database_name ו-storage_keys, אבל בעת יצירת הבקשה שנבדקה לא נשמר snapshot מלא של server_id + database_name + generation.
- בעת execute, אם database_name חסר, הקוד פותר אותו מחדש דרך `app.tenant_databases`. בהמשך בדיקת קיום DB נעשית מול `pg_database` דרך חיבור Registry, ולא דרך חיבור admin לשרת שבו Tenant DB נמצא. זו הנחה של Registry ו-Tenant על אותו PostgreSQL server.
- בדיקת Outbox, איסוף `media_assets`, שליפת Google refresh token, ביטול OAuth ו-DROP DATABASE כולם מתחברים דרך `DATABASE_ADMIN_URL` היחיד.
- לכן מחיקת Tenant שממוקם בשרת אחר עלולה לא לזהות את ה-DB, לבדוק את השרת הלא נכון, או לנסות למחוק DB בשרת המקור. אסור להפעיל multi-server לפני שהמסלול הזה server-aware.
- יש לשמר את מנגנוני ההגנה הקיימים: בקשת מחיקה מאושרת, advisory lock, עצירת מחיקה כשיש הודעות/שריונות לא מוכרעים, בדיקת Outbox, איסוף manifest של media, ביטול OAuth לפני מחיקה, מחיקת אובייקטים, DROP ורישום audit.
- תכנון נדרש: בעת אישור/התחלת מחיקה ליצור snapshot בלתי משתנה של tenant_id + server_id + database_name + mapping_generation. לפני כל פעולה הרסנית לוודא שה-snapshot עדיין תואם ל-Registry ושאין transfer פעיל. אם העסק עבר שרת מאז בקשת המחיקה, יש לעצור ולדרוש review/refresh מפורש, לא למחוק לפי default או mapping ישן.
- מחיקה צריכה להשתמש ב-server admin connection המתאים ל-server_id, ולבדוק `pg_database` באותו שרת. אין לבצע fallback לשרת אחר. יש לתמוך ב-retry idempotent גם אם DB כבר הוסר אבל Storage/Registry cleanup עדיין לא הושלם.

### 47.3 דומיינים — Registry authoritative אך Tenant mirror
- ה-Registry הוא מקור האמת ל-domain resolution; `public.business_domains` נשמר גם ב-Tenant DB, וקוד Admin יוצר/מאמת/מוחק בשני המקומות.
- פעולות add/verify/delete פותרות כרגע database_name ואז פותחות Tenant connection דרך `DATABASE_ADMIN_URL` יחיד.
- במצב Registry בשרת A ו-Tenant בשרת B, כתיבת Registry יכולה להצליח אך Tenant mirror להיכשל, או שהקוד יתחבר לשרת A ויחפש DB שאינו שם.
- יש להחליט אם באמת נדרש mirror ב-Tenant DB. מאחר שה-public resolver קורא רק Registry, ייתכן שה-mirror הוא legacy/compatibility בלבד. אין להסירו בלי לבדוק consumers, אבל יש למנוע ממנו להיות מקור אמת או תנאי לניתוב.
- אם משמרים mirror: כל פעולת סנכרון תפתור server_id של Tenant, תהיה retryable, ותכלול reconciliation שמתקן partial writes. העברת Tenant חייבת להעתיק את ה-mirror או ליצור אותו מחדש ביעד לפני cutover.
- Domain verification ב-DNS נשארת בלתי תלויה במיקום DB. DNS, Vercel domain attachment ו-TLS הם משאבים חיצוניים ואינם מועברים אוטומטית עם Tenant DB.

### 47.4 בעלות, השעיה והרשאות
- Registry מחזיק owner mapping, subscriptions, access tokens, sessions, deletion requests ו-audit. אלה נשארים ב-Registry גם כאשר Tenant DB עובר שרת.
- Claim business נועל token ו-business, בודק subscription/email match, מוודא שאין owner אחר, ואז מוסיף owner mapping ב-Registry. לא נמצא צורך להעביר את הבעלות ל-Tenant DB.
- Business suspension מתבצעת ב-Registry ומשפיעה על domain resolver ועל management authorization דרך Registry. יש לוודא שכל route ציבורי ו-worker בודק מצב עסק/נגישות subscription במקום להסתמך רק על Tenant-local business row.
- בעת transfer, אין לשנות owner, management token, session או public slug. אלה מזהים לוגיים שאינם תלויים בשרת. יש לשמר token hashes/encrypted token records ב-Registry ואת customer capability hashes ב-Tenant.
- יש להוסיף בדיקות שהשעיה בזמן transfer חוסמת כניסה חדשה, ושחידוש פעילות אחרי cutover פועל מול היעד בלבד.

### 47.5 Storage ומחיקת קבצים
- `storage.ts` מספק abstraction ל-local ול-S3-compatible storage, אך ה-driver וה-credentials גלובליים לכל המערכת, ולא נבחרים לפי Tenant.
- מחיקת עסק אוספת keys מ-`media_assets` ומוחקת דרך Storage הגלובלי. זה עובד רק כל עוד כל הקבצים נמצאים באותו storage namespace/provider או שהמפתח עצמו מספיק כדי לפתור אותם.
- Stage 1 של multi-PostgreSQL יכול להשאיר Storage ללא שינוי, בתנאי שמאמתים שכל ה-Tenants משתמשים באותו Storage backend ושה-keys אינם תלויים בנתיב מקומי של שרת API. אין לערבב שינוי Storage עם מעבר PostgreSQL הראשון.
- בשלב עתידי של multi-storage צריך Storage catalog/placement נפרד: לכל Tenant או asset manifest יהיה storage_id/provider/bucket/namespace, עם העתקה, checksum, URL compatibility, הרשאות, מחיקה ו-reconciliation. אין לשמור credentials בתוך tenant mapping.
- מחיקת עסק חייבת למחוק קבצים מה-storage שבו הם באמת נמצאים; אסור להניח שה-global current storage driver הוא בהכרח היעד שבו נוצרו הקבצים ההיסטוריים אם בעתיד יהיו כמה storages.

### 47.6 חוזה lifecycle אחיד ל-multi-server
1. Registry שומר mapping מלא: tenant_id, server_id, database_name, generation, lifecycle/transfer state.
2. כל Tenant runtime read/write וכל Tenant admin/script/worker resolve את אותו mapping. אין direct connection מ-`DATABASE_ADMIN_URL` יחיד.
3. Provisioning בוחר server_id פעם אחת מתוך admin-configured default, שומר אותו במיפוי ומבצע CREATE/GRANT/schema/migrations באותו שרת בלבד.
4. פעולות status/owner/subscription/deletion request נשארות Registry-only ככל האפשר; כל פעולה שצריכה Tenant DB פותחת חיבור לפי mapping.
5. Deletion snapshots server placement and generation, checks no transfer, drains work, checks unsettled communications, snapshots media manifest, revokes external integrations, removes objects from correct storage, drops DB on correct server, then finalizes Registry.
6. Domain operations treat Registry as authoritative; Tenant mirror is explicitly classified as required or legacy and reconciled.
7. Tenant transfer updates mapping atomically only after destination validation, and keeps stable tenant_id/slug/domain/tokens/owner.
8. Every lifecycle operation is retry-safe, auditable and refuses ambiguous server identity. No fallback.

### 47.7 מסקנת היתכנות
- אין כאן מגבלה עקרונית שמונעת את המהלך. ה-Registry הקיים כבר מספק נקודת זהות מרכזית, והקוד כבר מפריד חלק גדול מה-Platform data מ-Tenant data.
- עם זאת, היישום הנוכחי עדיין single-server מבחינת חיבורי Tenant: database_name נגזר מאותו endpoint, pool cache keyed by databaseName, provisioning/deletion/admin routes משתמשים ב-`DATABASE_ADMIN_URL` יחיד.
- לכן Stage 1 אפשרי, אך רק אחרי מימוש שכבת server catalog + server-aware connection resolver, והסבת כל נקודות החיבור הישירות. יצירת עסק על שרת שני בלבד אינה מספיקה.
- הוכחת היתכנות אמיתית תהיה: Registry נשאר בשרת המקורי; עסק test חדש נוצר בשרת השני שאושר; כל API, Admin, workers, webhook, domain, migration ו-deletion dry-run פותרים את שרת העסק השני בלי לגעת ב-DB אחר; אין שינוי ללקוחות קיימים.
- שרת `btime-temp-backup-postgres` שנבדק בעבר אינו יעד מאושר, ואין לאפס או להשתמש בו בלי אישור מפורש. נדרש יעד test נקי ומאושר לפני שלב ההקמה.
- לא בוצעו שינויים בקוד/DB/תשתית, לא הועבר עסק ולא נמחקו נתונים.


## 48. החלטת אחסון סופית — Shared DB כברירת מחדל, Dedicated DB לפי צורך

סעיף זה מעדכן את תכנון האחסון הקודם ומכריע בכל סתירה מול תיאורי ה-provisioning וה-placement שבסעיפים הקודמים.

### 48.1 המודל

- **Shared DB:** מסד משותף אחד לנתוני עסקים רבים. כל הטבלאות העסקיות הרלוונטיות מכילות tenant ownership מפורש (בדרך כלל `tenant_id`), RLS ו-FK/unique constraints שמונעים גישה או קשר בין עסקים.
- **Dedicated DB:** מסד נפרד לעסק יחיד, עם אותה לוגיקה עסקית ואותה גרסת schema ככל האפשר.
- Registry נשאר נפרד לוגית ומקור האמת לזהות ולמיקום. אין להעביר נתוני Registry עסקיים ל-Shared DB רק משום שהנתונים העסקיים משותפים.
- Registry יידרש לזהות לכל עסק את מצב האחסון ואת יעד החיבור. צורת הטבלאות/השדות המדויקת תיקבע לאחר בדיקת התאמה לקוד; אין לקבע שמות עמודות או migration לפני כן.
- ברירת המחדל תהיה Shared DB. Dedicated DB ייבחר במפורש לעסק מסוים. שינוי default אינו מעביר עסקים קיימים.

### 48.2 התאמה לקוד הקיים — נקודות שאסור לפספס

- `backend/src/db.ts` מניח כיום שכל tenant ממופה ל-`database_name` ייחודי, מאמת שם `biz_<tenant-id>` ומחזיק pool לפי database name. הוא אינו תומך ב-Shared DB שבו כמה tenant IDs משתמשים באותו database.
- `backend/src/provisioning.ts` ומסלול יצירת העסק באדמין יוצרים כיום Database נפרד ומעתיקים/מאתחלים בו את רשומת העסק. יש להתאים את שני המסלולים דרך שירות תשתיתי משותף, תוך שמירת ההבדלים העסקיים וההרשאתיים ביניהם.
- `backend/migrations/tenant-schema.sql` כבר כולל tenant_id, RLS וקשרים מורכבים בחלק ניכר מהטבלאות, אך אין להסיק מכך שהוא מוכן ל-Shared DB. יש לבצע inventory מלא של כל הטבלאות, האינדקסים, UNIQUE constraints, foreign keys, triggers, functions, policies ונתיבי SQL בקוד. כל כלל ייחודיות שהיה תקין בתוך DB של עסק יחיד צריך להיבדק מחדש כאשר כמה עסקים חולקים אותו מסד.
- יש לבדוק במיוחד טבלאות שאין בהן tenant_id, טבלאות שהמפתח שלהן ייחודי גלובלית, פעולות Registry/Admin, jobs ו-workers, webhooks, scripts, migrations ונתיבי גישה ישירים שאינם עוברים דרך withTenant.
- אין להסתפק בהוספת `storage_mode` ל-Registry. ה-resolver, pool lifecycle, tenant context, provisioning, הרשאות ו-SQL חייבים לתמוך בפועל בשני המצבים.
- אין fallback אוטומטי בין Shared ל-Dedicated או בין שרתים במקרה של mapping חסר/כשל. כשל ניתוב חייב להיכשל סגור.

### 48.3 ברירת מחדל ויצירת עסקים

1. Registry מחזיק את הגדרת ברירת המחדל: Shared DB.
2. יצירת עסק חדש במסלול הרשמה עצמית או במסלול Admin תשתמש ב-Shared DB, אלא אם מנהל מורשה בחר במפורש Dedicated DB.
3. שני מסלולי היצירה נשארים נפרדים מבחינת אימות, בעלות, הרשאות, subscription ו-audit; הם יכולים להשתמש באותו provisioning service תשתיתי.
4. עסק ב-Shared DB אינו מקבל Database חדש. נוצרות רשומות העסק/הבעלים/המיפוי הנדרשות, והנתונים נשמרים בטבלאות המשותפות.
5. Dedicated DB ממשיך להשתמש ב-Provisioning הנפרד הקיים, לאחר התאמת בחירת שרת היעד.
6. שינוי ברירת המחדל משפיע רק על יצירות עתידיות; לא מבצעים שינוי מיקום לעסקים קיימים.

### 48.4 מיגרציה של עסק קיים מ-Dedicated DB ל-Shared DB

המיגרציה נדרשת אם יהיו עסקים קיימים במסדי נתונים נפרדים. היא תפותח ככלי נפרד ומבוקר; אין להשתמש בסקריפט legacy להעברת נתונים מה-Registry ל-Dedicated DB כאילו הוא תומך בכיוון ההפוך.

סדר התהליך הנדרש:

1. dry-run שמזהה מקור, יעד Shared DB, schema versions, טבלאות, ספירות, נפח, קשרים, sequences, נתונים רגישים, תורים/עבודות פעילות וחריגות.
2. גיבוי מאומת של המקור ושל יעד Shared DB ותוכנית rollback.
3. הכנת נתוני היעד והבטחת tenant_id לכל רשומה; טיפול בהתנגשויות מפתחות/ייחודיות וקשרים.
4. בדיקת התאמה מלאה של כל הטבלאות, FK, RLS, indexes, triggers, sequences, migration ledger, grants ונתוני Registry.
5. הקפאת כתיבות לעסק וניקוז בקשות, workers, webhooks ותהליכים פעילים לפי נוהל cutover.
6. העתקה סופית ו-postflight שמשווה ספירות, checksum/ערכים רלוונטיים, קשרים, הרשאות ובידוד בין שני עסקים לפחות.
7. שינוי מיפוי ה-Registry ל-Shared DB רק לאחר הצלחת כל הבדיקות.
8. סגירת/invalidate של pools ישנים בכל מופעי API ו-workers ואימות שכל הבקשות מגיעות ליעד החדש.
9. השארת Dedicated DB המקורי לקריאה בלבד/ללא כתיבות במשך חלון אימות מוסכם. לא מוחקים אותו עד אישור מפורש.
10. לאחר אישור, מחיקת המקור היא פעולה נפרדת עם אימות זהות DB וגיבוי; אינה חלק אוטומטי מה-cutover.

אין להבטיח zero-downtime לפני שמוכיחים מנגנון סנכרון/CDC. הגרסה הראשונה יכולה להשתמש בחלון תחזוקה קצר ומתוכנן אם זה בטוח ופשוט יותר. אסור להפעיל במקביל כתיבות עצמאיות לשני המסדים.

### 48.5 מיגרציה בכיוון ההפוך

יש לתכנן בעתיד גם Shared DB → Dedicated DB באותם עקרונות: dry-run, גיבוי, הקפאת כתיבות, העתקת כל נתוני העסק, אימות, cutover, שמירת המקור ו-rollback/reconciliation. אין צורך לממש את הכיוון הזה לפני שיש צורך עסקי, אך מודל ה-Registry וה-resolver לא יחסום אותו.

### 48.6 סדר עבודה מצומצם ושערי אישור

1. להשלים סקירה ממוקדת של הקוד והמסמכים מול ההחלטה בסעיף 48, ולתקן סתירות בתכנון.
2. לתכנן ולממש Shared DB כנתיב ברירת מחדל, תוך שמירת Dedicated DB הקיים.
3. להוסיף בדיקות בידוד שליליות: עסק A אינו יכול לקרוא/לשנות נתונים של עסק B, גם דרך SQL, workers, Admin ו-webhooks.
4. לבדוק יצירת עסק בשני המצבים, במקביל, ושני עסקים ב-Shared DB שפועלים בו-זמנית.
5. לבדוק booking concurrency ואילוצי מניעת double booking מול DB; cache אינו מקור אמת לזמינות.
6. לפתח ולהריץ מיגרציית Dedicated → Shared רק בסביבת בדיקה מבודדת עם נתוני בדיקה, ורק לאחר מכן להציע העברה של עסק קיים.
7. כל מיזוג ל-main, שינוי ייצור, migration workflow, העברת עסק או מחיקת DB דורשים אישור מפורש נפרד.

### 48.7 מחוץ להיקף כרגע

- אין לממש כעת Shared → Dedicated אם אין צורך מעשי; רק לא לחסום את האפשרות הארכיטקטונית.
- אין להוסיף מודל אחסון שלישי.
- אין להעביר את Registry, Backend, Redis או מדיה כחלק משינוי זה.
- אין להוסיף מערכת CDC/replication מורכבת לפני שהוכח שהיא נחוצה. יש לבחור מנגנון העברה פשוט ובטוח שמתאים להיקף הנתונים בפועל.
- אין לשנות התנהגות מוצרית או עסקית שאינה נדרשת ישירות לאחסון.


## 49. סקירת התאמה ממוקדת לקוד הקיים — ממצאים ותהליך מומלץ

הסקירה בוצעה מול `main` הנוכחי, בדגש על `db.ts`, `tenant.ts`, `provisioning.ts`, `routes/admin.ts`, `tenant-schema.sql`, Registry migrations, tenant migrations, workers וסקריפט העברת ה-Tenants. זהו מיפוי סטטי; לא הורצו בדיקות מול DB חי ולא בוצעו שינויים בקוד או בנתונים.

### 49.1 מסקנה

המעבר אפשרי בלי לשכתב את הלוגיקה העסקית, אבל Shared DB אינו נתמך כיום. יש בסיס טוב לשימוש חוזר: `withTenant` כבר מגדיר `app.current_tenant` בתוך transaction באמצעות `set_config(..., true)`, ורבות מטבלאות העסק כבר כוללות `tenant_id`, קשרים מורכבים ו-RLS. עם זאת, כמה הנחות מפורשות בקוד ובסכמה מניחות Database יחיד לעסק.

לכן השינוי צריך להתמקד בשכבת מיקום/חיבור, provisioning, התאמת הסכמה ואבטחת tenant isolation. אין צורך לשנות את מסכי העסק או את הלוגיקה העסקית אם שכבת הגישה לנתונים תשמור על אותו חוזה.

### 49.2 חסמים ודברים שחייבים להתאים

1. **Registry mapping:** `app.tenant_databases.database_name` מוגדר כיום UNIQUE ובעל CHECK שמאפשר רק שם `biz_<tenant-id>`. כך אי אפשר לרשום כמה עסקים לאותו Shared DB. נדרש מודל מיפוי שמאפשר ליותר מ-Tenant אחד להצביע לאותו יעד Shared, ובמקביל לשמור יעד ייחודי לעסק ב-Dedicated. המודל יכלול הבחנה בין מצב האחסון לבין מיקום השרת/מסד; אין לקבע שמות שדות לפני תכנון migration תואם.
2. **Tenant resolver ו-pools:** `db.ts` מאמת כיום ששם המסד נגזר מ-tenant_id ומזהה Pool לפי database name בלבד. יש להעביר את ההחלטה ל-resolver שמחזיר יעד מאומת לפי Registry. מפתח Pool חייב לזהות את יעד החיבור בפועל (שרת + מסד), לא את tenant_id בלבד ולא database name בלבד. אפשר לשתף Pool בין עסקים באותו Shared DB, משום ש-`withTenant` קובע tenant context transaction-local בכל בקשה. כשל mapping חייב להמשיך להיכשל סגור; אין fallback ל-Registry או למסד אחר.
3. **Provisioning:** `provisioning.ts` ומסלול יצירת עסק ב-`admin.ts` יוצרים כיום DB, מריצים עליו schema ומיגרציות, מעתיקים business row, ומכניסים mapping. יש לשמור על שני מסלולי היצירה וההרשאות שלהם, אך להעביר את בחירת מצב האחסון ל-provisioning service משותף: ב-Shared יוצרים/מאתחלים את רשומות העסק בתוך ה-Shared DB הקיים; ב-Dedicated משמרים יצירה של DB חדש. אין ליצור DB חדש לכל עסק במסלול Shared.
4. **Tenant schema:** רוב טבלאות הנתונים העסקיים כבר כוללות `tenant_id`, ובחלקן יש composite FK/unique שמונעים קשרים בין עסקים. עם זאת, יש לבצע inventory מלא של כל הטבלאות שנוצרו ב-`tenant-schema.sql` ובכל migrations 001–066, ולא להסתמך על בדיקה חלקית של קובץ ה-bootstrap.
5. **חסם concurrency בסכמה:** `appointments_no_reserved_overlap` מוגדר כיום כ-exclusion constraint על טווח הזמנים בלבד, בלי `tenant_id`. במסד נפרד זה תקין; ב-Shared DB הוא עלול למנוע משני עסקים שונים לקבוע תור באותו זמן. לפני Shared DB יש להחליף אותו בכלל שמגביל חפיפה רק כאשר `tenant_id` שווה (למשל באמצעות `btree_gist` ו-`tenant_id WITH =` יחד עם טווח הזמן). יש לבדוק גם את מנגנון הבאפרים והאילוצים העדכניים כדי שלא תהיה נסיגה במניעת double booking בתוך אותו עסק.
6. **Unique constraints ואינדקסים:** יש לסווג כל PK, UNIQUE, partial UNIQUE, exclusion constraint ואינדקס. אילוצים גלובליים מכוונים כגון slug/domain יכולים להישאר גלובליים; כל אילוץ שמייצג ייחודיות בתוך עסק חייב לכלול tenant_id. יש לבחון גם אינדקסים שמתחילים בזמן/סטטוס ללא tenant_id, כדי שעבודת Shared DB לא תסרוק נתוני עסקים אחרים שלא לצורך.
7. **RLS ו-role separation:** קיימים `FORCE ROW LEVEL SECURITY` ו-`app.current_tenant_id()` עבור חלק ניכר מטבלאות ה-Tenant, כולל `businesses`. יש להשוות את כל הטבלאות בפועל מול `tenantRlsPostflight.ts` וכל migrations המאוחרות, לוודא שאין טבלה עסקית ללא tenant_id או ללא RLS, ולבדוק שכל נתיב runtime/worker משתמש ב-role שאינו BYPASSRLS. חיבורי Super Admin/DDL צריכים להישאר מוגבלים לפעולות ניהול מפורשות ולא לשמש כתחליף לנתיב runtime.
8. **SECURITY DEFINER ופונקציות SQL:** יש לעבור על כל פונקציה שמבצעת lookup או כתיבה חוצת-tenant. פונקציות resolver רשאיות לחשוף רק את המינימום הדרוש לניתוב; אין להרחיב אותן להחזרת נתוני עסק. כל פונקציה שמקבלת tenant_id חייבת לוודא שהפעולה מורשית ושאינה מאפשרת לבחור tenant שרירותי.
9. **נתיבי Admin ישירים:** `routes/admin.ts` כולל helper שמחזיר כיום database_name בלבד, וכן חיבורי Tenant ישירים עבור פרטי תקשורת, בדיקת שימוש, יצירת עסק, מחיקה, דומיינים ופעולות ניהול נוספות. יש להחליף את החיבור הידני ב-helper מרכזי שמקבל tenant_id, פותר Registry mapping ופותח חיבור Admin ליעד הנכון. אין להשאיר route שמרכיב URL לפי `DATABASE_ADMIN_URL` יחיד.
10. **Workers ותהליכי רקע:** communication relay, push recovery, Google Calendar ותהליכי תורים כבר משתמשים ברובם ב-`withTenant` או עוברים על מיפויי Registry. יש לוודא שכל סריקת tenants ממשיכה לעבד כל עסק פעם אחת בלבד, גם כאשר כמה tenants מצביעים לאותו Shared DB; כל קריאת Tenant חייבת להגדיר context נפרד בטרנזקציה. אין לשתף context בין משימות או להחזיק transaction פתוחה בין עסקים.
11. **מיגרציות:** `tenantMigrations.ts` מנהל ledger ברמת Database ומריץ כל קובץ פעם אחת לכל מסד. זה מתאים למיגרציות schema משותפות, אבל אינו מספיק לפעולות נתונים שצריכות להתבצע לכל עסק חדש. יש להפריד בין (א) schema migrations שרצות פעם אחת לכל Shared DB, לבין (ב) יצירת ברירות מחדל/נתוני tenant שרצה בכל provisioning של עסק. יש לסקור כל migration קיימת ולזהות backfills או UPDATE-ים שמניחים שיש רק עסק אחד במסד.
12. **Postflight ובדיקות:** `tenantRlsPostflight.ts` מחזיק רשימה סטטית שאינה מסונכרנת במלואה עם הסכמה והמיגרציות שנבדקו. לדוגמה, המיגרציות 059–060 יוצרות `customer_reviews`, `customer_review_reports`, `business_activity_events` ו-`business_activity_monthly_summaries` עם RLS, אך הן אינן מופיעות ברשימת postflight; מנגד, יש שמות push ברשימה שצריך לאמת מול שמות הטבלאות אחרי כל migrations. יש להפיק inventory אוטומטי של הטבלאות, policies ו-FORCE RLS, להתאים את postflight, ולהוסיף בדיקות cross-tenant שליליות, FK, unique/exclusion ו-concurrency.

### 49.3 מיגרציה — מה קיים ומה לא

- `migrate-tenants-to-databases.ts` הוא סקריפט legacy בכיוון Registry → Dedicated DB. הוא מעביר רשימה מוגבלת של טבלאות ותיקה, יוצר DB נפרד, משעה עסק לזמן קבוע ומעדכן mapping. הוא **אינו** כלי להעברת Dedicated DB ל-Shared DB, אינו מעתיק את כל הטבלאות שנוספו לאורך מחזור חיי המוצר, וההמתנה הקבועה אינה תחליף ל-drain מאומת.
- אין להשתמש בסקריפט הזה למיגרציה החדשה ואין לשנות את משמעותו בלי צורך נפרד. יש ליצור כלי ייעודי Dedicated → Shared, עם inventory דינמי/מוגדר של כל הטבלאות והקשרים, dry-run, ספירות ובדיקות, גיבוי, עצירת כתיבות וניקוז workers, העתקה, postflight ו-cutover.
- Registry-owned data נשאר ב-Registry: בעלות, sessions, subscriptions, access tokens, audit, domain resolution, communication provider inventory/dispatch והגדרות פלטפורמה. יש לאמת כל טבלה לפי מקור האמת שלה; לא להעתיק נתוני Platform ל-Shared DB רק משום שהם קשורים ל-tenant.
- נתוני Tenant עוברים ל-Shared DB לפי tenant_id, כולל טבלאות שנוספו במיגרציות מאוחרות, נתוני הצפנה ו-blind indexes, תורים/outboxes, Push, Google Calendar, Reviews, Analytics ונתוני retention. יש להגדיר במפורש מה נשאר ב-Registry ומה עובר.
- לא מוחקים Dedicated DB מקור לפני אימות מלא ואישור מפורש. ה-cutover משנה את Registry mapping; לאחר מכן מנקים pools ישנים בכל מופעי API/workers. מחיקת המקור היא פעולה נפרדת.

### 49.4 סדר מימוש פשוט ומבוקר

1. **שלב A — חוזה מיקום:** להגדיר Registry mapping שתומך ב-Shared וב-Dedicated ובמיקום שרת/מסד, בלי לשנות עדיין התנהגות עסקית.
2. **שלב B — resolver וחיבורים:** להתאים את `db.ts` ואת חיבורי Admin/Workers לפתרון יעד מרכזי אחד. לשמר fail-closed ו-transaction-local tenant context.
3. **שלב C — schema ו-security:** לתקן את אילוץ חפיפת התורים, לסווג constraints/indexes, להשלים RLS לכל טבלה עסקית ולעדכן postflight.
4. **שלב D — provisioning:** להפעיל Shared DB כברירת מחדל בשני מסלולי יצירת העסק; להשאיר Dedicated DB זמין ולבדוק יצירה בשני המצבים.
5. **שלב E — בדיקות:** לפחות שני עסקים באותו Shared DB; בדיקות קריאה/כתיבה חוצות-tenant שנכשלות; בדיקת תורים מקבילים בשני עסקים שונים שמצליחה, ובאותו עסק שחפיפה בו נדחית; בדיקת workers/queue ו-Admin.
6. **שלב F — העברת עסק קיים:** לבנות ולהריץ כלי Dedicated → Shared בסביבת בדיקה בלבד, עם עסק בדיקה משוחזר. רק לאחר הצלחה להציע חלון העברה לעסק אמיתי.



### 49.5 ממצאים ממיגרציות Tenant שנבדקו

- מיגרציות 022 ו-024–026 מוסיפות/מחזקות RLS, נתוני PII מוצפנים, capabilities ותורי תקשורת. המודל ברובו tenant-scoped, אך יש לוודא שכל הטבלאות החדשות נכללות בבדיקות postflight.
- מיגרציה 034 מוסיפה אינדקסי idempotency לפי `tenant_id` למודל התקשורת, אך אינדקס provider message הוא גלובלי לפי provider/message ID. יש לשמר את ההבחנה: מזהה ספק עשוי להיות גלובלי, בעוד idempotency עסקי חייב להיות tenant-scoped.
- מיגרציה 041 יוצרת trigger/function לעדכון monthly summaries. ב-Shared DB יש לוודא שכל aggregate ו-upsert נשארים מקובצים לפי `tenant_id`, ושה-`SECURITY DEFINER` מוגבל ומאובטח.
- מיגרציות 059–060 מוסיפות Reviews ו-Business Activity עם מפתחות ו-RLS הכוללים `tenant_id`; אלה דוגמאות טובות לתבנית הרצויה ב-Shared DB, אך יש להוסיף את הטבלאות ל-postflight.
- מיגרציות 061–062 כוללות backfills ועדכוני `businesses.config`. פעולות חד-פעמיות אלה יכולות לפעול על כל העסקים ב-Shared DB, אך יש לסמן כל migration כ-schema-only או data backfill ולוודא שהיא בטוחה להרצה פעם אחת על DB שמכיל עסקים רבים.
- מיגרציות 064–066 מוסיפות העדפות תזכורת, scheduled dispatch ו-snapshot של buffer. הן כוללות פעולות ברמת Database; ב-Shared DB יש לוודא ש-backfill מקושר תמיד באמצעות `tenant_id` ושברירות מחדל לעסק חדש נוצרות ב-provisioning ולא באמצעות הרצה חוזרת של migration.
- קיימות שתי מיגרציות שונות עם prefix `tenant-010` ושתי מיגרציות עם prefix `tenant-065`. מנגנון הניהול משתמש בשם הקובץ המלא כ-version וממיין לקסיקוגרפית, ולכן אין לשנות או לשכתב שמות היסטוריים במהלך המעבר. מיגרציות חדשות יקבלו שמות ייחודיים, בסדר לקסיקוגרפי ברור.
- הממצאים לעיל הם סקירה ממוקדת של migrations שמשנות RLS, תקשורת, PII, Reviews, Analytics, תזכורות ו-buffers; לפני כתיבת migration למימוש יש להריץ inventory אוטומטי על כל קבצי tenant migration ולבדוק כל DDL/DML, trigger, function ו-constraint מול Shared DB. אין בכך צורך לפתוח פרויקט סקירה נפרד: זהו שער בדיקה בתוך שלב C.

### 49.6 מה לא נדרש עכשיו

- אין צורך לשכתב את כל ה-Backend או Frontend.
- אין צורך להעביר את Registry, Redis, media storage או ספקי הודעות.
- אין צורך לממש כרגע Shared → Dedicated; רק לשמור שהמיפוי וה-resolver לא יחסמו אפשרות זו.
- אין צורך ב-CDC או dual-write כברירת מחדל. תחילה נבדוק את נפח הנתונים ואת האפשרות לחלון תחזוקה קצר, בטוח ומאומת.
- אין לשנות התנהגות מוצרית או תהליכים עסקיים שאינם מושפעים ישירות מהפרדת האחסון.

**שער בטיחות:** PR 167 נשאר תיעוד/תכנון בלבד. לאחר אישור המסמך, המימוש יבוצע בענף קוד נפרד, בשלבים קטנים, עם בדיקות לכל שלב. אין מיזוג ל-main, migration לייצור, שינוי Registry פעיל, העברת עסק או מחיקת DB ללא אישור מפורש.

### 49.7 ממצאים נוספים מבדיקת SQL בפועל — שערים לפני מימוש

הבדיקה הורחבה לקריאה ישירה של tenant-schema.sql, מנגנון tenantMigrations.ts, tenantRlsPostflight.ts ומיגרציות היסטוריות נבחרות. הממצאים הבאים מחייבים טיפול מפורש לפני יצירת Shared DB או הרצת שרשרת המיגרציות עליו:

1. **חסם נתונים חמור במיגרציה 040:** tenant-040-provider-response-and-monthly-summary.sql בונה את communication_monthly_summaries באמצעות (SELECT id FROM public.businesses ORDER BY id LIMIT 1) כ-tenant_id, בזמן שהשאילתה מקבצת את ה-Outbox לפי חודש וערוץ בלבד. ב-DB הישן שבו יש עסק יחיד זה תואם להנחה ההיסטורית; אם 040 תרוץ על Shared DB שכבר מכיל נתוני Outbox של כמה עסקים, היא תשייך את סיכומי כולם לעסק הראשון. במסד Shared חדש שמריצים בו את כל המיגרציות לפני הכנסת נתוני עסקים, ה-backfill הזה יהיה ריק; לכן חשוב להגדיר ולבדוק את סדר ה-bootstrap וה-import. מיגרציה 041 המאוחרת יותר כבר מקבצת לפי tenant_id, אך ב-ON CONFLICT היא מעדכנת רק pending_count, unknown_count ו-updated_at, ולכן אינה מתקנת את כל המונים ששויכו לעסק הלא נכון במצב שבו 040 רצה על נתונים משותפים. לפני Shared DB יש להבטיח ש-040 לא תרוץ על נתונים של כמה עסקים ולתקן את אסטרטגיית ה-backfill כך שכל סיכום ייווצר לפי (tenant_id, period_start, channel).
2. **Postflight אינו inventory מלא:** tenantRlsPostflight.ts מחזיק רשימה סטטית של 27 ציפיות RLS. השוואה אוטומטית בין 22 הטבלאות שנוצרות ב-tenant-schema.sql לבין הרשימה מצאה שחסרות בה לפחות חמש טבלאות bootstrap שכבר מוגנות ב-RLS: lead_customer_search_grams, push_booking_capabilities, push_consents, business_activity_events ו-business_activity_monthly_summaries. מנגד, הרשימה כוללת שמות שאינם נוצרים ב-bootstrap הנוכחי, כגון customer_appointment_access, push_target_link_capabilities ו-push_subscription_targets; יש לאמת אם אלה טבלאות legacy, שמות שהוחלפו או אובייקטים שמגיעים ממיגרציות. בנוסף, postflight אינו כולל לפחות את communication_provider_event_ledger, communication_monthly_summaries, customer_reviews ו-customer_review_reports, שנוצרות במיגרציות מאוחרות ומוגנות שם ב-RLS. נדרש inventory מבוסס catalog של כל טבלאות Tenant, relrowsecurity, relforcerowsecurity, policies, roles ו-grants, ולא רק הרחבת רשימה ידנית.
3. **חריגים מכוונים שיש לשמר:** access_tokens מוגנת ב-RLS ללא policy ל-app_runtime בכוונה, ו-lookup נעשה דרך פונקציות SECURITY DEFINER; business_domains מאפשרת ל-runtime קריאה בלבד דרך tenant_read, בעוד כתיבה נשארת ניהולית. בדיקות ה-inventory צריכות להכיר בחריגים המפורשים ולא לדרוש policy אחידה לכל טבלה.
4. **מיגרציות backfill אינן כולן שוות:** tenant-010-crm-retention-backfill.sql מקשרת backfill לפי tenant_id; tenant-061-crm-calendar-independent.sql שומרת snapshots עם join לפי tenant ומעדכנת קשרים היסטוריים לכל הרשומות; tenant-062-service-whatsapp-crm-mode.sql מעדכנת config רק לעסקים שעומדים בתנאי השירות; tenant-064 מנרמלת העדפות תזכורת; tenant-066 מחשבת buffer לפי התאמת tenant_id בין appointment לשירות. אלה נראות tenant-aware בקטעים שנבדקו, אך עדיין יש לבדוק את כל קובצי המיגרציות ולא להסיק מכך שהשרשרת כולה בטוחה.
5. **מנגנון ההרצה:** tenantMigrations.ts מגלה קבצים לפי regex, ממיין לקסיקוגרפית ומנהל ledger אחד לכל Database. זה מתאים להרצת schema migration פעם אחת על Shared DB, אבל לא הופך backfill היסטורי לבטוח אוטומטית: כל DML חייב להיבדק לפי הנחת single-tenant, idempotence והיקף ההשפעה. יש להבחין בין migration של schema, backfill גלובלי מכוון, backfill לכל tenant ונתוני initialization לעסק חדש.
6. **סכמה חדשה מול מיגרציות היסטוריות:** tenant-schema.sql הוא bootstrap לעסק חדש, ואחריו applyTenantMigrations מריץ את שרשרת המיגרציות. לכן תיקון ב-bootstrap לבדו אינו מתקן DB קיים או את תוצאת שרשרת המיגרציות; ותיקון migration לבדו אינו מבטיח ש-DB חדש יקבל אותה סכמה. כל שינוי Shared DB חייב להיבדק בשני המסלולים: מסד Shared חדש מאפס, ומסד קיים שעובר upgrade לפי ledger.

7. **אילוצים ואינדקסים ב-bootstrap:** בסריקה אוטומטית של 22 הטבלאות ב-tenant-schema.sql, רוב הקשרים העסקיים כבר משתמשים ב-composite foreign keys וב-unique keys הכוללים tenant_id. אילוצי UNIQUE גלובליים שנצפו — slug, domain, storage_key ו-hash של capability/access token — נראים מכוונים או מוגנים גם על ידי tenant prefix/אקראיות, ויש לאשר זאת כחלק מה-inventory. החריג המהותי הוא appointments_no_reserved_overlap, שאינו כולל tenant_id ועלול לחסום תורים בין עסקים שונים. בנוסף, כמה אינדקסים פעילים אינם מתחילים ב-tenant_id, למשל idx_push_outbox_pending, idx_push_deliveries_pending, idx_appointment_blocks_time_range ו-idx_media_assets_pending_deletion. אלה אינם כשלעצמם פרצת בידוד, אך יש לבדוק את שאילתות ה-Worker וה-cleanup ב-Shared DB ולשקול אינדקסים tenant-first כדי למנוע סריקות מיותרות של נתוני עסקים אחרים.

**היקף הבדיקה בשלב זה:** מעבר לקבצי ה-bootstrap וה-runner, נפתחו ונבדקו במלואם או בחלקם גם מיגרציות Tenant 006, 009, שני קובצי 010, 013, 015, 022, 024, 025, 027, 034, 035, 040, 041, 047, 048, 049, 056 ו-059–066. הבדיקה כללה גם חיפושים ממוקדים אחר דפוסים מסוכנים כגון בחירת tenant יחיד עם LIMIT 1, backfills ללא GROUP BY tenant_id, יצירת טבלאות ו-RLS. עדיין לא הושלם audit שיטתי של כל קובצי tenant-001 עד tenant-066 ושל כל פקודות DDL/DML שבהם. אין להציג את שלב הסקירה הזה כהשלמה מלאה. השלמת inventory שיטתי של כל קובצי המיגרציות נשארת שער חובה לפני כתיבת מיגרציית המימוש.


### 49.8 השלמת סבב סקירה — מיגרציות Tenant מוקדמות 001–023

נפתחו ונקראו ישירות קובצי המיגרציה המוקדמים שטרם תועדו בסבבים הקודמים: tenant-001 עד tenant-005, tenant-007, tenant-008, tenant-011, tenant-012, tenant-014, tenant-016 עד tenant-021 ו-tenant-023. מיגרציות 006, 009, 010, 013, 015 ו-022 כבר נכללו בסבב קודם. זהו סבב קריאה ממוקד של הקבצים המפורטים, ולא עדיין הוכחה שכל שרשרת 001–066 בטוחה.

ממצאים:

1. **אישור חוזר של חסם התורים:** tenant-002-booking-calendar.sql יוצרת את appointments_no_reserved_overlap כ-EXCLUDE על טווח הזמן בלבד, ללא tenant_id. זהו המקור ההיסטורי הישיר לחסם שכבר תועד בסעיפים הקודמים. יש לתקן את ההגדרה גם ב-bootstrap וגם במסלול upgrade של DB קיים, ולבדוק שהאילוץ הסופי כולל tenant_id בהשוואה לצד טווח הזמן. אין להסתפק בתיקון tenant-schema.sql בלבד.
2. **מפתחות ואילוצים עסקיים מוקדמים:** tenant-002 יוצרת appointments ו-appointment_blocks עם tenant_id, מפתחות ייחודיים מורכבים וקשרי FK הכוללים tenant_id. tenant-004 מוסיפה product_images עם UNIQUE ו-FK הכוללים tenant_id. tenant-005 מוסיפה idempotency ייחודי לפי (tenant_id, idempotency_key). tenant-008 ו-tenant-011 מגדירות ייחודיות של בקשות המתנה לפי tenant_id. התבנית ברובה תואמת Shared DB.
3. **RLS בטבלאות חדשות:** tenant-002 מחילה ENABLE ו-FORCE RLS על appointments ו-appointment_blocks; tenant-004 על product_images; tenant-008 על waitlist_entries; tenant-018 על push_device_consents. יש לכלול את כל הטבלאות האלה בבדיקת ה-catalog וה-postflight, ולוודא שגם טבלאות Push שהועברו בשמות ב-tenant-018 מוגנות בפועל אחרי rename.
4. **Backfills רחבים אך ברמת טבלה:** tenant-011 מעדכנת סטטוסים ותאריכי retention של רשומות קיימות ב-waitlist_entries/leads; tenant-012 מחשבת מחדש retention timestamps לכל leads לפי סטטוס. לא נמצאה בהן בחירה של tenant יחיד או שיוך רשומות לעסק אחר. ב-Shared DB פעולות אלה יחולו על כל הרשומות הקיימות במסד, ולכן יש לאמת את התוצאה על snapshot רב-עסקי לפני הרצה, במיוחד אם migration היסטורית טרם סומנה ב-ledger.
5. **הסרת crm_retention_policy:** tenant-012 מבצעת DROP TABLE ל-public.crm_retention_policy. זה תואם את כוונת ההחלפה במדיניות מרכזית, אך ב-Shared DB יש לוודא שהטבלה היא אכן רכיב legacy ברמת schema ולא מקור נתונים שעדיין נדרש לכל עסק. אין להריץ את ה-DROP לפני שההפרדה בין מדיניות Platform לבין הגדרות Tenant הובהרה ב-inventory.
6. **אינדקסים של cleanup ו-workers:** tenant-019 יוצרת idx_push_outbox_processed_at על processed_at בלבד; tenant-020 יוצרת idx_media_assets_pending_deletion על deleted_at בלבד; tenant-021 יוצרת GiST index על טווחי appointment_blocks ללא tenant_id. אלה אינם כשלעצמם פרצת בידוד, אך ב-Shared DB הם עלולים להוביל לסריקות של רשומות עסקים אחרים. יש לבדוק את שאילתות ה-cleanup/availability בפועל, ולשקול אינדקסים tenant-first או אינדקסים מורכבים מתאימים בלי לשכפל אינדקסים ללא מדידה.
7. **Domain uniqueness:** tenant-003 מגדירה domain כ-UNIQUE גלובלי ולא כ-(tenant_id, domain). זה נראה מכוון, כי custom domain חייב להיות בבעלות עסק אחד בכל הפלטפורמה; יש לשמר את הייחודיות הגלובלית גם ב-Shared DB, ולוודא שכתיבה נשארת במסלול הניהולי המורשה. ה-runtime מקבל SELECT בלבד דרך ההרשאה הקיימת.
8. **Push rename compatibility:** tenant-018 מבצעת rename מותנה של push_booking_capabilities ל-push_target_link_capabilities ושל push_consents ל-push_subscription_targets, וכן rename של עמודה ואינדקס. יש לבדוק את שמות היעד הסופיים מול bootstrap, postflight, grants ו-RLS בפועל; rename אינו תחליף לאימות catalog.
9. **שינויים מבניים נוספים:** tenant-016 מסירה trigger ישן; tenant-017 משנה FK של appointment→lead ל-ON DELETE SET NULL תוך שמירת tenant_id; tenant-014 מוסיפה FK ו-index tenant-scoped; tenant-023 מוסיפה שפת מכשיר/יעד עם ברירת מחדל. לא נמצא בקבצים אלה דפוס של בחירת עסק יחיד או backfill שמערבב בין tenants.

**סטטוס לאחר הסבב:** מיגרציות Tenant מוקדמות 001–023 נבדקו כעת בקבצים שפורטו לעיל, יחד עם המיגרציות שנבדקו בסבבים קודמים. נשאר להשלים את המקטעים שלא נבדקו במלואם, ובפרט audit שיטתי של כל הקבצים 024–066, כולל כל DDL/DML, triggers, functions, grants, policies ו-indexes. בנוסף, יש להשלים בדיקת catalog אוטומטית על DB משוחזר; קריאת SQL סטטית אינה מוכיחה מצב RLS/roles/grants בפועל.


### 49.9 המשך audit — מיגרציות תקשורת ו-PII 024–058

נפתחו ונבדקו ישירות מיגרציות Tenant 024–039, 042–043 ו-045–058. מיגרציות 040–041 נבדקו ותועדו בסבבים קודמים; 044 אינה קיימת ברשימת הקבצים בענף. מיגרציות 059–066 נבדקו ותועדו קודם לכן. הסקירה להלן מתמקדת בהתאמה ל-Shared DB, ולא באימות runtime.

1. **PII ו-blind indexes:** tenant-024 מוסיפה עמודות הצפנה ו-hash lookup, וטבלת lead_customer_search_grams עם PK ו-FK הכוללים tenant_id ועם RLS/FORCE RLS. האינדקס uq_waitlist_active_request_pii כולל tenant_id. זו תבנית מתאימה ל-Shared DB, בכפוף לאימות שכל נתיבי הקריאה/כתיבה ממשיכים להשתמש ב-tenant context ובמפתחות העיוורים הנכונים.
2. **Customer appointment access ו-Outbox:** tenant-025 יוצרת customer_appointment_access ו-sms_outbox עם tenant_id, מפתחות/קשרים מורכבים ו-RLS/FORCE RLS. tenant-026 משנה שם ל-communication_outbox ושומרת את מבנה ה-tenant. יש לוודא שכל הטבלאות שנוצרות לאורך רצף rename מופיעות ב-postflight הסופי, ולא להסתמך על שמות היסטוריים בלבד.
3. **העדפות תקשורת לכל עסק:** tenant-027 יוצרת customer_sms_settings עם tenant_id כ-PK ומאתחלת שורה לכל business קיים באמצעות SELECT id FROM businesses. ב-Shared DB זה מאתחל את כל העסקים במסד, ולא עסק יחיד; tenant חדש שנוצר לאחר התקנת trigger מקבל ברירת מחדל דרך provisioning/trigger. tenant-034 מעבירה העדפות ל-customer_communication_preferences עם PK (tenant_id,event_type) ומגדירה trigger ליצירת ברירות מחדל לכל business חדש. יש לבדוק את SECURITY DEFINER, בעלות הפונקציה, grants ו-RLS forced על טבלת היעד כדי לוודא שה-trigger יכול לכתוב רק את רשומות ברירת המחדל הנדרשות ואינו יוצר נתיב כתיבה חוצה-tenant.
4. **Backfills של קישורי תור:** tenant-029 ו-tenant-031 מעדכנות customer_appointment_access דרך JOIN הכולל גם tenant_id וגם appointment id. tenant-030 בונה service_items_snapshot באמצעות JOIN ל-lead_items לפי tenant_id ו-lead_id. tenant-057 מעדכנת appointment_start_at_snapshot באמצעות JOIN לפי tenant_id וגם appointment id. לא זוהה ערבוב בין עסקים ב-backfills האלה.
5. **אינדקסי Outbox ללא tenant-first:** tenant-034 יוצרת idx_communication_outbox_dispatch_pending לפי created_at; tenant-038 יוצרת אינדקס appointment_id/created_at; tenant-045 מחליפה אותם באינדקסי relay_pending (created_at,id), pending_appointment (appointment_id,created_at,id) ו-terminal_reconcile (updated_at,id); tenant-046 מרחיבה את אינדקס terminal_reconcile; tenant-050 מוסיפה waiting_capacity לפי (created_at,id). כל אלה אינדקסים תפעוליים, לא מנגנוני הרשאה. ב-Shared DB יש לבדוק את ה-queries של relay, supersession, reconciliation ו-retention ולבחון הוספת tenant_id בתחילת האינדקס או חלוקה אחרת שמתאימה ל-query plan. אין להוסיף אינדקסים באופן אוטומטי בלי EXPLAIN/מדידה.
6. **קשר Provider Event ל-Outbox:** tenant-040 יוצרת communication_provider_event_ledger עם tenant_id ו-PK מורכב (tenant_id, provider_name, provider_event_id). tenant-045 מוסיפה FK מ-communication_id ל-communication_outbox(id) בלבד. מאחר שטבלת ה-ledger כוללת tenant_id, ה-FK הנוכחי אינו מוכיח שה-Outbox שאליו מצביע האירוע שייך לאותו tenant. יש לבדוק אם יש צורך ב-composite FK (tenant_id, communication_id) וב-UNIQUE תואם ב-Outbox, או להוכיח שהכתיבה נעשית רק דרך נתיב אמין שאינו מאפשר אי-התאמה. זהו פער integrity שצריך להיסגר לפני Shared DB.
7. **Monthly summaries ו-accounting:** מיגרציות 042, 047, 049, 051, 054 ו-056 מעדכנות סיכומים לפי tenant_id ובדרך כלל גם period/channel; backfills ב-047/056 מקבצים לפי tenant_id, channel ותקופה. 042 מבצעת join בין counters ל-summaries לפי tenant_id, period ו-channel. לא נמצא במקטעים אלה דפוס של בחירת עסק יחיד. עם זאת, פונקציות SECURITY DEFINER שמעדכנות summaries חייבות להיכלל בבדיקת הרשאות/בעלות ו-search_path, וכן בבדיקת trigger על DB עם כמה tenants.
8. **Backfills רחבים של accounting:** tenant-043 מעתיקה ערכי reservation ל-total audit columns לכל Outbox; tenant-047 מנרמלת מצבי provider וחשבונאות; tenant-048 ממירה simulation ישן ל-ready_for_provider; tenant-049 מסירה שדות simulation ומחליפה trigger; tenant-051 מחשבת תקופת quota; tenant-052 מסמנת billing evidence קיים. הפעולות הן ברמת טבלה ומכוונות לכל הרשומות הקיימות. לא זוהה בהן שיוך רשומה ל-tenant אחר, אך יש לבדוק idempotence, סדר migrations ו-trigger interactions על snapshot רב-עסקי, כי הן משנות counters וסיכומים מצטברים.
9. **אינדקס Provider run:** tenant-053 מוסיפה אינדקס (provider_name, provider_run_id) ללא tenant_id. אם run id גלובלי אצל הספק, זה עשוי להיות מכוון; יש לאשר את חוזה הייחודיות מול provider adapter ולוודא שכל lookup/עדכון משויך גם ל-tenant_id. אין להסיק מאינדקס זה לבדו שה-run id ייחודי גלובלית.
10. **הגדרת ערוצי תקשורת:** tenant-055 מכבה העדפות WhatsApp לכל הרשומות הקיימות; זהו backfill לכל tenants במסד, ללא שינוי שיוך tenant. יש לוודא שה-trigger/ברירות המחדל לעסק חדש משקפים את אותה מדיניות, כדי שעסק חדש לא יקבל ערוץ לא מאושר.
11. **Provider event periods:** tenant-056 מאפסת ובונה מחדש מוני accepted/delivered. ה-CTE-ים מקבצים לפי tenant_id/channel/period, והעדכונים ל-summary כוללים tenant_id. זו תבנית מתאימה ל-Shared DB מבחינת שיוך, אך מחייבת בדיקת סכומי before/after כדי לוודא שאין כפילות עם triggers בזמן backfill.
12. **חסר 044:** ברשימת המיגרציות בענף אין קובץ tenant-044. אין להניח שמדובר במיגרציה חסרה או ליצור מספר זה מחדש; יש לשמור על שמות היסטוריים ולבחור מזהה ייחודי חדש למיגרציות עתידיות.

**סטטוס audit:** קובצי Tenant 001–066 נבדקו כעת במקטעים, כולל כל הקבצים הקיימים ברשימה; 044 אינו קיים. עם זאת, חלק מהמיגרציות נבדקו בעבר בסקירה ממוקדת ולא כחלק מקריאה שיטתית אחידה, ולכן לפני כתיבת מיגרציית מימוש עדיין נדרש שלב אימות מסכם: לייצר inventory אוטומטי של כל הקבצים והאובייקטים שהם יוצרים/משנים, לבצע בדיקת catalog על DB משוחזר, ולבדוק סדר הרצה ו-idempotence של כל backfill/trigger. הסקירה הסטטית אינה מאשרת שה-DB בפועל מוגדר נכון ואינה מהווה אישור למעבר Shared.


### 49.10 audit של סדרת Platform migrations 001–042 — הפרדת Registry ונתוני Platform

בדיקת רשימת backend/migrations הראתה שקיימות שתי סדרות שונות:
- מיגרציות Platform: 001_... עד 042_... (42 קבצים).
- מיגרציות Tenant: tenant-001-... עד tenant-066-... (קיימים כל המספרים למעט tenant-044).

בוצעה סקירה סטטית של כל 42 קובצי Platform migrations, עם קריאה מעמיקה של נקודות מרכזיות סביב Registry, פונקציות SECURITY DEFINER, תור התקשורת המרכזי, סיכומים, מלאי ספקים ונתוני חיוב.

**החלטת ארכיטקטורה שמתחזקת בעקבות הסקירה:**
1. טבלאות businesses, business_domains, access_tokens, platform_users, platform_sessions, platform_business_owners, platform_subscriptions, platform_channel_entitlements, platform_* ונתוני Platform/Audit/Provider inventory נשארים בבסיס ה-Registry המרכזי. הם אינם מועברים ל-Shared Tenant DB רק מפני שיש בהם tenant_id.
2. תור platform_communication_dispatch_queue נשאר מרכזי ומכיל מזהי עסק/הודעה ונתוני routing בלבד, ללא תוכן הודעה או פרטי לקוח. פרטי התקשורת נשארים ב-Tenant DB. זה תואם את ההפרדה המתוכננת בין Registry לבין נתוני העסק.
3. platform_communication_monthly_summaries ו-platform_communication_summary_events משתמשות במפתח (tenant_id, period_start, channel) או (tenant_id, event_key). ה-backfill ב-019 מקבץ לפי tenant_id, תקופה וערוץ; 022 ו-030 ממשיכות לקשר לפי tenant_id. לא זוהה שיוך של סיכומים לעסק יחיד באמצעות LIMIT 1.
4. מיגרציות 026–027 מגדירות חשבונות ספק, מלאי, מסלולי ברירת מחדל ומסלולים לפי tenant. זהו מידע תפעולי/מסחרי מרכזי ולכן נשאר ב-Registry. מיגרציה 037 הופכת את Ledger המלאי ל-append-only באמצעות trigger והרשאות שמונעות UPDATE/DELETE/TRUNCATE.
5. היעדר FK מ-platform_communication_provider_inventory_events.tenant_id ל-businesses נראה מכוון: בדיקות האינטגרציה יוצרות ושומרות אירועי מלאי גם לאחר מחיקת עסק כדי לשמר היסטוריית reserve/release. אין להוסיף FK שמוחק היסטוריה או חוסם מחיקה בלי החלטת retention מפורשת.
6. היעדר FK מ-platform_communication_dispatch_queue.communication_id ל-Outbox העסקי הוא הכרחי כאשר ה-Outbox נמצא במסד Tenant נפרד; PostgreSQL אינו יכול לאכוף FK בין מסדי נתונים. הקשר נשמר באמצעות (tenant_id, communication_id) וה-worker חייב לפתור את יעד העסק דרך Registry לפני גישה ל-Outbox.
7. האינדקסים המרכזיים של dispatch כוללים נתיבי tenant-first עבור סריקות per-tenant; קיימים גם אינדקסים גלובליים ל-fair dispatch/expired locks. יש לשמר את שניהם: גלובליים לצורך scheduler מרכזי ו-tenant-first לעבודת עסק ספציפי.

**ממצאי הרשאות/פונקציות הדורשים בדיקת המשך:**
8. app.complete_tenant_onboarding(p_tenant_id) ו-app.get_tenant_onboarding_completed_at(p_tenant_id) הן SECURITY DEFINER ומוענקת להן EXECUTE ל-app_runtime. הפונקציות מקבלות tenant_id כפרמטר ואינן בודקות בעצמן שהערך תואם לזהות העסק של ה-session. בנתיב הנוכחי routes/manage.ts מועבר req.tenantId שמגיע מה-authenticated tenant request, ולכן לא נקבע כאן שקיימת פריצה. עם זאת, זו נקודת least-privilege שדורשת בדיקה: האם להוסיף אימות tenant בתוך הפונקציה או להבטיח שהפונקציה אינה ניתנת לקריאה מנתיבים/contexts אחרים. יש להוסיף בדיקת ניסיון גישה לעסק אחר דרך app_runtime.
9. פונקציות resolver ב-001 הן SECURITY DEFINER עם search_path קבוע ו-EXECUTE מפורש ל-runtime. הן מיועדות ל-resolve לפי slug/domain/token ולכן הן חריג נדרש; יש לכלול אותן ב-inventory של SECURITY DEFINER ולוודא שהן מחזירות רק את המינימום הדרוש לניתוב.
10. פונקציית app.apply_platform_communication_inventory_delta() מעדכנת יתרות לפי account_id מתוך אירוע מלאי. היא אינה SECURITY DEFINER ומופעלת כ-trigger לאחר INSERT. יש לאמת את grants בפועל ואת בעלות הפונקציה/trigger, ולוודא שכתיבת אירוע מלאי נשארת במסלול המורשה שמאמת חשבון, סוג תנועה ו-idempotency.
11. platform_communication_provider_inventory_events שומרת tenant_id ו-communication_id כאופציונליים וללא FK ל-Outbox העסקי. זו בחירה התומכת גם ברכישות/יתרות שאינן קשורות להודעה וגם בשימור audit לאחר מחיקת עסק; אין להתייחס לכך כאל חוסר tenant isolation. כן נדרשת בדיקת consistency של אירועי reserve/consume/release מול queue ו-Outbox.

**סדר הרצה ו-backfills:**
12. מיגרציות Platform 006, 013, 019, 022, 025, 030, 031, 032, 033, 035, 036, 038, 039, 041 ו-042 מבצעות seed/backfill/normalization על נתוני Registry/Platform קיימים. הפעולות המרכזיות שנבדקו מקבצות או מעדכנות לפי tenant_id כאשר מדובר בנתונים עסקיים. יש לבדוק idempotence וסיכומים לפני/אחרי על snapshot של Registry עם כמה עסקים, ובפרט triggers בזמן backfills.
13. מיגרציה 030 בונה consumed totals באמצעות join הכולל גם tenant_id וגם communication_id; זה חשוב לשמירת שיוך בין אירוע מלאי לבין הודעת dispatch.
14. מיגרציה 042 משנה phone של platform_users ל-optional, ללא השפעה על מיקום נתוני Tenant.

**מסקנת הסבב:** סדרת Platform אינה חלק מהנתונים שיש לפזר ל-Shared Tenant DB. היא מגדירה את שכבת Registry/Platform המרכזית, ויש לשמר אותה כמקור האמת. ההפרדה החדשה צריכה להוסיף ל-Registry מיפוי לשרת/מסד Tenant ולגרום לכל נתיב Tenant לפתור את היעד דרך Registry, בעוד חשבונות, הרשאות, חיובים, מלאי ספקים ותור התקשורת המרכזי נשארים במקום המרכזי. סקירה סטטית זו אינה מחליפה אימות catalog והרשאות בפועל או בדיקות אינטגרציה.


### 49.11 בדיקת מימוש בפועל — Registry mapping, provisioning, RLS postflight ובדיקות CI

בוצעה קריאה ישירה של הקבצים הנוכחיים ב-main: backend/migrations/000_tenant_registry.sql, backend/src/db.ts, backend/src/tenant.ts, backend/src/provisioning.ts, backend/src/tenantMigrations.ts, backend/src/tenantRlsPostflight.ts, backend/src/routes/manage.ts, backend/src/routes/admin.ts, backend/src/server.ts, backend/migrations/tenant-schema.sql, backend/migrations/005_seller_onboarding_state.sql, backend/integration-tests/platformAuth.integration.ts וקובצי GitHub Actions הרלוונטיים. זהו audit סטטי של הקוד וה-test harness; לא הורץ workflow ולא התחברנו ל-DB חי.

**א. Registry ופתרון יעד החיבור**
1. backend/migrations/000_tenant_registry.sql מגדירה app.tenant_databases עם tenant_id כ-PK ו-database_name כ-UNIQUE, ובנוסף CHECK שמחייב את התבנית biz_<tenant-id>. לכן גם ברמת ה-DDL אין אפשרות לשייך כמה עסקים לאותו DB. שינוי המודל חייב לכלול migration תואמת לנתונים הקיימים, ולא רק שינוי TypeScript.
2. backend/src/db.ts שולפת database_name בלבד לפי tenant_id, בודקת שהוא שווה לשם biz_<tenant-id>, ובונה את connection string על ידי החלפת pathname ב-env.APP_DATABASE_URL. מפתח tenantPools הוא databaseName בלבד. אין כרגע server/provider id או resolver שמחזיר יעד חיבור מלא. ב-Shared DB יהיה צורך לבטל את הנחת database-name-per-tenant, לפתור mapping מאומת של server+database, ולמפתח pools לפי יעד החיבור בפועל (כולל זהות/גרסת credentials או endpoint אם הם עשויים להשתנות).
3. הכשל במיפוי חסר כבר fail-closed ואינו נופל ל-Registry או ל-DB של עסק אחר. יש לשמר התנהגות זו ב-resolver החדש. אין להוסיף fallback לשרת ברירת מחדל כאשר mapping של עסק קיים חסר או פגום.
4. withTenant מגדירה app.current_tenant באמצעות set_config(..., true) בתוך transaction, וזה בסיס טוב לשימוש ב-pool משותף. יש לשמור על transaction-local context בכל קריאה, ולא לאפשר query tenant-scoped מחוץ ל-withTenant או שיתוף session context בין משימות.

**ב. Provisioning ונתיבי Admin**
5. backend/src/provisioning.ts יוצר DB חדש בכל יצירת עסק: שם biz_<tenant-id>, CREATE DATABASE, GRANT CONNECT, חיבור ל-DB, הרצת tenant-schema.sql וכל tenant migrations, ורק לאחר מכן הכנסת business row ואתחול Push. לבסוף הוא כותב mapping ב-Registry. Shared provisioning לא יכול לקרוא למסלול הזה כמו שהוא: הוא צריך להשתמש ב-DB קיים, להבטיח ש-schema migrations הוחלו פעם אחת, ואז לבצע tenant initialization עבור העסק החדש בלבד.
6. יש לשמר את ההבדלים העסקיים והאבטחתיים בין יצירה עצמית לבין יצירה דרך Super Admin, אך שתיהן צריכות לקבל החלטת מיקום מ-service תשתיתי משותף. בחירת יעד ה-DB לא צריכה להיות משוכפלת בשני מסלולי היצירה.
7. backend/src/routes/admin.ts כולל getTenantDatabase שמחזיר database_name בלבד, ובמספר נתיבים פותח חיבור ישיר דרך DATABASE_ADMIN_URL. נמצאו חיבורים ישירים גם בפרטי תור תקשורת, retry/reconcile ונתיבי Admin נוספים. יש למפות את כל הקריאות הללו ולהחליף אותן ב-helper מרכזי שפותר tenant_id לשרת ולמסד הנכונים. אין להשאיר מסלול Admin שמניח שכל Tenant נמצא תחת DATABASE_ADMIN_URL יחיד.
8. טיפול rollback של provisioning כולל DROP DATABASE וכתיבת mapping לשחזור במקרה של כשל ניקוי. במסלול Shared אסור למחוק DB משותף בעת כשל ביצירת tenant בודד. נדרש rollback שמנקה רק רשומות/נתוני tenant שנוצרו, תוך שמירה על schema ונתוני עסקים אחרים. יש להגדיר במפורש מצב partial provisioning ויכולת retry idempotent.

**ג. הפרדת Schema migrations מ-Tenant initialization**
9. backend/src/tenantMigrations.ts מנהלת ledger בשם tenant_schema_migrations בתוך כל DB, קוראת קובצי tenant-*.sql לפי סדר שמות, ומריצה כל קובץ פעם אחת לכל DB. זה מתאים עקרונית ל-schema migrations ברמת Shared DB, אבל אינו מספיק לנתוני ברירת מחדל לכל עסק חדש.
10. יש להפריד בתכנון בין (א) schema migrations שרצות פעם אחת לכל DB, לבין (ב) tenant initialization שרץ פעם אחת לכל tenant חדש, עם ledger/מנגנון idempotency ברמת tenant. אין להריץ migrations היסטוריות פעם נוספת עבור כל tenant ב-Shared DB.
11. יש לסווג כל migration קיימת: schema-only, backfill לכל הנתונים הקיימים במסד, או initialization/defaults לעסק חדש. backfills היסטוריים שמניחים DB ייעודי חייבים לעבור בדיקת snapshot רב-עסקי לפני הרצה על Shared DB.
12. provisioning הקיים מריץ schema+migrations לפני הכנסת business row, ולאחר מכן יוצר push_settings. במסלול Shared צריך להגדיר סדר מדויק: DB schema מוכן → יצירת business row tenant-scoped → defaults/initialization לעסק → סימון provisioning הושלם. אין ליצור defaults לכל העסקים מחדש בכל פתיחת עסק.

**ד. RLS postflight ו-role model**
13. backend/src/tenantRlsPostflight.ts מחזיק רשימה סטטית של 27 טבלאות/ציפיות policy. הבדיקה בודקת ENABLE RLS, FORCE RLS וקיום policy מסוים ל-app_runtime, אך אינה מייצרת inventory דינמי מכל טבלאות ה-Tenant בפועל ואינה בודקת grants, attributes של roles, בעלות פונקציות, SECURITY DEFINER או triggers.
14. נמצאו פערי התאמה בין הרשימה הסטטית לבין bootstrap והמיגרציות: חסרות לפחות lead_customer_search_grams, push_booking_capabilities/push_consents בשמות bootstrap או שמות היעד לאחר rename, business_activity_events, business_activity_monthly_summaries, communication_provider_event_ledger, communication_monthly_summaries, customer_reviews ו-customer_review_reports. ברשימה קיימים גם שמות היסטוריים/שמות יעד שיש לוודא את מקורם, לרבות customer_appointment_access, push_target_link_capabilities ו-push_subscription_targets. יש לבנות inventory מתוך pg_catalog ולהשוות אותו ל-allowlist/manifest מפורש; אין להסתפק בהוספת שמות ידנית לרשימה.
15. postflight בודק רק FORCE RLS ו-policy על שמות ידועים. הוא לא בודק אם app_runtime הוא NOBYPASSRLS, אם app_superadmin הוא BYPASSRLS בהתאם לתפקידו, אם grants רחבים מדי, אם טבלה חדשה נשארה ללא policy, או אם פונקציית SECURITY DEFINER מאפשרת גישה חוצת tenant. נדרש postflight מקיף שמחזיר כשל על כל טבלה tenant-owned לא צפויה, policy חסרה/רחבה, role attribute שגוי או grant לא מאושר.
16. בקוד שנבדק, assertTenantRlsSecurity נקראת מתוך platformAuth.integration.ts; לא נמצאה קריאה אליה בתוך provisioning.ts או מסלול ה-Provisioning של Admin. לכן אין כרגע הוכחה שה-postflight הזה רץ כחלק מכל יצירת DB בפועל. יש להחליט אם הוא שער חובה בכל provision/migration או בדיקת CI בלבד, וליישם באופן עקבי.
17. tenant-schema.sql מגדירה app_runtime כ-NOBYPASSRLS ו-app_superadmin כ-BYPASSRLS. זהו role model מכוון, אך PostgreSQL roles הם ברמת השרת ולא ברמת DB. בשרת שישרת Shared DB ו-Dedicated DB יש לוודא את attributes/grants בפועל ולא להניח שכל CREATE ROLE IF NOT EXISTS מתקן role קיים עם attributes שגויים.

**ה. בדיקות CI — מה קיים ומה חסר**
18. קיים workflow business-lifecycle-integration.yml שמקים PostgreSQL 16 זמני ב-GitHub Actions, מריץ סדרת Registry migrations, ובודק provisioning/deletion ותקשורת. קיים גם crm-postgres-integration.yml עם PostgreSQL זמני. זו תשתית מתאימה להרחבה ללא שימוש ב-Production.
19. platformAuth.integration.ts מפעיל את מסלול ה-Dedicated provisioning האמיתי, יוצר DB חדש לעסק יחיד, בודק RLS catalog דרך assertTenantRlsSecurity, ובודק תרחישי auth, תקשורת, תזכורות ומחיקה. זה אינו תרחיש Shared DB: המבחן מצפה לשם biz_<tenant-id> ול-DB נפרד לכל עסק.
20. חיבורי הבדיקה ל-Registry ול-Tenant DB משתמשים ב-databaseUrl שמוגדר ל-postgres superuser ב-CI. לא נמצאו SET ROLE app_runtime או SESSION AUTHORIZATION app_runtime בבדיקת האינטגרציה. לכן בדיקות SQL אלו אינן מוכיחות ש-app_runtime בפועל מוגבל על ידי RLS; superuser עוקף RLS. בדיקת catalog בלבד אינה תחליף לניסיון קריאה/כתיבה בפועל כ-runtime role.
21. לא נמצאה בדיקת אינטגרציה שמקימה שני עסקים שונים באותו DB, מכניסה נתונים זהים/מתנגשים, ומוכיחה שכל עסק רואה ומשנה רק את נתוניו. אין כרגע הוכחה ל-isolation, ל-concurrency או להתנהגות האילוצים ב-Shared DB.
22. בדיקות Shared DB שחייבות להתווסף לפני הפעלה: שני tenants באותו DB; SELECT/INSERT/UPDATE/DELETE תחת app_runtime עם context מתחלף; ניסיון גישה ל-tenant אחר; חיבור חוזר מאותו pool כדי לוודא שאין context leak; תורים חופפים בין עסקים שונים שמותרים ובתוך אותו עסק שנחסמים; uniqueness ו-FK tenant-scoped; workers ו-cleanup שמטפלים בכל tenant פעם אחת; provisioning מקביל; migration ledger פעם אחת ל-DB ו-initialization פעם אחת ל-tenant; כשל/rollback של provisioning שלא פוגע בעסק אחר.
23. יש להוסיף תרחיש Dedicated לצד Shared באותו test harness, כדי לוודא שהבחירה בשרת/DB אינה שוברת את האפשרות להקצות עסק למסד נפרד. יש לבדוק גם שני שרתי PostgreSQL זמניים/מדומים או שכבת resolver test שמוודאת ש-server+database mapping פותר ליעד הנכון.

**ו. SECURITY DEFINER של Onboarding**
24. routes/manage.ts רושמת resolveByToken כ-preHandler לכל נתיבי הניהול. resolveByToken פותר token דרך Registry, מאמת את session של בעל העסק באמצעות authorize_tenant_management, ורק אז קובע req.tenantId. נתיב ה-Onboarding מעביר את req.tenantId לפונקציות Registry.
25. עם זאת, app.get_tenant_onboarding_completed_at(uuid) ו-app.complete_tenant_onboarding(uuid) ב-005_seller_onboarding_state.sql הן SECURITY DEFINER, מקבלות p_tenant_id שרירותי, ומוענקת להן EXECUTE ל-app_runtime. גופי הפונקציות קוראים/מעדכנים public.businesses לפי הפרמטר בלבד; אין בהן בדיקה שהפרמטר תואם ל-tenant של ה-session או להקשר הרשאה אחר.
26. לא הוכח מכך לבדו exploit דרך ה-HTTP API: הנתיב הנוכחי מאומת ומעביר req.tenantId, ולא מקבל tenant_id מהלקוח. עם זאת, הרשאת EXECUTE מאפשרת לכל קוד שרץ כ-app_runtime לקרוא/לעדכן עסק אחר אם הוא יכול לקרוא לפונקציה עם UUID אחר. יש להוסיף בדיקת negative test כ-app_runtime לעסק אחר ולהחליט על הקשחה: פונקציה שמקבלת זהות tenant רק מתוך הקשר מאומת, או הסרת EXECUTE ל-runtime ושימוש במסלול שרת מצומצם שמבצע authorization. אין לתייג זאת כפריצה מוכחת לפני בדיקה, אך אין להשאיר ללא החלטה.

**מסקנת הסבב ושערי המשך**
- יש תשתית CI/PostgreSQL זמנית טובה שאפשר להרחיב; אין צורך לגעת ב-Production כדי לבנות בדיקות Shared.
- חסר כרגע test proof אמיתי ל-RLS תחת app_runtime ולשני tenants באותו DB. זהו שער חובה לפני מימוש Shared provisioning.
- יש לתכנן resolver מרכזי של server+database, provisioning משותף לשני המצבים, הפרדת schema migrations מ-tenant initialization, ו-postflight דינמי המבוסס catalog.
- Dedicated DB חייב להמשיך להיבדק כנתיב first-class, לצד Shared DB.
- Onboarding SECURITY DEFINER הוא hardening follow-up מוגדר עם negative test, ולא ממצא שמוכיח כשלעצמו פריצה דרך ה-API.
- לא שונו קוד, SQL migrations, workflows, Railway/Vercel, DBs או נתונים. לא הורץ CI ולא בוצעה בדיקת catalog מול DB חי/משוחזר. PR זה נשאר תיעוד בלבד ו-Draft.


### 49.12 הצלבת RLS מדויקת — bootstrap מול מיגרציות מאוחרות ו-postflight

בוצעה הצלבה ממוקדת של tenant-schema.sql, tenantRlsPostflight.ts ושל המיגרציות 013, 018, 024, 040 ו-059. המטרה הייתה להפריד בין שמות ביניים שעוברים rename לבין אובייקטים סופיים שאינם מכוסים ב-postflight.

1. **היקף הבדיקה:** ה-bootstrap מכיל 22 הצהרות CREATE TABLE בסיסיות. רשימת rlsExpectations ב-postflight מכילה 27 שמות. ה-bootstrap מפעיל RLS/FORCE RLS על קבוצת טבלאות סטנדרטית ב-DO loop, ועל businesses, business_domains ו-access_tokens בנפרד; שתי טבלאות business_activity מקבלות RLS ו-policy מפורשים בהמשך אותו bootstrap.
2. **שמות Push שעוברים rename:** bootstrap יוצר push_booking_capabilities ו-push_consents ומחיל עליהן RLS. מיגרציות מאוחרות משנות את שמותיהן ל-push_target_link_capabilities ו-push_subscription_targets, ושני שמות היעד מופיעים ב-postflight. לכן אין לסווג את שני שמות המקור כטבלאות חסרות בבדיקה הסופית; צריך לוודא שה-rename שומר את ה-policy ואת FORCE RLS, וה-postflight בודק את שמות היעד.
3. **אובייקטים סופיים שאינם מכוסים ב-postflight:** נמצאו לפחות שבע טבלאות Tenant סופיות שיש להן RLS ו-policy בקוד ה-bootstrap/מיגרציות, אך אינן מופיעות ב-rlsExpectations:
   - business_activity_events ו-business_activity_monthly_summaries — נוצרות ב-bootstrap ומקבלות ENABLE/FORCE RLS ו-tenant_isolation מפורשים.
   - lead_customer_search_grams — נוצרת ב-tenant-schema.sql וב-tenant-024; המיגרציה מפעילה ENABLE/FORCE RLS, policy tenant_isolation ו-grants ל-app_runtime.
   - communication_provider_event_ledger ו-communication_monthly_summaries — נוצרות ב-tenant-040; שתיהן מקבלות ENABLE/FORCE RLS, policy tenant_isolation ו-grants ל-app_runtime.
   - customer_reviews ו-customer_review_reports — נוצרות ב-tenant-059; שתיהן מקבלות ENABLE/FORCE RLS, policy tenant_isolation ו-grants ל-app_runtime.
4. **משמעות הממצא:** בבדיקת הקבצים הסטטית לא נמצאה הוכחה שהטבלאות הללו פתוחות ל-runtime; להפך, קובצי ה-SQL שנבדקו מגדירים עבורן RLS ו-policy. הפער הוא ב-coverage של postflight: הוא אינו מאמת שההגנות נשארו פעילות ב-DB שנוצר בפועל. לכן מדובר בחסר בבדיקת האבטחה/שלמות, ולא בפרצת RLS מוכחת.
5. **מגבלה נוספת של postflight:** הוא בודק רק את 27 השמות הקבועים ברשימה. הוא אינו מגלה טבלת Tenant חדשה שנוצרה במיגרציה מאוחרת ולא הוכנסה לרשימה, ואינו משווה בין כל טבלאות public לבין manifest של טבלאות tenant-owned. הוא גם אינו מאמת בפועל את תוכן ה-policy מעבר לבדיקות LIKE בסיסיות, grants, role attributes, function ownership, triggers או policies נוספות/רחבות.
6. **תיקון תכנוני נדרש:** להחליף את רשימת השמות הידנית ב-manifest אחד, מפורש וגרסאי של טבלאות Tenant והחריגים המכוונים (למשל access_tokens ללא policy ל-runtime ו-business_domains לקריאה בלבד). בדיקת catalog צריכה להשוות manifest מול pg_class, pg_policies, pg_roles, pg_class.relrowsecurity/relforcerowsecurity, pg_proc ו-information_schema.role_table_grants, ולהיכשל גם על טבלה tenant-owned לא צפויה וגם על טבלה צפויה שחסרה/אינה מוגנת. יש לשמור בדיקות ייעודיות לשמות rename ולוודא שהמיגרציות משמרות RLS/policies/grants.
7. **סטטוס:** ההצלבה מבוססת על קריאת SQL סטטית של הקבצים המפורטים. לא בוצעה שאילתת catalog מול DB משוחזר או Production. לפני מימוש Shared DB יש להריץ את ה-postflight החדש על DB זמני שנבנה מ-bootstrap ומכל שרשרת המיגרציות, ולאמת את כל 7 הטבלאות לעיל ואת טבלאות ה-rename.

**מסקנת הסבב:** יש לשפר את postflight כך שיכסה את כל הטבלאות הסופיות, ולא רק את הרשימה הנוכחית. אין כרגע בסיס לקבוע שהטבלאות שפורטו חשופות; יש בסיס לקבוע שהבדיקה הקיימת אינה מוכיחה את ההגנות שלהן.


### 49.13 המשך inventory — SECURITY DEFINER ו-trigger functions במיגרציות Tenant

בוצע חיפוש קוד ממוקד אחר SECURITY DEFINER בכל סדרת המיגרציות, ולאחר מכן נבדקו גופי הפונקציות וההרשאות במיגרציות הרלוונטיות.

1. נמצאו פונקציות Tenant מסוג SECURITY DEFINER עבור ברירות מחדל של העדפות תקשורת, עדכון monthly summaries, quota summaries, ready-for-provider counters, refunds ושיוך אירועי provider לתקופות. המימושים מופיעים במיגרציות 034, 036, 041, 042, 047, 048, 049, 051, 054 ו-056.
2. במקטעים שנבדקו הפונקציות מגדירות search_path מפורש וקבוע (pg_catalog, public, ולעיתים app). זהו hardening חיובי נגד shadowing של אובייקטים בנתיב החיפוש.
3. נמצאו הוראות REVOKE ALL ... FROM PUBLIC עבור פונקציות ה-trigger שנבדקו, לרבות create_default_customer_communication_preferences, refresh_communication_monthly_summary, refresh_communication_provider_quota_summary, refresh_communication_ready_for_provider_count, refresh_communication_provider_refunds ו-shift_communication_provider_event_monthly_counts. אין להסיק מכך שהרשאות ה-DB בפועל זהות; יש לאמת catalog.
4. פונקציות הסיכומים שנפתחו משתמשות ב-NEW.tenant_id ומבצעות INSERT/UPDATE לפי tenant_id יחד עם period/channel, ולא בוחרות tenant גלובלי. פונקציית ברירות המחדל משתמשת ב-NEW.id של business שנוצר ומכניסה defaults רק לאותו tenant. זהו מבנה מתאים עקרונית ל-Shared DB.
5. חלק מהפונקציות מוגדרות מחדש במיגרציות מאוחרות (למשל refresh_communication_monthly_summary ו-refresh_communication_provider_quota_summary). יש לוודא שהגרסה הסופית בשרשרת שומרת על search_path, REVOKE, tenant scoping ועל ה-trigger המתאים; אין לבדוק רק את המיגרציה הראשונה שבה נוצרה הפונקציה.
6. לא נמצא בסריקה הסטטית דפוס של פונקציית trigger שמקבלת tenant_id חופשי מהלקוח. עם זאת, לא נבדקו בעלות הפונקציות, מצב trigger enabled, grants בפועל או אפשרות invocation ישירה תחת app_runtime ב-DB משוחזר.
7. **מסקנה:** לא נדרש כרגע שינוי קוד על בסיס הממצאים הסטטיים האלה. יש לכלול את כל פונקציות SECURITY DEFINER וה-triggers ב-catalog postflight, ולבדוק שה-owner הוא role ייעודי/מוגבל, שה-runtime אינו יכול לשנות trigger או להחליף פונקציה, ושה-policy/RLS נשמרים בכל גרסה סופית.


### 49.14 השלמת בדיקת CI — תנאי הפעלת Integration והיקף הבדיקות

נבדקו business-lifecycle-integration.yml, ci.yml, backend-build.yml, package.json ותחילת platformAuth.integration.ts.

1. קיים workflow ייעודי עם PostgreSQL 16 זמני בשם business-lifecycle-integration. הוא מריץ provisioning/deletion integration ו-communication queue integration. זו תשתית טובה להרחבת Shared DB tests ללא Production.
2. workflow זה מופעל לפי רשימת paths מצומצמת. הרשימה כוללת provisioning.ts, routes/admin.ts, routes/auth.ts, routes/public.ts, routes/appointments.ts, routes/waitlist.ts, integration tests, communicationQueue.ts, communicationOutbox.ts ומיגרציות; היא אינה כוללת במפורש את db.ts, tenant.ts, tenantMigrations.ts או tenantRlsPostflight.ts.
3. backend-build.yml מופעל על כל שינוי תחת backend/**, ולכן שינויים בקבצים אלה עדיין מפעילים build ו-unit tests. עם זאת, הם אינם מפעילים בהכרח את ה-PostgreSQL lifecycle integration. ci.yml מריץ build ו-unit tests בלבד, ללא שירות PostgreSQL. לכן שינוי ב-resolver, ב-pool management או ב-postflight עלול לעבור build/unit tests בלי להריץ את בדיקות ה-DB הייעודיות.
4. יש להוסיף את הקבצים התשתיתיים האלה ל-path filters של business-lifecycle-integration, או לבטל את סינון ה-paths עבור workflow האינטגרציה אם העלות סבירה. ההחלטה צריכה להבטיח שכל שינוי בנתיב tenant resolution, provisioning, migration runner או RLS postflight מפעיל את בדיקות PostgreSQL.
5. ב-platformAuth.integration.ts מוגדרים APP_DATABASE_URL, SUPERADMIN_DATABASE_URL ו-DATABASE_ADMIN_URL לאותה כתובת Registry של postgres ב-CI. חיבורי Tenant DB נוצרים באמצעות אותו administrative/superuser URL. לכן בדיקת postflight רצה בהקשר privileged, ופעולות SQL ישירות בבדיקות אינן מוכיחות ש-app_runtime מוגבל בפועל על ידי RLS.
6. נדרש להפריד בתרחישי הבדיקה בין role שמקים DB/schema ומריץ migrations לבין runtime role שמריץ את פעולות העסק. יש לבצע התחברות בפועל כ-app_runtime (או SET ROLE עם בדיקה שה-role switch אמיתי), להגדיר tenant context transaction-local, ולבצע positive/negative assertions לשני tenants. בדיקות privileged נשארות לצורך setup ו-catalog בלבד.
7. ה-workflow הנוכחי מכין את Registry על ידי הרצת tenant-schema.sql ואחריו Platform migrations. זה משקף את מבנה ה-test harness הקיים, אך אינו תחליף ליצירת Shared Tenant DB נפרד ולבדיקת resolver שממפה כמה tenants לאותו יעד. יש לבנות את תרחיש Shared בנפרד ולא לשנות את סדר ה-workflow הקיים בלי לוודא תלותים.
8. **מסקנה:** אין צורך להחליף את תשתית CI. יש להרחיב את ה-workflow הקיים עם trigger paths מלאים ו-job/תרחיש Shared ייעודי, תוך שמירה על תרחישי Dedicated הקיימים. אין כרגע הוכחת RLS runtime, כי הבדיקות הקיימות פועלות בחיבור privileged.

