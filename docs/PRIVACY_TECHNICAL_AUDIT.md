# BTime Privacy & Data-Protection Technical Audit

**Audit date:** 2026-12-28  
**Reviewed source:** `yonisadon/-biz-storefront-saas`, PR #168, branch `implementation/shared-storage-mvp`, reviewed head `bf7b854d7d200d9175fb703102060c3500e055fe`.  
**Review type:** Static source and documentation review. This is not a legal opinion, penetration test, live-browser network inspection, production database audit, or confirmation of deployed secrets/configuration.

## Executive summary

1. BTime **does use a Cookie**: the backend issues a first-party authentication/session cookie named `btime_session`. It is configured as `HttpOnly`, `SameSite=Lax`, `Path=/`, with a three-day Max-Age, and adds `Secure` when `NODE_ENV=production`. This appears to be a strictly necessary login/session cookie, not an advertising or analytics cookie. A consent banner is not automatically required solely because this essential session cookie exists; the live site and all third-party scripts must still be checked before making a final decision.
2. BTime also uses browser storage that is not Cookie storage: `localStorage` for language and accessibility preferences, and `sessionStorage` for temporary WhatsApp/order-flow recovery. The service worker uses CacheStorage only for the generic offline fallback and fetches navigation pages from the network.
3. The reviewed source search did not identify `document.cookie` writes or an implemented Google Analytics / advertising pixel / consent-management integration. Static source review cannot prove what Vercel, injected scripts, browser extensions, or production configuration load at runtime.
4. Account registration requires acceptance of the BTime Terms and Privacy Policy, records their version and language, and defaults marketing email/SMS consent to false. Customer booking and waitlist forms collect personal information but no privacy notice/acknowledgement was found adjacent to those forms in the reviewed components. The storefront legal page exists; this is a notice-placement gap to review.
5. Customer name and phone encryption is implemented for selected CRM, appointment, waitlist and communication fields using AES-256-GCM and tenant-bound AAD. It is not comprehensive encryption of every personal field: customer email and free-text message/note fields are not included in the documented name/phone encryption scope. Existing legacy plaintext rows are deliberately retained and are not bulk-encrypted by the current plan.
6. Configurable retention and cleanup exist for CRM leads, appointments, waitlist, Push history and terminal communication records. Reviews/reports and monthly activity/communication aggregates are outside the CRM cleanup path; the review documentation explicitly says review records are retained separately. Backup retention and all external-provider deletion behavior have not been verified.
7. The legal policy seed is not sufficient evidence of the current live policy. Legal text is editable in the Registry and the actual published Registry content, translations, version and publication flags were not read in this static review. The existing localization documentation itself says those live values must be checked in Super Admin before promotion.
8. PR #168 includes meaningful Shared/Dedicated isolation and role/RLS work, but its required CI checks were queued at the time of this review. No green CI result, live `audit:db-roles`, existing-tenant preflight, Staging acceptance, or Production verification is claimed here.

## 1. Cookies and browser-side storage

### 1.1 Authentication Cookie — confirmed in source

Source: `backend/src/routes/auth.ts`.

- Name: `btime_session`.
- Set by the backend after session creation.
- Attributes: `Path=/; HttpOnly; SameSite=Lax; Max-Age=259200` (three days).
- `Secure` is appended when `NODE_ENV === 'production'`.
- The backend reads the cookie from the request `Cookie` header; application JavaScript does not need to read the session token.
- Logout clears the same cookie using `Max-Age=0`.

Assessment: this is an authentication/session cookie required for the account and management experience. It is not evidence of advertising or analytics tracking. The Privacy Policy should disclose this essential session mechanism and its purpose. Do not describe BTime as a site that uses no cookies.

### 1.2 Other browser storage — confirmed in source

