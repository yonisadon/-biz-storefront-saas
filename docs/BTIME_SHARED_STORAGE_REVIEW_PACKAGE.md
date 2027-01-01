# BTime — חבילת סקירה חיצונית: Shared / Dedicated / Multi-server

עודכן: 28.12.2026  
ענף: `implementation/shared-storage-mvp`  
PR: [#168](https://github.com/yonisadon/-biz-storefront-saas/pull/168)  
סטטוס: **טיוטת סקירה לפי קוד הענף; לא אישור Production ולא מסמך סופי למסירה עד השלמת CI, Move ובדיקות האבטחה.**

## 1. מטרת הביקורת

המסמך מיועד לביקורת עצמאית (למשל Gemini). יש לבדוק את הקוד בענף המצוין ואת מסמך העבודה המרכזי `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`. אין להניח שהצהרה על מימוש פירושה שהפעולה נבדקה בפועל.

יש לסווג כל ממצא:
- **Implemented in branch** — קוד קיים בענף.
- **Verified by automated test** — בדיקה אוטומטית רצה והצליחה; יש לציין workflow/run.
- **Source-inspected only** — קוד נקרא, אך לא הוכח בהרצה.
- **Open / not implemented** — חסר שעדיין דורש מימוש.
- **Production gate** — דורש בדיקה או אישור בסביבה חיה.

המסמך המפורט והעדכני הוא `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`. במקרה של סתירה, יש להעדיף את ההחלטות המאושרות ואת ה־Working Index בראש מסמך העבודה; חלקים היסטוריים ישנים אינם תיאור של הקוד הנוכחי.

מסלול המחיקה המלא, כולל רצף הפעולות, מטריצת כשלים והתאוששות, מפורט במסמך `docs/BUSINESS_DELETION_LIFECYCLE.md`. יש להתייחס אליו יחד עם מסמך העבודה הראשי בעת סקירת מחיקת Shared ו־Dedicated.

## 2. החלטות מוצר וארכיטקטורה שאושרו

1. BTime תומכת בשני מצבי אחסון: **Shared DB** וגם **Dedicated DB**.
2. המערכת תומכת בכמה שרתי PostgreSQL באמצעות מזהה שרת יציב.
3. Registry נשאר במיקום הנוכחי בשלב הראשון. הפרדת Registry לשרת עצמאי היא יכולת עתידית, לא תנאי ל־MVP.
4. חיבורי Admin/Runtime וסודות נשמרים ב־deployment environment secrets, לא ב־Registry ולא בדפדפן.
5. עסקים קיימים נשארים במקום הפיזי הנוכחי שלהם. שינוי ברירת מחדל אינו משנה את השיוך שלהם ואינו מעביר אותם.
6. Owner self-signup ויצירה ידנית בסופר אדמין הם שני תהליכים נפרדים. משתפים רק primitives של הקמת האחסון.
7. **הסופר אדמין שולט בברירת המחדל המלאה לעסקים חדשים:** מצב אחסון (Shared/Dedicated), שרת אחסון, ובמצב Shared גם יעד Shared מוכן באותו שרת. המדיניות נשמרת ב־Registry ומשמשת הרשמות עצמיות עתידיות.
8. בעת יצירה ידנית בסופר אדמין ניתן לבחור מצב ושרת לעסק המסוים. הבחירה גוברת על ברירת המחדל לעסק זה בלבד ואינה משנה את המדיניות הגלובלית.
9. אתחול Shared ראשון מגדיר Shared כברירת מחדל רק אם עדיין לא נשמרה מדיניות אדמין. אסור לדרוס מדיניות Dedicated או מדיניות אחרת שהאדמין כבר שמר.
10. עסק קיים לא מועבר באמצעות שינוי שורת assignment. Move הוא תהליך ייעודי של copy, validate, cutover, rollback ואישור נפרד לניקוי המקור.
11. כל פעולה תפעולית חייבת לפתור את מיקום העסק לפי ה־assignment השמור שלו, ולא לפי ברירת המחדל הנוכחית.
12. מחיקת Shared היא tenant-scoped בלבד ואסור שתפיל את מסד ה־Shared או תפגע בעסקים אחרים. מחיקת Dedicated יכולה למחוק רק את ה־DB המדויק שהוקפא ב־operation snapshot.
13. Registry-owned data נשאר ב־Registry; tenant-owned operational data נשאר במסד העסק שנפתר; קובצי מדיה נשארים בשירות המדיה עם tenant-scoped keys.

## 3. הקמת עסק וברירת מחדל

### Owner self-signup
- בעל העסק נרשם כרגיל ואינו בוחר שרת או סוג מסד.
- קוד ההרשמה קורא את `app.storage_default_policy` מתוך Registry.
- `default_mode`, `default_server_id` וגם `default_shared_target_id` מועברים לתוכנית האחסון; במצב Shared נעשה שימוש ביעד המדויק שהאדמין שמר, ולא בחיפוש יעד חלופי לפי שרת בלבד.
- אם אין מדיניות שמורה לאחר שהטבלה קיימת, ההרשמה נעצרת עם `storage_default_policy_not_configured`; היא אינה מנחשת יעד.
- fallback ל־Dedicated/primary נשמר רק לתאימות כאשר טבלת המדיניות/סכמת app עדיין לא קיימת במצב legacy.

### Super Admin manual creation
- נשאר מסלול נפרד.
- טופס היצירה מציג בחירת mode ושרת לעסק.
- בחירה מפורשת משמשת כ־override נקודתי ואינה מעדכנת את ברירת המחדל.
- אם אין override, תהליך היצירה יורש את המדיניות המוגדרת.

### Super Admin default policy
- `GET /api/admin/storage/default-policy` קורא את המדיניות השמורה.
- `PUT /api/admin/storage/default-policy` מאמת שרת מופעל.
- במצב Shared הוא מאמת שהיעד המדויק שייך לאותו שרת, הוא Shared, מסומן כברירת מחדל, במצב ready, עם schema version ו־readiness verification.
- השמירה וה־audit מתבצעים בטרנזקציה ב־Registry.
- רגע לפני יצירת assignment סופי, שני מסלולי ההקמה נועלים ומאמתים מחדש את השרת והיעד בטרנזקציית Registry (`FOR SHARE`), כולל database name, mode, schema version ו־readiness. כך שינוי מצב היעד באמצע provisioning לא ייצור assignment חדש ליעד שכבר אינו ready.
- שינוי המדיניות חל על יצירות עתידיות בלבד.

**בדיקת ביקורת נדרשת:** לוודא ב־HTTP/browser E2E שהבחירה נשמרת, נטענת מחדש, משפיעה על Owner signup ועל Super Admin creation, ושינוי המדיניות בין שתי הרשמות אינו משנה עסק קודם. יש לבדוק גם race בזמן שינוי policy והקמת עסק.

## 4. חלוקת מידע וניתוב

| סוג מידע/פעולה | בעלות צפויה | יעד |
|---|---|---|
| זהות עסק, בעלים, משתמשים, הרשאות פלטפורמה, מנויים, דומיינים, Audit | Platform | Registry |
| מדיניות אחסון, שרתים, יעדים, tenant assignments, storage operations | Platform/Storage control plane | Registry |
| תורים מרכזיים, provider routes/accounts, מלאי ספק, מכסות מרכזיות | Platform messaging | Registry |
| תוכן משפטי/פרטיות/תנאי שימוש/נגישות כלליים | Platform | Registry |
| פרופיל עסק תפעולי, שעות, עיצוב והגדרות storefront | Tenant | מסד העסק |
| קטלוג מוצרים/שירותים, מדיה metadata וגלריה | Tenant | מסד העסק; bytes בשירות מדיה |
| תורים, חסימות, waitlist, CRM, פניות, לקוחות והעדפות תקשורת | Tenant | מסד העסק |
| ביקורות, Push subscriptions/consents, Google Calendar state/jobs | Tenant | מסד העסק |
| Communication Outbox ו־tenant quota counters | Tenant | מסד העסק |
| קובצי תמונות עצמם | External media | שירות מדיה עם מפתחות מבודדים לפי tenant |
| ספק SMS, Brevo email, Google Calendar, DNS/hosting | External services | ספק חיצוני; Registry/Tenant מחזיקים metadata מתאים |

כל קריאה/כתיבה לנתוני Tenant צריכה לפתור את ה־tenant assignment ולהתחבר לשרת ולמסד המתאימים. חיבור Registry ישיר אינו בהכרח בעיה: הוא נכון כאשר הנתון בבעלות הפלטפורמה. יש לבדוק כל query לפי בעלות הנתון ולא לפי שם הקובץ בלבד.

## 5. מה קיים בקוד הענף

- Migration 044: storage servers, physical targets, tenant assignments, default policy ו־operation snapshots.
- Storage resolver ו־pool routing לפי server + database; legacy Dedicated fallback נשמר.
- Runtime role `app_runtime`, בדיקות הרשאות, RLS postflight וחיבור probe בעת אתחול יעד.
- רישום שרתים ואתחול Shared דרך Super Admin; Dedicated provisioning בשרת הנבחר.
- Owner signup ו־Super Admin create מותאמים בנפרד למדיניות; Owner signup קורא גם את `default_shared_target_id`, ושני המסלולים מאמתים/נועלים מחדש את השרת והיעד לפני commit של ה־assignment. נוספו integration tests למסלול HTTP מאומת של Owner signup ב־Shared, כשל מוזרק אחרי יצירת שורת Tenant, rollback וניסיון חוזר מוצלח.
- Shared deletion מוחק שורות tenant בלבד; Dedicated deletion מכוון ליעד המדויק.
- Tenant schema migrations מקובצות לפי יעד פיזי; Shared migration אינה רצה פעם לכל עסק.
- תחזוקה ו־consumers כגון CRM cleanup, PII backfill, grants ו־Google Calendar sync משתמשים בפתרון target-aware.
- נוספה בדיקת אינטגרציה ל־Shared Communication Outbox→Relay→Worker וגם targeted Wakeup recovery: שני tenants באותו Shared DB, tenant שלישי על PostgreSQL cluster נפרד כאשר ה־endpoint מוגדר, בדיקות RLS תחת `app_runtime`, idempotency, Wakeup שמרים Outbox שלא עבר Relay מיידי, והכנה ל־`ready_for_provider` ללא dispatch לספק. בדיקת CI dual-cluster מחוברת ל־workflow אך עדיין לא עברה הרצה מאומתת. Generation fencing בזמן enqueue מקביל, backoff/retry אחרי כשל Wakeup ו־bounded batches עדיין דורשים failure-injection.
- source inventory נבדק עבור 86 קובצי TypeScript/JavaScript ב־`backend/src` וב־`backend/scripts`.
- סקריפט legacy `migrate-tenants-to-databases.ts` דורש opt-in מפורש `ALLOW_LEGACY_TENANT_DATABASE_MIGRATION=true`.
- PR 168 נשאר Draft ולא מוזג.

**חשוב:** source inventory אינו הוכחה שכל תהליך נבדק ב־runtime. בדיקות CI אחרונות היו queued/in progress בזמן עדכון זה; יש לעדכן סעיף זה לפי תוצאות ה־head הסופי ולא להניח הצלחה.

## 6A. החלטת מחיקה וסביבת בדיקות

- החלטת המשתמש מ־2026-12-28: לאמץ מחיקה מדורגת (Saga), לא להבטיח All-or-Nothing בין PostgreSQL ל־S3.
- התהליך: השעיית עסק → שמירת operation/target snapshot ו־manifest → מחיקת מדיה חיצונית → מחיקת נתוני Tenant/DB לפי Shared או Dedicated → השלמת Registry.
- בכל כשל אין לסמן מחיקה כהושלמה. משאירים בקשת מחיקה ומצב התאוששות שניתן לחדש בבטחה. נדרשות בדיקות failure injection בכל גבול שלב, retry/idempotency, consistency של assignment/Registry, והוכחה שמחיקת Shared אינה פוגעת בעסקים שכנים.
- לפני שילוב ב־Production חובה סביבת Staging מבודדת: Vercel project/environment ו־Railway backend נפרדים, Registry ו־Tenant PostgreSQL נפרדים, Shared ו־Dedicated test targets, bucket נפרד למדיה, secrets ודומיין נפרדים, ואינטגרציות חיצוניות sandbox/disabled. אסור ל־Staging להתחבר לנתוני/תורי/מדיה/יעדי לקוחות של Production.
- שער Staging: בדיקות הקמה/עדכון/מחיקה בכל המצבים, כולל מספר tenants באותו Shared DB, Dedicated באותו שרת, שרת נוסף, הרשמת Owner, יצירה ידנית בסופר אדמין, ברירות מחדל ו־override, RLS תחת app_runtime, כשל S3 ו־retry, Relay/Worker/Wakeup/cleanup. רק אחרי CI ירוק ו־Staging מלא אפשר להתחיל שלב Production נפרד ומאושר.

## 6. אבטחת מידע ובידוד

העקרונות שצריך לאמת:
- כל חיבור runtime לנתוני Tenant משתמש ב־`app_runtime`, לא ב־DB owner או superuser.
- `app_runtime` אינו SUPERUSER, אינו CREATEDB/CREATEROLE ואינו BYPASSRLS.
- RLS חייב לאכוף `tenant_id = app.current_tenant_id()` בכל טבלה tenant-scoped.
- כל transaction דרך `withTenant` חייב להגדיר tenant context באופן transaction-local, ולבצע commit/rollback לפני החזרת connection ל־pool.
- pools חייבים להיות מופרדים לפי זהות פיזית מלאה (server + database), לא database name בלבד.
- שאילתות Registry לא יכולות לשמש כמעקף להרשאות Tenant; נתונים tenant-owned לא צריכים להיות נגישים דרך Registry.
- Worker/cron חייב לפתור את assignment לפי tenant בזמן עיבוד; אין להסתמך על default policy.
- מחיקה/Move חייבות להשתמש ב־immutable operation snapshots, idempotency, locking, validation, ו־fail-closed behavior.
- URLs/credentials של שרתים לא נשלחים לדפדפן ולא נשמרים ב־Registry.
- Shared SQL smoke fixture בודק תחת `app_runtime` בידוד business/product וגם קריאה/עדכון/מחיקה/הוספה ב־`communication_outbox` עבור שני tenants באותו מסד, כולל מצב ללא tenant context. הרחבת Outbox נוספה כעת ועדיין ממתינה ל־CI; הרצת CI קודמת כיסתה את הגרסה הקודמת של fixture. `tenantRlsPostflight` בודק FORCE RLS ומדיניות בכל טבלאות `tenant_id`. עדיין נדרשות בדיקות API-level רחבות יותר של לקוח, בעל עסק, מדיה, Push, תורים ו־workers.

קיימים בענף role setup, role audit helpers ו־RLS postflight. **לא בוצע** live `npm run audit:db-roles` או read-only preflight לכל מסדי Production. אין להסיק מכך שההרשאות בפועל ב־Railway כבר תקינות. בדיקות Production דורשות אישור מפורש.

## 7. תהליכים שחייבים להיבדק מקצה לקצה

יש לעבור על כל שורה ולציין workflow, test name, environment ותוצאה:
1. Owner signup: Shared ו־Dedicated, כשל בהקמה, rollback, retry, duplicate signup.
2. Super Admin create: explicit override, inherit default, invalid server/target, partial failure.
3. Update business: פרופיל, דומיין, סטטוס, owner association, subscriptions, permissions; Registry/Tenant reconciliation.
4. Delete business: approval, backup attestation, Shared/Dedicated, retry, FK failure, target unavailable.
5. Customer storefront: page load, catalog, services/products, booking, waitlist, reviews, push consent, language switcher, accessibility/legal docs.
6. Business management: settings, hours, design, gallery/media, products/services, calendar, appointments, waitlist, CRM, leads, reviews, push and Google Calendar.
7. Super Admin: businesses, accounts, permissions, subscriptions, central queue, provider routes, quotas/inventory, domain mapping, audit, legal/platform content.
8. Messaging: Outbox, central queue, Relay, provider dispatch, worker, wake-up, retries, latest-wins, expiry, provider response accounting and failure recovery.
9. Email: business verification, owner communications, localized templates and retry behavior.
10. Scheduled jobs: cleanup, retention, PII index backfill, media cleanup, activity aggregation, calendar sync, push recovery and any cron/scheduled runner.
11. Tenant migrations: every physical Dedicated DB and each physical Shared DB exactly once; idempotency, lock release, partial failure and schema version.
12. Existing business Move: Shared↔Dedicated and server↔server, only after a dedicated implementation and isolated tests.

## 8. פתוחים וחסמי הפעלה

- Business deletion spans PostgreSQL and external media storage and is a retryable saga, not an atomic cross-system transaction: the business is suspended, a manifest/snapshot is persisted, media objects are removed before tenant DB deletion, and failures remain retryable. Partial S3 deletion can leave some media removed while tenant DB remains suspended. This behavior requires failure-injection coverage and explicit product acceptance; do not claim all-or-nothing rollback.
- Actual Railway service commands/cron schedules/wake settings are external deployment configuration and have not been verified against the correct Production project in this branch review.
- Existing-business Move is documented as a contract but not implemented.
- בדיקות HTTP Shared owner signup, rollback/retry ובדיקת Owner Dedicated בשרת משני נוספו לקוד. הן עדיין ממתינות ל־CI; אין לסמן אותן כמאומתות עד שה־workflow מסתיים בהצלחה.
- CI for final branch head must finish; failures must be fixed and rerun.
- Multi-target Outbox→Relay→Worker preparation, duplicate-suppression and successful targeted Wakeup recovery source tests have now been added; their CI result is pending. Wakeup generation fencing and failure/backoff retry, CRM cleanup, Google Calendar sync, Push Recovery, email and real-provider callback/settlement failure-injection remain open. Provider dispatch is intentionally skipped in the new Shared fixture; no external SMS is sent.
- Cross-tenant negative tests under actual `app_runtime` must be comprehensive.
- Live role audit and per-tenant read-only preflight are Production gates requiring user authorization.
- The second database in the same Railway project/service is only a logical DB boundary; it does not prove independent server/compute/failure isolation.
- No Production migration, reassignment, deletion, Move, storage change or merge is authorized by this review document.

## 9. שאלות ממוקדות לבודק החיצוני

1. האם יש מסלול API, background worker, scheduled job או script שניגש לנתוני Tenant ישירות דרך Registry/primary או משתמש ב־default במקום assignment קיים?
2. האם יש race או TOCTOU בין שינוי ברירת המחדל לבין provisioning? האם כל operation snapshot בלתי משתנה ומכובד בכל retry?
3. האם יש נקודת דליפת נתונים בין tenants ב־Shared, כולל joins, FK, uniqueness, search, counts, media keys, push, waitlist, communication queues ו־logs?
4. האם RLS, grants ו־`app_runtime` באמת מגבילים את כל הטבלאות וה־views, והאם יש SECURITY DEFINER functions מסוכנות?
5. האם מחיקה Shared/Dedicated בטוחה בכל שלב כשל, והאם assignment/Registry נשארים עקביים?
6. האם מיגרציות Shared רצות פעם אחת לכל DB פיזי, עם locking, idempotency ו־failure recovery?
7. האם Relay/Worker/Wakeup/cleanup/email/calendar/push שומרים על היעד הנכון גם אחרי שינוי policy או בזמן כשל?
8. האם חסרים בדיקות אינטגרציה או failure injection לפני שמתחילים Move?
9. האם יש קוד legacy מת, fallback מסוכן, feature flag חסר או migration שלא תואמת את הסכימה הקיימת?
10. האם יש סיכון אבטחה/פרטיות נוסף שלא מופיע במסמך?

בכל ממצא יש לציין קובץ/פונקציה, תרחיש שחזור, חומרה, האם קיים ב־main או רק בענף, והצעת תיקון ממוקדת. אין להציע שינוי שמוחק או מעביר נתוני Production ללא תוכנית ואישור.

## 10. כלל בטיחות

מסמך זה אינו אישור למיזוג או לפעולה חיה. PR 168 נשאר Draft. אין להריץ migrations, role audit, preflight, שינויי אחסון או פעולות מחיקה/העברה ב־Production בלי אישור מפורש מהמשתמש.


## Communication Worker / Relay / Wakeup routing in Shared and Dedicated storage (2026-12-28)

### Verified implementation flow

1. **Runner service (crmCommunicationRunner.ts / communicationRunner.ts)** is the scheduler/orchestrator, not a tenant-data worker. It connects only to the central Registry using APP_DATABASE_URL, performs indexed read-only preflight checks against the central dispatch queue / wakeup table / relay state, and calls the API's internal HTTPS endpoints with COMMUNICATION_RECOVERY_TOKEN. It does not open tenant databases and does not read message bodies or recipient details.
2. **API internal endpoints (routes/communicationRecovery.ts)** invoke the actual in-process tasks: runCommunicationWorker, runCommunicationRelayWakeups, and the optional runCommunicationRelay safety sweep. These endpoints require the internal bearer token and return 404 for unauthorized requests.
3. **Communication Worker (communicationQueue.ts)** claims jobs from public.platform_communication_dispatch_queue in the central Registry. Each job carries tenant_id and communication_id. When it reads or updates the authoritative tenant Outbox, it calls withTenant(tenant_id, ...); it does not choose a database from a fixed primary URL.
4. **Tenant routing (db.ts + storageTargetResolver.ts)** resolves the normalized assignment to server_id + database_name, chooses that server's runtime URL, and caches pools by physical target (server_id:database_name). Thus businesses A and B on the same Shared target reuse the physical pool, but each withTenant call starts a transaction and sets app.current_tenant transaction-locally. RLS then scopes all tenant-owned rows to that tenant. A business on another server resolves to that server's Shared or Dedicated target through the same path.
5. **Normal Outbox Relay (dispatchCommunicationOutboxAfterCommit)** runs immediately after the business transaction commits. It reads the tenant-local communication_outbox through withTenant, inserts only a central queue reference (tenant ID, communication ID, channel/event metadata, priority/quota units and availability time), then marks the tenant Outbox row queued. The insert is idempotent on (tenant_id, communication_id). Message body and recipient PII remain in the tenant database.
6. **Targeted Relay Wakeup** is a central Registry row keyed by tenant ID and generation. It contains routing/retry metadata, not message content. The scheduler checks due wakeups every 30 minutes by default; the API claims a bounded batch with leases, resolves each tenant through withTenant, reconciles queue/Outbox state, and relays up to 100 rows per tenant. A new generation prevents an older worker from deleting a newer wakeup. Failures are rescheduled with bounded backoff; a full batch leaves the wakeup eligible for another pass.
7. **Timing and fallback:** the communication Worker preflight runs every 10 minutes by default; targeted Wakeup preflight every 30 minutes. Normal Outbox Relay and Worker nudges happen immediately after commit. The 30-minute Wakeup interval is recovery for a failed/deferred relay, not the normal message-delivery schedule. The full safety sweep is disabled by default (COMMUNICATION_RELAY_SWEEP_ENABLED=false); if enabled, it rotates through bounded tenant batches. Do not enable it merely to make Shared work.
8. **Other server/runtime processes:** the API process must have the runtime URL env vars for every enabled storage server that it can route to. A separately run tenant-aware maintenance script (for example process-communication-relay.ts or process-push-outbox.ts) also needs those runtime env vars. The standalone CRM/communication Runner itself needs the Registry URL and API/token settings only; it does not need each tenant server's password because it never opens tenant pools.

### Shared-specific implication

There is no per-business Worker, Relay service, or Wakeup table inside each Shared database. The central Registry coordinates all tenants; tenant-specific operations are routed dynamically. Two tenants on one Shared database use the same physical pool but separate transaction-local tenant contexts and RLS. Tenants on different storage servers use the same worker code and differ only in the resolved server/database assignment.

### Coverage gap — must be closed before Shared storage sign-off

Source inspection confirms the routing calls above. The Shared SQL fixture now directly checks communication_outbox RLS isolation for two tenants on one physical database, but the existing communicationQueue.integration.ts and communicationRunner.test.ts do not prove the complete Worker → tenant Outbox → central queue → Wakeup recovery path with two tenants sharing one physical database and a second Shared target on another server. The Shared provisioning integration test does not currently exercise communication Outbox/Worker behavior. Add an integration test using the existing storage resolver and real PostgreSQL test fixtures (provider adapter stubbed; no external SMS send) that proves:

- two tenants on one Shared target can relay and process their own messages without cross-tenant reads/updates;
- one tenant on a second server/Shared target is resolved correctly by the same Worker;
- a failed post-commit Relay creates a central Wakeup, then targeted Wakeup recovers the correct tenant only;
- duplicate Relay/Wakeup retries are idempotent, generation fencing preserves concurrent wakeups, and >25 / >100 pending rows are drained in bounded follow-up batches;
- tenant database unavailability keeps the central job recoverable and does not mark the Outbox terminal while its state is unknown;
- The SQL fixture now verifies cross-tenant Outbox reads and writes are denied at the app_runtime/RLS boundary; the end-to-end API test must additionally prove that privileged Super Admin detail reads remain tenant-scoped.

Do not create a second communication worker or a second relay implementation. Extend the existing communication queue/outbox tests and Shared storage integration harness. This is a test-coverage gap, not evidence of a confirmed routing defect. CI is still pending; no live Staging or Production validation has been performed.

### Business synchronization and deletion follow-up (2026-12-29)

- Owner profile writes use `PATCH /business` in `backend/src/routes/manage.ts`; the tenant-side read/lock/update is routed through `withTenant`, then the full desired profile is mirrored into Registry. The Super Admin status route and recovery retry use the normalized persisted tenant target.
- The old recovery inventory view from migration 043 checked only legacy `app.tenant_databases` and the Registry server's local `pg_database`. Migration 045 now replaces it with a normalized assignment/target/server view. The view reports Registry readiness and explicitly does not claim physical database existence on a remote server. Super Admin recovery UI now displays server, target, mode and readiness state.
- The business-sync runbook was rewritten for Shared/Dedicated and multiple servers. Business-sync operations still resolve the current persisted assignment on retry and do not store their own physical target snapshot; do not retry while a storage move is in progress.
- The deletion route uses the persisted placement and correct target server, keeps Shared databases intact while deleting only the tenant's rows, and drops only the assigned Dedicated database. It persists the immutable target snapshot and media manifest before Google OAuth revocation, external media removal, or tenant/DB cleanup; retry reuses that frozen manifest.
- The media manifest was previously only in mutable `business_deletion_requests.storage_keys`. The route now also freezes it inside immutable `app.storage_operations.target_snapshot.media_manifest`; retry reuses that exact manifest and refuses to expand it. Migration 046 adds a NOT VALID check that requires the array for new delete operations while leaving legacy rows for explicit reconciliation.
- The owner/profile, status, domain, profile-retry, missing-mapping and Dedicated primary deletion paths are present in `test:platform-integration`. `test:shared-storage-integration` also covers deleting one Shared tenant while preserving another tenant in the same Shared database and keeping the target ready, plus Dedicated deletion through a secondary logical server ID. The secondary URL is aliased to the same physical PostgreSQL endpoint in this fixture, so it is not proof of a physically separate second server. Shared/secondary-server business-sync recovery, explicit injected sync failures, retry of status/domain, lease expiry/contention, partial-media failure and Registry-finalization failure after Shared row deletion remain to be tested.
- Migrations 045/046, their fixtures, migration-runner registration and disposable workflow steps have been added to the branch. They have not been executed yet because the relevant GitHub Actions runs remain queued. No Production migrations, moves, deletions, or data changes were performed.

This follow-up does not close Shared storage sign-off. CI and isolated Staging must still validate the new recovery inventory and immutable deletion manifest, and the previously listed communication Worker/Relay cross-target integration coverage remains open.

### Follow-up review — deletion operator visibility and complete seller-profile entrypoints (2026-12-29)

- Seller business profile/config writes from `BusinessPanel`, `DesignPanel`, `GalleryPanel`, `LegalPanel` and `HoursPanel` all use the same `PATCH /business` route. The route's durable business-profile sync ledger and target-aware `withTenant` path are therefore the single seller profile write path. No additional Super Admin profile-edit route was found; status, subscription, owner verification, domain and deletion operations remain distinct platform workflows.
- The deletion request and storage operation records already retain the business identity, storage operation ID, immutable target snapshot and media manifest after business removal. However, the current `GET /deletion-requests` returns only pending/approved rows and omits operation metadata; the Super Admin UI has no completed-history or failed-operation detail view. A failed saga attempt remains an approved request but is shown as if it were awaiting its first execution.
- The deletion confirmation UI still hard-codes a Railway Dedicated backup instruction. It must become target-aware for Shared/Dedicated and registered server/provider while preserving the explicit manual backup-attestation gate.
- Current Dedicated and Shared deletion integration tests do not create `media_assets` or storage keys and do not mock object removal. The manifest immutability assertion can pass with an empty array. Add a non-empty tenant media fixture including variants and inject partial object-removal and post-OAuth failures before considering deletion saga fully verified.
- Owner self-service `POST /deletion-request` in `routes/auth.ts` creates only a Registry request; it does not choose a storage target or perform suspension/deletion. Super Admin approval suspends the Registry business; execution is separate.

These are implementation/test gaps, not reasons to change the approved deletion saga order. Keep the communication implementation plan unchanged until the authorized post-Production documentation phase. No Production action was taken.


### Super Admin deletion history and retry evidence — 2026-12-29

The branch now adds an operational view over the deletion evidence already retained by the Registry:
- The deletion-list API returns recent active and terminal requests, and joins the storage operation snapshot so completed requests remain target-identifiable after the business row/tenant ID is removed.
- Super Admin sees operation ID/status/error, Shared/Dedicated mode, server/database/target, media manifest count, backup attestation and review/completion timestamps. Failed saga attempts remain visible as failed operations under an approved request.
- The backup confirmation is target-aware and explicitly treats backup creation/readability/restore verification as an operator attestation; the application does not claim to create or technically verify backups.
- Integration coverage was added for target projection before deletion, completed history after `tenant_id = NULL`, a non-empty media manifest including the generated OG variant, partial object-removal failure followed by retry with the exact frozen manifest, and retry after Google OAuth revocation.
- The tests have not yet been run in CI. This work does not change saga ordering, backup gate, Production state, Safety Sweep, or the communication implementation plan.

Remaining: business-sync failure/retry matrix, physical multi-target communication integration, isolated Staging acceptance, and final CI verification. PR #168 remains Draft/open/unmerged.


### Business Sync failure/recovery tests added — 2026-12-29

Integration tests now inject PostgreSQL trigger failures across all three sync operation families:
- profile: Registry mirror fails after Tenant write; assert durable Tenant value, rolled-back Registry, needs_attention operation, and successful retry;
- status: Tenant update fails after Registry is suspended; assert routing remains disabled and retry converges both stores;
- domain: Tenant mirror insert fails after Registry domain insert; assert partial state and retry convergence;
- lease: live running lease blocks concurrent retry (409), expired lease can be reclaimed.

Test hooks are cleaned up after each scenario and in the enclosing finally block. Source is updated but CI has not run these tests yet. Current failure injection uses the Dedicated primary integration fixture only; Shared and physically separate secondary coverage remain open. No Production, migration, reassignment, Safety Sweep or Staging changes.

- Follow-up: domain deletion is also failure-injected. The Tenant DELETE fails after Registry routing removal; the test checks the partial state and successful idempotent retry. This source addition has not yet run in CI.


### Follow-up — Communication Relay / Worker routing source review (2026-12-29)

- Source inspection traced Tenant Outbox Relay, full Safety Sweep enumeration, targeted Registry Wakeups, central Worker preparation and provider dispatch. Tenant reads/writes use `withTenant(tenantId)`; Registry owns dispatch references, leases and wakeup metadata. The resolver selects the persisted server/database assignment, establishes transaction-local tenant context and fails closed for invalid/unready explicit assignments.
- Full Safety Sweep is bounded (50 tenants per batch, up to 10 tenants concurrently); targeted Wakeups use generation/lease protection and bounded retry. Relay inserts an idempotent central reference before marking the Tenant Outbox row queued.
- This is **source-inspected only**, not runtime proof. `communicationQueue.integration.ts` exercises central Registry queue/inventory behavior but does not test multi-target tenant Relay/Worker. The Shared provisioning fixture maps its logical primary and secondary server URL variables to the same physical PostgreSQL endpoint; it cannot prove physical multi-server separation.
- Still required: two businesses on one Shared DB with isolated Outbox/queue lifecycle; a third tenant on a physically distinct secondary PostgreSQL server; Relay/Worker/Wakeup/Safety Sweep recovery and failure isolation across those targets. Do not alias URLs and call it physical separation.
- Safety Sweep remains disabled by default. The documented distinction between Runner flag and direct authenticated internal route remains unresolved; no setting, schedule or route behavior was changed. No Production, migration, tenant assignment, Staging infrastructure or communication implementation plan change was made.
- No communication multi-target tests were run or added in this pass. CI remains pending/queued; do not treat source inspection as a passing test.


### Super Admin communication queue diagnostics — source trace (2026-12-29)

- Registry remains the source for central queue rows and inventory ledger. For tenant Outbox-only rows and detail views, admin.ts resolves the tenant connection through getTenantAdminConnectionString, which validates the persisted assignment and calls adminConnectionStringForTarget(serverId, databaseName, ...).
- Outbox queries are constrained by both tenant ID and communication ID (or the selected tenant's central ID set); decrypted recipient/message PII uses the tenant ID as crypto context, while encrypted fields are excluded from the response projection.
- This closes the source-level primary-server assumption for queue diagnostics, but is not integration proof. Shared two-tenant and physically distinct secondary tests must still cover list/detail and retry/reconcile.


### Manual communication retry recovery — 2026-12-29

- Found and corrected a cross-database gap in both Super Admin retry routes: the Tenant Outbox was reopened before the Registry queue row was changed, so a crash between commits could strand a pending Tenant intent behind a failed central row.
- Both single-message and batch retry now persist a per-message `processing` lease (`manual-retry:<uuid>`, five minutes) in Registry before touching the Tenant Outbox. They release the row to `pending` only after the Tenant intent is reopened. Definite non-reopenable rows return to `failed`; ambiguous failures keep the lease for ordinary Worker recovery.
- Added a PostgreSQL failure-injection scenario to `platformAuth.integration.ts`: fail Registry finalization after Tenant reopen, assert the lease and Outbox state, expire the lease, then recover through Worker to `ready_for_provider` without provider dispatch. Test source is not yet CI/runtime verified. Batch route still needs its own equivalent failure-injection case.
- This closes a source-level recovery gap for manual retry, not the broader multi-target acceptance. Still required: two Shared tenants, one physically distinct secondary PostgreSQL target, Worker/Relay/Wakeup/Safety Sweep isolation, batch retry failure injection and Super Admin queue detail/reconcile across targets. Safety Sweep remains disabled; no Production or Staging changes were made.


### Retry attempt-budget recovery guard (2026-12-29)

- Manual retry lease acquisition now resets the Worker attempt budget before a possible crash handoff. Otherwise a previously exhausted attempt count could cause the Worker to terminalize a reopened Tenant Outbox row instead of preparing it.
- A definite non-reopenable result restores the previous attempt count; the single-message path also restores its capacity-attempt counter. Batch success increments the capacity retry counter and clears `completed_at`.
- The failure-injection test now seeds `attempt_count=4` and asserts it is reset while the central manual lease is held. Still source-only; CI/runtime execution pending.


### Batch retry failure injection (2026-12-29)

`platformAuth.integration.ts` now injects a central Registry finalization failure for both the single-message retry and the batch transient-retry route. Each route must leave the Tenant Outbox reopened and a unique `manual-retry:` lease in Registry; after lease expiry, ordinary Worker processing must bring both rows to `ready_for_provider` with `provider_status=NULL`. The test skips provider dispatch. Not yet executed.


### Provider webhook and settlement routing — source trace (2026-12-29)

- Vibrate callbacks resolve the run ID in Registry, then persist provider events and quota evidence in the selected Tenant Outbox via `withTenant(tenantId)`. Tenant event ledger deduplicates callbacks; Registry mirrors and provider inventory settlements are separate recoverable operations, with tenant-keyed Relay Wakeup attempted after mirror/settlement failure.
- No primary-server assumption was found in this path. Real webhook delivery, secondary-target callback execution and settlement recovery remain untested; existing integration does not send a real provider request.


### Communication Outbox RLS provenance (2026-12-29)

- Actual migration source confirms `tenant-025` enables/forces RLS on `sms_outbox` with `tenant_isolation` for `app_runtime` (`USING` + `WITH CHECK` on `app.current_tenant_id()`), and `tenant-026` renames the same relation to `communication_outbox`, preserving the policy. Later provider migrations do not remove it.
- `tenantRlsPostflight.ts` checks the renamed table/policy; the Shared RLS fixture tests tenant A/B isolation and no-context fail-closed behavior. Source/fixture verified; current-branch CI execution remains pending.


### Communication producer entrypoints — source trace (2026-12-29)

- Public booking (`routes/public.ts`), seller appointment flows (`routes/appointments.ts`), waitlist rejection (`routes/waitlist.ts`) and reminder scheduling all create Outbox intents in tenant context. Post-commit dispatch routes through the common `dispatchCommunicationOutboxAfterCommit(tenantId)` helper; cancellation/supersession also routes through tenant-scoped helpers.
- This closes the producer-side source inventory, but not HTTP acceptance on Shared/secondary physical targets. All such entrypoint tests remain required in isolated integration/Staging acceptance.


### Shared communication multi-target integration source added (2026-12-29)

- `sharedStorageProvisioning.integration.ts` now creates two businesses on one primary Shared target, writes isolated appointment/Outbox intents, runs Relay, and runs Worker preparation through `ready_for_provider` with provider dispatch skipped. It asserts each tenant sees only its own Outbox row and each central queue row is completed with no provider status.
- Optional `STORAGE_INTEGRATION_SECONDARY_DATABASE_URL` enables a third Shared business on a distinct PostgreSQL cluster. The test compares `pg_control_system().system_identifier` to reject a primary-cluster alias. Optional primary/secondary runtime URLs assert `current_user = app_runtime`.
- This does not create Staging infrastructure. Without the optional secondary endpoint the third-business physical-cluster branch does not run; without runtime-role URLs the fixture uses its admin URL fallback and does not prove RLS. Test source has not run yet; CI is pending.


### Dual-cluster CI wiring (2026-12-29)

- `business-lifecycle-integration.yml` now starts a second disposable PostgreSQL 16 cluster and supplies its admin endpoint plus explicit `app_runtime` URLs for both clusters to the Shared provisioning/communication integration test. The test compares PostgreSQL system identifiers and checks runtime identity on each target.
- The workflow path filters now include `sharedStorageProvisioning.integration.ts`. This is ephemeral CI-only infrastructure, not Staging/Production. The new run must complete before acceptance is marked passed.


### Shared communication fixture cleanup (2026-12-29)

- After Worker preparation assertions, the integration fixture expires its provider-free test messages and releases business/provider inventory reservations before running the Shared-business deletion saga. This avoids leaving test-only unsettled reservations that should correctly block deletion. No provider dispatch is made.
- The cleanup call now resolves the central dispatch-queue row IDs by `communication_id` before calling `expireStaleProviderReadyMessages`; that function's forced-ID parameter is keyed to queue-row `id`, not tenant Outbox `communication_id`. The assertion checks one completed central row per test communication. This corrects a test-fixture identifier mismatch, not production queue behavior.


### Multi-target duplicate suppression (2026-12-29)

- The Shared integration fixture now repeats Relay and Worker after successful preparation and asserts zero additional relay rows and zero repeated `ready_for_provider` transitions for the same communication IDs.


### Manual retry provider route reset (2026-12-29)

- Both retry lease acquisitions clear stale provider account and reservation-reference fields after confirming there are zero reserved inventory units and no provider response/run ID. This ensures recovery selects the current channel route. The integration fixture seeds stale account/key values and asserts they are cleared under both single and batch leases.


### Background worker/maintenance source review (2026-12-29)

- CRM cleanup resolves normalized storage assignments via `resolveReadyStorageAssignment`, validates all targets before deletion, and runs tenant-scoped work per business; legacy fallback is restricted to primary Dedicated.
- Google Calendar sync and Push Recovery enumerate Registry tenants but process tenant-owned data through `withTenant`. Communication Runner remains Registry/API-only; Relay/Worker own tenant access.
- These paths are source-reviewed, not physically multi-target integration-tested. Staging acceptance still needs CRM cleanup, Calendar sync and Push Recovery on the secondary target, in addition to the Shared communication scenario. No scheduled job or Production configuration was changed.


### Targeted Wakeup multi-target source coverage (2026-12-29)

- The Shared integration test now leaves one pending Tenant Outbox intent per participating tenant unrelayed, writes central tenant-keyed Wakeup records, and executes the actual targeted Wakeup processor on the primary Shared DB and optional physically distinct secondary cluster.
- It checks claimed/relayed counts, completed central references, Tenant Outbox `ready_for_provider`, null provider status, and cleared Wakeup rows. A final provider-free Worker pass accounts for concurrent Wakeup processing with a single-flight Worker.
- An optional `skipProviderDispatch` argument was added to `runCommunicationRelayWakeups` for deterministic provider-free integration tests; default production behavior is unchanged. No real SMS/provider dispatch occurs.
- The cleanup fixture includes both directly relayed and Wakeup-recovered messages and uses central queue row IDs for expiry/reservation release.
- Source only; CI remains queued. Concurrent generation fencing, Wakeup failure/backoff retry, and bounded-batch continuation remain open.


### Latest code / CI checkpoint (2026-12-29)

- Latest code/test commit: `d0d28caaaba72f021922a83fa95526cfe9ecdf0e`; 12 pull_request workflows are currently `queued` with no conclusions. Automated verification is pending, not passed.
- Added source coverage includes Shared Outbox→Relay→Worker, duplicate suppression, targeted Wakeup recovery across primary and optional physically distinct secondary Shared targets, and provider-free reservation cleanup. Wakeup generation fencing and failure/backoff injection, maintenance-job secondary acceptance, and existing-business Move remain open.
- PR #168 remains Draft/open/unmerged. No Production or Staging environment changes and no external provider calls were made.

### Wakeup failure and backoff test — 2026-12-29

- Added an integration fixture that injects a Registry dispatch-queue insert failure for one test tenant. It checks that Wakeup retains the pending Outbox intent, releases its lease and schedules a deferred retry with an error code.
- After removing the test trigger, the fixture makes the Wakeup due, retries, and checks provider-free recovery to `ready_for_provider`. The recovered message is included in reservation cleanup.
- Source only; CI has not completed. Concurrent generation fencing and bounded-batch continuation still need dedicated tests. No real provider dispatch is performed.

### Wakeup generation fencing — integration source checkpoint

- Added a deterministic test-only Registry trigger that simulates a newer Wakeup generation arriving after claim, during central queue insertion. It checks that completion of the older generation preserves the newer row, releases the lease, and leaves it due.
- A second Wakeup pass must clear the newer generation without relaying a duplicate; the Outbox must reach provider-free `ready_for_provider`, and its reservation is included in cleanup.
- This simulates the generation change at the relevant boundary; it is not a real concurrent-load test. The bounded-batch continuation test remains open.
- Source only, pending CI. No provider dispatch or Production changes.


## 2026-12-31 — Review checkpoint after CI repair

- Reconciliation check: `main` is four commits ahead. Most intervening work is legal-document and global accessibility work. The overlapping files are `backend/package.json`, `docs/BTIME_CURRENT_BEHAVIOR_AND_DECISIONS.md`, and `web/app/platform-admin/page.tsx`; no blind branch merge was performed. Preserve both sets of changes during the later merge/rebase.
- Fixed the Registry deletion fixture to include an empty immutable `media_manifest`; configured the legacy Dedicated resolver test with test-only `NODE_ENV=test`; removed the truncated duplicate portion of `platformAuth.integration.ts`; repaired its test block boundaries; and extracted the business-sync recovery scenario into a helper.
- The production backend TypeScript build now compiles `src` and `scripts` only. The large integration harness remains covered by its dedicated runtime `tsx --test` workflow, but is not statically type-checked by the production build. Refactor the harness into smaller modules before restoring static test type-checking.
- Dedicated provisioning now checks for a database name before issuing CREATE DATABASE / GRANT. Backend Build and `npm test` passed on commit `d00c01e571bc59046243c640ad122f4bcc26b69a`.
- The provisioning/deletion lifecycle workflow for that commit is still in progress at this checkpoint; it has completed migration serialization, disposable Registry setup, and fair communication-queue lease tests, and is executing the end-to-end lifecycle scenario. Shared-target provisioning/override assertions are queued after it. No pass claim is made yet.
- The full PR matrix is not yet refreshed against the latest branch head. Registry migration fixture, CRM/Push/Appointment migration checks, Shared RLS and all other PR-only checks remain open until fresh results are available.
- No Production or Staging changes, live migrations, tenant moves, credential changes, or provider dispatch occurred.


## 2026-12-31 — Shared/Dedicated deletion verification completed

- The deletion lifecycle is now verified by CI on code SHA `6b89203e13d0adcd9dc4d78c4e5b8f1efc07563f`.
- Backend Build run `53038188350` passed, including dependency install, audit, backend build and `npm test`.
- Business provisioning and deletion integration run `53038188354` passed end-to-end. Its completed jobs include Registry/migration setup, communication queue recovery, platform account lifecycle, and Shared target provisioning/storage overrides.
- Dedicated coverage includes primary and secondary storage placement, missing-database-without-snapshot rejection, partial media failure/retry, immutable snapshot use when the original target is disabled/unready, and Registry-finalization failure/retry.
- Shared coverage includes tenant-scoped transactional cleanup, rollback after an injected mid-cleanup failure, rejection of target/schema drift, retry against the original immutable snapshot after moving the platform default away from the disabled server, preservation of neighboring businesses in the same Shared DB, and Registry-finalization failure/retry after tenant rows have been removed.
- Shared communication fixture coverage also passed: per-tenant Outbox isolation, Relay/Worker, physically distinct secondary PostgreSQL cluster, targeted Wakeup recovery, failure/backoff and generation fencing. Provider dispatch was skipped; no real SMS was sent.
- Several failures during this work were test-fixture defects (missing SQL trigger functions/delimiters, querying the wrong PostgreSQL cluster, wrong shared anchor column, stale backup-reference expectation, fixed overlapping appointment times). The only product-path adjustment was deletion-history projection for legacy Dedicated assignments, so older businesses show their original Dedicated/primary target. The CI run passed after these corrections.
- `docs/BUSINESS_DELETION_LIFECYCLE.md` now records the detailed matrix and evidence. Code-level deletion verification is complete; actual Production deletion remains blocked on real backup/restore verification, real S3 Staging acceptance, and confirmation of each target server's availability and secrets.
- PR #168 remains open/unmerged. No Production/Staging changes, live migrations, tenant moves, credential changes, or provider dispatch occurred. Do not merge or deploy without the user's explicit approval.


## 2026-12-31 — Registry migration 047 registration and CI correction

- A fresh migration smoke run exposed that `047_platform_channel_entitlement_lookup.sql` existed but was missing from the explicit `migrate-platform-registry.ts` migration list and from the disposable Registry smoke workflow. The following integration step therefore could not find `app.has_tenant_channel_entitlement(uuid,text)`.
- Registered migration 047 in the controlled Registry migration runner. The Registry smoke workflow now includes migration 047 in its path filter, applies it after 046, and reapplies it to verify idempotence. The manual migration workflow uses the same runner; no startup/prestart migration was introduced.
- Updated `database-migrations/README.md` to document the full Registry migration chain through 047 and its purpose: least-privilege SECURITY DEFINER lookups for tenant channel entitlements and effective communication limits.
- **Registry migration smoke run `53040278693` passed** on the updated branch checkpoint, confirming the migration and its following account/platform integration step now complete.
- The S3 unit-test fixture was also isolated from application environment validation by setting harmless local test URLs before dynamically importing `storage.ts`. Backend unit tests passed; no database or S3 network connection is opened by those unit tests.
- The Validate workflow now skips only the external read-only Registry comparison when `LEGAL_REGISTRY_READONLY_DATABASE_URL` is not configured. Local canonical legal-document validation and normalization tests remain mandatory. No new secret or database permission was created.
- The complete PR workflow matrix is being rerun on the current head. No Production/Staging migration, secret change, live Registry connection or tenant assignment change was performed.


## 2026-12-31 — Full post-sync PR verification passed

- Verified branch head: `3f85e284ced43841684d8d3fbd0dd05901884e20`; PR #168 compares against current `main` with `behind_by=0`, `mergeable=true`, and remains Draft/open/unmerged.
- **All 12 PR workflows passed (12/12, no failures or pending runs):**
  - Backend Build `53040545209`
  - Validate — backend tests/build and web lint/build `53040544951`
  - Web build and lint `53040545000`
  - Business provisioning and deletion integration `53040545002`
  - Platform Registry migration smoke (including migration 047 and account/platform API integration) `53040544932`
  - Shared tenant RLS isolation `53040545057`
  - Database role boundaries `53040545011`
  - CRM PostgreSQL integration `53040545005`
  - Tenant communication migration `53040545018`
  - Tenant appointment-buffer migration `53040544962`
  - Tenant Web Push migration `53040544972`
  - Frontend accessibility/axe scan `53040544952`
- The lifecycle integration completed both the end-to-end provisioning/deletion scenarios and the Shared target provisioning/Super Admin storage override scenarios. The accessibility scan completed successfully for the configured public, customer, seller and platform routes.
- The mandatory local legal-document validation and normalization tests passed. The optional external read-only Registry comparison was skipped because its secret is not configured; no DB credential was requested or added.
- This is CI verification only. No Production/Staging deployment, live migration, existing-tenant move, provider dispatch, or Safety Sweep activation occurred. Production backup/restore and real S3 acceptance remain separate operational gates.
