# BTime — Communication data retention policy

Updated: 2026-12-10

## עברית

BTime שומרת פרטי הודעה ופרטי נמען רק לזמן מוגבל לצורך עיבוד, בירור ותמיכה. הודעות שהסתיימו נשמרות עד 7 ימים; הודעות שנחסמו נשמרות עד 24 שעות. תוצאה לא ידועה או תשובת ספק שעדיין אינה סופית נשמרת עד להכרעה, ולאחר מכן חלה תקופת השמירה הרגילה. רשומת Outbox נמחקת רק לאחר שההודעה סופית, חלף חלון השמירה ואין הפניה פעילה או לא סופית בתור המרכזי. רשומת התור המרכזי נמחקת רק לאחר אימות שרשומת ה-Outbox כבר נמחקה. תוצאה `unknown` או `submitted` נשמרת עד להכרעה. Ledger האירועים הטכני של סיכומי האדמין נשמר 90 יום. המחיקה מתבצעת במחזורי הניקוי התקופתיים.

הטלפון, תוכן ההודעה וקישור הניהול מוצפנים ונשמרים במסד העסק בלבד. הם אינם מועתקים לטבלאות הסיכום. הסיכומים החודשיים של העסק ושל האדמין הם טבלאות נפרדות, מכילות נתונים מצטברים בלבד ונשמרות גם לאחר מחיקת רשומות ההודעות.

## English

BTime retains message and recipient details only for a limited period needed for processing, investigation, and support. Terminal messages are retained for up to 7 days; blocked messages for up to 24 hours. Unknown outcomes or non-final provider responses are retained until resolved, after which the regular retention period applies. A Tenant Outbox row is deleted only after the message is terminal, its retention window has elapsed, and no active or non-terminal central queue reference remains. The central queue row is deleted only after verifying that its Tenant Outbox row has been deleted. `unknown` and `submitted` outcomes are retained until resolved. The technical admin-summary event ledger is retained for 90 days. Deletion runs through scheduled cleanup cycles.

Phone numbers, message content, and management links are encrypted and stored only in the business database. They are not copied into summary tables. Business and platform monthly summaries are separate tables, contain aggregate data only, and remain available after individual message records are deleted.

## Русский

BTime хранит данные сообщений и получателей только в течение ограниченного срока, необходимого для обработки, проверки и поддержки. Завершённые сообщения хранятся до 7 дней, заблокированные — до 24 часов. Неизвестный результат или незавершённый ответ провайдера сохраняется до выяснения; после этого применяется обычный срок хранения. Запись Tenant Outbox удаляется только после завершения обработки сообщения, истечения срока хранения и проверки отсутствия активной или незавершённой ссылки в центральной очереди. Запись центральной очереди удаляется только после подтверждения, что запись Tenant Outbox уже удалена. Результаты `unknown` и `submitted` хранятся до выяснения. Технический журнал событий сводок администратора хранится 90 дней. Удаление выполняется плановыми циклами очистки.

Номера телефонов, текст сообщений и ссылки управления зашифрованы и хранятся только в базе данных бизнеса. Они не копируются в таблицы сводных данных. Месячные сводки бизнеса и платформы хранятся в отдельных таблицах, содержат только агрегированные данные и сохраняются после удаления отдельных записей сообщений.
