# BTime — חבילת סקירה ארכיטקטונית, מיפוי תהליכים ואבטחת מידע
עודכן: 27.12.2026  
ענף הסקירה: `implementation/shared-storage-mvp`  
סטטוס: **סקירת קוד ותכנון; לא מימוש ולא אישור Production**

## 1. מטרת המסמך והנחיות לבודק

המסמך מרכז את המצב הקיים בקוד, את ההחלטות שכבר אושרו, את כל משפחות התהליכים שנסקרו, את הפערים למעבר ל־Shared/Dedicated ולכמה שרתי PostgreSQL, ואת ממצאי אבטחת המידע. הוא נועד גם לביקורת חיצונית (למשל Gemini) לפני שמתחילים מימוש.

יש להבחין בכל מקום בין:
- **קיים בקוד** — התנהגות שנמצאה בקריאת קוד המקור.
- **ממצא מקור** — פער או סיכון שנובע מהקוד/DDL שנבדקו.
- **תכנון נדרש** — שינוי שצריך לבצע בעתיד; עדיין לא קיים.
- **נבדק בפועל** — בדיקה שהורצה בסביבה מוגדרת. במסמך זה לא בוצעו בדיקות Runtime או DB בסביבת Production.

מסמך העבודה המפורט והכרונולוגי, כולל ממצאים לפי קבצים, נמצא ב־`docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`. מסמך מצב התשתית והמדיה נמצא ב־`docs/BTIME_INFRASTRUCTURE_EVOLUTION.md`. אם יש סתירה, מסמך העבודה המרכזי וההחלטות המאושרות בסעיף 2 הם המקור העדכני.

**בקשת הביקורת:** לעבור על ההנחות, גבולות Registry/Tenant, סכימת היעד, כל מסלולי הקריאה/כתיבה, תהליכי הרקע, המיגרציות, מחיקה/העברה, אבטחת מידע ותוכנית הבדיקות. יש לסמן כל טענה שגויה או חסרה, להציע תיקון, ולהבדיל בין בעיה קיימת היום לבין חסם שיתעורר רק בהפעלת Shared.

## 2. החלטות שכבר אושרו

1. המערכת תתמוך בשני מצבי אחסון: **Shared DB** וגם **Dedicated DB**. אין לבטל את האפשרות הקיימת של DB נפרד לעסק.
2. עסקים קיימים נשארים במיקום הנוכחי שלהם עד להעברה יזומה, מבוקרת ומאושרת. שינוי ברירת מחדל לא מזיז עסקים קיימים.
3. ה־Registry נשאר במיקום הנוכחי בשלב הראשון. האפשרות להעביר אותו בעתיד לשרת נפרד היא יכולת עתידית, לא תנאי להפעלת ה־MVP.
4. המערכת תתמוך בכמה שרתי PostgreSQL רשומים. זיהוי שרת נעשה באמצעות ID יציב; סיסמאות ו־connection strings נשמרים ב־Secrets/Secret Manager, לא ב־Registry ולא בדפדפן.
5. **Super Admin ו־Owner self-signup נשארים שני תהליכי הקמת עסק נפרדים.** משתפים רק את שכבת ה־storage provisioning, לא את כל תהליך העסק:
   - Super Admin בוחר מצב אחסון ושרת מורשה לעסק החדש.
   - Owner self-signup משתמש בברירת המחדל שהוגדרה בידי מנהל המערכת. הלקוח אינו רואה בחירת שרת/מצב אחסון.
   - בעלות, חשבון, מנוי, הרשאות, Audit והפעלה נשארים בתהליך המקורי של כל מסלול.
6. ברירת המחדל חלה על עסקים חדשים בלבד. פעולה שכבר התחילה שומרת Snapshot בלתי משתנה של היעד שנבחר, גם אם ברירת המחדל משתנה בזמן הפעולה.
7. **Shared target policy:** הארכיטקטורה תתמוך בכמה Shared targets על אותו שרת. ב־MVP לכל שרת יהיה Shared target אחד מסומן כברירת מחדל/פעיל; כש־Super Admin בוחר Shared + שרת, המערכת פותרת אוטומטית את היעד. בעתיד ניתן יהיה להציג בחירה בין כמה Shared targets.
8. Dedicated provisioning יוצר DB חדש לעסק בשרת שנבחר. Shared provisioning מאתחל רק את שורות/הגדרות ה־tenant בתוך Shared DB קיים שכבר עבר מיגרציות פיזיות; אין להריץ את כל שרשרת ה־schema migrations פעם נוספת עבור כל עסק.
9. מחיקת עסק חייבת להשתמש במיקום השמור של אותו עסק (mode + server + target/database), לא בברירת המחדל הנוכחית. אם היעד חסר/לא עקבי/לא זמין/לא ניתן לאימות — עוצרים לפני פעולת מחיקה.
10. מחיקה ב־Shared היא מחיקה ממוקדת tenant בלבד. אסור לבצע DROP ל־Shared DB. מחיקה ב־Dedicated רשאית להפיל רק את ה־DB המדויק שנרשם ב־Snapshot של פעולת המחיקה.
11. אין לשנות את אחסון Production שעובד בזמן הסקירה. DB שני קיים הוא מועמד לסביבת בדיקה בלבד; אסור לאפס, לשחזר או להשתמש בו בלי בדיקה ואישור מפורש.
12. ברירת המחדל ל־Shared תופעל רק אחרי אימות מבודד ואישור מפורש. עד אז התנהגות Dedicated הקיימת נשארת.

## 3. מצב קיים בקוד — תמונת בסיס

### 3.1 ניתוב DB ו־Pools

**קיים בקוד:**
- `backend/src/db.ts` מחזיק Registry pool על בסיס `APP_DATABASE_URL`.
- מיפוי tenant נשלף מ־`app.tenant_databases` לפי `tenant_id`, אך כרגע נקרא רק `database_name`.
- שם ה־DB נבדק מול `biz_<24 hex>` הנגזר ממזהה העסק.
- כתובת DB לעסק נבנית על ידי שינוי שם ה־database ב־`APP_DATABASE_URL`; אין resolver לשרתים שונים.
- tenant pools מזוהים לפי database name בלבד, לא לפי (server ID, database name).
- `withTenant` פותח טרנזקציה, מגדיר `app.current_tenant` ו־statement timeout באמצעות `set_config(..., true)`, ומבצע COMMIT/ROLLBACK לפני החזרת החיבור ל־pool. זהו בסיס נכון שיש לשמר.

**חסם:** המערכת עדיין Dedicated-only ו־single-server. מודולי `storageTarget.ts`, `storageMapping.ts`, `storageProvisioningPlan.ts` הם scaffolding טהור בלבד; הם אינם מחוברים ל־Registry, ל־runtime resolver, ל־provisioning או ל־pools.

**מיפוי חיבורי PostgreSQL:** בסריקה של כל קובצי `backend/src`, routes ו־scripts נמצאו constructors ישירים ב־`db.ts`, `routes/admin.ts`, `provisioning.ts`, `routes/auth.ts`, `routes/platformContent.ts`, `routes/brevoWebhook.ts` ו־`communicationRunner.ts`. בסקריפטים: cleanup, PII backfill, grants, tenant schema migration, legacy extraction, וכן Registry-only bootstrap/token/Registry migration. שאר ה־services שנבדקו מקבלים client מוזרק או משתמשים ב־`withTenant`; פירוט מלא וסיווג נמצא ב־`SHARED_STORAGE_MVP_IMPLEMENTATION.md`. זו סריקת constructors, לא אישור שכל SQL query בטוח.

### 3.2 Registry לעומת Tenant לעומת שירות חיצוני

