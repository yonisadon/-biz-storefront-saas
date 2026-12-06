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
| Shared communication record | Tenant-scoped `communication_outbox`, with `channel='sms'|'whatsapp'` | Active simulation outbox; relay and simulation worker process it asynchronously |
| Tenant isolation | Each business has its own Tenant DB; communication records use tenant RLS / FORCE RLS | Exists and must be preserved |
| PII protection | Recipient phone, message body and management URL are encrypted at rest through `customerPiiCrypto` | Exists; retain encrypted content in Tenant DB |
| SMS content | Hebrew / English / Russian templates and GSM-7 / UCS-2 segment calculation in `smsTemplates.ts` | Exists |
| WhatsApp content | `buildAppointmentWhatsApp` reuses localized event copy without SMS segment metrics | Preview helper only; no production call sites found |
| Customer appointment link | Separate hashed customer access token; cancellation/revocation lifecycle exists | Exists; independent of SMS |
| Seller channel preferences | `customer_communication_preferences` with one selected channel per event and enabled flag | Active, RLS/FORCE RLS; old `customer_sms_settings` table was migrated and dropped in tenant migration 035 |
| Platform channel entitlement | Central `platform_channel_entitlements` supports push / SMS / WhatsApp | Exists |
| Plan quotas | Central `platform_communication_plan_limits` supports standard/plus × SMS/WhatsApp | Exists |
| Per-business allowance ledger | Central append-only `platform_business_communication_allowances`; admin can add/subtract units | Exists |
| Admin controls | Channel entitlement, plan limits, per-business quota adjustments, simulation usage, central queue health and audited transient retry | Active for simulation; real-provider controls remain future work |
| Push queue | Tenant `push_outbox` + `push_deliveries`, leases, `SKIP LOCKED`, retry and recovery | Exists separately; useful patterns, but not the same delivery semantics |
| Documentation | `docs/COMMUNICATION_INFRASTRUCTURE.md`, message catalog and appointment independence docs | Updated; this plan is the canonical end-to-end engine specification |

### 2.2 Current SMS event paths

The following routes write simulation events directly through the channel-neutral `writeAuthorizedCommunicationBestEffort`; the obsolete SMS-only compatibility wrapper has been removed:

- Public customer appointment creation.
- Seller/manual appointment creation.
- Waitlist-to-appointment conversion.
- Seller-initiated appointment update and cancellation (including deletion when a reserved appointment is removed).

Customer self-rescheduling and self-cancellation do not create SMS events.

Customer self-cancellation and customer self-rescheduling do not send SMS: the customer receives the result in the management page and should not consume the business's message quota for an action they initiated. Seller-initiated schedule/service changes send a compact business-attributed notification; seller cancellation sends a cancellation notice. Customer self-cancellation marks the linked CRM lead `customer_cancelled`, preserves the lead and seller notes, and revokes the customer's appointment access token.

The route-level writer is called inside the Tenant DB transaction. It reserves simulated quota atomically inside a savepoint, so a communication-record/quota failure does not fail the appointment action. After commit, the route nudges the relay immediately; the periodic relay remains the recovery path. This business-operation independence must remain.

### 2.3 Historical Dry Run vs current simulation

Before this implementation branch, `writeDryRunCommunication` wrote preview rows with status `dry_run`; those rows did not consume quota and did not enter a delivery queue.

That legacy writer has been removed. The current flow is:
- Check central business entitlement, subscription accessibility, plan limit and add-on adjustments.
- Check the seller's selected channel preference in the tenant DB.
- Validate the Israeli recipient number and measure GSM-7/UCS-2 segment usage. Multi-segment messages are allowed when sufficient quota exists; measured segments are simulation units, not a provider price quote.
- Insert a tenant outbox row with `status='pending_dispatch'`, `delivery_mode='simulation'` and a deterministic event idempotency key.
- Atomically reserve simulated quota in `communication_quota_counters`; if the reservation loses a concurrency race, the tentative outbox row is removed.
- Relay only tenant/message references to the central Registry queue.
- A provider-free worker marks success as `simulated_sent`. It never decrypts phone/body and never calls a provider.
- If entitlement or seller preference changes before simulation, the message is blocked and its reserved simulated units are refunded atomically.
- Provider billed/reserved counters remain separate and zero.

