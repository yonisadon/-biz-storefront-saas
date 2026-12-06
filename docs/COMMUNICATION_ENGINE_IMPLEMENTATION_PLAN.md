# BTime Communication Engine — Code Audit & Implementation Plan

Updated: 2026-12-06  
Repository: `yonisadon/-biz-storefront-saas`  
Working branch: `feat/sms-provider-ready-simulation`  
Audit base: `2683f54eebb7202214219d074114c467a1d2620a` (main / PR #133 squash commit)

## 1. Purpose and non-negotiable boundaries

Build one channel-agnostic BTime Communication Engine for operational customer messages. The same event, queue, quota, idempotency, anti-abuse, retry, audit and admin model must support SMS and WhatsApp. Channel-specific rules stay inside channel adapters: SMS segment counting and Israeli number validation; WhatsApp template/category, consent and conversation-window rules.

The business chooses which channel is active for each supported operational event. The default must never send the same event through both channels. Dual-channel delivery may only be introduced as an explicit product decision with separate quota and deduplication semantics.

Appointment, CRM, waitlist and calendar operations must never depend on communication delivery. A blocked, unavailable, failed or delayed message must not roll back or delay the business operation waiting for a provider response.

This work is simulation-only until separately approved:
- No real SMS provider credentials or API calls.
- No Meta/WhatsApp Cloud API calls.
- No real customer messages.
- No Production database migrations or deploys.
- No merge to `main` without explicit approval.

## 2. Code audit — current state

### 2.1 Existing foundations

| Area | Current implementation | Assessment |
|---|---|---|
| Shared communication record | Tenant-scoped `communication_outbox`, with `channel='sms'|'whatsapp'` | Exists; currently a dry-run ledger, not a delivery queue |
| Tenant isolation | Each business has its own Tenant DB; communication records use tenant RLS / FORCE RLS | Exists and must be preserved |
| PII protection | Recipient phone, message body and management URL are encrypted at rest through `customerPiiCrypto` | Exists; retain encrypted content in Tenant DB |
| SMS content | Hebrew / English / Russian templates and GSM-7 / UCS-2 segment calculation in `smsTemplates.ts` | Exists |
| WhatsApp content | `buildAppointmentWhatsApp` reuses localized event copy without SMS segment metrics | Preview helper only; no production call sites found |
| Customer appointment link | Separate hashed customer access token; cancellation/revocation lifecycle exists | Exists; independent of SMS |
| SMS seller preferences | `customer_sms_settings` with confirmation, reminder, update and cancellation flags | Exists; SMS-only |
| Platform channel entitlement | Central `platform_channel_entitlements` supports push / SMS / WhatsApp | Exists |
| Plan quotas | Central `platform_communication_plan_limits` supports standard/plus × SMS/WhatsApp | Exists |
| Per-business allowance ledger | Central append-only `platform_business_communication_allowances`; admin can add/subtract units | Exists |
| Admin controls | Channel entitlement, plan limits, per-business quota adjustments and usage endpoint exist | Partially ready; reporting is based on current dry-run/provider status model |
| Push queue | Tenant `push_outbox` + `push_deliveries`, leases, `SKIP LOCKED`, retry and recovery | Exists separately; useful patterns, but not the same delivery semantics |
| Documentation | `docs/COMMUNICATION_INFRASTRUCTURE.md`, message catalog and appointment independence docs | Exists but describes the old dry-run behavior and needs reconciliation |

### 2.2 Current SMS event paths

The following routes currently write SMS dry-run rows through `writeAuthorizedSmsCommunicationBestEffort`:

- Public customer appointment creation.
- Seller/manual appointment creation.
- Waitlist-to-appointment conversion.
- Seller appointment update and seller cancellation.
- Customer self-service appointment time update.

Customer self-cancellation intentionally does not send a confirmation SMS. It marks the linked CRM lead `customer_cancelled`, preserves the lead and seller notes, and revokes the customer's appointment access token.

The route-level writer is called inside the Tenant DB transaction. It uses a savepoint so a communication-record failure does not fail the appointment action. This business-operation independence must remain.

### 2.3 What Dry Run really does today

- `writeDryRunCommunication` writes a row with status `dry_run`.
- SMS length/segment metadata is calculated and stored.
- Recipient phone, message text and management URL are encrypted.
- `isSmsChannelEnabled` checks business status, subscription access, platform SMS entitlement, plan allowance and current-month provider-accepted usage.
- The usage calculation counts only `sent` / `delivered` records. Dry-run rows do not consume quota.
- The check is not an atomic reservation. Concurrent bookings can pass the same remaining-quota check.
- There is no provider request, message worker, central communication queue, retry loop or delivery webhook.
- Existing outbox schema does not yet model a complete queued/processing/accepted/delivered/failed lifecycle or an idempotency key.
- `provider_message_id` / `error_code` legacy columns are not evidence of an active provider integration.

Therefore current Dry Run is a content preview/ledger, not a full simulation of real sending.

### 2.4 WhatsApp status

- The common outbox accepts `whatsapp` and deliberately stores no SMS segment metrics.
- A localized WhatsApp content builder exists.
- Central plan limits, entitlements and business allowance records already support WhatsApp.
- No route currently creates an operational WhatsApp message through an authorized channel gate.
- No seller-facing WhatsApp operational-message preferences, provider adapter, Meta template validation, sender configuration or webhook lifecycle was found.
- Existing website WhatsApp inquiry links are a separate customer-to-business contact flow, not automated operational WhatsApp delivery.

### 2.5 Push is a separate existing system

Push already has:
- Tenant outbox events and per-subscription deliveries.
- Unique event/subscription delivery records.
- Row claiming with `FOR UPDATE SKIP LOCKED`, processing locks and leases.
- Immediate post-commit dispatch for events.
- Retry of transient failures only, with one automatic retry (two attempts total) and exponential backoff capped at six hours.
- A recovery scheduler in the API process that runs every 24 hours and uses a Registry advisory lock.

The daily Push recovery scheduler is recovery, not the initial delivery mechanism. The new SMS/WhatsApp engine must also enqueue promptly and process shortly after commit; a daily-only first-send schedule is not acceptable.

Do not merge Push fan-out storage into the SMS/WhatsApp message queue. Reuse generic retry classification/backoff helpers only where semantics match, and preserve existing Push behavior with regression tests.

### 2.6 Seller and Admin UI

- Seller dashboard renders Push settings and `SmsSettingsPanel` under the Push tab.
- The seller panel is SMS-specific and exposes four switches, including appointment reminder.
- Reminder currently has a template and preference field, but no reminder scheduler or end-to-end reminder delivery. Hide the reminder switch until scheduling and delivery are implemented and tested. Keep any required schema/template groundwork only if it remains intentionally used.
- Seller usage currently shows SMS quota, provider-accepted units, remaining quota and preview counts; it explicitly says previews do not consume quota.
- Super Admin channel page already supports SMS and WhatsApp entitlements, plan limits, and per-business add/subtract adjustments.
- Admin usage is loaded for one selected business from its Tenant DB; it distinguishes previews from provider-delivered/billed usage. No global message content aggregation is needed.

### 2.7 Key gaps and risks

1. No central queue coordinates sends across all businesses.
2. No durable relay/recovery for the gap between a Tenant DB commit and central queue insertion.
3. No communication worker for SMS/WhatsApp and no provider adapter boundary.
4. No deterministic event idempotency key or unique database constraint to stop duplicate message creation.
5. No atomic quota reservation/consumption under concurrency.
6. No full simulation mode that follows the queue/worker path, consumes a separate simulated allowance and records simulated success without provider calls.
7. No channel-neutral seller settings for selecting SMS or WhatsApp per operational event.
8. No WhatsApp operational-message authorization, consent/template/window validation or sender readiness.
9. No communication-specific global/per-business throughput control, fair scheduling, recipient cooldown or anomaly controls.
10. No provider webhook/callback reconciliation or handling for ambiguous provider outcomes.
11. No retry states/policy for SMS/WhatsApp; Push retry code is separate.
12. Reminder is visible in seller settings although no reminder scheduler exists.
13. The legacy SMS event-type constraint omitted `appointment_updated_by_business`, although seller update routes already wrote that event. Migration 034 replaces the constraint and PostgreSQL integration coverage now verifies the event is accepted.
14. Existing documentation previously described SMS-only preferences and preview-only behavior; the infrastructure document has been updated for the channel-neutral schema while still clearly stating that no worker/provider is active.

## 3. Target architecture

### 3.1 Data ownership

- Detailed message data (encrypted phone, encrypted body, encrypted management URL, language, event and status history) stays in the relevant Tenant DB.
- The central Registry queue stores only routing/dispatch metadata and references: tenant ID, tenant outbox message ID, channel, priority, status, schedule, attempts, lock/lease and timestamps. Do not copy phone numbers or message bodies into the Registry.
- The Registry queue is the global scheduling point across businesses. A worker always opens the correct Tenant DB before reading or updating message content.

### 3.2 Reliable dispatch

The Tenant DB remains the source of truth for the communication event and is written in the same transaction as the appointment event. After commit, the application attempts to register a central queue reference. A durable recovery relay scans undispatched Tenant outbox records and idempotently repairs a failed post-commit enqueue. The central queue has a unique key on tenant + Tenant outbox ID, so a relay retry cannot create a second dispatch job.

This explicitly handles the cross-database dual-write gap; a plain second insert with no relay is not sufficient.

### 3.3 Worker and scheduling

- Process promptly after commit (short polling / immediate wake-up); do not wait for the daily recovery interval.
- Use a central lease/lock and `SKIP LOCKED` so multiple worker instances cannot claim the same job.
- Apply a global provider throughput cap, per-business caps and fair scheduling so one busy business cannot starve others.
- Re-check business status, channel entitlement, seller preference, customer consent and quota immediately before dispatch.
- Never wait for provider response inside the appointment HTTP transaction.
- Recovery scans stale leases and undispatched records; recovery must be safe to run more than once.

### 3.4 Statuses and accounting

Keep simulation and real provider accounting distinct.

Simulation path:
- Uses the same event creation, validation, queue, worker, rate-limit and idempotency path.
- Uses an atomic simulated quota reservation.
- Records a distinct simulated-success status and simulated units consumed.
- Never calls an external provider.
- Simulation usage is reported separately and does not masquerade as provider-delivered or provider-billed usage.

Real path (future, disabled until approval):
- Reserves real quota atomically before provider submission.
- Records provider acceptance separately from final delivery callback.
- Stores provider message ID and normalized provider error/status.
- Reconciles callback/webhook events idempotently.
- Counts provider usage according to the selected provider's accepted/billed rules, not by preview rows.

An ambiguous provider timeout must not trigger a blind resend. Reconcile by provider idempotency key/message lookup where available; otherwise mark the outcome unknown for controlled reconciliation.

### 3.5 Idempotency and anti-abuse

- Deterministic idempotency key includes tenant, channel, business event identity, event type and event version/transition.
- Database uniqueness prevents concurrent duplicate inserts and browser/API retries from creating duplicate messages.
- Distinct legitimate appointment updates remain distinct events.
- Separate rate limits from deduplication: short-window limits per business and recipient/event type, global provider throughput, fair scheduling and anomaly/cooldown controls.
- No arbitrary fixed monthly cap such as ten messages per customer. Apply event-aware limits and suspicious-pattern controls.
- Invalid phone, no entitlement, no consent, exhausted quota and permanent provider errors are terminal/non-retryable.
- Retry only transient technical failures, with capped attempts, exponential backoff, leases and idempotency.
- SMS and WhatsApp share the same engine and policy layer; channel adapters own channel-specific rules.
- Marketing campaigns are out of scope for this operational engine and require separate consent, opt-out, quota and policy.

## 4. Ordered implementation plan

### Phase 0 — Audit and plan
- [x] Inspect current code, schema, routes, admin/seller UI, Push recovery and tests.
- [x] Record current-vs-missing state and target architecture in this document.
- [x] Reconcile `COMMUNICATION_INFRASTRUCTURE.md`, `database-migrations/README.md` and this plan as each schema/relay milestone lands.

### Phase 1 — Safe seller UX cleanup
- [x] Hide the appointment reminder preference in Hebrew, English and Russian until end-to-end scheduling exists.
- [ ] Keep reminder templates/schema only where intentionally needed; do not expose a non-working feature.
- [x] Web lint/build passed for the UI change (GitHub Actions run 47645726113). No dedicated component test currently exists; add one if a suitable test harness is introduced.

### Phase 2 — Channel-neutral domain model and tenant schema

Schema and application-preference milestone completed and verified in PostgreSQL integration CI: `tenant-034-channel-neutral-communication-model.sql`, RLS postflight updates, seller-update event constraint coverage, and database-level idempotency uniqueness. `writeDryRunCommunication` now enforces the selected channel from `customer_communication_preferences`; the seller SMS settings API is a compatibility projection over that table; `writeAuthorizedCommunicationBestEffort` provides a channel-neutral entitlement/quota gate while the SMS-specific function remains a compatibility wrapper. Backend build/unit tests and the provisioning/deletion PostgreSQL integration test passed on commit `7baa08d7ea59a34689436671a97cdbceccab7bd5`. The seller UI still does not expose WhatsApp selection.
- [x] Define a shared event contract and one selected channel per event; migration `tenant-034` adds `customer_communication_preferences` and prevents accidental dual-channel selection.
- [x] Add tenant schema groundwork for idempotency keys, dispatch enqueue tracking, separate simulation/provider accounting, attempts and normalized status/error data (`tenant-034`).
- [x] Preserve encrypted PII and tenant RLS/FORCE RLS; add the new preferences table to the tenant RLS postflight.
- [x] Add unique idempotency/provider-message indexes and a bounded pending-dispatch index.
- [x] Keep legacy data readable through an additive migration; legacy SMS settings remain in place pending full dependency retirement.

### Phase 3 — Central queue, relay and worker

Queue and claim foundation implemented (not yet activated for live messages): migration `016_platform_communication_dispatch_queue.sql` creates the central reference-only queue and separate relay/dispatch cursors. `communicationQueue.ts` scans each tenant's `pending_dispatch` rows with `FOR UPDATE SKIP LOCKED`, inserts central references idempotently, and only then stamps `dispatch_enqueued_at`. If central insertion fails, the tenant transaction rolls back and the next relay pass can retry. Appointment routes nudge the relay immediately after commit (best effort), so normal messages do not wait for the periodic scan. The API process relay scheduler still runs every 15 seconds as recovery, uses a Registry advisory lock to prevent overlapping replicas, and scans tenants in bounded batches of 50 with a persisted cursor. A manual `process-communication-relay` runner is also available. The claim API takes at most one due job per tenant per batch and refuses a second in-flight job for a tenant while its lease is active, rotates the tenant cursor, increments attempts and leases jobs to a worker; expired leases can be reclaimed. Completion/retry/failure updates require the same worker ID that owns the lease.

The relay and worker are now active in the application process, but only for the provider-free simulation adapter. The Registry migration is registered in the controlled migration script and CI migration workflow; it has not been applied to Production. No provider adapter or real send exists.

- [x] Add central Registry dispatch queue with tenant/message references only; no customer phone/body is copied to Registry.
- [x] Add idempotent recovery relay for the cross-database insert/marker gap.
- [x] Add bounded tenant scanning, persistent round-robin cursor and global advisory lock for multi-instance safety.
- [x] Add bounded central job claims with `FOR UPDATE SKIP LOCKED`, one active job per tenant across batches, a persisted round-robin dispatch cursor and worker-owned leases (5–300 seconds).
- [x] Reclaim jobs whose processing lease expires and increment attempt count; worker-owned complete/retry/fail transitions refuse updates from a different worker.
- [x] Add an active worker loop that consumes claims with a bounded batch of 10 jobs and at most one job per tenant per batch; this is the simulation worker concurrency bound, not a provider throughput setting.
- [x] Process queued simulation messages promptly with a 5-second worker tick; the relay runs every 15 seconds.
- [x] Retry transient tenant/Registry database failures with capped exponential backoff and a maximum of five claims; expired 45-second leases are recoverable.
- [ ] Add provider-specific global throughput limits, graceful shutdown draining and reconciliation for provider-ambiguous outcomes.

### Phase 4 — Full simulation engine

Implemented: `writeAuthorizedCommunicationBestEffort` is the channel-neutral authorization entry point, with an SMS compatibility wrapper. It checks platform entitlement, subscription accessibility, plan limit/add-ons and seller-selected channel preference. `writeSimulationCommunication` creates a `pending_dispatch` row in `delivery_mode='simulation'`, reserves monthly units atomically in the tenant database, and uses a deterministic event key. The simulation Worker marks success as `simulated_sent`; it never decrypts recipient/message PII and never calls a provider or network API. If the seller disables an event or the platform revokes entitlement after enqueue but before simulation, the message is blocked and its reserved simulated units are refunded atomically. Current SMS policy remains one segment maximum; oversized messages are not queued. Simulation units, pending messages and provider-billed units remain separate.

- [x] Route current SMS events and future WhatsApp-compatible records through one authorization/validation interface.
- [x] Add a simulated adapter that never performs network I/O.
- [x] Use atomic simulated quota reservation under concurrent bookings; PostgreSQL integration test races two final-unit reservations and verifies only one succeeds.
- [x] Record simulated success and usage distinctly from previews and provider-billed usage.
- [x] Refund simulated units when a queued event is blocked before simulation; verified in PostgreSQL integration.
- [x] Keep communication best-effort so blocked/failed communication never rolls back appointment, CRM or waitlist changes.

### Phase 5 — Quotas and Admin/Seller reporting
- [ ] Atomic reservation and settlement/release rules for simulated and real quota.
- [ ] Keep Super Admin plan limits, business entitlements and add/subtract adjustments; extend them only where the unified channel model needs it.
- [x] Show simulation usage separately from real provider accepted/delivered/billed usage in Seller and Super Admin reporting.
- [x] Keep business-level usage scoped to the current tenant; Admin can inspect aggregate counts by tenant/channel without exposing message content.
- [ ] Verify reductions cannot go below already consumed/reserved units.

### Phase 6 — Idempotency, anti-abuse and retries
- [x] Add deterministic event keys to public booking, waitlist conversion, seller create/update/cancel/delete and customer reschedule paths; PostgreSQL uniqueness spans channels so the same event cannot be sent twice after a channel switch.
- [ ] Add provider-account global throughput controls and configurable per-recipient short-window burst protection/anomaly controls. Do not introduce an arbitrary fixed monthly cap such as 10 messages per customer; event idempotency, per-business quota and short-window burst detection are the intended layers.
- [x] Add capped retry classification and backoff for transient database/tenant failures only; permanent logical blocks are not retried.
- [x] Simulation has no provider outcome ambiguity; provider-accepted/unknown outcomes must be reconciled before any real provider retry is implemented.
- [ ] Preserve Push behavior; share helpers only with regression coverage.

### Phase 7 — Channel adapters and WhatsApp readiness
- [ ] SMS adapter contract and provider-neutral error/status mapping; no real provider configured in this project phase.
- [ ] WhatsApp adapter contract with approved-template, consent, sender and conversation-window validation.
- [ ] Per-event channel selection; never send SMS and WhatsApp duplicates by default.
- [ ] Provider callback/webhook verification, idempotency and reconciliation design.
- [ ] No Meta/provider credentials or real sends before explicit approval.

### Phase 8 — End-to-end product UX
- [ ] Seller: select channel and operational event preferences; clearly show whether channel is entitled/configured and whether mode is simulation.
- [ ] Customer: correct language, personal appointment link and no SMS/WhatsApp dependency for booking/cancellation/update.
- [x] Admin: channel access, plan quotas, manual adjustments and simulation/real usage distinction.
- [x] Admin: per-business central queue pending/processing/failed/completed counts, failed attempt count and normalized error codes (no message content or recipient PII).
- [x] Admin: audited manual requeue of up to 100 failed jobs per business, restricted to known transient database error codes; permanent blocks are not requeued.
- [ ] Admin: additional operational controls/disable actions are not required for the simulation phase.
- [ ] Keep all UI strings and legal/consent messaging in Hebrew, English and Russian.
- [ ] Reminder stays hidden until its scheduler, worker path, cancellation/staleness rules and tests are complete.

### Phase 9 — Verification and handoff
- [ ] Unit tests: templates, channel validation, idempotency, quota reservation, retries, anti-abuse and state transitions.
- [ ] Integration tests: multi-tenant isolation, concurrent booking, relay crash/recovery, worker crash/lease expiry, duplicate webhook and quota concurrency.
- [ ] Regression tests: public booking, seller manual booking, waitlist conversion, customer update/cancel, seller update/cancel, CRM independence and Push.
- [ ] Build and all relevant CI checks.
- [ ] Update architecture, migration, operations, admin and seller documentation.
- [ ] Produce a final test report and list any remaining blockers.

## 5. Acceptance rules for every phase

1. No provider API call is possible in simulation mode.
2. No communication failure can fail an appointment/CRM/waitlist action.
3. A single business event cannot create two messages for the same channel/recipient/event version.
4. Separate valid business events are not incorrectly deduplicated.
5. A business without entitlement, permission, consent or quota sends nothing.
6. One business's traffic cannot starve other businesses.
7. Tenant message content and phone numbers never move into the central Registry queue.
8. Simulation usage and provider usage remain distinguishable in all Admin/Seller reporting.
9. All customer-facing text and seller/admin UI support he/en/ru.
10. No production migration, real send, deployment or merge without explicit approval.

## 6. Current Git state

- Working branch: `feat/sms-provider-ready-simulation`, branched from `main` commit `2683f54eebb7202214219d074114c467a1d2620a`; work remains isolated from main.
- Phase 1 hides the inactive reminder switch; Web lint/build passed.
- Phase 2 includes tenant migration `tenant-034`, channel-neutral preferences, event constraint correction, RLS postflight and integration tests.
- Phase 3 includes Registry migration `016`, bounded round-robin relay, central fair claims, leases, active simulation worker and recovery primitives.
- Phase 4 adds tenant migration `tenant-035`, atomic simulation quota, cross-channel event idempotency, simulation success and no-provider worker handling. The legacy `customer_sms_settings` table and its provisioning/API sync code were removed after preferences migrated to the generic table.
- Phase 5 updates Seller and Super Admin usage reporting to distinguish simulated from provider-billed units.
- PostgreSQL integration has verified central queue fairness/lease recovery, tenant quota concurrency, and is being extended to exercise the full authorization → tenant outbox → central relay → simulation worker path.
- No real provider, provider API call, production migration, real send, deployment, PR merge or main change has occurred.
- PR #134 (`style/appointment-management-actions`) remains a separate, open, one-file presentation change; it is not part of this work.
- No Production migration, real provider configuration, deployment or merge was performed for this audit.
