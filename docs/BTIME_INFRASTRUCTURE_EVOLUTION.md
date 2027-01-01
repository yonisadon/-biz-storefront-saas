# BTime — תשתית מסדי נתונים ואחסון מדיה: מצב קיים ותוכנית התפתחות

עודכן: 23.12.2026

מטרת המסמך היא לתעד מה קיים בפועל בקוד, להפריד בין בידוד לוגי לבין בידוד תשתיתי, ולהגדיר מסלול התפתחות שמאפשר להעביר עסק לשרת PostgreSQL אחר או להעביר תמונות לספק אחסון אחר בלי לשכתב את המוצר.

**תפקיד המסמך במסגרת עבודת האחסון הנוכחית:** זהו מסמך נקודת המוצא (Baseline) — הוא מתעד את המצב הקיים בקוד ובתשתית ומשמש להשוואה מול השינוי המתוכנן. המצב הקיים המתואר כאן הוא Dedicated DB לכל עסק; יעד הארכיטקטורה העתידי כולל גם Shared DB וגם Dedicated DB, עם Registry וניתוב לפי שרת/יעד. פירוט ממצאי הסקירה, החסמים ודרישות המימוש המעודכנות נמצא במסמך העבודה המרכזי: `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`. במקרה של פער בין תיאור היעד במסמך זה לבין החלטות העבודה המעודכנות, יש להסתמך על המסמך המרכזי; אין להסיק מכך שההתנהגות הקיימת בייצור כבר השתנתה.

## 1. מסדי נתונים — המצב הקיים

### מה קיים היום

- לכל עסק יש PostgreSQL database נפרד בשם `biz_<tenant-id>`.
- ה-Registry המרכזי מחזיק את טבלת `app.tenant_databases`, שבה קיימים כיום `tenant_id` ו-`database_name`.
- `backend/src/db.ts` מבצע lookup של `database_name` ב-Registry. לאחר מכן הוא בונה את כתובת החיבור על בסיס `APP_DATABASE_URL` ומשנה את שם מסד הנתונים בנתיב ה-URL.
- כל ה-tenant pools משתמשים באותו connection profile. מטמון ה-pools מזוהה כרגע לפי `database_name` בלבד.
- לכן מדובר במסדי נתונים לוגיים נפרדים, אך הם נמצאים על אותו PostgreSQL service/host ומשתמשים באותו volume פיזי.
- ה-Registry עצמו הוא מסד נפרד מתשתית ה-tenant databases.
- `backend/src/tenantMigrations.ts` מגלה קובצי tenant migration ממוספרים, מנהל ledger בכל מסד ומחיל migrations פעם אחת לכל DB.
- `backend/scripts/migrate-tenant-schemas.ts` עובר על כל מיפויי ה-tenant, אבל כרגע בונה את כל חיבורי ה-tenant מאותו `DATABASE_ADMIN_URL`. גם תהליך המיגרציות מניח שרת אחד.

### המשמעות

הפרדת DB לכל עסק כבר נותנת גבול נתונים ברור ונוח להעברה. היא אינה נותנת לכל עסק volume או משאבי CPU/RAM נפרדים. מגבלת האחסון והמשאבים היא של PostgreSQL service/volume המשותף.

בבדיקה תפעולית שנעשתה ב-22.12.2026, נפח ה-Postgres ב-Railway הראה כ-279MB מתוך 5GB. זה צילום מצב בלבד, לא מדידת קצב גדילה ולא תחזית.

## 2. מה חסר כדי להעביר עסק לשרת אחר

החוסר המרכזי אינו בכל API עסקי. רוב מסלולי העסק כבר עוברים דרך `withTenant`. החוסר הוא בשכבת הניתוב המרכזית:

- אין כרגע `database_server_id` במיפוי Registry.
- אין resolver של connection profile לפי שרת.
- מטמון ה-pools מזוהה לפי DB בלבד ולא לפי זוג שרת+DB.
- תהליך המיגרציות, יצירת DB, מחיקת עסק, גיבוי/שחזור ומדדי תשתית מניחים כולם שרת PostgreSQL יחיד.

### יעד מומלץ

להרחיב את המיפוי המרכזי למבנה לוגי:

| tenant_id | database_server_id | database_name |
|---|---|---|
| עסק א׳ | primary | biz_a |
| עסק ב׳ | primary | biz_b |
| עסק גדול | dedicated_01 | biz_large |

ה-API לא יקבל כתובת שרת שונה בכל endpoint. כל בקשה תמשיך לקרוא ל-`withTenant(tenantId)`; ה-resolver יקרא את `database_server_id` ואת `database_name`, יבחר connection profile מתאים ויחזיר pool.