Legacy `dry_run` preview rows remain readable and are shown separately; new writes no longer create them.

## 2.8 Legacy direct-send audit

The current branch contains no SMS provider client, provider credentials, direct SMS API call, or Route-level synchronous send. Appointment, waitlist-scheduling and waitlist-rejection routes write an authorized event to the tenant Outbox inside the business transaction. After commit they may issue an immediate Relay nudge; this only registers the tenant/message reference in the central queue and wakes the simulation Worker. The Worker records `simulated_sent`; it does not contact an SMS/WhatsApp provider. The periodic Relay/Worker schedules are recovery. Keep this distinction explicit: immediate queue dispatch is allowed; direct provider delivery from a business Route is prohibited.

The obsolete SMS-only `writeDryRunCommunication` writer and compatibility delivery wrapper have been removed from new writes. The legacy `sms_preview` response field has also been removed from customer booking responses; the customer receives only the appointment management link, while SMS content stays in the communication ledger. Historical `dry_run` records may remain readable for audit, but must never be newly created, queued, or mistaken for sent messages.

### 2.4 WhatsApp status

- The common outbox, event preferences, authorization gate, atomic simulated quota and simulation worker support both `sms` and `whatsapp`; WhatsApp uses one channel unit and no SMS segment metadata.
- A localized WhatsApp content builder exists.
- Central plan limits, entitlements and business allowance records support WhatsApp.
- No operational WhatsApp producer route, seller-facing channel selector, provider adapter, Meta template validation, sender configuration or webhook lifecycle is enabled yet.
- Existing website WhatsApp inquiry links remain a separate customer-to-business contact flow.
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
- The seller panel remains SMS-specific for now and exposes three working event switches; the reminder switch is hidden.
- Seller usage shows monthly quota, simulated units used, remaining units, simulated message count, pending and blocked/failed counts. It clearly states that no SMS is actually sent in simulation.
- Super Admin supports SMS and WhatsApp entitlements, plan limits and per-business add/subtract adjustments.
- Admin usage is scoped to one selected business and displays simulated/provider usage separately, central queue pending/processing/failed/completed counts, failed attempt count and normalized error codes. It can manually requeue up to 100 jobs only when failure codes indicate transient DB errors. No message body or phone number is aggregated.

### 2.7 Remaining gaps and risks

1. No real SMS provider adapter, credentials, sender configuration or provider API call.
2. No real provider global throughput cap shared across multiple API instances; current limit of 10 concurrent jobs is per API process and simulation-only.
3. No configurable recipient short-window burst control/anomaly detection yet. Do not add an arbitrary monthly per-customer cap. Public waitlist intake currently has a route limit of 5 requests/hour per IP, a global server limit of 120 requests/minute, and exact duplicate prevention by phone + services + preferred date/time. It does not yet enforce a per-phone rolling limit across different requests or a per-business daily request ceiling. Thresholds for those controls remain to be agreed from usage data; no arbitrary customer cap has been introduced. Fastify's default rate-limit store is process-local unless configured otherwise; verify multi-instance behavior before treating it as a distributed abuse control.
4. No real-provider quota reservation/settlement, callback/webhook verification, duplicate callback handling or ambiguous-outcome reconciliation. `communication_outbox` already has an internal UUID plus `provider_name` / `provider_message_id` fields and a uniqueness index, but a provider-specific webhook correlation/routing mechanism is not implemented. Before selecting a provider, define how callbacks map safely to the tenant/message without scanning tenant databases; use a signed internal correlation reference or a PII-free central provider-message index where supported.
5. WhatsApp has shared schema/authorization/simulation groundwork, but no operational producer, seller channel selector, Meta consent/template/window validation, sender onboarding or provider adapter.
6. Push remains a separate delivery system; shared retry helpers are not yet extracted, and Push regression coverage is still required before any unification.
7. Reminder remains hidden until scheduler, staleness/cancellation behavior and end-to-end tests exist.
8. Admin can requeue transient DB failures, but no broader operational dashboard or manual recovery for unknown provider outcomes exists.
9. Full regression matrix still needs to cover all appointment routes and ensure communication never changes booking/CRM/waitlist behavior.

