# Customer PII Encryption — Technical Plan

Status: implementation in progress on PR #122 branch `fix/legal-page-duplicate-language-switcher`. Additive code/schema changes and focused crypto tests have been started; this branch is not merged or deployed. Production secrets, tenant migrations, index backfill, and full regression verification are still pending.
Scope: end-customer names and phone numbers only. Business-owner/account details and business contact numbers are explicitly excluded.

## 1. Decisions and scope

Approved scope:
- Encrypt end-customer names and phone numbers stored by customer-facing booking, CRM, and waitlist flows.
- Preserve current application/API behavior: the backend decrypts values before returning them to the existing web UI.
- Preserve CRM substring search, including matches inside a name or phone number, not just prefix/exact matches.
- Do not bulk-encrypt existing plaintext records. Existing plaintext values remain readable as legacy values; new writes are encrypted.
- Do not include business customers/owners, platform account data, business phone/WhatsApp numbers, email addresses, free-text messages/notes, service names, or other business configuration in this phase.

The scope is about the person booking/contacting a BTime business (the end customer), not the business that subscribes to BTime.

## 2. Repository findings (initial code review)

The following structured end-customer fields were found in tenant databases:

| Table | Field | Purpose / flow |
|---|---|---|
| `leads` | `customer_name` | CRM contact name |
| `leads` | `customer_phone` | CRM contact phone |
| `appointments` | `customer_phone` | Appointment calendar contact |
| `waitlist_entries` | `customer_name` | Waitlist contact name |
| `waitlist_entries` | `customer_phone` | Waitlist contact phone |

There is no `appointments.customer_name` column in the schema reviewed.

Primary write paths identified:
- `backend/src/routes/public.ts`: public inquiry/booking writes lead and appointment contact data.
- `backend/src/routes/appointments.ts`: seller-created/updated appointment phone.
- `backend/src/routes/waitlist.ts`: waitlist creation; optional CRM lead creation; scheduling copies the waitlist phone into an appointment.

Primary read paths identified:
- `backend/src/routes/manage.ts`: CRM list and current substring search.
- `backend/src/routes/appointments.ts`: appointment listing.
- `backend/src/routes/waitlist.ts`: waitlist listing.
- `web/components/manage/LeadsPanel.tsx`: displays CRM values and exports CSV from the API response.
- `web/components/manage/CalendarPanel.tsx` and `web/components/manage/WaitlistPanel.tsx`: display contact phone/name.

Important existing behaviors/constraints:
- CRM currently searches with a case-insensitive substring over the concatenation of customer name and phone:
  `position(lower(search) in lower(coalesce(customer_name,'') || ' ' || coalesce(customer_phone,''))) > 0`.
- `waitlist_entries` has a partial unique index preventing duplicate active waitlist requests based on tenant, phone, services, date, and preferred time (`uq_waitlist_active_request`).
- `app.il_phone` is used for some phone columns and validates phone format. Ciphertext cannot be stored in that domain; validation must remain at the API boundary and encrypted storage must use a text-compatible representation.
- `backend/migrations/tenant-010-google-calendar-data-minimization.sql` removes `customer_phone` from historical Google Calendar sync-job payloads and the current trigger payload is minimized. Keep this property; do not reintroduce customer PII into sync-job payloads.
- Waitlist-to-appointment scheduling copies the phone from waitlist to appointment. Both copies must be handled consistently.
- Customer email and free-text lead message/note fields are deliberately out of scope.

This is the completed targeted repository scan for the current branch. Confirmed additional handling: (1) migration 009 historically wrote appointment phone into Google Calendar job payloads; migration 010 removes that key from queued historical payloads and removes it from the active trigger, so no current Google Calendar job copy is expected; (2) public order/WhatsApp flow builds a wa.me URL containing customer name/phone in its response, a transient browser handoff rather than a database persistence path; (3) current Push payloads use generic text and do not include customer names/phones; (4) CSV export is generated from the CRM API response, so the backend must decrypt before the existing export code receives values; (5) application error logging logs server errors but the inspected route code does not explicitly log request bodies or contact values. The repository scan did not find a separate structured persistent customer-name/phone field beyond the five listed above. This does not prove that user-entered free text, external logs, database backups, or historical backups contain no incidental PII. `leads.message` and `waitlist_entries.note` remain deliberately out of scope and may contain customer-supplied PII. The Google Calendar data-minimization migration must remain in force.

