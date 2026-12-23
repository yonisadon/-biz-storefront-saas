# BTime — תשתית מסדי נתונים ואחסון מדיה: מצב קיים ותוכנית התפתחות

עודכן: 23.12.2026

מטרת המסמך היא לתעד מה קיים בפועל בקוד, להפריד בין בידוד לוגי לבין בידוד תשתיתי, ולהגדיר מסלול התפתחות שמאפשר להעביר עסק לשרת PostgreSQL אחר או להעביר תמונות לספק אחסון אחר בלי לשכתב את המוצר.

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

## 9. מה לא משנים בשלב הנוכחי

- לא פותחים PostgreSQL נפרד לכל עסק.
- לא מעבירים כרגע DB או תמונות לספק אחר.
- לא שומרים connection strings או credentials ב-Registry.
- לא משנים את מבנה tenant databases לפני שיש תכנון מלא לכל מסלולי provisioning, migration, backup ו-deletion.
- כן שומרים על DB נפרד לכל עסק ועל ממשק Storage הקיים, כי שניהם מקלים על ניידות עתידית.

## מקורות ספקים

- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Cloudflare R2 public buckets/custom domains: https://developers.cloudflare.com/r2/buckets/public-buckets/
- Cloudflare R2 limits and r2.dev guidance: https://developers.cloudflare.com/r2/platform/limits/
- Cloudinary pricing: https://cloudinary.com/pricing
- Cloudinary credits and billing: https://cloudinary.com/documentation/billing_and_plans


---

## 10. ממצאי מיפוי נוסף בקוד (23.12.2026)

המיפוי בוצע מול `main` בקריאה בלבד. לא בוצעו שינויי קוד, מיגרציות או פעולות מול סביבת הייצור.

### 10.1 הפרדה לוגית קיימת — הפרדה פיזית עדיין לא קיימת

- `backend/src/db.ts` פותח את Registry runtime pool מתוך `APP_DATABASE_URL`.
- `SUPERADMIN_DATABASE_URL` משמש לחיבור מורשה ל-Registry, בין היתר עבור יצירת עסקים ופעולות אדמין.
- `DATABASE_ADMIN_URL` משמש כיום לפעולות אדמיניסטרטיביות על מסדי העסקים: יצירה, התחברות למסד עסק, מחיקה ומיגרציות.
- בדוגמת הסביבה, שלושת החיבורים מתייחסים לאותו שירות PostgreSQL, כאשר Registry ועסקים הם databases נפרדים. לכן אין להסיק מההפרדה בין databases שקיימת כבר הפרדה בין שרתים.
- `backend/scripts/migrate-platform-registry.ts` אף בודק במפורש ש-`DATABASE_ADMIN_URL` ו-`SUPERADMIN_DATABASE_URL` מצביעים לאותו hostname ו-port, ומשתמש בהרשאת admin כדי לבצע מיגרציות על database ה-Registry. זהו חסם ישיר להעברת Registry לשרת עצמאי, ויש לתכנן עבורו חיבור admin ייעודי ל-Registry.
- `DATABASE_SSL` הוא כרגע הגדרת SSL גלובלית. בתכנון רב-שרתים יש להגדיר SSL ואפשרויות TLS לכל שרת/חיבור, ולא להניח שכל הספקים דורשים אותה הגדרה.

### 10.2 מסלולי יצירת עסק

נמצאו לפחות שני מסלולי provisioning שצריך לשמר ולהעביר לאותה שכבת שירות:

1. `backend/src/provisioning.ts` — יצירת עסק בתהליך ההצטרפות של בעל עסק.
2. `backend/src/routes/admin.ts` — יצירת עסק מתוך ממשק האדמין.

שני המסלולים יוצרים את רשומת העסק ב-Registry, מייצרים שם DB לפי UUID, יוצרים את מסד העסק באמצעות `DATABASE_ADMIN_URL`, טוענים את `tenant-schema.sql`, מריצים tenant migrations, מעתיקים את פרטי העסק למסד הייעודי ורושמים את המיפוי ב-`app.tenant_databases`.

במקרה כשל, שני המסלולים מנסים למחוק את מסד הנתונים שנוצר; אם המחיקה נכשלת, הם משאירים את העסק מושעה ואת המיפוי לצורך התאוששות. ההתנהגות הזו חשובה ויש לשמר אותה ב-provider adapter ובתהליך provisioning החדש.

### 10.3 ניתוב בקשות וחיבורי tenant