- `localStorage`: platform/storefront language preference; accessibility-toolbar preferences; language selection per storefront.
- `sessionStorage`: temporary WhatsApp/order-flow resume state in the current tab.
- Service worker CacheStorage: `btime-pwa-shell-v1` caches the generic `/offline.html` fallback. The service worker comments and fetch handler specify network-only navigation; private account/management pages are not cached.
- Push notifications use browser Service Worker / Push APIs and explicit permission/consent flows. This is a separate permission from Cookie consent.

Assessment: these stores support user-selected preferences or the PWA/offline/push functionality. They are not Cookies, but should be described accurately in the Privacy Policy where relevant. The reviewed uses do not appear to be cross-site tracking.

### 1.3 Tracking and consent-banner decision

Static searches in the reviewed source did not identify `document.cookie`, Google Analytics/gtag, advertising pixels, or a cookie-consent manager. The only confirmed Cookie-setting implementation is the BTime session cookie.

Provisional product decision:
- Do not add a generic Cookie banner merely because the essential `btime_session` cookie exists.
- Before launch, inspect the deployed storefront and platform pages in a clean browser profile, including Network/Application storage, and inspect all third-party scripts, Vercel integrations, injected tags and custom-domain behavior.
- If non-essential analytics, advertising, profiling or third-party tracking is later introduced, perform a legal review and implement the appropriate notice/consent controls before enabling it.
- If BTime begins targeting users in jurisdictions with stricter device-storage rules (for example, EU/EEA users), reassess the requirements for those visitors.

## 2. Notice, consent and user choices

### 2.1 BTime account registration

Sources: `web/components/AccountAuthForm.tsx`, `backend/src/routes/auth.ts`, `backend/src/platformLegalLocalization.ts`.

- Registration loads a complete published set of platform legal documents before enabling the checkbox.
- The user is linked to Terms of Use and Privacy Policy, with the Accessibility Statement also linked.
- One checkbox currently covers both Terms and Privacy acceptance; the API requires both `termsAccepted=true` and `privacyAccepted=true`.
- The backend validates the current legal-document version and records consent version, actual served language and timestamped consent records.
- Marketing email and marketing SMS are recorded separately as `false` at registration.
- Marketing preferences can later be changed through the consent-preferences API.

Finding: the combined Terms + Privacy checkbox is an implementation fact, not proof that every data-processing activity has a legally sufficient consent basis. Legal counsel should decide whether privacy is an acknowledgement/notice or consent for any particular optional purpose, and whether any separate optional processing consent is required.

### 2.2 Customer booking and waitlist

Sources: `web/components/OrderSection.tsx`, `backend/src/routes/public.ts`, `backend/src/routes/waitlist.ts`.

- Booking/inquiry can collect a name, phone and, in some inquiry routes, email; booking requires a phone. Name and email may be optional depending on route.
- Waitlist collects a required phone, optional name, requested date/time, service selection and note.
- Customer Push is opt-in through browser permission and an explicit server-side consent record, and can be revoked.
- The reviewed booking/waitlist form component did not show a privacy notice or direct privacy-policy link adjacent to the data-entry/submit action. A storefront legal page exists separately.

Finding / recommendation: add a concise, contextual privacy notice near customer booking and waitlist submission, with a direct link to the current BTime/business privacy information and a short explanation of the purpose, recipients (including BTime and the business), operational SMS where enabled, and how to contact the responsible party. The exact wording and allocation of controller/processor responsibilities require legal review. Do not add a mandatory marketing checkbox to operational booking.

### 2.3 Operational SMS, email, Push and external services

- Migration `015_platform_operational_sms_legal_notice.sql` appends localized operational SMS notices to platform Terms and Privacy content, provided administrator-authored content exists in all three languages.
- The seeded Privacy Policy describes Railway, Vercel, Brevo, browser/OS Push providers and optional Google Calendar; it says Google Calendar events do not include customer name/phone/contact details.
- Operational appointment SMS and marketing messages are described as separate purposes. Marketing consents default to false.
- Push has a separate explicit device-consent flow and revocation endpoint.

Live verification still required: confirm the deployed SMS provider, actual enabled routes, current provider contracts/sub-processors, data locations, international transfers, and that the live legal text matches the deployed integrations.