## 3. Cryptographic design

### 3.1 Encryption at application layer

Use authenticated encryption with AES-256-GCM through Node's maintained built-in crypto implementation (or an already-approved maintained wrapper; do not implement primitives manually).

Each encrypted value currently has:
- format/version identifier (`btime-pii:v1:`);
- fresh cryptographically random 96-bit nonce;
- authentication tag;
- ciphertext.

Use authenticated additional data (AAD) binding at least:
- tenant/business ID;
- table/entity;
- field name;
- format version.

This prevents swapping ciphertext between tenants, records/fields where record binding is selected, and accidental cross-context decryption. Record ID binding is recommended if it does not make legitimate field moves/copies (e.g. waitlist-to-appointment transfer) brittle; if used, re-encrypt on transfer.

Never reuse a nonce with the same AES-GCM key. Do not log plaintext, keys, nonce/tag/ciphertext bundles, or decryption errors containing values.

### 3.2 Independent secrets

Use separate, independently generated keys:
- `CUSTOMER_PII_ENCRYPTION_KEY`: AES-256-GCM data encryption key.
- `CUSTOMER_PII_SEARCH_HMAC_KEY`: HMAC-SHA-256 key for blind indexes.

Do not reuse existing Push, management-token, or Google Calendar keys. Keys must not be committed to Git or stored in tenant databases. For the initial deployment, use Railway's protected secret/environment-variable facility only after confirming it is configured as a secret and is available to every backend instance and migration runner that needs it. A dedicated external KMS/secret manager is a future hardening option, not a prerequisite for the first implementation.

The initial implementation uses one stable encryption key for the v1 envelope; key IDs and automated rotation are not implemented in this phase. Treat the configured key as long-lived: do not rotate it by simply replacing the Railway variable. A future rotation must be a separate planned migration that can decrypt with the old key, re-encrypt with the new key, and rebuild HMAC indexes if their key changes. Missing keys must fail closed for encrypted values; never silently return ciphertext as customer data.

### 3.3 Legacy compatibility and new writes

Use an explicit versioned envelope/prefix (`btime-pii:v1:`) to distinguish encrypted values from legacy plaintext. Ciphertext is stored in additive `*_encrypted` columns; legacy plaintext columns remain unchanged for existing rows and are set to NULL on new writes. Avoid ambiguous heuristics.

- New or updated end-customer name/phone values are encrypted before persistence.
- Existing plaintext values remain readable and are not bulk-encrypted.
- Reads decrypt only values with a recognized envelope; legacy plaintext is returned as-is.
- Any operation that rewrites a legacy value should encrypt the newly supplied value. Do not opportunistically rewrite unrelated old fields.
- The API continues to validate and normalize phone numbers before encryption.
- The backend response contract remains plaintext and unchanged for authorized seller screens; ciphertext and blind-index material must never reach the browser.

## 4. Search and exact-match indexes

### 4.1 CRM substring search

Do not attempt deterministic encryption. It leaks equality and does not provide safe substring search.

Use keyed blind n-gram indexes:
1. Normalize only with lowercase conversion, preserving whitespace and punctuation exactly as the current case-insensitive SQL substring behavior does. Do not collapse spaces or change punctuation. Phone normalization continues to use the existing Israeli phone normalization rules.
2. Preserve current CRM search semantics by indexing the normalized combined value equivalent to the existing `customer_name + ' ' + customer_phone` search expression, including null handling.
3. Generate HMAC-SHA-256 tokens for unique n-grams (minimum lengths 1, 2, and 3) with domain separation and tenant context. Store tokens in a dedicated index table keyed by tenant, lead ID, gram length, and token.
4. For a query, normalize it and select a rarest/most selective gram (or intersect multiple gram sets) to retrieve candidate lead IDs using database indexes. Then decrypt only those candidates in the backend and perform the exact existing substring comparison as the final correctness check.
5. Keep pagination, status filtering, sort order, and total-count behavior consistent with the current CRM endpoint. The candidate selection must not cause false negatives.