| שכבה | מידע/פעולות שבבעלותה |
|---|---|
| Registry / Platform | זהות עסק, slug, סטטוס פלטפורמה, בעלים וחשבונות, מנויים, הרשאות, access/management tokens, דומיינים וניתוב, Audit, ברירות מחדל ומדיניות פלטפורמה, תוכן משפטי/שיווקי, הודעות לבעלי עסקים, channel entitlements, provider accounts/routes, מלאי ספק, central communication dispatch queue, retention policies ו־central usage summaries |
| Tenant DB | פרופיל עסק תפעולי והגדרות, קטלוג מוצרים/שירותים, appointments ו־blocks, waitlist, CRM leads/items/notes, customer communication preferences, communication Outbox ו־tenant quota counters, Push settings/subscriptions/consents/outbox, Google Calendar connections/OAuth state/sync jobs, customer reviews/reports, activity events/summaries, media metadata |
| External services/storage | קובצי מדיה עצמם (S3-compatible או local disk), Google Calendar ו־OAuth, ספק SMS Vibrate, ספק email Brevo, תשתית Hosting/DNS |

הערות:
- יש נתונים כפולים במכוון: `public.businesses` ב־Registry הוא עותק פלטפורמה/ניתוב; `public.businesses` ב־Tenant מכיל פרופיל והגדרות תפעוליות. שינויי Super Admin בסטטוס כותבים כיום לשניהם, לא באופן אטומי.
- `business_domains` קיים ב־Registry וב־Tenant. Registry הוא מקור האמת לניתוב; יש לשמר את סדר פעולות הכתיבה/תיקון הקיים.
- קובצי המדיה אינם בתוך PostgreSQL. `media_assets` שומר metadata ומפתחות אובייקטים; המפתח כולל tenant ID.
- ה־central queue וה־tenant Outbox הם שני מאגרים נפרדים עם handoff/reconciliation; אין להם טרנזקציה משותפת.

## 4. מפת תהליכים מקצה לקצה ומה נדרש לשנות

### 4.1 זיהוי Tenant וניתוב בקשות

**קיים:** `tenant.ts` פותר tenant דרך Registry לפי slug, host/domain מאומת או management token + session authorization. `tenantId` הוא מזהה לוגי; הוא לא אמור להגיע מבחירת DB של הלקוח.

**נדרש:**
- להשאיר את זיהוי tenant לפני בחירת ה־DB.
- אחרי קבלת tenant ID, לפתור מ־Registry יעד מלא: mode, server ID, target ID, database name וסטטוס target.
- לדחות mapping חסר, לא עקבי, לא רשום, מושבת או לא מוכן. אין fallback ל־Registry או ל־tenant אחר.
- Pool identity יהיה `(server_id, database_name)`.
- כל tenant query יבוצע עם context מקומי לטרנזקציה ועם tenant predicates מפורשים, במיוחד בחיבורי admin/maintenance.

### 4.2 יצירת עסק — Super Admin

**קיים:** `POST /admin/businesses` ב־`routes/admin.ts` יוצר עסק suspended ב־Registry, יוצר DB דרך `DATABASE_ADMIN_URL`, מעניק הרשאות, מריץ schema + migrations, מעתיק business row, מאתחל Push, כותב mapping, יוצר management token ומפעיל את העסק.

**פערים:**
- UI ו־`CreateBusiness` strict schema לא מקבלים storage mode/server/target.
- התהליך מניח שרת יחיד ו־Dedicated.
- rollback מפיל DB שנוצר; ב־Shared אסור להפיל DB משותף.

**נדרש:** להוסיף בחירת mode ושרת ל־Super Admin, אימות server-side של server/target מותר ומוכן, Snapshot של יעד/operation לפני side effects, Dedicated create או Shared tenant initialization, בדיקת מוכנות, ורק בסוף activation. rollback ב־Shared מוחק רק נתוני tenant חדשים.

### 4.3 יצירת עסק — Owner self-signup

**קיים:** `POST /auth/business` ב־`routes/auth.ts` מפעיל `provisionBusinessForOwner` ב־`provisioning.ts`. ה־schema strict מקבל שם, slug, שפה וטלפון WhatsApp אופציונלי; הוא דוחה storage fields. התהליך יוצר Dedicated DB, schema/migrations, business row, Push defaults, mapping, owner link, token, trial subscription, audit ומפעיל עסק.

**נדרש:** לא לחשוף storage fields ללקוח. השרת קורא את ברירת המחדל האדמיניסטרטיבית הנוכחית, מקבע target snapshot ומפעיל את אותה שכבת storage provisioning שמשמשת את Super Admin, תוך שמירת יתר התהליך העצמאי.

### 4.4 סטטוס, מנוי, בעלות, גישה ודומיינים

| פעולה | התנהגות קיימת | התאמה נדרשת |
|---|---|---|
| שינוי סטטוס עסק | Registry קודם, Tenant אחר כך; כשל יכול להשאיר אי־התאמה | target-aware write, idempotent retry/reconciliation; להגדיר איזה עותק הוא סמכותי בכל מצב |
| מנוי/ביטול מנוי | Registry בלבד | להשאיר ב־Registry |
| אימות email/שיוך owner/claim/management link | Registry בלבד | להשאיר ב־Registry; כל tenant data access נוסף חייב לפתור target |
| רשימת דומיינים | Registry | להשאיר ב־Registry |
| יצירת/אימות/מחיקת דומיין | Registry + tenant mirror + DNS חיצוני | להשתמש ב־target resolver ולשמר סדר repair/compensation; global domain uniqueness נשארת |
| רשימת עסקים ו־overview | Registry; חלק מהשאילתות משתמשות ב־INNER JOIN ל־tenant_databases | להוסיף מסך/מסלול Recovery לעסקים ללא mapping תקין, כדי שלא ייעלמו ממסכי ניהול |

### 4.5 Storefront, קטלוג, מדיה ו־CRM

**קיים:** מסלולי public/storefront ו־manage עוברים בדרך כלל דרך `withTenant`. Catalog upload/list/update/delete, seller profile/config, gallery, CRM, reviews ו־lead notes ניגשים לנתוני tenant.

**נדרש:**
- להחליף רק את resolver/connection boundary, לא את הלוגיקה העסקית.
- לעבור על כל query שמסתמך על RLS בלבד ולהוסיף tenant predicates מפורשים במקומות המתאימים.
- לשמור composite tenant FKs ו־tenant-scoped unique indexes.
- העברת DB חייבת לכלול את כל metadata והפניות מדיה; קובצי המדיה עצמם אינם עוברים עם PostgreSQL.
- `storage.ts` מקבל arbitrary key; לכן authorization ו־tenant prefix validation חייבים להיעשות בכל callsite של read/delete.

### 4.6 יומן, זמינות, תורים והמתנה

**קיים:** public booking, seller/manual appointment creation, update/reschedule/cancel, appointment blocks, availability, waitlist request/status/schedule/convert/delete משתמשים בעיקר ב־`withTenant`. יש tenant-scoped advisory locks בתהליכים רלוונטיים.

**Shared blockers:**
- `appointments_no_reserved_overlap` בודק חפיפת טווחים בלי tenant equality. ב־Shared עסק A יכול לחסום עסק B בשעה זהה. חובה לשנות constraint כך שתהיה הפרדה לפי tenant ולבדוק בפועל ששני tenants יכולים להזמין אותו זמן, אך לא אותו tenant.
- `loadBusyMinuteRanges` מקבל PoolClient מוזרק וקורא appointments/blocks ללא tenant predicate; callsites שנבדקו משתמשים ב־withTenant ולכן נשענים על RLS. להוסיף tenant predicates ולוודא שאין caller לא מוגן.
- `waitlist_entries.service_ids` הוא array ואין composite FK לכל service ID; יש להוסיף validation/constraint או transactional validation ברורה.
- קיימת אי־התאמה ב־customer appointment access: trigger מבטל token ב־reschedule, אבל self-reschedule מעדכן expiry בלי לנקות `revoked_at`. לתקן בנפרד ולבדוק.
- יש לשמר buffer semantics, idempotency, exclusion של appointment שנערך בבדיקת conflict, ו־Google/Push/communication side effects.

### 4.7 Communication Outbox, Relay, Worker, ספקים ו־recovery