## 3. Target architecture

### 3.1 Data ownership

- Detailed message data (encrypted phone, encrypted body, encrypted management URL, language, event and status history) stays in the relevant Tenant DB.
- The central Registry queue stores only routing/dispatch metadata and references: tenant ID, tenant outbox message ID, channel, priority, status, schedule, attempts, lock/lease and timestamps. Do not copy phone numbers or message bodies into the Registry.
- The Registry queue is the global scheduling point across businesses. A worker always opens the correct Tenant DB before reading or updating message content.

### 3.2 Reliable dispatch

The Tenant DB remains the source of truth for the communication event and is written in the same transaction as the appointment event. After commit, the application immediately nudges a relay to register the central queue reference. A durable periodic recovery relay scans undispatched Tenant outbox records and idempotently repairs a failed post-commit enqueue. The central queue has a unique key on tenant + Tenant outbox ID, so a relay retry cannot create a second dispatch job.

This explicitly handles the cross-database dual-write gap; a plain second insert with no relay is not sufficient.

### 3.3 Worker and scheduling

- Process promptly after commit using the post-commit relay nudge; periodic relay/worker ticks are recovery, not the initial send schedule.
- Current simulation worker runs every 5 seconds, claims up to 10 jobs per process and does not overlap its own batches.
- Central claim uses a round-robin tenant cursor, `FOR UPDATE SKIP LOCKED`, a 45-second lease and at most one active in-flight job per tenant across worker instances.
- Transient tenant/Registry DB failures retry with capped exponential backoff and up to five claims; expired leases can be reclaimed.
- A real-provider global throughput cap across API instances is still required before provider activation.
- Re-check business status, channel entitlement and seller preference before simulation. Real provider consent/template/quota checks will be added in the provider adapter.
- Never wait for a provider response inside the appointment HTTP transaction.
- Recovery scans stale leases and undispatched records; recovery must be safe to run more than once.

### 3.4 Statuses and accounting

Keep simulation and real provider accounting distinct.

Simulation path:
- Uses the same event creation, validation, queue, worker and idempotency path; future anti-abuse controls must be shared rather than bypassed.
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
- Public waitlist intake additionally needs privacy-preserving per-tenant/per-phone-hash rolling limits, with a clear customer-facing response and a seller-visible abuse signal. Keep legitimate multiple services/dates possible; choose thresholds from observed usage rather than an arbitrary lifetime/monthly cap.
- Outbound transactional notifications need a recipient-level short-window burst guard across distinct appointment event versions. Idempotency alone blocks duplicates of the same event but does not stop repeated legitimate-looking updates from flooding one recipient.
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

Schema and application-preference milestone completed and verified in PostgreSQL integration CI: `tenant-034-channel-neutral-communication-model.sql`, RLS postflight updates, seller-update event constraint coverage, and database-level idempotency uniqueness. The legacy `writeDryRunCommunication` writer and SMS-only compatibility delivery wrapper have been removed from new event creation; all new events use `writeAuthorizedCommunicationBestEffort` and the channel-neutral preferences/quota gate. The seller SMS settings API remains a compatibility projection over the generic preferences table; this is a settings/API compatibility layer, not a second delivery path. Historical `dry_run` rows remain readable for audit/history, but no new code writes them and they are not queued or delivered. The seller UI still does not expose WhatsApp selection.
- [x] Define a shared event contract and one selected channel per event; migration `tenant-034` adds `customer_communication_preferences` and prevents accidental dual-channel selection.
- [x] Add tenant schema groundwork for idempotency keys, dispatch enqueue tracking, separate simulation/provider accounting and normalized status/error data (`tenant-034`); retry attempts/leases live only in the central queue.
- [x] Preserve encrypted PII and tenant RLS/FORCE RLS; add the new preferences table to the tenant RLS postflight.
- [x] Add unique idempotency/provider-message indexes and a bounded pending-dispatch index.
- [x] Migrate existing SMS preferences to the generic table and remove the obsolete `customer_sms_settings` table after migration.