Short one-character searches can match many records and may be expensive. Preserve them, but measure query plans and enforce existing API rate/size limits; do not silently impose a longer minimum. If a safe performance limit becomes necessary, document it and obtain approval before changing UX.

Blind indexes leak frequency/equality and, for short grams, some statistical information. Tenant and field domain separation, keyed HMAC (not plain SHA), least-privilege DB access, and limiting query exposure reduce but do not eliminate this leakage. Document this residual risk.

### 4.2 Exact phone lookup / waitlist duplicate prevention

Use a separate phone blind index:
- Normalize phone to the canonical value already used by the application.
- Compute HMAC-SHA-256 over a domain-separated input including tenant ID and purpose (e.g. waitlist duplicate lookup).
- Store the token in a dedicated column/index and replace the raw-phone component of `uq_waitlist_active_request` with this token.
- The uniqueness constraint must retain the same remaining dimensions and partial predicate (`status = 'waiting'`).
- Do not use the CRM n-gram token as the exact-match token.

## 5. Data model and migration strategy

Prefer additive, reversible migrations:
1. Migration `tenant-024-customer-pii-encryption.sql` adds ciphertext-capable columns, a CRM gram-index table, a waitlist phone HMAC column, and an HMAC-backed unique index without dropping existing plaintext columns.
2. Add the new exact-phone and CRM-search indexes/tables.
3. Deploy dual-compatible backend logic only after both secrets and migration 024 are ready: read legacy plaintext or recognized ciphertext; write new values encrypted and maintain indexes transactionally.
4. Run `backend/scripts/backfill-customer-pii-indexes.ts` after all backend instances use the new code. It backfills only derived CRM HMAC grams and waitlist exact-phone HMACs; it does not encrypt, alter, or delete existing plaintext values. It is safe to rerun. It also verifies coverage and stops before commit if it detects invalid phone data or duplicate active waitlist requests that would collide under normalized phone hashing.
5. Confirm the script reports successful coverage and rerun it once to verify idempotence.
6. Switch reads/writes to the new representation only after compatibility checks pass.
7. Keep rollback possible until the new paths are proven in production. Do not drop legacy columns in the same release.
8. Any later removal of plaintext columns requires a separate explicit review/approval and a verified backup/restore plan.

The current app provisions/migrates tenant databases individually. The migration must be idempotent, recorded in the tenant migration ledger, safe for tenants at different migration versions, and must stop safely on unexpected schema state. Test both fresh tenant provisioning and upgrades of existing tenant schemas.

## 6. Lifecycle and consistency requirements

- Public booking: lead name/phone and appointment phone are encrypted on write.
- Manual appointment create/update: phone is encrypted on write.
- Waitlist create: waitlist name/phone and optional CRM lead name/phone are encrypted on write.
- Waitlist scheduling: decrypt waitlist phone in backend, then encrypt it for the appointment context; update appointment indexes if applicable. Do not copy ciphertext blindly if AAD binds table/field.
- CRM read/search/export: authorized API returns plaintext; no ciphertext/indexes in JSON or CSV.
- Waitlist and appointment reads: authorized API returns plaintext.
- Updates: changing a name or phone updates ciphertext and corresponding blind indexes in the same transaction.
- Deletes and retention: remove related blind-index rows/tokens when the underlying record is deleted; preserve existing independent CRM/waitlist/appointment lifecycle semantics.
- Push and Google Calendar: do not add customer name/phone to Push payloads or Google Calendar jobs as part of this work.

## 7. Key rotation and recovery

Key rotation is intentionally not part of the initial rollout. Until a dedicated rotation implementation is delivered, do not replace either key in Railway. If a key is suspected compromised or needs rotation, stop and plan a separate controlled re-encryption/index-rebuild release; changing an environment variable alone would make existing encrypted values unreadable or indexed values unsearchable. Keep a protected recovery copy of both initial keys, and ensure the backup is accessible only to the authorized system owner.

## 8. Test plan / acceptance criteria