**אין לשמור סיסמאות או connection strings בטבלת ה-Registry.** הטבלה תשמור מזהה שרת לא רגיש בלבד. כתובות חיבור והרשאות יישמרו ב-Secrets של סביבת ההרצה או ב-secret manager.

### כל החלקים שחייבים להתאים יחד

1. Registry migration שמוסיף `database_server_id` עם ברירת מחדל `primary` למיפויים קיימים.
2. `db.ts`: resolver לפי מזהה שרת, pool key משולב של server+database, timeout/eviction וסגירה תקינים.
3. Provisioning: יצירת DB ורישום השרת הנכון.
4. Tenant migrations: בחירת admin connection profile לפי שרת, preflight ו-postflight לכל DB.
5. Deletion: מחיקת DB מהשרת הנכון, בלי להסתמך על כתובת ברירת מחדל.
6. Backup/restore: גיבוי ושחזור של DB יחיד בשרת הנכון.
7. Monitoring: גודל DB לפי tenant, נפח ה-volume, connections, CPU, memory ו-IO.
8. כלי העברה ייעודי עם dry-run, אימות, rollback ותיעוד.

לא נכון להוסיף רק עמודת שרת ולהכריז שהמערכת ניידת. כל התהליכים התפעוליים חייבים להשתמש באותו resolver. לכן בשלב הנוכחי מתעדים את היעד ולא מכניסים שינוי חלקי שמאפשר ל-API לקרוא משרת אחר אבל משאיר את המיגרציות/הגיבויים מאחור.

## 3. איך תיראה העברת עסק בעתיד

1. בוחרים עסק ומוודאים שהשרת היעד זמין ומגובה.
2. יוצרים בו DB ריק ומריצים את גרסת ה-tenant schema הנדרשת.
3. מעתיקים את כל נתוני העסק באמצעות `pg_dump/pg_restore` או שכפול מתאים. בעסק פעיל עם הרבה כתיבות אפשר להשתמש בשכפול/CDC כדי לצמצם downtime.
4. מבצעים בדיקות התאמה: ספירת טבלאות ורשומות, sequences, indexes, constraints, RLS, הרשאות, מיגרציות והצפנת PII.
5. עוצרים זמנית כתיבות לעסק או מפעילים חלון מעבר, מסנכרנים את השינויים האחרונים ומוודאים שאין כתיבות שממשיכות לשרת הישן.
6. מעדכנים ב-Registry את `database_server_id` ואת `database_name`.
7. מנקים/מחדשים את ה-pool cache ומבצעים בדיקות קריאה וכתיבה מבוקרות.
8. משאירים את המקור ללא מחיקה עד שהמעבר אומת והגיבוי תקין. רק לאחר מכן מחליטים מתי להסיר אותו.

מכיוון שלכל עסק כבר יש DB משלו, אין צורך לפצל רשומות מתוך DB משותף או לשחזר קשרי tenant_id בין אלפי עסקים. זה מקל על העברה עתידית.

## 4. מדדים לפני שמפרידים עסק

אין צורך לפתוח שרת PostgreSQL נפרד לכל עסק קטן. יש להוסיף מדדים ולפעול לפי שימוש בפועל:

- `pg_database_size(database_name)` לכל עסק.
- שימוש כולל ב-volume של PostgreSQL ואחוז ניצול.
- קצב גדילה שבועי/חודשי, לא רק גודל נוכחי.
- חיבורי DB, זמן שאילתות, slow queries, cache hit, CPU/RAM ו-IO.
- נפח מדיה לכל עסק בנפרד.

אפשר להשאיר את רוב העסקים בשרת משותף ולהעביר רק לקוחות גדולים או לקוחות עם דרישות בידוד מיוחדות. אפשר גם להעביר בעתיד את כל השרת לספק PostgreSQL אחר בלי לשנות את מודל הנתונים, אם שכבת הניתוב והתפעול תתמוך בכך.

## 5. אחסון תמונות — המצב הקיים

### מה כבר קיים בקוד