### Phase 3 — Central queue, relay and worker

Queue and claim foundation is active for simulation: Registry migration `016_platform_communication_dispatch_queue.sql` creates the central reference-only queue and separate relay/dispatch cursors. `communicationQueue.ts` scans each tenant's `pending_dispatch` rows with `FOR UPDATE SKIP LOCKED`, inserts central references idempotently, and only then stamps `dispatch_enqueued_at`. If central insertion fails, the tenant transaction rolls back and the next relay pass can retry. Appointment routes nudge the relay immediately after commit (best effort), so normal messages do not wait for the periodic scan. The API process relay scheduler still runs every 15 seconds as recovery, uses a Registry advisory lock to prevent overlapping replicas, and scans tenants in bounded batches of 50 with a persisted cursor. A manual `process-communication-relay` runner is also available. The claim API takes at most one due job per tenant per batch and refuses a second in-flight job for a tenant while its lease is active, rotates the tenant cursor, increments attempts and leases jobs to a worker; expired leases can be reclaimed. Completion/retry/failure updates require the same worker ID that owns the lease.

The relay and worker are now active in the application process, but only for the provider-free simulation adapter. The Registry migration is registered in the controlled migration script and CI migration workflow; it has not been applied to Production. No provider adapter or real send exists.

- [x] Add central Registry dispatch queue with tenant/message references only; no customer phone/body is copied to Registry.
- [x] Add idempotent recovery relay for the cross-database insert/marker gap.
- [x] Add bounded tenant scanning, persistent round-robin cursor and global advisory lock for multi-instance safety.
- [x] Add bounded central job claims with `FOR UPDATE SKIP LOCKED`, one active job per tenant across batches, a persisted round-robin dispatch cursor and worker-owned leases (5–300 seconds).
- [x] Reclaim jobs whose processing lease expires and increment attempt count; worker-owned complete/retry/fail transitions refuse updates from a different worker.
- [x] Add an active worker loop that consumes claims with a bounded batch of 10 jobs per API process and at most one active in-flight job per tenant across batches; this is a simulation concurrency bound, not a provider throughput setting.
- [x] Process queued simulation messages promptly with a 5-second worker tick; the relay runs every 15 seconds.
- [x] Retry transient tenant/Registry database failures with capped exponential backoff and a maximum of five claims; expired 45-second leases are recoverable.
- [x] Retry database cold-start/network errors consistently at connection initialization and worker classification, including PostgreSQL startup/shutdown states (`57P01`–`57P03`), connection states (`08000`, `08001`, `08003`, `08006`) and transient DNS/network errors (`EAI_AGAIN`, `ENETUNREACH`).
- [ ] Add provider-specific global throughput limits, graceful shutdown draining and reconciliation for provider-ambiguous outcomes.

### Phase 4 — Full simulation engine

Implemented: `writeAuthorizedCommunicationBestEffort` is the channel-neutral authorization entry point, with an SMS compatibility wrapper. It checks platform entitlement, subscription accessibility, plan limit/add-ons and seller-selected channel preference. `writeSimulationCommunication` creates a `pending_dispatch` row in `delivery_mode='simulation'`, reserves monthly units atomically in the tenant database, and uses a deterministic event key. The simulation Worker marks success as `simulated_sent`; it never decrypts recipient/message PII and never calls a provider or network API. If the seller disables an event or the platform revokes entitlement after enqueue but before simulation, the message is blocked and its reserved simulated units are refunded atomically. SMS can contain multiple segments. The exact measured segment count is reserved from the monthly quota; the message is blocked only when the available quota is insufficient. Simulation units, pending messages and provider-billed units remain separate.