**קיים:**
- business event כותב tenant Outbox.
- Relay מעביר/מסנכרן מידע לתור central ב־Registry.
- Worker central מנהל leases, fairness, provider capacity/inventory, dispatch, reconciliation ו־usage.
- Provider callbacks/recovery מעדכנים central state ו־tenant Outbox דרך שירותים ייעודיים.
- Vibrate webhook מאמת HMAC על raw body + timestamp; Brevo webhook מאמת token; internal recovery routes משתמשים ב־bearer token.
- `communicationQueue.ts`, `communicationOutbox.ts`, `pushService.ts` משתמשים ב־withTenant למסלולי tenant.

**נדרש:**
- central queue/locks/provider accounts/inventory נשארים ב־Registry.
- כל Outbox access נפתר לפי logical tenant ליעד המדויק.
- כל worker ממשיך לעבוד פעם אחת לכל logical tenant, גם אם כמה tenants חולקים DB.
- preserve idempotency, reservations, provider accepted-vs-delivered semantics, reconcile-before-resend, retries, wakeups and audit.
- אין להניח ש־cross-DB writes אטומיים. להגדיר durable state, retry ו־reconciliation.

### 4.8 Push

**קיים:** tenant Push settings/subscriptions/consents/outbox; Registry entitlements and platform policy. `pushRecovery.ts` נועל/מ enumerates tenants ב־Registry ומעביר עיבוד ל־`pushService.ts` דרך withTenant.

**נדרש:** להשאיר Registry enumeration/lock מרכזי; לעבד כל tenant עם resolver ו־tenant context. לבדוק שתי עסקים באותו Shared DB, כולל consent, targets, outbox, deliveries ו־retention.

### 4.9 Google Calendar

**קיים:** tenant connection credentials (encrypted), OAuth states, sync jobs, appointment trigger; Google OAuth client secrets ב־deployment config. `sync-google-calendar.ts` enumerates active tenant IDs ב־Registry ומפעיל service עם withTenant. Disconnect מבטל OAuth access ומוחק חיבור/jobs; אירועים שכבר נוצרו ביומן Google נשארים.

**נדרש:** target-aware resolver בכל service/script; כל חיבור/Job נשאר tenant-scoped. לא להעביר OAuth secrets ל־Registry storage catalog.

### 4.10 Retention, cleanup, media cleanup ו־PII backfill

**קיים:** מדיניות retention ב־Registry; cleanup script פותח direct clients לכל tenant ומוחק tenant data לפי policy; media cleanup משתמש ב־withTenant; PII index backfill פותח direct client לכל tenant; grant script מבצע grants פיזיים לכל DB.

**נדרש:**
- cleanup/backfill: פעם אחת לכל logical tenant עם context משלו, גם כשכמה tenants באותו DB.
- grants/schema maintenance: פעם אחת לכל physical target ייחודי (server + DB).
- לוגים ו־resume לפי tenant ID + target ID; fail closed אם target לא ניתן לאימות.
- preserve pending notification guards, communication reservations, retention policy and media manifest.
- לא למחוק media binary מתוך cleanup script שאינו בעל אותו mounted volume; media cleanup worker אחראי לפי storage driver.

### 4.11 Super Admin UI ו־API

| מסך | פעולות | חלוקת אחסון |
|---|---|---|
| Dashboard / Businesses | list, overview, create, status, subscription, owner email, management link, deletion, domains | רובו Registry; create/status/domains/deletion כוללים tenant target |
| Channels | entitlements, plan limits, business allowances, usage, retry | policy/summary ב־Registry; quota counters/Outbox הם tenant |
| Communication inventory | provider/account config, global and per-tenant routes, movements | platform/Registry |
| Communication queue | search, detail, retry, reconcile | central queue Registry; Outbox detail/retry tenant |
| Retention | read/update policies | Registry; cleanup execution tenant |
| Platform content | marketing/legal content, platform media, platform messages | platform storage/Registry; לא tenant |

יש לשמר את מסלולי ה־UI וה־API הקיימים, אך להוסיף selector storage רק ל־Super Admin create, ולא ל־Owner self-signup.

### 4.12 מחיקת עסק

**קיים בקוד:**
- מחיקה דורשת בקשה מאושרת ו־backup attestation/reference.
- advisory lock מונע מחיקות מקבילות.
- יש בדיקות communication queue/provider inventory reservations.
- יש בדיקת tenant Outbox reservations.
- Google OAuth revoke מתבצע לפני הסרת DB.
- media keys נשמרים ב־manifest ב־Registry לפני מחיקת המדיה/DB.
- final Registry business deletion, completion state ו־audit מתבצעים בטרנזקציה אחת.
- כשל משאיר בקשה מאושרת שניתן לנסות שוב.

**הגבלות/פערים:**
- Registry request שומר כיום database_name בלבד; אין server ID/target ID/mode snapshot.
- בדיקות `pg_database` ו־DROP משתמשות בשרת אחד.
- Dedicated DB deletion אינו יכול לייצג Shared tenant purge.
- בדיקת Outbox reservations סופרת כיום ללא tenant predicate.
- איסוף media keys קורא את כל `media_assets` ב־DB ללא tenant predicate. ב־Shared זה עלול להכניס למדיה manifest של עסק אחר ולמחוק את הקבצים שלו. זה blocker קריטי.
- פעולות חיצוניות אינן ACID עם Registry/DB: Google token revoke ומחיקת media עשויות להצליח לפני ש־DROP/Registry finalization נכשל. המטרה הריאלית היא לא לסמן מחיקה כהושלמה ולא להסיר זהות Registry עד שכל השלבים הנדרשים הושלמו, ולשמור manifest + retry; אי אפשר להבטיח rollback מלא של כל side effect חיצוני בלי staging/restore.

**נדרש:** לפני destructive work לפתור ולאמת target מלא מה־assignment השמור, לקבע snapshot ב־deletion operation, לבצע preflight מלא, למחוק רק tenant rows/media keys שלו ב־Shared, או DROP רק DB Dedicated מדויק בשרת המדויק. אם משהו חסר/לא נגיש — stop לפני destructive work.

### 4.13 העברת עסק קיים בין שרתים/מצבים

הסקריפט הקיים `migrate-tenants-to-databases.ts` הוא כלי extraction ישן: שרת יחיד, Dedicated, copy list מוגבל. הוא אינו מנוע move מלא.

**נדרש מנוע נפרד**:
1. source/target snapshots ו־operation ledger.
2. בדיקת target readiness/capacity/permissions/schema version.
3. snapshot/backup ואימות restore.
4. העתקת כל tenant rows בסדר FK-safe; העתקת object/media references/bytes לפי מדיניות.
5. write coordination או maintenance window כדי למנוע drift.
6. ספירת rows, checksums, foreign-key/integrity checks, media verification.
7. atomic Registry cutover של tenant mapping.
8. smoke test, monitoring, rollback plan, source retention עד אישור.
9. no silent move on default changes.

## 5. ממצאי אבטחת מידע — סדר עדיפויות

### Critical — חסמים לפני Shared

1. **Admin queue list cross-tenant risk:** supplemental Outbox query ב־`GET /communication-queue` אינו מסנן `o.tenant_id`; ב־Shared הוא עלול להציג שורות Outbox של עסקים אחרים.
2. **Admin queue detail cross-tenant risk:** שני מסלולי detail קוראים Outbox לפי `id` בלבד; אחד מגדיר tenant context session-scoped ואחד לא. חיבור `DATABASE_ADMIN_URL` עשוי לעקוף RLS. יש להוסיף `tenant_id` predicates, transaction-local context ואימות מול central queue.
3. **Deletion can affect another tenant's media:** query אוסף את כל `media_assets.storage_key` ללא tenant predicate. יש לסנן לפי tenant ולוודא שכל key מתחיל ב־tenant prefix הנכון לפני מחיקה.
4. **Deletion false block from another tenant:** Outbox reservation preflight ללא tenant predicate עלול לחסום מחיקת עסק בגלל הודעות של עסק אחר.
5. **Global appointment overlap constraint:** חסר tenant equality ב־exclusion constraint; עסק אחר יכול לחסום זמינות ב־Shared.
6. **Registry schema physically blocks Shared:** `app.tenant_databases.database_name` הוא UNIQUE ו־CHECK שמאפשר רק `biz_<24 hex>`; שני tenants אינם יכולים לשתף DB. יש גם צורך ב־server/target catalog ו־Dedicated exclusivity.