- `backend/src/storage.ts` מגדיר ממשק Storage אחיד ל-`put/get/remove`.
- קיימים שני drivers: אחסון מקומי ו-S3-compatible.
- `STORAGE_DRIVER` בוחר בין `local` ל-`s3`; ברירת המחדל בקוד היא `local`.
- אחסון S3 משתמש ב-`S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` ו-`S3_SECRET_ACCESS_KEY`.
- `MEDIA_BASE_URL` משמש ליצירת כתובות התמונות המוצגות בפרונט.
- מפתחות האובייקטים כוללים prefix של tenant: `<tenant_id>/<asset_id>.jpg` וכן variant של OG. מסד הנתונים שומר את מפתח האובייקט, לא את קובץ התמונה עצמו.
- `LOCAL_STORAGE_DIR` קובע את ספריית האחסון המקומית, וברירת המחדל בקוד היא `./.storage`.
- ל-Backend קיים Railway volume נפרד שמחובר ב-`/data`. הערך האפקטיבי של `LOCAL_STORAGE_DIR` לא אומת במסגרת בדיקת הקוד, ולכן אין לקבוע בוודאות שהתמונות נכתבות כרגע ל-`/data` בלי בדיקת הגדרת הסביבה.

כלומר, התמיכה בספק אחסון חיצוני כבר קיימת ברמת ה-driver. המעבר העתידי הוא בעיקר הגדרת ספק, העתקת האובייקטים, אימות ושינוי `MEDIA_BASE_URL`/הגדרות driver.

## 6. מועמד לאחסון תמונות: Cloudflare R2

R2 הוא מועמד מתאים ל-BTime משום שהוא תואם S3 API, לא גובה egress, ויש לו free tier חודשי:

- 10GB-month אחסון Standard.
- מיליון Class A operations בחודש.
- 10 מיליון Class B operations בחודש.
- egress ללא חיוב.
- מעבר למכסה כרוך בתשלום לפי נפח/פעולות. אין להתייחס ל-10GB כאל אחסון חינמי בלתי מוגבל.

לייצור יש לחבר Custom Domain משלנו ל-bucket. כתובת `r2.dev` מיועדת לפיתוח/בדיקות ומוגבלת בקצב; לא להשתמש בה ככתובת המדיה הקבועה של לקוחות.

ה-driver הקיים כבר משתמש ב-S3 SDK וב-`S3_ENDPOINT`, ולכן R2 לא מחייב ספריית אחסון חדשה. נדרש להגדיר bucket פרטי כברירת מחדל ולפתוח גישה ציבורית לקריאת אובייקטי המדיה רק באמצעות Custom Domain לפי מדיניות מתאימה.

## 7. Cloudinary לעומת R2

- Cloudinary Free מציג כיום 25 credits לחודש. קרדיט שווה, בין היתר, ל-1GB storage או 1GB image bandwidth או 1,000 transformations; השימוש נצבר מתוך מאגר credits אחד. זה נוח לעיבוד/אופטימיזציה של תמונות, אך מכסת החינם קטנה יחסית למוצר SaaS עם לקוחות ותנועה.
- R2 מספק אחסון אובייקטים זול ופשוט יותר מבחינת נפח ותעבורה, אך אינו מחליף לבדו שירות עיבוד תמונות מתקדם כמו Cloudinary.
- עבור BTime, שמבצעת כבר resize/processing בשרת לפני האחסון, R2 הוא מועמד ראשון טוב יותר לאחסון קבצים. אפשר להשאיר עיבוד תמונות בקוד הקיים.

## 8. תהליך מעבר מדיה עתידי

1. ליצור bucket ולחבר Custom Domain.
2. להגדיר credentials כ-Secrets ב-Railway.
3. להעתיק את האובייקטים מהאחסון המקומי ל-R2 תוך שמירה מדויקת על אותם keys.
4. להשוות מספר אובייקטים, גדלים ו-hashes, ולבדוק תמונות ו-OG variants.
5. לבצע בדיקות העלאה, הצגה, החלפה ומחיקה דרך ה-API.
6. להגדיר `STORAGE_DRIVER=s3`, את פרטי R2 ואת `MEDIA_BASE_URL` ל-Custom Domain.
7. לנטר את התנועה ולשמור את המקור עד שהמעבר אומת. למחוק קבצים מקומיים רק אחרי גיבוי ואימות.

אין צורך לשנות את `media_assets.storage_key` או להוסיף migration למסד הנתונים רק כדי להחליף ספק אחסון, כל עוד שומרים את אותם keys ואת אותה צורת URL.

## 9. גבולות השלב הנוכחי — לא שינוי Production