- [x] Route current SMS events and future WhatsApp-compatible records through one authorization/validation interface.
- [x] Add a simulated adapter that never performs network I/O.
- [x] Use atomic simulated quota reservation under concurrent bookings; PostgreSQL integration test races two final-unit reservations and verifies only one succeeds.
- [x] Record simulated success and usage distinctly from previews and provider-billed usage.
- [x] Refund simulated units when a queued event is blocked before simulation; `platformAuth.integration.ts` exercises enqueue → relay → worker block after preference change and verifies the quota is released.
- [x] Keep communication best-effort so blocked/failed communication never rolls back appointment, CRM or waitlist changes.

### Phase 5 — Quotas and Admin/Seller reporting
- [x] Atomic reservation and release rules for simulated quota; `platformAuth.integration.ts` races two final-unit reservations and verifies only one succeeds, then verifies quota refund when a queued event is blocked before simulation.
- [ ] Real provider reservation/settlement rules (must remain separate from simulated units).
- [x] Keep Super Admin plan limits, business entitlements and add/subtract adjustments; the unified simulation usage is reported separately.
- [x] Show simulation usage separately from real provider accepted/delivered/billed usage in Seller and Super Admin reporting.
- [x] Keep business-level usage scoped to the current tenant; Admin can inspect aggregate counts by tenant/channel without exposing message content.
- [x] Prevent quota reductions below consumed simulation units or provider reserved/billed units by checking the tenant quota counter; validation helper is covered by unit tests.

### Phase 6 — Idempotency, anti-abuse and retries
- [x] Add deterministic event keys to public booking, waitlist conversion, seller create/update/cancel/delete paths; PostgreSQL uniqueness spans channels so the same event cannot be sent twice after a channel switch. Customer self-update/cancel intentionally create no SMS event.
- [ ] Add provider-account global throughput controls and configurable per-recipient short-window burst protection/anomaly controls. Do not introduce an arbitrary fixed monthly cap such as 10 messages per customer; event idempotency, per-business quota and short-window burst detection are the intended layers.
- [x] Add capped retry classification and backoff for transient database/tenant failures only; permanent logical blocks are not retried. Unit tests cover transient/permanent classification and exponential delay.
- [x] Simulation has no provider outcome ambiguity; provider-accepted/unknown outcomes must be reconciled before any real provider retry is implemented.
- [ ] Preserve Push behavior; share helpers only with regression coverage.

### Phase 7 — Channel adapters and WhatsApp readiness
- [ ] SMS adapter contract and provider-neutral error/status mapping; no real provider configured in this project phase.
- [x] Add dedicated `waitlist_rejected` event, Hebrew/English/Russian templates, seller preference, outbox event constraint and tenant migration `tenant-036-waitlist-rejection-communication.sql`, and central queue event constraint migration `017_platform_waitlist_rejection_dispatch.sql`. It is emitted only on the seller's transition into `rejected`; no SMS is sent on waitlist creation. The scheduled appointment confirmation continues to include its personal management link.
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
- [x] Additional operational disable controls are intentionally deferred; entitlement, seller preference and audited transient retry cover the simulation phase.
- [ ] Keep all UI strings and legal/consent messaging in Hebrew, English and Russian.
- [ ] Reminder stays hidden until its scheduler, worker path, cancellation/staleness rules and tests are complete.