### High — אבטחה ואמינות

7. **RLS postflight אינו מלא:** 11 טבלאות tenant חסרות ב־expectations: `crm_retention_policy`, `push_device_consents`, `lead_customer_search_grams`, `sms_outbox`, `customer_sms_settings`, `communication_provider_event_ledger`, `communication_monthly_summaries`, `customer_reviews`, `customer_review_reports`, `business_activity_events`, `business_activity_monthly_summaries`.
8. **Postflight checks are shallow:** אינו מאמת באופן מלא tenant_id column, policy command, exact tenant predicate, WITH CHECK ו־grants. Appointment overlap postflight בודק רק שקיים constraint בשם הנכון, לא את ההגדרה שלו.
9. **Privileged DB clients:** admin direct connections משתמשים ב־`DATABASE_ADMIN_URL`; אין להניח ש־RLS מגן. צריך לבדוק בפועל `rolsuper`/`rolbypassrls`, grants, ולחייב explicit tenant predicates בכל privileged query.
10. **Forwarded host trust:** Fastify `trustProxy: true`; tenant resolution בוחר `x-original-host`/ `x-forwarded-host`/host. חייבים לוודא שה־ingress מסיר/מחליף headers שהלקוח סיפק, ולהריץ spoofing tests. Next API proxy מעביר x-forwarded-host אך לא x-original-host.
11. **ID-only queries / RLS dependence:** availability helper ו־CRM list query מסתמכים על RLS/context ללא tenant predicates מפורשים. callsites שנבדקו משתמשים ב־withTenant, אך יש להוסיף defense in depth ולבדוק child tables.
12. **Tenant-specific schema migrations:** migration 040 monthly summary backfill בוחר first business row כ־tenant ומקבץ Outbox ללא tenant; אסור להריץ אותו על Shared populated DB. יש backfill חדש שמקבץ לפי tenant_id.
13. **Other schema integrity:** tenant-034 provider message ID uniqueness אינו tenant-scoped; waitlist service_ids array lacks composite FK; Google Calendar jobs keyed tenant+appointment need explicit relationship validation. יש לסקור כל unique/FK במלוא שרשרת המיגרציות.
14. **Status dual-write:** Registry update מתבצע לפני Tenant update; כשל יכול להשאיר סטטוס שונה. נדרש retry/reconciliation ו־authority rule.
15. **Deletion external effects:** Google token revoke/media deletion אינם rollbackable כחלק מטרנזקציית Registry; manifest ו־idempotent retries חייבים להישמר.
16. **Mapping recovery/visibility:** business list/overview joins mapping; עסק עם mapping חסר עלול להיעלם ממסכי ניהול רגילים. נדרש Recovery view.
17. **Customer appointment token lifecycle:** self-reschedule לא מנקה revoked_at אחרי trigger ביטול; לתקן ולבדוק.

### Positive security foundations to preserve

- `withTenant` uses transaction-local tenant context and statement timeout.
- Most public/manage route families resolve logical tenant then use withTenant.
- Management tokens are hashed for lookup; permanent token is encrypted at rest; claimed businesses require owner session.
- Customer PII encryption helpers use tenant-aware encryption context.
- Vibrate webhook uses raw-body HMAC + timestamp freshness + constant-time compare; Brevo/internal recovery use constant-time token compare.
- Media keys are tenant-prefixed; DB CHECK enforces prefix; public media endpoint constrains tenant UUID and filename patterns.
- S3 bulk delete treats per-object errors as failures, enabling retry rather than silently finalizing partial deletion.
- Deletion already has approval, backup attestation, advisory lock, reservation checks, media manifest, retryable failure and final Registry transaction.

## 6. Registry schema target — proposal only

הכיוון המומלץ הוא להפריד בין שלושה מושגים:

1. **storage_servers** — שרתים רשומים (stable ID, provider/label, enabled state, secret reference, capability/health metadata). בלי credentials.
2. **storage_targets** — DB פיזי אחד לכל (server_id, database_name), עם mode קבוע (shared/dedicated), lifecycle (provisioning/ready/disabled/deleting), schema version/capacity metadata.
3. **tenant storage assignment** — tenant אחד מצביע ל־target אחד; Shared target יכול להכיל הרבה tenants; Dedicated target יכול להיות משויך ל־tenant אחד בלבד.

נדרשים בנוסף:
- default storage policy ליצירות חדשות בלבד.
- per-business override/assignment.
- provisioning/deletion/move operation ledger עם immutable target snapshot, idempotency, status, errors, retry state, actor and audit.
- deletion request snapshot שיכול לייצג Shared או Dedicated, שרת ו־target IDs.
- backward-compatible interpretation ל־legacy rows: primary + dedicated, עד cutover מתוכנן.
- DB constraints שמונעים Dedicated multi-tenant assignment ו־mode conflict.
- runtime role יכול לקרוא catalog/mapping/policy, אך אינו יכול לשנות server registration/placement/default. פעולות provisioning/admin מוגבלות.
- migration additive, smoke test, old-runtime compatibility, and rollback strategy.

**אין עדיין DDL מאושר.** `docs/sql/registry_storage_additive.proposal.sql` הוא proposal בלבד; הוא משאיר UNIQUE(database_name) ואת biz_ CHECK, ולכן אינו מאפשר Shared. אין להריץ אותו כפתרון Shared.

## 7. דרישות מימוש ובדיקות קבלה

### שלב א — Registry contract
- לאשר schema מדויק, constraints, FKs, grants, lifecycle states, operation ledger ו־migration order.
- לבדוק Registry migration allowlist, ledger, manual workflow, CI smoke test and idempotence.
- בדיקות PostgreSQL אמיתיות: שני tenants על Shared אחד; Dedicated target לא יכול להיות משויך לשני tenants; disabled/unknown server לא נבחר.

### שלב ב — Runtime resolver
- resolve tenant -> mode/server/target.
- pools keyed by server+database.
- transaction-local tenant context תמיד.
- reject missing/inconsistent target; no fallback.
- test tenant A cannot read/write tenant B, including same UUID collision where practical.

### שלב ג — Shared schema and migration correctness
- full tenant table inventory from all 67 tenant migrations + baseline.
- fix global unique/exclusion constraints and composite FKs.
- new schema migrations once per physical target; tenant backfills once per logical tenant.
- RLS postflight data-driven and complete; validate grants and exact predicates.
- do not replay legacy backfills that assume one tenant per DB.

### שלב ד — Provisioning and lifecycle
- keep Super Admin and owner signup distinct; shared storage service only.
- target snapshot before provisioning side effects.
- Dedicated create vs Shared tenant initialization.
- rollback Dedicated DB only if created by this operation; Shared rollback tenant rows only.
- status/domain writes and reconciliation.
- deletion target snapshot, tenant-scoped purge vs dedicated drop, preflight, media manifest, reservation and OAuth safeguards.

### שלב ה — Workers/scripts/Admin/UI
- Convert direct admin tenant clients to resolver.
- Fix queue list/detail and deletion cross-tenant queries.
- convert cleanup/PII backfill to target-aware tenant processing.
- physical grants/schema migration once per unique target.
- keep central communication, provider inventory, entitlements and policy in Registry.
- add Super Admin storage controls only to admin create; owner signup uses backend default.
- ensure every API/UI path uses logical tenant and does not accept storage IDs from customer requests.

### שלב ו — Isolated validation
- inspect secondary DB identity/content/backup/recovery before use.
- no reset/restore/use until explicit approval.
- first create and operate a new test Shared business on secondary server while Registry remains on original server.
- test customer booking, waitlist, CRM, communication, Push, Google Calendar, media, retention, admin, deletion.
- then test one existing business move with write coordination, verification, cutover and rollback.
- only after successful tests, propose a controlled production rollout and ask for explicit approval.