### Cryptography
- Round-trip encrypt/decrypt for Hebrew, Latin text, digits, punctuation, null/empty optional values.
- Tampered ciphertext, wrong key, wrong tenant AAD, wrong field AAD, unsupported version, and missing key all fail closed.
- Randomized encryption produces different ciphertext for identical plaintext.
- No secrets or plaintext values appear in logs/errors.

### Search
- Exact current behavior for case-insensitive substring search.
- Match at beginning, middle, and end of name/phone.
- Hebrew, English, mixed text, digits, spaces, punctuation, and normalized phone forms.
- One- and two-character queries retained.
- Search across the existing combined name/phone expression retains its semantics.
- Correct total count, pagination, status filtering, and stable ordering.
- No false negatives from candidate-index selection; final plaintext verification removes false positives.
- Query plans and representative load tests for small and larger tenant datasets.

### Workflows
- Public booking, CRM lead creation, manual appointment creation/update, waitlist creation, waitlist scheduling, cancellation/restore, hard delete, and retention.
- Waitlist duplicate prevention remains correct for equivalent normalized phone formats.
- CSV export and all existing seller views return the same plaintext shape.
- Existing legacy plaintext records remain readable and searchable.
- Tenant A cannot use or infer Tenant B's blind-index records.
- Fresh tenant provisioning and upgrade migrations both pass.

### Regression and release safety
- Existing backend tests and integration tests pass.
- Add focused encryption/search integration tests.
- No change to business-account/customer fields or business phone fields.
- No production migration, deployment, merge, or destructive schema change without explicit approval.

### Key generation

Generate each secret independently using a cryptographically secure random generator, for example:

```bash
openssl rand -hex 32
openssl rand -hex 32
```

Store the first output as `CUSTOMER_PII_ENCRYPTION_KEY` and the second as `CUSTOMER_PII_SEARCH_HMAC_KEY` in Railway's protected backend environment. Do not commit them, place them in the tenant database, or reuse another BTime key. Keep a protected recovery copy under the platform's secret-management procedure; losing the encryption key makes encrypted contact fields unreadable.

## 9. Implementation status and rollout gates

Implemented in the current unmerged branch:
- AES-256-GCM helper with fresh 96-bit nonces, authentication tags, tenant/table/field AAD, and a versioned envelope.
- Separate environment keys: `CUSTOMER_PII_ENCRYPTION_KEY` and `CUSTOMER_PII_SEARCH_HMAC_KEY` (32-byte hex each).
- New writes in public booking/inquiry, manual appointment creation/update, and waitlist creation/scheduling use encrypted columns; existing plaintext rows remain readable.
- Seller API reads decrypt on the backend and preserve the existing plaintext response shape.
- CRM search uses keyed 1/2/3-character grams, candidate lookup, and final decrypted substring verification. Unindexed legacy rows remain candidates until the backfill is complete.
- Waitlist duplicate prevention uses a separate exact-phone HMAC, plus a transaction advisory lock and a legacy plaintext fallback during transition.
- Additive tenant migration 024 and a tenant-scoped, rerunnable blind-index backfill script.

Still required before production:
1. Add both 32-byte secrets to Railway's protected backend environment. Do not reuse the Push, management-token, or Google Calendar keys. The app can start without the pair configured, but encrypted writes and CRM search require both; the two variables must be set together before the new version is deployed.
2. Apply tenant migration 024 through the existing controlled tenant migration process. It is additive and retains legacy plaintext columns. Do not run it against production without explicit approval.
3. Deploy the backend code only after migration and secrets are ready. New writes immediately maintain encrypted values and indexes; old unindexed leads remain candidates for CRM search, and old waitlist rows are checked through normalized legacy-phone comparison while the backfill is pending.
4. Run `npm run backfill-customer-pii-indexes` after all backend instances run the new version. Verify processed counts and coverage; the script refuses to commit if active waitlist duplicates collide under normalized phone hashing. Rerun once to confirm idempotence.
5. Run backend tests/build, tenant migration smoke tests, and end-to-end booking/CRM/waitlist regression tests. Confirm 1-character, 2-character, and longer CRM searches, pagination/counts, and legacy records.
6. Review residual plaintext in backups and out-of-scope free-text fields. Do not drop legacy plaintext columns or bulk-encrypt old rows in this phase.
7. No merge, production migration, or deployment without the user's explicit approval.