- לא משנים את שרת ה-PostgreSQL או את מסדי ה-Dedicated הקיימים ב-Production במהלך הסקירה.
- לא מעבירים כרגע עסקים קיימים ל-Shared, לשרת אחר או לספק אחר. כל מעבר עתידי יהיה פעולה מפורשת, מבוקרת, עם snapshot, אימות ו-Rollback.
- יעד המערכת הוא לתמוך גם ב-Shared וגם ב-Dedicated ובכמה שרתי PostgreSQL רשומים. אין כוונה לפתוח PostgreSQL service נפרד לכל עסק כברירת מחדל; בחירת שרת/מצב נשלטת בידי Super Admin והגדרת ברירת המחדל של המערכת.
- תחילה יש לאמת את שני המצבים בסביבת בדיקה מבודדת. מסד הנתונים השני הקיים הוא מועמד בלבד, ואין לאפס, לשחזר או להשתמש בו בלי בדיקה ואישור מפורש.
- לא שומרים connection strings או credentials ב-Registry; הם נשארים ב-Secrets/secret manager וממופים ל-server ID יציב.
- שכבת אחסון התמונות נשארת נפרדת ממיקום PostgreSQL. אין להעביר תמונות או להחליף ספק אחסון במסגרת שלב הסקירה.
- פירוט ממצאי הקוד, החסמים, דרישות המימוש, האבטחה ומטריצת הבדיקות נמצא במסמך העבודה המרכזי: `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`.

## מקורות ספקים

- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Cloudflare R2 public buckets/custom domains: https://developers.cloudflare.com/r2/buckets/public-buckets/
- Cloudflare R2 limits and r2.dev guidance: https://developers.cloudflare.com/r2/platform/limits/
- Cloudinary pricing: https://cloudinary.com/pricing
- Cloudinary credits and billing: https://cloudinary.com/documentation/billing_and_plans


## עדכון 27.12.2026 — שערי ביצוע, Pooling ובידוד סביבות

הביקורת החיצונית הוצלבה מול קוד הענף. מסמך העבודה המרכזי כולל כעת סדר מחייב: שלב 0 לתיקון סיכוני Dedicated קיימים; שלב 1 לחוזה Registry/Target ו־DDL תקין; שלב 2 לפיילוט Shared מבודד; ורק לאחר הצלחה תכנון העברת עסק קיים ומנוע העברה רחב. קובץ `docs/sql/registry_storage_additive.proposal.sql` הוא סקיצה שאינה מאפשרת Shared ואסור להריץ אותה כפתרון Shared. יש להתייחס ל־pool limits, readiness, schema version, transaction-local tenant context, הפרדת credentials וסביבת הרצה לפי הדרישות במסמך `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`. אין בכך אישור Runtime או שינוי Production.


## Phase A — Registry contract (design completed for review, 27.12.2026)

The Registry contract is specified in `docs/sql/registry_storage_contract.proposal.sql` (review-only; not a numbered migration). It separates server catalog, physical database targets, tenant assignments, new-business default policy and immutable storage operation ledger. Existing tenants are backfilled conceptually as Dedicated on `primary`; the old `app.tenant_databases` table and constraints remain intact until runtime cutover. Shared targets support multiple tenant assignments; Dedicated targets enforce one assignment. Credentials remain outside Registry.

This closes the architecture definition only. The proposal remains review-only and is tested solely in disposable PostgreSQL. Registry migration 043 is a separate Phase 0 business-sync recovery migration; if the Shared/Dedicated proposal is later approved as numbered DDL, its next available number is 044. No persistent database or Production runtime has been changed. Refer to `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md` for the full contract and acceptance matrix.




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
- [x] בוצע review טכני של מטריצת ה־GRANTs וה־triggers.
- [x] ה־CI המורחב (כולל provision/move/readiness/deletion assertions) עבר; כל שמונת ה־workflows ירוקים ב־commit `880f4766da70d5614933d51ce439399a705874d0`.
- [x] Migration 043 שייכת לשלב 0; חוזה האחסון נשאר Proposal, ואם יאושר כמיגרציה ממוספרת המספר הבא יהיה 044.

**Phase A סגור מבחינת תכנון, חוזה SQL ו־CI Disposable.** כל שמונת ה־workflows עברו ב־PR #168 ב־commit `880f4766da70d5614933d51ce439399a705874d0`. הוא אינו Production-ready ואינו מאשר Runtime Resolver או הרצת Proposal על Registry מתמשך.


 > עדכון 2026-12-27: חוזה Registry של Shared/Dedicated הוגדר ונבדק ב־CI Disposable. לאחר הוספת guards מורחבים, ה־CI האחרון עדיין ממתין. Migration 043 היא נפרדת לשלב 0; חוזה האחסון יוכל להיות 044 רק לאחר אישור. הסדר המחייב: סגירת שלב א׳ → חזרה לשלב 0 → רק לאחר ששניהם נסגרו, שלב ב׳.