### Required negative tests
- Tenant A cannot list/detail Tenant B Outbox.
- Deleting A cannot count B's reservations or delete B's media.
- Same time appointment for A and B succeeds; overlap within A fails.
- Same row UUID across tenants cannot cross-read/update.
- Shared provisioning rollback never drops Shared DB or deletes existing tenants.
- Dedicated provisioning rollback drops only its own newly-created DB.
- Disabled/missing server/target causes fail-closed.
- Default change does not relocate existing tenants or redirect in-flight provisioning/deletion.
- Cleanup/Push/Calendar/communication scripts process each logical tenant exactly once and never mix contexts.
- RLS postflight fails when any required table/policy/grant is removed or weakened.
- spoofed forwarded host/IP headers cannot override trusted tenant resolution or rate-limit identity.
- migration 040 shared backfill replacement groups by tenant.

## 8. מה לא בוצע ומה עדיין פתוח

**לא בוצע:**
- לא שונה קוד אפליקציה.
- לא הורצו unit/integration/E2E tests במסגרת הסקירה הזאת.
- לא נוצר חיבור ל־Production DB או ל־DB השני.
- לא הורצה migration.
- לא שונו secrets, Railway, Vercel, providers, storage, domains או deployment.
- לא בוצע merge ל־main ולא הופעלה workflow.

**פתוח לפני מימוש:**
1. אישור DDL מלא של Registry server/target/mapping/policy/operation tables וההרשאות.
2. בדיקה ואישור של סביבת test server השנייה.
3. קביעת תנאי מעבר מ־Dedicated default ל־Shared default לאחר validation.
4. בדיקה בפועל של role attributes/grants/RLS/constraints ב־DB מבודד.
5. השלמת תיקון כל ה־Shared blockers והכנת acceptance suite.

## 9. קבצי מקור מרכזיים לביקורת

### Runtime and tenant routing
- `backend/src/db.ts`
- `backend/src/tenant.ts`
- `backend/src/config.ts`
- `backend/src/server.ts`
- `backend/src/storageTarget.ts`
- `backend/src/storageMapping.ts`
- `backend/src/storageProvisioningPlan.ts`

### Provisioning, admin and lifecycle
- `backend/src/provisioning.ts`
- `backend/src/routes/admin.ts`
- `backend/src/routes/auth.ts`
- `backend/migrations/000_tenant_registry.sql`
- `backend/migrations/001_platform_accounts_subscriptions.sql`
- `docs/sql/registry_storage_additive.proposal.sql`

### Business operational routes/services
- `backend/src/routes/public.ts`
- `backend/src/routes/manage.ts`
- `backend/src/routes/appointments.ts`
- `backend/src/routes/waitlist.ts`
- `backend/src/routes/catalog.ts`
- `backend/src/routes/media.ts`
- `backend/src/appointmentAvailability.ts`
- `backend/src/crmLeadsQuery.ts`
- `backend/src/businessActivity.ts`
- `backend/src/storage.ts`

### Communication, Push and Calendar
- `backend/src/communicationOutbox.ts`
- `backend/src/communicationQueue.ts`
- `backend/src/communicationRunner.ts`
- `backend/src/pushService.ts`
- `backend/src/pushRecovery.ts`
- `backend/src/googleCalendarService.ts`
- `backend/src/routes/vibrateWebhook.ts`
- `backend/src/routes/brevoWebhook.ts`
- `backend/src/routes/communicationRecovery.ts`

### Maintenance and migrations
- `backend/scripts/cleanup-expired-crm.ts`
- `backend/scripts/backfill-customer-pii-indexes.ts`
- `backend/scripts/grant-lead-delete.ts`
- `backend/scripts/migrate-tenant-schemas.ts`
- `backend/scripts/migrate-tenants-to-databases.ts`
- `backend/scripts/sync-google-calendar.ts`
- `backend/scripts/process-communication-relay.ts`
- `backend/scripts/process-push-outbox.ts`
- `backend/src/tenantRlsPostflight.ts`
- `backend/migrations/tenant-schema.sql` and all numbered `tenant-*.sql` migrations

### Frontend
- `web/app/platform-admin/page.tsx`
- `web/app/platform-admin/channels/page.tsx`
- `web/app/platform-admin/communication-inventory/page.tsx`
- `web/app/platform-admin/communication-queue/page.tsx`
- `web/app/platform-admin/retention/page.tsx`
- `web/components/PlatformAdminContent.tsx`
- `web/components/AccountDashboard.tsx`
- `web/components/manage/*`
- `web/lib/manageApi.ts`
- `web/lib/api.ts`
- `web/app/api/[...path]/route.ts`
- `web/middleware.ts`

---

**סיכום מצב:** הארכיטקטורה המבוקשת אפשרית מבחינה עקרונית, והמערכת בנויה עם גבולות Registry/Tenant ושימוש נרחב ב־withTenant שמספקים בסיס טוב. אבל המימוש הנוכחי אינו תומך ב־Shared או בריבוי שרתים. יש blockers אמיתיים בסכימה, ב־RLS/postflight, ב־admin direct connections, במחיקה, ב־migrations וב־background jobs. אין להתחיל הפעלה או migration לפני סגירתם ובדיקת שני tenants על Shared DB מבודד.


## 8. External review reconciliation — 27.12.2026

The independent review is accepted as a set of verification tasks, not as an unquestioned source of facts. The branch source confirms:

- `docs/sql/registry_storage_additive.proposal.sql` retains UNIQUE(database_name) and the legacy `biz_*` CHECK. It is deliberately incapable of enabling Shared. It is now explicitly marked **DO NOT EXECUTE AS A SHARED-STORAGE MIGRATION**; a new Registry DDL contract is required.
- The three storage helper modules are disconnected pure scaffolding, not partial runtime support.
- Current `db.ts` configures Registry pool max=10, tenant pool max=2 per physical DB pool, and at most 100 cached tenant pools with idle LRU eviction. This implies a theoretical ceiling of 200 tenant-pool connections per process plus 10 Registry connections, before other clients/processes/replicas. It is not a capacity guarantee. Shared tenants must reuse a pool by (server ID, database name).
- `withTenant` uses transaction-local `set_config(..., true)`; preserve this. Future transaction-pooler compatibility must be tested; this audit does not establish that a pooler is currently used.
- Registry migration has an advisory lock. Direct inspection of `tenantMigrations.ts` found a per-database version ledger but no advisory lock around tenant migration application; add/test a database-scoped lock before Shared target migrations can claim concurrency safety.
- Deletion's manifest/retry design is recoverable partial cleanup, not a cross-system rollback. OAuth revocation and object deletion require durable step state, idempotent retries and compensation/recovery semantics.

### Mandatory order

**Phase 0 — fix risks in the existing Dedicated system:** (1) deletion tenant predicates and media-key scoping — completed and CI-verified on 2026-12-27; (2) tenant-aware appointment overlap — completed and CI-verified on 2026-12-27 with migration 067, exact catalog postflight and two-tenant negative tests; (3) DB role/grant/RLS verification — code and isolated CI verified; actual Railway URL audit remains a pre-Phase-B operator gate; (4) complete RLS postflight — completed and CI-verified for all 34 active tenant tables, with dynamic tenant_id-table discovery; (5) reschedule token lifecycle — completed and CI-verified; the actual trigger definition is checked in postflight; (6) Registry/Tenant dual-write reconciliation and mapping recovery visibility. Remaining items are mandatory gates before Shared implementation.

**Phase 1 — approve Registry contract:** normalize servers, physical targets and tenant assignments; permit many tenants per Shared target while enforcing one tenant per Dedicated target; persist immutable operation snapshots; replace the non-enabling SQL sketch with reviewed DDL.

**Phase 2 — isolated pilot:** create and operate one new test business in Shared while leaving production and Registry placement unchanged. Validate all critical workflows and negative isolation tests. Only then test moving one existing business as a separately approved controlled exercise. A complete automated migration engine is a later phase, not a prerequisite to prove the first pilot.

### Additional mandatory design gates

