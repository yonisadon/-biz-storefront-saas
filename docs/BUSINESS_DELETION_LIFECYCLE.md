# BTime — Business Deletion Lifecycle

עודכן: 31.12.2026  
ענף: `implementation/shared-storage-mvp`  
PR: [#168](https://github.com/yonisadon/-biz-storefront-saas/pull/168)

## 1. מטרת המסמך וגבולות

המסמך מתאר את מחיקת העסק ב־BTime בשני מצבי האחסון: **Shared DB** ו־**Dedicated DB**, כולל סדר הפעולות, נקודות הכשל, מצב הנתונים לאחר כשל, והתנהגות ניסיון חוזר.

המחיקה היא Saga מדורגת בין Registry, מסד העסק/Shared, Google Calendar ואחסון המדיה. אין טרנזקציה אטומית אחת שמכסה את כל השירותים. לכן המערכת אינה מנסה לבצע rollback למדיה שכבר נמחקה; היא שומרת צילום מצב בלתי־משתנה ומאפשרת להשלים את המחיקה בבטחה.

העבודה במסמך ובענף היא שינויי קוד ובדיקות בלבד. אין כאן אישור למחיקת עסק אמיתי, להרצת Migration ב־Production, לשינוי שיוך עסק קיים או למיזוג ל־`main`.

## 2. כללי בטיחות שאינם ניתנים לעקיפה

1. בקשת מחיקה עוברת אישור Super Admin. באישור העסק מושעה כדי למנוע פעילות עסקית רגילה בזמן ההמתנה למחיקה.
2. ביצוע המחיקה דורש הצהרת מפעיל מפורשת על גיבוי שנוצר ושיכולת השחזור/הקריאות שלו אומתה, יחד עם מזהה/אסמכתת גיבוי. ה־API שומר את ההצהרה והאסמכתה; הוא **אינו יוצר את הגיבוי ואינו מאמת בעצמו Restore**.
3. לא מוחקים נתונים או קובצי מדיה לפני שנשמרו ב־Registry צילום מצב בלתי־משתנה של יעד האחסון ורשימת המדיה המלאה.
4. אין מוחקים עסק כשיש הודעות, תוצאות ספק או שריונות מלאי שטרם הוכרעו. המערכת עוצרת; היא אינה מבטלת או משחררת אותם אוטומטית.
5. Shared: מוחקים רק שורות ששייכות ל־tenant שנמחק. לעולם לא מבצעים `DROP DATABASE` למסד Shared.
6. Dedicated: מוחקים רק את המסד ששמו אומת מול מזהה העסק ושנרשם בצילום המצב.
7. אין מסמנים בקשת מחיקה כ־`completed` לפני שכל שלבי המדיה, הנתונים וה־Registry הסתיימו.
8. כל ניסיון חוזר משתמש באותו `storage_operation_id`, באותו יעד ובאותה רשימת מדיה. אין להמציא Snapshot או Manifest חדשים לאחר שהיעד כבר הוסר.
9. ניסיון חוזר הוא פעולה ידנית דרך בקשת המחיקה המאושרת. אין כרגע Worker שמנסה שוב אוטומטית ללא הגבלה.

## 3. רצף המחיקה

### שלב א — אישור והשעיה

- בעל העסק או מנהל פותח בקשת מחיקה.
- Super Admin מאשר או דוחה.
- באישור, העסק מושעה ב־Registry.
- בקשה שנדחתה אינה נכנסת למסלול המחיקה.

### שלב ב — נעילה, מיפוי ובדיקות מקדימות

- ה־API נועל את בקשת המחיקה באמצעות Advisory Lock כדי למנוע שני ניסיונות מקבילים.
- הבקשה חייבת להיות במצב `approved` ולשמור `tenant_id`.
- בניסיון ראשון, המערכת קוראת את השיוך הנוכחי ודורשת שרת enabled ויעד lifecycle במצב ready, כולל schema version ו־readiness verification.
- נבדקות הודעות Central Queue, הודעות Outbox, תוצאות ספק לא מוכרעות ושריונות מלאי. גם שריון יתום ביומן המלאי חוסם מחיקה.
- אם נמצאה עבודה לא מוכרעת, מוחזר `409 business_communication_unsettled`. העסק נשאר מושעה והבקשה נשארת approved. יש להשלים בירור/התחשבנות במסלול ההודעות לפני ניסיון נוסף.

### שלב ג — יצירת נקודת התאוששות בלתי־משתנה

נאספת רשימת כל קובצי המדיה של העסק, כולל וריאציות תמונה שנוצרו (למשל OG). כל מפתח חייב להיות תחת Prefix של אותו tenant.

ב־Registry נשמרים ב־`app.storage_operations.target_snapshot`:

- `environment`
- `target_id`
- `server_id`
- `database_name`
- `storage_mode` (`shared` או `dedicated`)
- `schema_version`
- `media_manifest` — מערך מלא של מפתחות המדיה

צילום המצב והרשימה נעשים בלתי־משתנים על ידי מנגנון Registry. בקשת המחיקה שומרת גם הפניה ל־`storage_operation_id`.

בכל ניסיון חוזר המערכת מאמתת שסוג הפעולה, העסק, היעד, השרת, שם המסד, מצב האחסון וגרסת הסכמה עדיין תואמים לצילום המצב. אם יש אי־התאמה, המחיקה נעצרת ל־manual reconciliation; אין מעבר אוטומטי ליעד אחר.

### שלב ד — ביטול הרשאת Google Calendar

רק אחרי שמירת ה־Snapshot וה־Manifest, המערכת מבטלת את הרשאת Google Calendar, אם לעסק יש חיבור פעיל.

- ביטול מוצלח ממשיך לשלב המדיה.
- תשובת Google שמציינת שהטוקן כבר אינו תקף/בוטל מתקבלת כמצב idempotent.
- אם חסרה תצורת ביטול, מוחזר `503 google_calendar_revocation_not_configured`.
- אם Google מחזיר כשל שאינו מצב "כבר בוטל", מוחזר `502 google_calendar_revocation_failed`. הנתונים והמסד עדיין לא נמחקו; ניתן לנסות שוב.

### שלב ה — מחיקת המדיה החיצונית

- המפתחות נמחקים בקבוצות של עד 1,000.
- ב־S3, גם תשובת HTTP 200 עם `Errors` עבור אובייקטים בודדים נחשבת לכשל. המתאם זורק `storage_delete_partial_failure:<count>`.
- אם חלק מהאובייקטים כבר נמחקו לפני הכשל, ייתכן מצב ביניים שבו חלק מהמדיה כבר אינה קיימת. לא מוחקים עדיין שורות tenant או מסד Dedicated.
- הפעולה מסומנת `failed`, הבקשה נשארת approved והעסק נשאר מושעה.
- ניסיון חוזר שולח שוב את **אותו Manifest קפוא**. מחיקת אובייקט שכבר אינו קיים אמורה להיות idempotent אצל ספק האחסון. אין להוסיף אובייקטים שהתגלו אחרי הקפאת הרשימה; אם מתגלה מפתח חדש שלא היה ב־Manifest, עוצרים ל־manual reconciliation.

### שלב ו — הסרת נתוני העסק

#### Shared DB

1. מתחילים טרנזקציה ב־Shared DB.
2. נועלים את רשומת העסק כ־anchor באמצעות `FOR UPDATE`.
3. מאתרים טבלאות public שיש בהן עמודת `tenant_id`.
4. מוחקים שורות של אותו tenant בלבד. סדר המחיקה מטפל בתלויות FK; הפרות FK נדחות לסבב הבא באמצעות Savepoint.
5. לאחר הסבבים, מבוצעת בדיקה שאין שורות של אותו tenant באף אחת מהטבלאות שנמצאו.
6. רק אז נמחקת רשומת ה־business ב־Shared DB והטרנזקציה מבוצעת.
7. אם מתרחשת שגיאה שאינה FK שניתן לדחות, או שנותרו שורות tenant, כל הטרנזקציה מתבטלת. נתוני העסק ב־Shared נשארים שלמים וניתן לנסות שוב.
8. מסד Shared עצמו נשאר פעיל, וכל עסק אחר באותו מסד נשאר ללא שינוי.

אם מסד Shared עצמו חסר או לא נגיש, המערכת עוצרת. אין לנסות ליצור אותו מחדש או למחוק את שיוכי העסקים האחרים כחלק ממחיקת tenant יחיד.

#### Dedicated DB

1. שם המסד חייב להיות בדיוק `biz_<24 hex chars>` שמחושב ממזהה העסק.
2. המסד נבדק מול `pg_database`.
3. לאחר שמחיקת המדיה הצליחה, מתבצע `DROP DATABASE IF EXISTS <exact-name> WITH (FORCE)` דרך חיבור Admin של השרת המתאים.
4. אם ה־Dedicated DB חסר **ולא קיים Snapshot מחיקה קודם**, מוחזר `409 tenant_database_missing_without_snapshot`. לא נוצרת רשימת מדיה ריקה ולא מתבצעת מחיקה.
5. אם ה־Dedicated DB חסר **ויש Snapshot תקין קודם**, זו התאוששות אפשרית לאחר שהמסד כבר הוסר. המערכת ממשיכה ל־Registry finalization באמצעות אותו Snapshot ו־Manifest.

### שלב ז — סגירת Registry

לאחר מחיקת נתוני Shared או DROP של Dedicated, המערכת פותחת טרנזקציית Registry אחת:

1. מסמנת את פעולת האחסון כ־`succeeded`.
2. מפעילה `app.complete_tenant_storage_deletion(tenant_id, operation_id)`, שבודקת את התאמת Snapshot/Assignment ואת אישור הגיבוי, ואז משחררת את שיוך האחסון. הפעולה idempotent אם השיוך כבר שוחרר.
3. ב־Dedicated, אם היעד כבר אינו משויך לעסק כלשהו, הוא מסומן disabled.
4. מסירה את מיפוי ה־Dedicated הישן אם קיים.
5. מוחקת את רשומת העסק ב־Registry.
6. מסמנת את בקשת המחיקה `completed`, מנקה את `tenant_id` מהבקשה ושומרת את פרטי ההיסטוריה.
7. כותבת Audit Log.

אם שלב כלשהו נכשל, כל טרנזקציית Registry מתבטלת. נתוני Shared/מסד Dedicated שכבר הוסרו אינם משוחזרים אוטומטית. הפעולה מסומנת `failed`; הבקשה נשארת approved והעסק נשאר ב־Registry במצב suspended. ניסיון חוזר מבצע שוב את שלב הנתונים באופן idempotent ואז מנסה לסגור Registry.

## 4. מטריצת מצבי כשל והתאוששות

| מצב | מה כבר עשוי לקרות | התנהגות המערכת | איך ממשיכים |
|---|---|---|---|
| בקשה pending או rejected | לא התחילה מחיקה | ביצוע חסום | אישור Super Admin נדרש |
| הודעות/שריונות לא מוכרעים | לא נגעו במדיה או בנתונים | `409 business_communication_unsettled` | לברר ולסגור את התורים/שריונות; לנסות שוב |
| מיפוי חסר/לא תקין או יעד לא מוכן בניסיון ראשון | לא נגעו בשירותים חיצוניים או בנתוני tenant | fail closed | לתקן Registry/target ולבדוק ידנית לפני ניסיון נוסף |
| Snapshot קיים אך היעד/השרת disabled או לא ready | ייתכן שכבר בוצע חלק מה־Saga | ניסיון המחיקה רשאי להשתמש רק ביעד המדויק שב־Snapshot; לא משנים את סטטוס השרת/יעד אוטומטית | נדרש ש־Admin connection secret יהיה מוגדר והשרת יהיה נגיש בפועל |
| Snapshot אינו תואם ל־Assignment הנוכחי | לא מתבצעת מחיקה ליעד החדש | `409 storage_deletion_operation_mismatch` או שגיאת מיפוי מתאימה | עצירה ו־manual reconciliation; אין ניתוב מחדש אוטומטי |
| Backup attestation חסר | לא מתחילה מחיקה | הבקשה אינה יכולה להיסגר | ליצור ולאמת גיבוי/Restore מחוץ ל־API ולהזין אסמכתה תקפה |
| Google Calendar לא ניתן לביטול | Snapshot כבר שמור; מדיה/DB עדיין קיימים | `502` או `503`, פעולה failed | לתקן OAuth/configuration ולנסות שוב |
| S3 מחק חלק מהאובייקטים והחזיר Errors | חלק מהמדיה אולי כבר חסר; נתוני tenant/DB לא נמחקו | פעולה failed; לא ממשיכים לנתונים | ניסיון חוזר עם אותו Manifest; אם ספק האחסון אינו זמין, טיפול מפעיל |
| Dedicated DROP נכשל | מדיה כבר הוסרה; DB עדיין קיים או מצב DROP לא הוכרע | פעולה failed | לתקן זמינות/הרשאות DB Admin ולנסות שוב עם אותו Snapshot |
| Shared row cleanup נכשל | המדיה הוסרה; טרנזקציית Shared מתבטלת ולכן שורות tenant נשארות | פעולה failed; אין פגיעה בעסקים שכנים | לתקן את סיבת הכשל ולנסות שוב |
| Shared cleanup הצליח, Registry finalization נכשל | שורות העסק כבר אינן ב־Shared; Assignment ורשומת Registry נשארות עקב rollback | פעולה failed; הבקשה נשארת approved | להסיר את סיבת הכשל ולנסות שוב; cleanup ב־Shared מתבצע שוב באופן idempotent |
| Dedicated DB הוסר, Registry finalization נכשל | ה־DB כבר לא קיים; Snapshot נשמר; Registry עדיין מכיל עסק/מיפוי | פעולה failed; הבקשה נשארת approved | ניסיון חוזר עם אותו Snapshot משלים את Registry; אין צורך להמציא Manifest |
| Dedicated DB חסר ללא Snapshot | לא ידוע אם המדיה/נתונים הוסרו בעבר | `409 tenant_database_missing_without_snapshot` | עצירה וחקירה ידנית; לא ממשיכים על בסיס Manifest ריק |
| Shared DB חסר/לא נגיש | ייתכן שמדובר בתקלה שמשפיעה על מספר עסקים | `503 shared_target_database_missing` או כשל חיבור | לטפל בשחזור/זמינות Shared כיעד משותף; לא למחוק שיוכים או ליצור DB חלופי אוטומטית |
| שרת/יעד לא נגישים או Admin credentials חסרים | לא ניתן להבטיח גישה ליעד המקורי | ניסיון המחיקה נכשל; לא עוברים לשרת אחר | להחזיר זמינות/סודות ולנסות שוב; אם היעד אבד, manual recovery |
| הצלחה מלאה | המדיה, נתוני tenant ו־Registry הוסרו | בקשה `completed`; Snapshot/Audit נשמרים להיסטוריה | אין ניסיון נוסף |

## 5. התנהגות ניסיון חוזר

- אותו `business_deletion_request.id` ואותו `business-delete:<request-id>` משמשים כמפתח idempotency.
- נעילת Advisory מונעת ניסיונות מקבילים לאותה בקשה.
- צילום המצב והרשימה המקוריים נשמרים ואינם נבנים מחדש.
- אם המדיה כבר נמחקה בחלקה, ניסיון חוזר שולח שוב את הרשימה המקורית.
- אם נתוני Shared כבר נמחקו, סריקת tenant חוזרת אמורה למצוא אפס שורות ולסיים בהצלחה בלי לפגוע בעסקים אחרים.
- אם Dedicated DB כבר הוסר, ניסיון חוזר מותר רק עם Snapshot קודם תקין.
- אם טרנזקציית Registry נכשלה, היא rollback מלאה; ניסיון חוזר יכול לשחרר Assignment ולהשלים את מחיקת ה־Registry.
- כשל קבוע נשאר גלוי ב־`storage_operations.status = 'failed'` וב־`last_error`. אין Worker retry אוטומטי כרגע.

## 6. גבול חשוב: יעד disabled לעומת יעד לא נגיש

הקוד מאפשר כעת ניסיון חוזר גם כאשר רשומת השרת disabled או היעד אינו ready, **אך רק** אם קיים Snapshot מחיקה קודם שתואם במדויק ל־Assignment הנוכחי. החריגה מוגבלת לנתיב המחיקה; נתיבי runtime ופעולות Admin רגילות עדיין דורשים שרת enabled ויעד ready.

החריגה אינה הופכת שרת כבוי לשרת נגיש. אם השרת עצמו אינו זמין ברשת, אם מסד הנתונים אינו קיים, או אם Admin connection secret חסר/שגוי — החיבור ייכשל והמחיקה תיעצר. אין fallback לשרת אחר ואין שינוי אוטומטי של Assignment.

## 7. בדיקות אוטומטיות ומצב אימות

### כיסוי שנבדק בקוד וב־CI

- **Dedicated ראשי:** בקשת מחיקה מאושרת, ביטול Google Calendar, מחיקת מדיה, הסרת מסד ה־Dedicated וסגירת Registry.
- **Dedicated והתאוששות:** כשל בביטול Calendar עוצר לפני מחיקת מדיה/DB; כשל חלקי במדיה וניסיון חוזר עם אותו Manifest; token שכבר בוטל מטופל באופן idempotent.
- **Dedicated ללא DB:** DB חסר ללא Snapshot קודם נשאר חסום; DB שהוסר לאחר Snapshot תקין מאפשר ניסיון חוזר שמסיים Registry.
- **Dedicated – כשל Registry:** נבדק כשל מכוון ב־Registry finalization לאחר הסרת ה־DB, ולאחר הסרת ה־trigger ניסיון חוזר משלים את המחיקה.
- **Dedicated בשרת משני:** נבדקה הקצאה לשרת משני, יצירת DB ב־cluster המשני, ומחיקה דרך היעד שהוקצה.
- **Shared – מחיקה מוצלחת:** נבדקה מחיקת עסק אחד מתוך Shared DB תוך אימות שעסק שכן באותו מסד נשאר קיים.
- **Shared – rollback:** הוזרק כשל בתוך טרנזקציית ניקוי tenant; הטרנזקציה מתגלגלת לאחור ושורות העסק נשארות. לאחר מכן נבדק ניסיון חוזר לפי Snapshot המקורי, גם כאשר השרת והיעד הושבתו.
- **Shared – אי־התאמת יעד:** שינוי schema/target לאחר שמירת Snapshot נדחה ב־409; אין ניתוב אוטומטי ליעד החדש.
- **Shared – כשל Registry:** נבדק כשל ב־Registry finalization לאחר ששורות tenant כבר נמחקו; ניסיון חוזר משלים את השחרור והמחיקה באופן idempotent.
- **Shared ומסרים:** נבדקו provisioning של Shared, ברירות מחדל ו־overrides, Outbox/Relay/Worker, targeted Wakeup, failure/backoff, generation fencing וניקוי reservations לפני מחיקה. לא נשלחה הודעת ספק אמיתית.
- **S3 adapter:** בדיקת יחידה מוודאת שתשובת `DeleteObjects` הכוללת `Errors` גורמת לכשל, ושקבוצה ריקה אינה שולחת בקשה.

### ראיות CI מאומתות — 31.12.2026

- SHA שנבדק: `6b89203e13d0adcd9dc4d78c4e5b8f1efc07563f`.
- **Backend Build** — run `53038188350`: הצלחה. הושלמו `npm ci`, `npm audit --audit-level=moderate`, `npm run build` ו־`npm test`.
- **Business provisioning and deletion integration test** — run `53038188354`: הצלחה. כל שלבי ה־workflow הושלמו, כולל migration serialization, Registry fixture, communication queue, end-to-end provisioning/deletion ו־Shared target provisioning/overrides.
- תרחישי המחיקה של Dedicated ו־Shared הגיעו להרצה בפועל באותו SHA; בדיקת Shared הסתיימה בהצלחה לאחר תיקון fixtures והגדרת ברירת המחדל לשרת משני לפני השבתת השרת הראשי.
- תוצאות אלה מאמתות את קוד המחיקה ואת תרחישי האינטגרציה בסביבת CI מבודדת. הן אינן אישור למחיקת עסק אמיתי.

### מה בדיקות אלה אינן מוכיחות

- בדיקת S3 משתמשת בתשובת SDK מדומה; היא אינה מחיקה מול Bucket אמיתי ואינה מאמתת מצב אובייקטים בפועל לאחר partial failure.
- אין עדיין בדיקת Staging עם ספק S3 אמיתי, גיבוי אמיתי ו־Restore מאומת.
- בדיקות ה־backup attestation מאמתות את שער ה־API ואת שמירת האסמכתה; הן אינן מבצעות גיבוי או Restore בפועל.
- הצלחת CI אינה מוכיחה זמינות של כל שרת Production, תקינות secrets או גישה בפועל ל־DB המקורי.
- לא בוצעו שינויים ב־Production או ב־Staging, לא הורצו migrations מול נתוני לקוחות ולא בוצעה מחיקת עסק אמיתי.

## 8. תנאים לסגירת נושא המחיקה

**מצב סגירת קוד:** התנאים 1–4 הושלמו ב־SHA `6b89203e13d0adcd9dc4d78c4e5b8f1efc07563f`: Backend Build ו־unit tests עברו, Lifecycle integration עבר עד הסוף, בדיקות Dedicated/Shared/multi-server עברו, ומסמך זה ומסמך העבודה הראשי מעודכנים.

**Production gates שנותרו פתוחים:** גיבוי ו־Restore אמיתיים, בדיקת S3 אמיתית ב־Staging, ואימות זמינות/סודות לכל שרת אחסון. אלה אינם חוסמים את סגירת בדיקות הקוד, אך הם חוסמים מחיקה אמיתית ב־Production.

גם אחרי סגירת הקוד, מחיקת עסק אמיתי מחייבת אישור מפורש, גיבוי ו־Restore מאומתים, בדיקת בקשת המחיקה והיעד המדויק, ולאחר מכן ביצוע מבוקר.


## 2026-12-31 — Post-sync deletion verification

- After synchronizing the feature branch with current `main`, the complete provisioning/deletion integration workflow passed on branch head `3f85e284ced43841684d8d3fbd0dd05901884e20` (run `53040545002`).
- Both the end-to-end provisioning/deletion test and the subsequent Shared target provisioning/Super Admin storage override test completed successfully. The full PR matrix passed 12/12.
- This confirms the deletion code/test coverage remains green after the main accessibility/legal updates and the registry migration 047 correction.
- No real customer/business deletion, live database migration, Production/Staging action, S3 object deletion or provider dispatch was performed. Real backup/restore and real S3 Staging acceptance remain operational gates.