## 3. Personal information inventory and encryption

### 3.1 Encrypted fields

Sources: `backend/src/customerPiiCrypto.ts`, tenant migration `024`, `docs/CUSTOMER_PII_ENCRYPTION_PLAN.md`.

- AES-256-GCM with a fresh 96-bit IV and authentication tag.
- Associated authenticated data binds ciphertext to tenant ID, entity/table and field context.
- Separate environment secrets are required for encryption and HMAC search indexes: `CUSTOMER_PII_ENCRYPTION_KEY` and `CUSTOMER_PII_SEARCH_HMAC_KEY`.
- The code supports encryption/decryption for selected customer name/phone fields in leads, appointments and waitlist, and recipient phone/message/management URL fields in the communication outbox.
- Search indexes use keyed HMAC values; plaintext is returned only through authorized backend response paths.

### 3.2 Known limits — do not describe all customer data as encrypted

- The documented rollout does not bulk-encrypt existing legacy plaintext rows.
- Legacy plaintext columns remain readable for compatibility; the PII plan explicitly says they are not bulk-encrypted or dropped in this phase.
- Customer email, free-text inquiry message, waitlist note and other fields outside the explicit `FIELD_CONTEXTS` are not covered by this name/phone encryption helper.
- The PII keys are optional in the backend configuration schema as a pair. The source review cannot confirm that both secrets are present in the deployed Railway environment. If absent, encrypted operations/search that need them fail rather than being proven protected.
- Automated key rotation is not implemented; replacing the configured keys without a controlled re-encryption/index rebuild would make existing ciphertext/indexes unusable.

Required before Production approval: verify both protected secrets exist in the correct Production backend service, verify tenant migration 024 is applied to every relevant target, run the documented backfill and coverage checks where applicable, quantify residual plaintext (including backups and free-text fields), and document a key recovery/rotation plan. Do not run live migrations or backfills without the separately approved release process.

## 4. Retention, deletion and data-subject requests

Sources: `backend/scripts/cleanup-expired-crm.ts`, `backend/migrations/003_platform_retention_policies.sql`, `backend/migrations/007_platform_push_retention.sql`, `backend/src/routes/manage.ts`, `docs/LEGAL_POLICY_REVIEW_UPDATES_HE_EN_RU.md`.

Implemented:
- Platform-configurable retention policies by plan, record type and record status.
- Cleanup logic for eligible CRM leads, appointments, waitlist entries, Push history and terminal communication Outbox/central queue rows, with safety checks, bounded batches and tenant-scoped queries.
- Business deletion is a separate staged/saga process that records a deletion snapshot and media manifest; a partial failure leaves the business suspended and the deletion retryable rather than falsely marking completion.
- Shared deletion is intended to remove only the selected tenant's rows and preserve neighboring tenants; Dedicated deletion is scoped to the exact recorded database target.

Limits / gaps:
- CRM/appointment/waitlist retention is not a universal erasure mechanism for every personal-data record.
- The customer-review documentation says review/report records are stored separately and are not removed by CRM/appointment cleanup; they are retained as needed for feature operation, reports, security and legal obligations, subject to applicable requests/policies.
- Business activity monthly aggregates and communication summary records are retained separately from ordinary CRM cleanup.
- Platform account records, audit/security logs, support records, external provider copies and database/object-storage backups need a separately documented retention/deletion matrix.
- The current customer-facing Privacy Policy directs end customers to contact the business first; no centralized BTime customer data-subject request intake/workflow was confirmed in this source review.
- A delete action for a CRM lead or waitlist entry should not be represented as deletion of all information about that person: appointments, reviews, communication ledgers, logs, backups or provider records may have independent lifecycles.

Required: create and test an end-to-end data-subject request process (intake, identity verification, controller/processor routing, search across tenant and Registry stores, deletion/correction where legally permitted, exceptions/retention hold, response tracking, and confirmation). Define backup expiry and provider deletion/retention behavior. Keep the existing business deletion saga separate from an individual customer's request.