- `backend/src/tenant.ts` פותר slug, domain או management token ל-`tenantId) באמצעות פונקציות ב-Registry.
- `withTenant(tenantId)` ב-`backend/src/db.ts` קורא כרגע רק את `database_name` מתוך `app.tenant_databases`.
- בניית כתובת החיבור נעשית על ידי החלפת שם ה-database בנתיב של `APP_DATABASE_URL`.
- מטמון ה-pools הוא לפי `database_name` בלבד. כאשר כמה שרתים יכולים להכיל אותו שם DB, מפתח כזה אינו מספיק; יש להשתמש לפחות ב-`(database_server_id, database_name)`.
- חסימת fallback ל-Registry במקרה שמיפוי tenant חסר היא הגנת fail-closed חשובה, ויש לשמר אותה.
- בדיקת שם DB מול UUID של tenant היא הגנה נוספת. בתכנון החדש יש לשמר אימות התאמה בין tenant, server mapping ושם DB, בלי להניח שכל ספק חייב להשתמש באותה תבנית שם אם בעתיד תהיה לכך סיבה.

### 10.4 מיגרציות ותהליכי תחזוקה

- `backend/src/tenantMigrations.ts` הוא מנגנון migrations ברמת מסד עסק יחיד. הוא אינו תלוי ישירות בספק, ולכן ניתן לשמרו.
- `backend/scripts/migrate-tenant-schemas.ts` קורא את כל המיפויים מ-Registry, אך משתמש ב-`DATABASE_ADMIN_URL` יחיד כדי להתחבר לכל מסדי העסקים. הוא מבצע preflight לפני שינוי, בודק מבנה וטבלאות, מריץ migrations ומבצע postflight כולל בדיקות RLS.
- Workflow של tenant migrations מקבל כיום סוד יחיד `DATABASE_ADMIN_URL` לצד חיבור Registry. לכן הוא אינו מסוגל למגרט מסדי עסקים שנמצאים בשרתים שונים.
- Registry migrations הן תהליך נפרד, אך גם הן מניחות שכתובת admin וכתובת Registry נמצאות על אותו host/port.
- בתכנון רב-שרתים יש לשמר את ה-preflight, ה-postflight, בדיקות RLS, אישור הגיבוי, advisory locks ו-ledgers, ולהרחיב את בחירת החיבור לכל שרת.
- יש להחליט אם תהליך מיגרציות tenant ימשיך לסרוק את כל העסקים בכל שרת או ירוץ בקבוצות לפי server ID. בשני המקרים נדרש דוח ברור לפי שרת ועסק, ויכולת לעצור לפני ביצוע אם אחד ה-preflight checks נכשל.

### 10.5 מחיקת עסק

תהליך המחיקה המאושר נמצא ב-`backend/src/routes/admin.ts`. הוא אוסף את מפתחות המדיה, מוודא שאין תהליכי תקשורת שטרם הוכרעו, מסיר את אובייקטי המדיה דרך ממשק `storage`, מחבר את `DATABASE_ADMIN_URL` ומוחק את מסד העסק, ולבסוף מוחק את רשומת העסק ב-Registry ומסיים את בקשת המחיקה.

בתכנון החדש אסור שהמחיקה תשתמש בשרת ברירת המחדל הנוכחי. היא חייבת לפתור את שרת העסק מתוך המיפוי הקיים, למחוק רק בשרת הזה, ולשמור את מנגנון האימות/גיבוי/התאוששות הקיים. שינוי ברירת המחדל לעסקים חדשים לא ישפיע על מחיקת עסק קיים.

### 10.6 אחסון מדיה

- ממשק `Storage` ב-`backend/src/storage.ts` הוא הפשטה קיימת עבור קבצים בלבד. הוא נבחר כרגע באופן גלובלי באמצעות `STORAGE_DRIVER`.
- מפתחות המדיה כוללים tenant prefix, ולכן ניתן לשמרם במעבר ספק.
- מחיקת עסק משתמשת באותו storage driver גלובלי; אין כיום מיפוי של ספק/יעד אחסון נפרד לכל עסק.
- אין להניח שמנגנון Storage הוא גם abstraction מתאים ל-PostgreSQL. מסד נתונים דורש ממשק lifecycle ו-connection שונה.
- בשלב הראשון אין דרישה להעביר מדיה או להוסיף ניתוב אחסון פר-עסק. יש לשמר את הממשק הקיים ולהשאיר אפשרות עתידית להרחיבו, בלי להרחיב scope שלא לצורך.

---

## 11. ארכיטקטורת היעד שאושרה לתכנון

המשתמש אישר את ששת היכולות הבאות כדרישות תכנון. אישור זה אינו אישור למימוש או למיגרציה.

1. רישום וניהול של מספר שרתי PostgreSQL, לרבות ספקים שונים.
2. הפרדה פיזית אפשרית בין שרת Registry לבין שרתי מסדי העסקים.
3. הגדרת שרת ברירת מחדל לעסקים חדשים, ובחירת שרת ייעודי לעסק מסוים בהרשאת אדמין.
4. שמירת provisioning אוטומטי: יצירת DB, התקנת schema, הרצת migrations, רישום המיפוי והפעלת העסק בשרת שנבחר.
5. העברת מסד של עסק קיים בין שרתים בתהליך מבוקר, עם אימות ויכולת rollback.
6. הכנה להעברה עתידית של כל ה-Backend, מסדי הנתונים והאחסון לספק או לתשתית אחרת.

### 11.1 מודל Registry מוצע

המודל הבא הוא הצעת תכנון בלבד, לא schema קיים:

- `app.database_servers`: מזהה יציב, שם תצוגה, ספק, סוג/סיווג שרת, אזור, סטטוס, יכולות, מזהה secret reference ומטא-נתונים לא רגישים.
- `app.tenant_databases`: להוסיף `database_server_id` לצד `tenant_id` ו-`database_name`.
- `app.platform_settings` או טבלת הגדרות ייעודית: מזהה שרת ברירת המחדל לעסקים חדשים.
- בעת הצורך: טבלת פעולות תשתית/העברות עם מצב, שלבים, timestamps, תוצאות, actor ו-audit reference.

אין לשמור ב-Registry סיסמאות, connection strings מלאים, access keys או סודות אחרים. יש לשמור רק secret reference יציב. ערכי הסודות עצמם יישארו ב-secrets של סביבת ההרצה או ב-secret manager. יש להגדיר במפורש איך תהליך ה-Backend וה-Workflows מקבלים את הסוד לפי מזהה השרת.

### 11.2 Registry הוא נקודת bootstrap נפרדת

ה-Registry הוא מקור האמת למיפוי tenant לשרת. לכן כתובת החיבור אליו חייבת להיות מוגדרת בנפרד מהשרתים שהוא מנהל. אין לנסות לגלות את מיקום ה-Registry מתוך עצמו.

המשמעות היא:
- אפשר להציב את Registry ב-PostgreSQL אחד ואת מסדי העסקים ב-PostgreSQL אחר, גם אם הם אצל אותו ספק או באותו פרויקט, כל עוד מדובר בשירותים/שרתים נפרדים.
- אפשר להעביר את Registry בנפרד, אך זו פעולת bootstrap רגישה: צריך לעדכן את חיבורי ה-runtime וה-admin, את ה-workflows ואת כל השירותים שקוראים Registry.
- יש להפריד בין חיבור Registry runtime, חיבור Registry admin, וחיבורי admin לכל שרת tenant.
- יש לוודא שכל הפונקציות והטבלאות המרכזיות הנדרשות ל-resolve (slug/domain/token) נשארות ב-Registry ולא תלויות במסד עסק.

### 11.3 Provider adapter ו-connection resolver

יש לתכנן שתי שכבות נפרדות:

**Connection resolver**
- מקבל tenant ID.
- קורא את `database_server_id` ואת `database_name` מה-Registry.
- מאמת שהשרת פעיל ומוגדר.
- מקבל את פרטי החיבור דרך secret reference.
- מחזיר pool לשרת ולמסד הנכונים.
- משתמש במפתח cache משולב `server_id + database_name`.
- מיישם מגבלות חיבורים ו-pool budgets גלובליים, timeout, eviction וסגירה מסודרת.
- נכשל בצורה סגורה אם המיפוי או פרטי השרת חסרים; אין fallback לשרת ברירת מחדל עבור עסק קיים.

**PostgreSQL provider adapter**
- בדיקת חיבור/בריאות.
- יצירת database והרשאות בסיסיות.
- פתיחת חיבור admin ל-database מסוים.
- מחיקת database.
- פעולות גיבוי/שחזור או מתן מידע על יכולתן.
- מידע על מגבלות ויכולות הספק.

אין להניח שכל ספק תומך בכל פעולות lifecycle באותה צורה. לכל שרת יש לתעד capabilities, ולחסום פעולות שאינן נתמכות במקום לבצע fallback מסוכן.

### 11.4 הגדרת שרת ברירת מחדל וניהול אדמין

- שרת ברירת המחדל משפיע רק על עסקים שייווצרו לאחר שינוי ההגדרה.
- עסק קיים תמיד ימשיך להיות מנותב לפי המיפוי הספציפי שלו.
- יש לאפשר לאדמין לבחור שרת אחר לעסק מסוים, אך שינוי מיפוי של עסק שכבר קיים לא יבוצע על ידי עדכון שדה בלבד. הוא יתבצע רק באמצעות תהליך העברה מבוקר.
- לפני בחירת שרת חדש יש לבדוק שהוא פעיל, שהסודות מוגדרים, שיש הרשאות provisioning ושגרסת PostgreSQL/הרחבות/roles תואמת.
- יש להציג לאדמין שם ידידותי וסטטוס, לא connection string או סודות.

### 11.5 Provisioning כ-workflow עמיד

יש לשמר את שני מסלולי יצירת העסק הקיימים, אך להעביר את פעולות ה-DB לשירות provisioning משותף אחד כדי למנוע סטייה בין יצירה עצמית ליצירה באדמין.

התהליך המוצע:
1. יצירת רשומת עסק במצב provisioning/suspended ב-Registry.
2. בחירת שרת מפורשת: שרת שנבחר לעסק או שרת ברירת המחדל בזמן תחילת התהליך.
3. יצירת DB בשרת הנבחר.
4. התקנת schema והרצת tenant migrations.
5. בדיקות postflight ו-RLS.
6. העתקת/אתחול רשומת העסק והנתונים הנדרשים במסד העסק.
7. רישום `database_server_id` ו-`database_name` ב-Registry.
8. הפעלת העסק רק לאחר שכל השלבים הושלמו.
9. במקרה כשל: ניסיון cleanup בשרת שבו נוצר ה-DB; אם cleanup נכשל, להשאיר מיפוי/מצב התאוששות מדויק ולא למחוק רשומות שמאפשרות לאתר את המשאב.

מכיוון ש-Registry ושרת העסק אינם transaction אחד, יש להתייחס לתהליך כ-saga עם שלבים אידמפוטנטיים, מזהה פעולה, retry ו-recovery. אין להבטיח atomic transaction בין ספקים שונים.

### 11.6 מיגרציות, גיבויים ומחיקה

- Registry migrations ירוצו עם Registry admin connection ייעודי, בלי דרישה ש-host/port שלו יהיו זהים ל-tenant server.
- Tenant migrations ירוצו לפי רשימת השרתים הפעילים והמיפויים, עם admin secret לכל שרת, preflight לכל DB, postflight/RLS ודוח לפי server/tenant.
- גיבוי ושחזור יהיו server-aware. לפני שינוי schema, העברה או מחיקה נדרש לוודא גיבוי בר-שחזור או אישור חריג מפורש בהתאם למדיניות הקיימת.
- מחיקת עסק תשתמש ב-`database_server_id` של העסק, לא ב-default server.
- יש לתעד retention, גיבויים, PITR, snapshot boundaries, restore granularity ועלות לכל ספק.
- יש לתכנן בדיקות תקופתיות של restore; עצם קיומו של backup אינו הוכחה שניתן לשחזר.

### 11.7 העברת עסק בין שרתים

כלי ההעברה צריך לכלול:
- dry-run שמציג מקור, יעד, גרסאות, נפח, יכולות וסיכונים.
- אימות שהיעד מוכן, עם schema/roles/extensions תואמים.
- יצירת DB יעד והרצת migrations.
- העתקת נתונים ושמירת sequences, indexes, constraints, grants, RLS, triggers ו-ledger.
- בעסק פעיל: אסטרטגיית עצירת כתיבות או CDC/synchronization לצמצום אובדן נתונים ו-downtime.
- השוואת נתונים ובדיקות עסקיות לפני שינוי Registry.
- cutover מפורש ועדכון מיפוי רק לאחר אימות.
- invalidation של pool cache והבטחה שלא נותרו כתיבות לשרת הישן.
- rollback מוגדר לפני cutover; שמירת המקור עד אישור הצלחה וגיבוי יעד.
- audit log מלא. אין למחוק את המקור אוטומטית מיד לאחר שינוי המיפוי.

### 11.8 מעבר מלא של Backend ואחסון

הכנה ל-Multi-Provider PostgreSQL מקלה על מעבר מסדי הנתונים, אך מעבר מלא של המערכת הוא פרויקט נפרד. יש לתכנן בהמשך:
- API/backend deployment, משתני סביבה וסודות.
- Registry bootstrap וחיבורי runtime/admin.
- workers, schedulers, wake-up jobs ו-webhooks.
- ספקי דוא"ל/SMS/Push וכתובות callback.
- storage driver, קבצים ותמונות, domains ו-CDN.
- DNS, TLS, CORS, rate limits, logs, metrics ו-alerts.
- גיבוי, שחזור, cutover, rollback ותוכנית downtime.
- תאימות runtime, גרסת Node/PostgreSQL, extensions ו-network access.

אין צורך לממש את כל זה כעת. יש להימנע מתלות ב-Railway APIs או בנתיבי filesystem של Railway בתוך הלוגיקה העסקית, אך אין להוסיף abstraction מלאכותי לכל שירות לפני שיש לו צורך אמיתי.

---

## 12. שלבי מימוש מומלצים — לאחר אישור התכנון

1. **שלב A — בסיס נתונים ורישום שרתים:** טבלת שרתים, secret references, server ID במיפוי tenant, default server setting, backfill לשרת הקיים. בשלב זה כל העסקים הקיימים נשארים בשרת הקיים.
2. **שלב B — resolver ו-pools:** חיבורי tenant לפי server+database, per-server SSL, מגבלות pools ו-fail-closed.
3. **שלב C — provisioning:** איחוד מסלולי יצירת עסק והקצאה לפי default/override, תוך שמירה על cleanup/recovery.
4. **שלב D — תפעול:** tenant migrations, registry migrations, deletion, backup/restore ו-monitoring רב-שרתיים.
5. **שלב E — ממשק אדמין:** ניהול שרתים, health/capabilities, default server והצגת מיקום עסק. שינוי מיקום עסק דרך כלי העברה בלבד.
6. **שלב F — העברה מבוקרת:** כלי העברת עסק, dry-run, verification, cutover ו-rollback.
7. **שלב G — מעבר מלא עתידי:** רק אם יש הצדקה כלכלית/תפעולית, פרויקט נפרד להעברת Backend, Registry, workers ומדיה.

כל שלב יבוצע בענף/PR נפרד ככל האפשר, עם בדיקות, עדכון מסמכים ותוכנית rollback. לא מבצעים מיגרציה או שינוי ייצור ללא אישור מפורש.

## 13. החלטות שעדיין דורשות הכרעה לפני מימוש

אלה שאלות תכנון פתוחות, לא חסמים שמצריכים החלטה מיידית:
- האם בשלב הראשון תומכים רק ב-PostgreSQL סטנדרטי עם connection string ופעולות admin, או גם ב-provisioning APIs ספציפיים לספק.
- איך secret references ימופו לסודות בפועל: משתני סביבה ממוספרים/מוגדרים מראש, secret manager חיצוני או מנגנון אחר.
- האם נדרשת תמיכה בשרתים עם credentials נפרדים ל-runtime, migration, provisioning ו-backup.
- האם default server יהיה global בלבד או גם default לפי קבוצת שרתים/אזור בהמשך.
- אילו ספקים ייכנסו לרשימת התמיכה הראשונה. אין לבחור ספק לפני השוואת מחיר, region, ביצועים, גיבוי, מגבלות חיבורים ויכולות אוטומציה.
- מהו ה-SLO הרצוי להעברת עסק פעיל ומהו downtime מקובל.
- אילו מדדים וספי שימוש יפעילו המלצה להעביר עסק או להוסיף שרת.

## 14. גבולות השינוי שאושר עד כה

- אושרה ארכיטקטורת היעד של שש היכולות בסעיף 11.
- לא אושר עדיין מימוש קוד, migration, יצירת שרת חדש או שינוי הגדרות Railway.
- אין לשנות את תהליך provisioning הקיים באופן שמסיר את האוטומציה שלו.
- שינוי default server ישפיע על עסקים חדשים בלבד.
- Registry רשאי להיות בשרת PostgreSQL עצמאי.
- אין צורך כרגע לשנות את אחסון התמונות או להוסיף אחסון פר-עסק.
- יש להמשיך במיפוי read-only ולהציג תכנון מלא לפני תחילת מימוש.