- Global connection budget across app replicas, workers and direct admin/migration clients; per-target caps, pool metrics and bounded eviction. Current pool constants do not establish provider-safe capacity.
- Shared physical pool reuse by (server ID, database name); no per-tenant pool for a shared DB.
- Readiness must verify target identity, credentials, enabled/lifecycle state, schema version, no migration in progress, roles/grants/extensions and postflight.
- Environment isolation must include distinct credentials, restricted network/database access, explicit environment/target allowlists and fail-closed migration/deletion preflight. Branch names are not environment isolation.
- Transaction-local tenant context must remain correct under any future pooler; transaction-pooling behavior requires explicit integration tests.
- External deletion side effects use durable manifest/step state and idempotent compensating/recovery retries; never promise atomic rollback across PostgreSQL, object storage and OAuth.

The full reconciliation and detailed acceptance criteria are in `SHARED_STORAGE_MVP_IMPLEMENTATION.md`. This remains a source-review/planning update, not runtime certification or implementation approval.


## 9. Phase A — Registry contract design (27.12.2026)

A new review-only DDL proposal was added at `docs/sql/registry_storage_contract.proposal.sql`. It defines:
- registered servers with secret references only;
- physical targets identified by `(server_id, database_name)`, fixed Shared/Dedicated mode, lifecycle and schema-readiness metadata;
- one tenant assignment per business, many tenants per Shared target, and a partial unique constraint enforcing one tenant per Dedicated target;
- one platform default policy for NEW owner self-signups, with a designated Shared target per server and no implicit default;
- immutable provision/delete/move operation snapshots with idempotency/lease/retry metadata;
- deletion-request linkage to the immutable storage operation.

Legacy `app.tenant_databases` is deliberately untouched. The proposal backfills existing rows as Dedicated on `primary`, without moving or rewriting any database. It fails closed on mismatched pre-existing assignments. The old SQL sketch remains non-executable for Shared.

**Phase A status: CLOSED for Registry contract/design and disposable CI (2026-12-27).** The expanded CI fixture passed with assignment-to-operation linkage, readiness, Dedicated tenant identity, move snapshots, default policy guards, ACLs and backup-attested assignment release. All eight PR #168 workflows passed at commit `880f4766da70d5614933d51ce439399a705874d0`. The proposal remains unnumbered and outside the production migration runner; no persistent database or Production runtime was changed.




### Phase A — Registry הרשאות ואכיפת זהות (השלמה)

חוזה ה־Registry כולל כעת גם מטריצת הרשאות מפורשת, ולא רק מבנה טבלאות:

| תפקיד DB | הרשאות בחוזה האחסון | מה אסור לו |
|---|---|---|
| `app_runtime` | קריאה של `storage_targets`, `tenant_storage_assignments`, `storage_default_policy`; קריאה עמודתית בלבד של `storage_servers.server_id/enabled` | אין קריאת `secret_reference`; אין כתיבה לקטלוג/שיוכים/Policy; אין גישה ל־`storage_operations` |
| `app_superadmin` | SELECT/INSERT/UPDATE על שרתים, יעדים, שיוכים, Policy ויומן פעולות | אין DELETE על יעדים או על היסטוריית פעולות |
| DB administrator / provisioning credential | יצירת DB, CONNECT grants, בדיקות פיזיות והחלת schema בשרת יעד | אינו משמש ל־API רגיל ואינו נחשף ל־browser או ל־Registry |

הערות אבטחה:
- `secret_reference` הוא מזהה/הפניה לסוד ולא הסוד עצמו. ה־Runtime הרגיל אינו מקבל אפילו הרשאת SELECT לעמודה זו. רכיב תשתית מורשה בלבד פותר את ההפניה מול מנגנון הסודות.
- `app_superadmin` מוגדר כיום עם `BYPASSRLS` ב־tenant schema ומשמש דרך pool נפרד. אין להשתמש בו לנתיבי Runtime רגילים. עצם ה־BYPASSRLS אינו מעניק הרשאות טבלה; GRANTs עדיין נדרשים.
- אין להעניק `BYPASSRLS`, `CREATEDB`, `CREATEROLE` או `SUPERUSER` ל־`app_runtime`. הרשאות יצירת/מחיקת DB נשארות ב־credential תשתיתי נפרד.
- זהות פיזית של `storage_servers.server_id` ושל `storage_targets.(target_id, server_id, database_name, storage_mode)` אינה ניתנת לשינוי במקום. מעבר שרת/DB יוצר יעד חדש ומשנה שיוך דרך Operation מתועד; הוא לא משנה בדיעבד את זהות היעד הישן.
- `storage_operations` ניתן לקריאה/הוספה/עדכון מצב על ידי Super Admin, אך לא למחיקה. ה־trigger מונע שינוי של סוג הפעולה, tenant, מפתח idempotency ותמונות מקור/יעד.
- בדיקות ה־CI בודקות גם הרשאות חיוביות ושליליות וגם ניסיון לשנות זהות של יעד. הן עדיין בדיקות Disposable בלבד.

סטטוס סגירה:
- [x] טבלאות Registry, קשרים ואילוצי Shared/Dedicated.
- [x] Backfill שמרני: Dedicated על `primary`, במצב disabled/provisioning, ללא שינוי DB קיים.
- [x] ברירת מחדל ל־signup אינה נוצרת אוטומטית; נדרשת קביעת מדיניות מפורשת.
- [x] הרשאות Runtime / Super Admin / provisioning מופרדות.
- [x] זהות שרת ויעד פיזי מוגנת משינוי במקום.
- [x] בדיקות CI ייעודיות ל־ACL ולזהות נוספו ל־fixture.
- [ ] להריץ בפועל את GitHub Actions על ה־branch דרך PR ולוודא שכל ה־jobs ירוקים.
- [x] בוצע review טכני של מטריצת ה־GRANTs וה־triggers.
- [x] ה־CI המורחב נבדק ואושר טכנית; כל שמונת ה־workflows עברו ב־commit `880f4766da70d5614933d51ce439399a705874d0`.
- [x] Migration 043 נפרדת ושייכת לשלב 0; חוזה האחסון יוכל לקבל מספר 044 רק לאחר אישור מפורש.

**Phase A מוגדר מבחינת תכנון וחוזה SQL, אך אינו סגור 100% עד שה־CI המורחב יעבור וייבדקו הלוגים.** אין להפעיל Runtime Resolver ואין להריץ את קובץ ה־proposal על Registry מתמשך.


### Phase A execution status (2026-12-27)
- Draft PR #168 contains the Registry contract proposal and test fixture.
- Previous CI run (`44d16b9155a62f8da22585852a896041627056af`) passed Platform Registry smoke, Backend build and Validate for the earlier proposal version.
- Expanded SQL guards and assertions have since been added; their latest CI run is the current validation gate and must pass before Phase A is closed.
- The proposal remains unnumbered and outside the production migration runner. Registry migration 043 is a separate Phase 0 recovery migration; the storage proposal would be 044 only after explicit approval.
- Technical GRANT review is complete at source level. Phase 0 remains the next workstream; Phase B stays blocked until both Phase A and Phase 0 are closed.


### Phase 0 progress — 2026-12-27
- Deletion preflight and media manifest tenant scoping are implemented; database identity is checked before external side effects; every stored media key is validated against the tenant prefix and supported filename shape.
- Unit tests for tenant-owned media keys and the provisioning/deletion integration workflow pass in PR #168 at commit `fb4639d4cd768eec300bca3965ec68bfcaac60a5`.
- Next: inspect and fix the appointment overlap exclusion constraint, including its exact catalog definition and a two-tenant negative isolation test.


### Phase 0 progress — appointment overlap (2026-12-27)
- `appointments_no_reserved_overlap` now includes `tenant_id WITH =` plus the half-open time range. This prevents one business's booking from blocking another business on a future Shared DB while preserving same-tenant collision protection.
- Migration 067 and fresh schema both install/use `btree_gist`; the migration skips rebuilding an already-correct constraint. Postflight validates the exact catalog definition.
- Disposable PostgreSQL tests passed for cross-tenant overlap, same-tenant rejection, adjacency, cancelled status and idempotent re-application. All six CI workflows passed at commit `202de461a5938f69dc377d690b50c4cd9c32a853`.