## 5. Tenant isolation and access controls

PR #168 documents and implements:
- Shared DB and Dedicated DB modes, with target-aware routing by persisted server + physical database assignment.
- `app_runtime` least-privilege role and RLS postflight checks during target provisioning.
- Shared RLS smoke fixtures for tenant-owned data and selected cross-tenant denial scenarios.
- Target-aware access for public, owner, Super Admin and background job paths, with Registry-owned platform data separated from tenant-owned data.
- Staged business deletion with immutable target snapshots and Shared-neighbor preservation intent.

Not yet certified:
- CI for the reviewed PR head was queued; no green result is claimed.
- No live `npm run audit:db-roles` result was obtained.
- No read-only preflight was run against every existing tenant database.
- No isolated Staging acceptance matrix or real second physical PostgreSQL server proof was obtained.
- Broader API-level cross-tenant negative tests and full failure-injection for deletion, S3, workers, Relay/Wakeup/Safety Sweep remain open per PR #168.

Do not describe Shared/Dedicated isolation as Production-verified until these gates pass.

## 6. Amendment 13 and proposed Amendment 15

- Amendment 13 is in force. This technical audit does not establish legal compliance; an Israeli privacy professional should assess BTime's actual roles, database classification, security procedures, incident response, vendor agreements and any DPO appointment requirement.
- Amendment 15 is a published government bill memorandum for public comment, not enacted law as of this audit date. It proposes broader lawful bases, clearer consent/withdrawal, erasure rights, special rules for minors, DPIA duties in defined cases, data accuracy and periodic deletion of excess data, and international-scope provisions.
- Use Amendment 15 as a design-readiness checklist, not as a statement of current legal duties. Reassess against the final bill and commencement provisions if enacted.

## 7. Documentation corrections required

1. Add the essential `btime_session` cookie and the functional local/session browser storage to the Privacy Policy. Do not state that BTime uses no Cookies.
2. Do not add a Cookie banner solely for the essential session cookie. First complete the deployed-browser/third-party-script check; if non-essential tracking is present or added, reassess consent requirements before enabling it.
3. Add a contextual notice/link at customer booking and waitlist collection points, subject to legal review.
4. Update Privacy Policy descriptions to match actual SMS provider, AI features (when enabled), external processors, data locations/transfers, and current retention/deletion behavior.
5. Add a clear matrix of data categories, storage locations (Registry / Shared tenant DB / Dedicated tenant DB / object storage / external providers), purposes, access roles, retention period, deletion path and backup expiry.
6. Document that name/phone encryption is selective, legacy plaintext remains, and email/free-text fields are not included in the current encryption helper.
7. Document the customer data-subject request process and distinguish it from business deletion and CRM record deletion.
8. Reconcile the current-head reference in `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`: its status header names a different PR head from the PR metadata observed during this review. Recheck after the next branch update.

## 8. Verification status and next gates

| Check | Result |
|---|---|
| Static source review of session cookie implementation | Confirmed |
| Static source review of localStorage/sessionStorage and service worker cache | Confirmed |
| Static search for document.cookie / analytics tags | No match found; not runtime proof |
| Registration consent/version flow | Confirmed in source |
| Customer booking/waitlist collection notice | No adjacent notice found in reviewed component |
| Selective customer PII encryption design | Confirmed in source/docs |
| Production encryption secrets and migration coverage | Not inspected |
| Live published Privacy Policy content/version/languages | Not inspected; Registry DB not queried |
| Production cookie/tracker/network inventory | Not inspected |
| CI for PR #168 head | 12 workflow runs queued and 13 check runs queued at review time; not green |
| Live DB role audit / existing tenant preflight | Not run |
| Staging acceptance / real multi-server test | Not run |
| Legal review by Israeli privacy counsel | Not performed |

**Release position:** this audit identifies concrete implementation facts and follow-up work. It is not a launch approval or legal compliance certification. No Production data, secrets, databases, migrations, assignments, or runtime settings were changed as part of this review.