### Phase 9 — Verification and handoff
- [x] Unit tests: simulation writer, channel validation, idempotency, multi-segment SMS quota accounting, quota exhaustion, queue claim/lease SQL contracts, transient infrastructure retry classification, and SMS/WhatsApp event-copy coverage in Hebrew, English and Russian.
- [x] PostgreSQL integration: tenant schema/RLS and provisioning, cross-channel idempotency, concurrent quota reservation, full authorization → tenant outbox → central relay → simulation worker, preference-change block/refund, central queue fairness, one-active-job-per-tenant, expired-lease recovery and transient-only Admin requeue are exercised by `platformAuth.integration.ts` and `communicationQueue.integration.ts`.
- [x] Fastify route-level integration: public booking with SMS disabled and enabled, seller manual booking, customer self-reschedule/cancel, seller update/cancel, waitlist scheduling and waitlist rejection.
- [x] Public booking and seller manual booking: personal management links are created independently of SMS; authorized confirmations reach the central queue and complete simulation without a provider.
- [x] Customer self-reschedule/cancel remain SMS-independent; CRM lead status and note preservation are verified through the actual API routes.
- [x] Seller-initiated update and cancellation enter the central queue and complete simulation through the actual management API.
- [x] Waitlist scheduling creates an appointment and completes confirmation simulation; rejection creates one idempotent `waitlist_rejected` event, without an appointment or management link.
- [x] Waitlist rejection still succeeds when the seller disables that SMS preference, and no outbox event is created.
- [ ] Additional failure-path tests: exhausted quota and transient communication/database failure during waitlist rejection; seller action must still succeed.
- [ ] Dedicated route regression for seller update/cancel of the exact appointment created from a waitlist entry (generic seller update/cancel routes are already covered).
- [x] Route-level regression: deleting a reserved seller appointment preserves the outbox message and deterministic idempotency key after the appointment foreign key is set to NULL.
- [ ] Broader Push independence matrix and additional CRM edge cases remain.
- [ ] Provider webhook/duplicate callback tests (not applicable until a provider adapter exists).
- [x] Latest backend build and unit tests passed on commit `a742751ee7154f0f870d6b0d6f988886e80f54d5` (GitHub Actions run `47685941476`), including explicit Registry readiness probing, expanded cold-start error classification and three-language message-template coverage.
- [x] PostgreSQL integration passed on the same code commit (GitHub Actions run `47685941434`): central queue fairness/lease recovery, tenant provisioning/RLS, quota concurrency, full provider-free simulation and quota refund after a seller preference change.
- [x] Web build/lint passed on 2026-12-06 (GitHub Actions run `47645726113`); no web source changed in the subsequent backend-only work.
- [x] Web build/lint passed after Seller and Super Admin quota-label changes (commit `a9de9983a31dd62bef6c706b2093d3d82dabb067`).
- [x] PostgreSQL queue and provisioning/deletion integration passed on commit `531bc4253bc372dd586f4d2c710fe87eeee1d9f2`, including customer update/cancel, seller update/cancel and CRM note preservation.
- [x] Update architecture, migration, operations, admin and seller documentation.
- [x] Produce a final test report and list any remaining blockers (see final handoff summary in this conversation).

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

## 6. Implemented technical contract (current branch)

### 6.1 Migrations and ownership

- Registry migration `016_platform_communication_dispatch_queue.sql`:
  - `platform_communication_dispatch_queue` stores only tenant/message references, channel, event type, priority, status, attempts, available time, lease owner/expiry, normalized error code and timestamps.
  - `platform_communication_relay_state` stores independent relay and dispatch round-robin cursors.
  - Central queue uniqueness is tenant + Tenant outbox message ID.
- Tenant migration `tenant-034-channel-neutral-communication-model.sql`:
  - Adds channel-neutral `customer_communication_preferences` (one selected channel per event, enabled flag) with RLS/FORCE RLS.
  - Adds event-level idempotency, delivery mode, quota-unit, simulation/provider accounting and dispatch/error metadata to `communication_outbox`.
  - Extends event/status constraints, including `appointment_updated_by_business`.
- Tenant migration `tenant-035-atomic-communication-simulation-quota.sql`:
  - Adds `communication_quota_counters` keyed by tenant + channel + UTC month, with separate simulation used, provider reserved and provider billed units; RLS/FORCE RLS applies.
  - Changes idempotency uniqueness to tenant + event key across channels.
  - Drops obsolete `customer_sms_settings` after preferences have been copied to the generic table.
- Recipient phone, message body and management URL remain encrypted in the Tenant DB. Registry queue and Admin queue-health results contain no customer PII.
- Retry attempts and leases exist only in the Registry queue; they are not duplicated in the Tenant outbox.

### 6.2 Event and delivery flow