> עדכון שלב 0 (2026-12-27): הושלמו סינון tenant מפורש ב־Outbox וב־media manifest של מחיקת עסק, אימות התאמת מסד הנתונים ל־tenant לפני חיבור או ביטול OAuth, ואימות מפתחות המדיה לפני מחיקה. בדיקות Backend, Registry, Web ו־Provisioning/Deletion עברו ב־PR #168. הפריט הבא: constraint של חפיפת תורים tenant-aware.


> עדכון שלב 0 (2026-12-27): גם constraint חפיפת התורים הושלם. המיגרציה `tenant-067-appointment-overlap-tenant-scope.sql` מוסיפה tenant equality ל־GiST exclusion, מתקנת מסדי Dedicated קיימים, וה־postflight בודק את ההגדרה בפועל. בדיקות שני tenants עברו: אותה שעה מותרת בין עסקים שונים ונחסמת בתוך אותו עסק. כל ששת ה־workflows עברו.


> עדכון שלב 0 (2026-12-27): תפקידי DB ומטריצת הרשאות נבדקים כעת ב־Postflight; `app_runtime` אינו עוקף RLS, `app_superadmin` עוקף RLS ומשמש ל־Registry בלבד, ו־`DATABASE_ADMIN_URL` הוא חיבור תשתיתי מיוחס. נוספו tenant predicates לשאילתות Outbox ניהוליות. כל שמונת ה־workflows עברו. נותר להריץ `npm run audit:db-roles` מול שלושת ה־URLs האמיתיים ב־Railway לפני מעבר לשלב ב׳.


> עדכון שלב 0 (2026-12-27): כיסוי RLS הושלם לכל 34 טבלאות ה־tenant הפעילות. ה־postflight בודק FORCE RLS, policy מתאים, grants, וגם סריקה דינמית של כל טבלה עם `tenant_id` כדי שטבלה חדשה לא תישכח. כל שמונת ה־workflows עברו.


> עדכון שלב 0 (2026-12-27): מחזור החיים של קישור ניהול תור אומת. Reschedule משאיר קישור פעיל ומאריך תוקף; ביטול או שינוי שירות/פרטי קשר מבטל אותו. ה־postflight בודק את ה־trigger בפועל, והאינטגרציה בודקת גם ניסיון שימוש בקישור שבוטל. קישור שבוטל בעבר לא מוחזר אוטומטית כדי לא להחיות הרשאה שבוטלה בכוונה.


> עדכון Phase A (27.12.2026): נוספו guards ברמת PostgreSQL: שיוך חדש מחייב Operation מסוג provision עם Snapshot תואם; מעבר מחייב move עם Snapshot מקור/יעד; יעד לא מוכן או שרת disabled נדחים; ברירת המחדל הפעילה מוגנת משינוי לא תקין; ושחרור שיוך במחיקה מחייב Operation שהצליח ובקשת מחיקה מאושרת עם אישור גיבוי. Migration 043 היא מיגרציית התאוששות נפרדת של שלב 0; חוזה האחסון יוכל להיות 044 רק לאחר אישור. ה־CI המורחב עדיין בבדיקה.


> סגירת שלב א׳ (27.12.2026): חוזה ה־Registry, מטריצת ההרשאות, guards ל־provision/move/readiness/deletion ובדיקות PostgreSQL Disposable הושלמו. כל שמונת ה־workflows ב־PR #168 עברו ב־commit `880f4766da70d5614933d51ce439399a705874d0`. זהו אישור לסגירת שלב החוזה בלבד — לא מיגרציה ממוספרת, לא שינוי Production ולא הפעלת Runtime. עכשיו חוזרים לשלב 0.

## עדכון 28.12.2026 — מצב מימוש PR #168

המסמך ממשיך לשמש Baseline של התשתית הישנה ושל מצב Production שנצפה בעבר. הוא אינו מתאר את כל המימוש החדש בענף. ב-PR #168 נוספו Registry storage servers/targets, assignments, default policy, Shared/Dedicated provisioning, target-aware routing/deletion/migrations, runtime role ו-RLS postflight. ה-Super Admin שולט בברירת המחדל המלאה לעסקים חדשים (mode + server + Shared target); Owner signup קורא את המדיניות, ויצירה ידנית מאפשרת override לעסק יחיד.

המצב המדויק, מפת התהליכים, בדיקות ה-CI והפערים שנותרו נמצאים במסמך העבודה המרכזי: `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`. אין להתייחס לסעיפי Phase A/הצעת DDL ההיסטוריים במסמך זה כאל סטטוס נוכחי. PR #168 עדיין Draft; לא בוצעו מיזוג, Migration או שינוי Production.