### Phase 0 progress — role boundaries (2026-12-27)
- `APP_DATABASE_URL` must be `app_runtime` (NOBYPASSRLS); `SUPERADMIN_DATABASE_URL` must be `app_superadmin` (BYPASSRLS-only, Registry only); `DATABASE_ADMIN_URL` must be a separate infrastructure administrator and is RLS-bypassing.
- Admin tenant queries that use `DATABASE_ADMIN_URL` must include explicit `tenant_id` predicates. This review added them to communication outbox list/detail queries; deletion preflight and media manifest were already fixed in this Phase 0 pass. Domain collision lookups remain intentionally global because domain uniqueness is platform-wide.
- Tenant RLS postflight now validates role flags, role membership and key table/column grants. A separate read-only `npm run audit:db-roles` command checks the actual configured connection URLs without printing secrets.
- Isolated CI passed at commit `84454ca608e6f3170fd081452762e02d536aa4a2`. The audit has not been run against the actual Railway environment; keep Phase 0 open until the operator runs it and confirms the output.


### Phase 0 progress — RLS coverage (2026-12-27)
- RLS postflight now checks all 34 active tenant tables for ENABLE + FORCE RLS and the expected app_runtime policy. It also scans every `public` table with a `tenant_id` column to catch future omissions.
- The seven active omissions were added; obsolete/renamed table names were deliberately excluded. Role/grant assertions are part of the same postflight.
- All eight CI workflows passed at commit `1bf44e04b2a03bd95596bce51ef623ef100ddbc3`.


### Phase 0 progress — customer appointment links (2026-12-27)
- Migration 031 is the required trigger contract: reschedules preserve an active token; cancellation and service/contact changes revoke it. Postflight verifies the actual function and trigger definition.
- Customer self-reschedule updates expiry only on an active row for the same tenant/appointment. `revoked_at` is intentionally never cleared by reschedule; revoked links cannot be revived.
- Integration tests cover customer and seller reschedules, expiry extension, cancellation and a rejected attempt to use a revoked token. All eight CI workflows passed at commit `cc212624f9258c9cdf34526681ca9ca7e8fb8b7e`.
- Older links revoked before migration 029 are not automatically restored because their original revocation cause cannot be distinguished safely.


### Phase A contract hardening (2026-12-27)
- Every new tenant assignment must be linked to a matching immutable provision operation; changing an assignment requires a move operation with matching source and target snapshots.
- The only legacy backfill exception is infrastructure-only and preserves old Dedicated mappings on the disabled/provisioning primary target.
- Default policy and assignments reject disabled/unready targets. The active Shared default cannot lose its designation/readiness, and its server cannot be disabled before the policy is changed.
- Assignment release during deletion is exposed only through a SECURITY DEFINER function requiring a succeeded delete operation, matching target snapshot and approved backup-attested deletion request.
- The expanded disposable fixture covers these guards. All eight PR #168 workflows passed at commit `880f4766da70d5614933d51ce439399a705874d0`; Phase A is closed at the contract/CI level only.


## 12. עדכון סקירה — השלמת מיפוי Super Admin ותהליכי תחזוקה (27.12.2026)

הסקירה המפורטת הורחבה לאחר בדיקה ממוקדת של `routes/admin.ts`, `provisioning.ts`, `routes/auth.ts`, `db.ts` וסקריפטי התחזוקה.

**ממצאים נוספים:**
- מסלולי Super Admin עדיין פותרים tenant DB דרך `app.tenant_databases.database_name` בלבד ובונים URL מתוך `DATABASE_ADMIN_URL`. זה כולל קריאת פרטי Outbox/תקשורת, פעולות סטטוס/פרופיל/דומיין, recovery ומחיקה.
- יש יותר ממסלול קריאה אחד ל־tenant Outbox במסכי תקשורת (כולל fallback כאשר אין רשומה בתור המרכזי). כולם חייבים לעבור דרך אותו resolver ולחייב tenant context לפני קריאת נתונים רגישים.
- יצירת עסק של Super Admin ויצירת עסק ב־Owner self-signup נשארות Dedicated-only בקוד. יש לשתף ביניהן רק את שכבת יצירת/אתחול האחסון; לא לאחד את ההרשאות, שיוך הבעלות, המנוי, Audit או הפעלת העסק.
- פעולות שחזור סטטוס/פרופיל/דומיין חייבות להשתמש ב־assignment השמור של העסק וב־target snapshot של הפעולה, ולא בברירת המחדל הנוכחית.
- מחיקה חייבת להסתעף לפי mode: Shared = ניקוי נתוני tenant בלבד; Dedicated = מחיקת ה־DB המדויק שאומת ונשמר ב־snapshot. כשל באימות היעד או בניקוי עוצר את השלמת המחיקה ב־Registry.
- `cleanup-expired-crm.ts`, `migrate-tenant-schemas.ts`, `backfill-customer-pii-indexes.ts` ו־`grant-lead-delete.ts` עדיין מניחים DB נפרד לכל tenant ושרת יחיד. מיגרציות והרשאות צריכות לרוץ פעם אחת לכל יעד פיזי; ניקוי ו־backfill נשארים tenant-scoped.
- `routes/platformContent.ts` ו־`routes/auth.ts` משתמשים ב־Registry pools נפרדים. אלה נתיבי Registry, לא tenant storage, ויש להשאירם כך.

**סטטוס:** אלה ממצאי קריאת קוד, לא בדיקות Runtime. היישום עדיין Dedicated-only; Phase B לא התחיל. מסמך העבודה `SHARED_STORAGE_MVP_IMPLEMENTATION.md` הוא המקום לפרטי קבצים, הנמקות ו־acceptance criteria.

**גבול בטיחות:** לא בוצעה התחברות למסד, שאילתת DB, מיגרציה, reset/restore, deployment, merge או שינוי בייצור. אין להסיק שה־Shared resolver או ה־provisioning כבר קיימים.


## 13. עדכון סקירה — workers וממשק ניהול אחסון (27.12.2026)

נבדקו גם `pushRecovery.ts`, סקריפט סנכרון Google Calendar ו־`web/app/platform-admin/page.tsx`.

- Push recovery ו־Google Calendar sync מאתרים עסקים פעילים דרך Registry ומעבדים כל tenant בנפרד. שירותי העיבוד משתמשים ב־`withTenant`; יש לשמר את מודל העבודה per-tenant גם כשכמה עסקים חולקים DB.
- Media cleanup ו־communication relay נשארים per-tenant; מיגרציות והרשאות פיזיות יבוצעו per-target.
- ממשק Super Admin הקיים **אינו כולל כרגע** בחירת Shared/Dedicated, בחירת server/target לעסק חדש, הגדרת ברירת מחדל להרשמות, שינוי שיוך לעסק קיים או תהליך העברה. הוא גם מציג תוצאה כ־DB ייעודי.
- לכן דרישת הבחירה של סופר־אדמין וברירת המחדל להרשמת בעל עסק עדיין אינה ממומשת. ברירת מחדל עתידית תחול על עסקים חדשים בלבד; שינוי שלה לא יעביר עסקים קיימים. לא תהיה בחירת אחסון במסכי לקוח/עסק.
- מסכי רשימת עסקים ו־recovery צריכים להציג mode/server/target/database מתוך assignment קנוני, בלי credentials או URLs.
- העברת עסק קיים היא workflow נפרד: אימות מקור ויעד, עצירת כתיבות/צילום מצב, העתקה ואימות, cutover אטומי, rollback ו־operation ledger.

Phase B לא התחיל. אלה ממצאי קוד וממשק, לא בדיקות Runtime. לא נעשתה התחברות או פעולה במסדי הנתונים.


## 14. סטטוס מסכם ומחייב — שלבים 0 ו-א׳ (27.12.2026)

הסעיף הזה גובר על ניסוחים מוקדמים יותר במסמך.

**שלב א׳ סגור** ברמת חוזה Registry, תכנון, מטריצת הרשאות ובדיקות PostgreSQL Disposable. ה־PR הכיל 11 workflows ירוקים ב־head `c96186437b36295c3b1fd86821887d3ef652bdd0`. לאחר מכן נוסף תיקון API קטן לטיפול ברור בשירות שמופיע ברשימת המתנה. כל 11 ה־workflows עברו בהצלחה ב־code commit `27fe64e312b1a0c636ab649facfc5e67a06f150a`; ה־head הנוכחי מכיל אחריו עדכוני תיעוד בלבד. אין כאן אישור למיגרציה ממוספרת או להפעלת Runtime.