1. Appointment/CRM/waitlist route calls `writeAuthorizedCommunicationBestEffort` (SMS routes use the compatibility wrapper).
2. The writer checks central channel entitlement, subscription accessibility and effective plan + allowance quota.
3. In the Tenant transaction it checks the seller-selected channel, validates the Israeli phone and calculates the actual GSM-7/UCS-2 segment count, inserts an idempotent `pending_dispatch` / `simulation` outbox row, and atomically reserves simulated units.
4. A duplicate event key consumes no additional quota. A missing entitlement, invalid number, disabled event or insufficient segment quota creates no queued message.
5. After the business transaction commits, the route nudges `dispatchCommunicationOutboxAfterCommit`. The 15-second relay scanner remains the recovery path.
6. Relay inserts a reference into Registry and only then marks the Tenant outbox row as dispatched. If Registry insertion fails, the Tenant transaction rolls back and the next relay pass can retry.
7. The simulation Worker claims jobs fairly, checks entitlement and seller preference again, then marks success as `simulated_sent`. If blocked before simulation, it refunds the reserved units atomically.
8. Appointment/CRM/waitlist responses never wait for a provider and never fail because communication is unavailable.

### 6.3 Queue and retry parameters

- Post-commit relay nudge: immediate best effort.
- Relay recovery tick: every 15 seconds; up to 50 tenants per scan; Registry advisory lock prevents overlapping relay replicas.
- Worker tick: every 5 seconds; up to 10 jobs per API process; local batches do not overlap.
- Tenant fairness: round-robin cursor; at most one active in-flight job per tenant across all worker instances.
- Lease: 45 seconds in the active worker (claim API permits 5–300 seconds).
- Registry route resolution retries up to seven attempts with 1–5 second delays; Tenant connection/transaction initialization retries up to six attempts with 250ms–3s increasing delays. Worker/Relay clients now verify Registry readiness with `SELECT 1` inside the bounded retry before issuing their first queue statement. Once a job is claimed, the Worker applies capped exponential retry (30, 60, 120, 240 seconds) for up to five claims. Expired leases can be reclaimed. The 5-second Worker tick and 15-second Relay scan provide additional recovery; a cold-start failure must leave the Tenant outbox eligible for a later relay pass.
- Admin manual retry: up to 100 failed jobs per business, and only known transient DB error codes. Permanent blocks are not requeued.
- These are simulation worker parameters. A provider-account global throughput limit across multiple API processes is still required before real provider activation.

### 6.4 Status and quota semantics

- Legacy `dry_run` / `preview`: historical content previews only; no quota consumption.
- `pending_dispatch`: authorized simulation event waiting for central processing.
- `simulated_sent`: provider-free simulation completed; this is not a real customer delivery.
- `blocked`: event was no longer eligible before simulation; its reserved simulated units are refunded.
- `failed`: terminal queue/processing failure; retryable DB failures can be manually requeued by Admin.
- Provider accepted/delivered/failed/unknown states and provider-billed units remain reserved for a future adapter. No provider API is called now.
- SMS may span multiple segments; simulation reserves the exact segment count (UCS-2/GSM-7). WhatsApp simulation uses one channel unit and no SMS segment metadata.

### 6.5 UI and API surfaces

- Seller SMS settings: `GET/PATCH /manage/:token/sms/settings`, backed by generic channel preferences. Reminder remains hidden.
- Seller SMS usage: simulation units, monthly quota/remaining, simulated message count, pending and blocked/failed counts.
- Super Admin: existing channel entitlement/plan/allowance controls; usage per business/channel; central queue pending/processing/failed/completed counts; normalized failure codes; audited transient retry.
- WhatsApp entitlements, plan limits, preferences, generic authorization and simulation data model exist, but no seller channel selector or operational WhatsApp producer is enabled.
- Customer booking/update/cancel remains independent of communication. Booking responses expose simulation metadata only; they must never claim an actual SMS was delivered.

### 6.6 Verification completed so far