**סקירת המקור של שלב 0 הושלמה בהיקף הממופה**: API ציבורי, ניהול עסק, Super Admin, הקמת עסק, מחיקה ושחזור, תורים, רשימת המתנה, CRM, קטלוג, מדיה, Push, Google Calendar, תקשורת, workers, סקריפטים ו־frontend. נמצאו ותועדו מסלולי חיבור ישירים והנחות Dedicated שיידרשו לשינוי בשלב המימוש.

**תיקון נוסף בשלב 0:** migration 069 מונעת מחיקה או שינוי סוג/tenant של שירות שעדיין מופיע בבקשות waitlist. מסלול הקטלוג תורגם כעת לשגיאת HTTP 409 ברורה במקום שגיאת DB כללית; נוספו בדיקות יחידה. המדיניות: יש לפתור תחילה את בקשות ההמתנה הקיימות; אין מחיקה אוטומטית או cascade של כוונת לקוח.

**נוהל התאוששות:** נוצר `docs/BUSINESS_SYNC_RECOVERY_RUNBOOK.md` עבור פעולות Registry/Tenant של סטטוס, פרופיל ודומיין. הוא מוגבל למודל Dedicated הנוכחי ואינו מתיימר לתמוך ב־Shared או במספר שרתים.

### מה עוד מונע סגירה מלאה של שלב 0

1. בדיקת תפקידי PostgreSQL בפועל ב־Railway באמצעות `npm run audit:db-roles` — read-only; לא ניתן להריץ אותה מתוך חיבור GitHub בלבד.
2. הרצת `docs/sql/phase0_existing_tenant_preflight.sql` read-only בכל מסד tenant קיים: כפילויות provider message ID, התאמת סיכומי תקשורת, ורשימת שירותים שמופיעים ב־waitlist.
3. אישור/תיעוד קבלת המגבלה של קישורי תור ישנים שכבר בוטלו לפני migration 029: אין להפעיל אותם מחדש אוטומטית; ברירת המחדל הבטוחה לפיילוט היא להשאירם מבוטלים.
4. אימות זהות, תוכן וגיבוי של מסד PostgreSQL השני לפני שימוש בו. זהו מסד לוגי נוסף באותו Railway PostgreSQL service, לא שרת עצמאי.

אין לי דרך לבצע את בדיקות Railway/tenant data מתוך פעולות GitHub הזמינות בשיחה, ולכן לא אציג אותן כאילו בוצעו. לא בוצעה התחברות, שאילתה, migration, reset, restore, deployment, merge או שינוי שיוך בייצור.

**סטטוס:** שלב א׳ סגור; עבודת מיפוי ותיקוני קוד של שלב 0 הושלמה בהיקף שנבדק; שלב 0 הכולל עדיין פתוח עד לאימות חיצוני ולקבלת המגבלה ההיסטורית. שלב ב׳ לא התחיל.



## 15. רישום חריגה תפעולית — פריסה אוטומטית לא מתוכננת (27.12.2026)

במהלך עדכון קובץ עזר נשלחה בטעות פעולת יצירה ל־`main` במקום לענף ה־PR. הקובץ נמחק מיד ב־commit נוסף. השוואת GitHub מאשרת שאין הבדל בקבצים בין ה־main המתוקן (`919ef62`) לבין ה־main שלפני האירוע (`e70fbc8`); שני ה־commits נשארו בהיסטוריה אך עץ המקור חזר להיות זהה.

Railway ביצע בעקבות שני ה־commits פריסות אוטומטיות של ה־API, עובד Google Calendar וניקוי CRM. שלוש הפריסות של ה־commit המתקן הסתיימו בהצלחה. בדיקת health read-only דיווחה שכל חמשת השירותים Online, ללא warnings, criticals, failures או עבודה ממתינה. שני שירותי PostgreSQL לא נפרסו מחדש. לא בוצעה שאילתת SQL, migration, reset/restore או שינוי נתונים. לא בוצע rollback נוסף, משום שעץ הקוד הפעיל זהה לבסיס הקודם ופריסה נוספת הייתה מוסיפה סיכון ללא שינוי קוד.

זו הייתה טעות ביצוע שחצתה את גבול אי-הפריסה שנקבע, והיא מתועדת במפורש. כל כתיבה נוספת ל־GitHub תציין במפורש את ענף ה־PR.


### השלמת CI לתיקון האחרון

כל 11 ה־workflows ב־PR #168 עברו בהצלחה ב־commit `27fe64e312b1a0c636ab649facfc5e67a06f150a`. ה־PR נשאר Draft, פתוח ולא ממוזג. שער ה־CI של תיקוני הקוד סגור; שערי הנתונים וההרשאות בסביבת Railway עדיין ממתינים לאימות read-only.


## 16. בדיקת Railway לקריאה בלבד — שני מסדי PostgreSQL (27.12.2026)

נבדקו שני שירותי PostgreSQL בפרויקט Railway `resilient-healing`, סביבת production, באמצעות תיאור מסד, בדיקת בריאות ורשימת גיבויים — ללא SQL, שינוי נתונים או פריסה.

### מסד Registry הראשי — `Postgres`

- PostgreSQL 18, שירות עצמאי פעיל, ללא שינויים ממתינים.
- נמצאו טבלאות Registry, כולל `app.tenant_databases` עם 5 שורות ו-`public.businesses` עם 5 שורות.
- קיים גיבוי ידני אחד בשם `Pre-Security-Patch Backup` מתאריך 13.12.2026, עם תאריך תפוגה 12.01.2027.
- אין גיבוי אוטומטי ואין PITR.
- בבדיקת הבריאות: חיבור פעיל אחד בזמן הבדיקה, ללא שאילתות חסומות, deadlocks, אינדקסים לא תקינים או אזהרות vacuum/freeze. `pg_stat_statements` לא מותקן.

### מסד הבדיקה — `btime-temp-backup-postgres`

- זהו שירות PostgreSQL נפרד בתוך אותו פרויקט Railway, ולא מסד לוגי נוסף בתוך שירות Postgres הראשי.
- PostgreSQL 18, שירות עצמאי פעיל, ללא שינויים ממתינים.
- הוא אינו ריק: נמצאו בו טבלאות Registry, כולל `app.tenant_databases` עם 4 שורות ו-`public.businesses` עם 4 שורות, וכן טבלאות domains, sessions, audit ועוד.
- לא נמצאו גיבויים, אין גיבוי אוטומטי ואין PITR.
- בדיקת הבריאות לא הצביעה על חסימות, deadlocks, אינדקסים לא תקינים או בעיות vacuum/freeze.
- מגבלות המשאבים שלו נמוכות מהראשי: 0.5 vCPU ו-0.5GB RAM לעומת 4 vCPU ו-2GB בראשי.

### מסקנה מחייבת

מסד הבדיקה הוא instance נפרד באותו פרויקט וסביבת Railway, אך אינו פרויקט או failure domain נפרד. הוא מכיל עותק Registry-like ונתוני עסקים; בדיקת הבריאות אינה מוכיחה שנתוני ה-Tenant בו מלאים, עדכניים או ניתנים למחיקה.

כלי בדיקת הבריאות לא קרא שמות מסדי נתונים פנימיים, שורות tenant, מידע לקוחות, credentials או תוכן SQL. לכן בדיקות role audit ו-preflight לכל tenant עדיין פתוחות.

אין לאפס, לשחזר, להריץ migration או להשתמש בשירות המשני כיעד Shared לפני יצירת/אימות גיבוי בר-שחזור והקמת יעד ריק ומפורש תוך שימור התוכן הקיים. כל פעולת כתיבה כזו מחייבת אישור מפורש.

בדיקת Railway `audit_database` אינה תחליף ל-`npm run audit:db-roles` או לקובץ SQL של שלב 0. אין בסשן הנוכחי ערוץ shell/SQL שמחובר לסביבת האפליקציה הפרוסה, ולכן שתי הבדיקות האלה טרם הורצו.