- Backend build and unit-test CI passed on commit `38900959deda40e7b9c1a8f2f09efca9dbb8b219`.
- Web build/lint passed after the latest Seller and Super Admin quota-label changes.
- PostgreSQL integration passed on commit `531bc4253bc372dd586f4d2c710fe87eeee1d9f2` for tenant migration/RLS, cross-channel idempotency, quota concurrency, queue fairness/leases/recovery, full simulation, customer self-update/cancel, seller update/cancel and CRM note preservation.
- Intermediate CI failures were investigated and corrected (outdated template assertions, CRM notes stored in `lead_notes`, and a duplicate test variable); the latest relevant runs passed.
- Still not verified end-to-end: full Push independence matrix, explicit live cold-start/wake-up integration against a sleeping Railway database, and real provider retry/webhook behavior. The provider adapter is intentionally not connected. Unit coverage verifies that transient DNS/network and PostgreSQL startup/shutdown codes are classified for retry; it does not simulate Railway sleeping. The Tenant outbox already has an internal message UUID and provider message ID fields, but webhook-to-tenant correlation still needs a provider-aware design.
- No Production migration, provider credentials, real message, deployment or merge has occurred.

## 7. Current Git state

- Working branch: `feat/sms-provider-ready-simulation`, branched from `main` commit `2683f54eebb7202214219d074114c467a1d2620a`; work remains isolated from main.
- Phase 1 hides the inactive reminder switch; Web lint/build passed.
- Phase 2 includes tenant migration `tenant-034`, channel-neutral preferences, event constraint correction, RLS postflight and integration tests.
- Phase 3 includes Registry migration `016`, bounded round-robin relay, central fair claims, leases, active simulation worker and recovery primitives.
- Phase 4 adds tenant migration `tenant-035`, atomic simulation quota, cross-channel event idempotency, simulation success and no-provider worker handling. The legacy `customer_sms_settings` table and its provisioning/API sync code were removed after preferences migrated to the generic table.
- Phase 5 updates Seller and Super Admin usage reporting, central queue health, normalized failure codes and audited retry of transient DB failures.
- PostgreSQL integration verifies central queue fairness/lease recovery, one active job per tenant, transient-only admin requeue, cross-channel idempotency, atomic quota concurrency, full authorization → tenant outbox → central relay → simulation worker flow, and quota refund when a queued event is blocked.
- Appointment routes now nudge the relay immediately after commit; the periodic relay remains the recovery path.
- CI passed on implementation commit `83c6310948b832a9926b8c62b76e1ec7875acccf`: Backend build, Web build/lint, central queue PostgreSQL integration and provisioning/deletion/full simulation PostgreSQL integration. The latest backend build and unit tests also passed on `2510c48aa407a5decbaa082a894f4f9191809bb2`, including the new three-language SMS/WhatsApp template matrix and expanded transient-error classification. The provisioning/deletion + central queue integration workflow passed on `969828a46d8c88afb392afebb8dbc4910c3aa897`; no route code changed in the subsequent retry/test commits.
- No real provider, provider API call, production migration, real send, deployment, PR merge or main change has occurred.
- PR #134 (`style/appointment-management-actions`) remains a separate, open, one-file presentation change; it is not part of this work.
- No Production migration, real provider configuration, deployment or merge was performed for this audit.


## 12. Appointment notification policy update (2026-12-06)

- Customer self-rescheduling does not enqueue an SMS. The customer is already on the management page and receives the updated appointment details there; no business quota is consumed for this self-initiated action.
- Seller-initiated schedule/service changes enqueue `appointment_updated_by_business` using a concise message that identifies the business and the new appointment date/time.
- Seller cancellation continues to enqueue a cancellation message. Customer self-cancellation remains silent and releases the appointment/CRM access as implemented.
- Appointment confirmation content was shortened to retain the business, service, date/time and management link while removing greeting, decorative lines and emoji. The exact simulated segment count is measured from the final content; the target is to reduce segment usage, not promise a fixed count.
- The current GSM-7/UCS-2 counter is an estimate for planning simulation quotas. Provider pricing, concatenation handling, sender settings, Unicode treatment and billing increments must be verified against the selected provider before showing real monetary cost or activating provider billing. Do not equate simulated segments with a fixed shekel amount.
