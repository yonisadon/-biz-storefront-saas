# Shared storage MVP — implementation workstream

Status (2026-12-31): the branch contains Shared/Dedicated multi-server provisioning and routing, target-aware maintenance and communication paths, staged deletion with Super Admin history/retry visibility, immutable target-aware deletion snapshots, and expanded failure-injection coverage. The latest verified code checkpoint is `6b89203e13d0adcd9dc4d78c4e5b8f1efc07563f`: Backend Build/unit tests passed (run `53038188350`) and the business provisioning/deletion lifecycle integration passed end-to-end (run `53038188354`). That lifecycle run includes Shared tenant isolation, neighbor preservation, rollback, Registry-finalization retry, primary/secondary Dedicated deletion, and provider-free Shared communication/Relay/Worker/Wakeup coverage across distinct PostgreSQL clusters. No real SMS/provider dispatch occurred. Code-level deletion verification is complete; real backup/restore, real S3 Staging acceptance, target availability/secrets, full post-sync PR CI, remaining maintenance-job secondary acceptance, bounded-batch continuation, existing-business Move and isolated Staging remain open. No Production rollout is authorized.

## Working index — authoritative current decisions and status

This index is the first place to check before adding another audit note. Dated sections below preserve evidence/history. If older wording conflicts with this index, this index describes the current branch code; historical notes must not be treated as current implementation status.

### Decisions currently settled

- Support both **Shared DB** and **Dedicated DB**, with multiple registered PostgreSQL storage servers.
- Existing businesses remain on their persisted current storage placement. Changing defaults never moves or reassigns existing businesses.
- Registry remains in its current location for the initial implementation. Independent Registry hosting is a future capability, not an MVP prerequisite.
- Server IDs and database/target identities are stored in Registry. `storage_servers.secret_reference` stores only the environment-variable name for the server admin connection. Connection strings and credentials remain in deployment-managed environment secrets; they are never stored in Registry rows or exposed to browser clients.
- Primary storage server defaults to `DATABASE_ADMIN_URL` + `APP_DATABASE_URL`; optional `STORAGE_SERVER_PRIMARY_ADMIN_DATABASE_URL` + `STORAGE_SERVER_PRIMARY_DATABASE_URL` allow Registry and primary Tenant storage to move to different PostgreSQL hosts later without changing resolver code.

#### Initial PostgreSQL server registration — operator setup, then Super Admin

- Server registration is **not** done by pasting a database URL into the Super Admin form. A deployment operator first adds the credentials as environment secrets to the relevant backend deployment. The Registry stores only an env-key reference.
- Primary server defaults: admin URL DATABASE_ADMIN_URL, runtime URL APP_DATABASE_URL. Optional primary overrides: STORAGE_SERVER_PRIMARY_ADMIN_DATABASE_URL and STORAGE_SERVER_PRIMARY_DATABASE_URL.
- Every additional server ID (example secondary) requires two backend secrets: STORAGE_SERVER_SECONDARY_ADMIN_DATABASE_URL (privileged provisioning/admin connection) and STORAGE_SERVER_SECONDARY_DATABASE_URL (runtime connection whose PostgreSQL login must be app_runtime with a strong configured password).
- Then Super Admin registers the server using its stable ID, display name and provider label. The API verifies both configured connections and probes the admin connection; it stores the env reference, never the URL/password.
- After registration, Super Admin initializes a Shared target on that server. Only after successful schema migrations, role configuration, RLS postflight and app_runtime connection probe does the target become ready/selectable.
- Staging and Production must each have their own secrets, server IDs/Registry rows, databases and media bucket. Never copy Production connection strings into Staging or register a Production host in Staging. The initial setup must be performed independently in each environment.

- **The Super Admin controls the complete default placement for future owner self-signups:** storage mode (`shared` or `dedicated`), storage server ID, and—when mode is Shared—the exact ready Shared target on that server. The saved policy is persisted in `app.storage_default_policy`. The Super Admin UI exposes these controls; the API validates that the selected server is enabled and that the Shared target belongs to that server and is ready, migrated, and readiness-verified. Provisioning now passes the persisted `default_shared_target_id` into the planner rather than resolving a possibly different target by server alone.
- Owner self-signup remains its own workflow. It reads the saved administrator policy and provisions on that mode/server/target without exposing storage controls to the business owner. It must not silently use the current UI selection or a stale default.
- Super Admin manual business creation remains a separate workflow. The admin can explicitly choose mode and server for that individual business; that explicit choice overrides the global default for that creation only and does not mutate the saved default.
- A first successfully initialized Shared target bootstraps Shared as the default only if no administrator policy row already exists. A previously saved Dedicated or other administrator-selected policy must never be overwritten by that bootstrap.
- Changes to the saved default affect future provisioning only. Every started provisioning/deletion/move operation must retain an immutable snapshot of its resolved target.
- For the MVP, each storage server has one designated ready Shared target. The Registry model can support more targets later; no tenant signup UI exposes target selection.
- Dedicated provisioning creates a database for that business on the selected server. Shared provisioning initializes only that tenant's rows inside an already provisioned Shared database.
- Tenant runtime access is resolved by persisted tenant assignment (server + mode + physical database/target), not by the current default. Registry-owned platform data stays in Registry; tenant-owned operational data stays in the tenant's resolved database; binary media remains in external media storage with tenant-scoped keys.
- Shared deletion removes only the selected tenant's rows and must leave the Shared database and other tenants intact. Dedicated deletion may drop only the exact Dedicated database recorded in the deletion operation snapshot. Missing, malformed, or unverified placement must fail closed.
- **Deletion recovery decision (user-approved 2026-12-28): staged/saga deletion is accepted.** Suspend the business, persist an immutable manifest/target snapshot, remove external media, then delete tenant/database data and finalize Registry state. If any step fails, do not mark deletion complete; preserve the deletion request and enough state for safe retry/reconciliation. This is not cross-service atomicity. A full deletion review must test every partial-failure boundary for Shared and Dedicated, including S3 failures, retry idempotency, Registry/assignment consistency, and protection of neighboring Shared tenants.
- Existing-business Move is a distinct workflow; never implement it as a direct assignment update or a blind DROP/recreate.
- No Production database, live migration, existing tenant assignment, or running storage service may be changed without the user's explicit authorization.

### Baseline implementation and verification snapshot (2026-12-28; superseded by the dated 2026-12-29 checkpoints below)

| Area | Branch code status | Verification / remaining work |
|---|---|---|
| Registry storage catalog, server/target records, assignments and default policy | Implemented in Migration 044 and Super Admin storage routes | CI migration checks pending; not applied to Production |
| Admin-configurable default placement | API and Super Admin UI support mode + server + Shared target; changes persist in Registry | Needs final end-to-end HTTP/browser coverage |
| Owner self-signup | Separate workflow reads saved mode/server policy and uses shared provisioning primitives | Authenticated HTTP Shared signup, exact assignment/tenant-row verification, injected partial failure, rollback and successful retry tests added; CI pending |
| Super Admin manual business creation | Separate workflow supports per-business mode/server override | Integration coverage exists; browser E2E and failure-state coverage remain |
| Shared target/server setup | Server registration, Shared initialization, runtime-role setup, RLS postflight and app_runtime probe implemented | Isolated PostgreSQL CI pending; no live server setup performed |
| Tenant routing | Resolver/pools use persisted assignment and server + physical DB identity; legacy Dedicated fallback retained | Source inventory reviewed; CI and broader negative cross-tenant tests pending |
| Platform/Super Admin operations | Platform metadata, accounts, subscriptions, permissions, domains, legal content and central queues remain Registry-owned; tenant details use tenant-aware access | Lifecycle reconciliation and multi-target runtime coverage remain |
| Media, Push, Calendar, CRM, Outbox/Relay/Worker | Tenant DB paths use target-aware access; external media uses tenant-scoped keys | Shared Outbox→Relay→Worker preparation, duplicate suppression, and successful targeted Wakeup recovery now have multi-target integration source; provider dispatch is skipped. Wakeup generation-fencing/failure-retry, CRM cleanup, Calendar sync and Push Recovery still lack physical secondary-target acceptance; CI pending |
| Deletion | Shared tenant-only cleanup and exact-target Dedicated deletion implemented with immutable target + media snapshots; OAuth revocation follows snapshot persistence; missing Dedicated DB fails closed without a prior snapshot | Shared-neighbor preservation and logical secondary-server deletion are covered; non-empty media manifest, object-store partial failure/retry, Shared finalization failure and target-aware Super Admin history remain open; CI pending; no Production deletion run |
| Existing-business Move | Contract documented only; not implemented | Must implement copy, validation, cutover, rollback, retry and separately approved source cleanup |
| Tenant schema migrations | Migrations are grouped by physical target; Shared schema migration runs once per physical Shared DB | CI migration checks pending; no Production migration run |
| Tenant runtime-role and Shared isolation checks | app_runtime setup and RLS postflight are part of Shared provisioning; the disposable Shared smoke fixture checks tenant-scoped row isolation for its covered tables | Remaining runtime/integration checks are part of Shared functional acceptance; no broader cybersecurity audit is in scope. Any live Production preflight requires separate explicit authorization |
| Source inventory | Reviewed all 86 TypeScript/JavaScript files under `backend/src` and `backend/scripts` | Source-level inspection is not runtime proof |
| Waitlist catalog conflict response | Intentionally excluded from PR 168; TODO comments remain at catalog patch/delete paths for a separate PR | Do not reintroduce into storage PR |
| CI | Branch workflows cover backend/web builds, Registry and tenant migrations, lifecycle provisioning/deletion, Shared RLS and DB-role smoke tests | Latest runs remain queued/in progress; do not report green until all required head checks finish |

### Operational path inventory — source review (2026-12-28)

| Process family | Control-plane source | Tenant data access | Current source finding |
|---|---|---|---|
| Public storefront/customer APIs | Host/slug resolution and subscription/entitlement checks use Registry | Catalog, booking, waitlist, reviews, customer preferences and push consent use `withTenant` | Registry lookups are platform metadata; tenant reads/writes are target-resolved |
| Business management | Subscription/plan/retention policy checks use Registry | Business profile, settings, hours, calendar, CRM, reviews, waitlist and outbox use `withTenant` | Business profile writes use the business-sync ledger to reconcile Registry mirror and Tenant row |
| Super Admin | Accounts, subscriptions, domain, storage policy, central queues and audit use Registry | Tenant-specific details/actions use `getTenantAdminConnectionString` / stored assignment | Direct tenant admin connections resolve server + DB from the persisted assignment; legacy fallback is restricted to primary Dedicated |
| Communication Relay / Worker / Wakeup / Safety Sweep | Runner preflight and wakeups use central Registry only; the optional Safety Sweep enumerates active Registry businesses with a normalized assignment or legacy mapping | Relay, queue↔Outbox reconciliation and monthly-summary repair call `withTenant(tenantId)`, which resolves the persisted server + database assignment and sets transaction-local tenant context | Safety Sweep is disabled by default. Source review confirms target-aware routing, but multi-target sweep integration/failure-injection tests remain open; missing/unready target credentials fail closed per tenant and are counted as sweep failures |
| Push recovery | Registry scan finds active tenants with normalized or legacy mapping | `processPushOutboxForTenant` / `pushService.ts` use `withTenant` | Per-tenant failures are isolated and counted; advisory lock prevents overlapping recovery runs |
| Media cleanup | Registry scan finds active tenants | `mediaCleanup.ts` uses `withTenant`; object keys are tenant-scoped | Media rows are retained when external deletion fails, enabling retry |
| CRM retention cleanup | Registry owns retention policy, central queue summaries and global usage | Script resolves each normalized assignment via `resolveReadyStorageAssignment`; legacy fallback is primary Dedicated only | Runtime connection is resolved per tenant; malformed or conflicting mapping fails closed |
| Customer PII index backfill | Registry enumerates tenant assignments | Script resolves target-aware runtime URL and sets tenant context in transaction | Backfill does not assume primary for normalized assignments |
| Lead-delete grant maintenance | Registry enumerates tenant assignments | Script uses target-aware admin connection resolver | Permission-only script; no business data deletion |
| Google Calendar sync | Registry enumerates active tenants with storage assignments | `processGoogleCalendarJobs` uses `withTenant` | Job selection is central; job state/token access is tenant-routed |
| Business email verification | Platform users, tokens, consents and owner association are Registry-owned | Business provisioning starts only after authenticated owner calls the separate `/business` flow | Brevo is an external delivery provider; no tenant DB is required for account verification |
| Tenant schema migration | Registry enumerates and groups physical targets | Admin URL resolves by server + database; migrations run once per physical target | Shared targets are grouped once; Dedicated targets per business |

The legacy `getTenantDatabase` helper is intentionally a primary-Dedicated compatibility resolver for unnormalized/legacy mappings only. It must not be used as a general resolver for new Shared or remote placements. The old bulk migration script is separately guarded by explicit opt-in and is not an owner signup path.

### Remaining implementation and environment gates

0. Create a fully isolated Staging environment before any rollout: separate Vercel project/environment and Railway backend service, isolated Registry PostgreSQL and tenant PostgreSQL (including at least one Shared DB and Dedicated DB), separate object-storage bucket/prefix, test-only secrets/credentials, test domain, and disabled or sandboxed SMS/email/Push/Calendar integrations. Never point Staging at Production databases, buckets, queues, secrets or real customer destinations. Document restore/reset procedures and prove the Staging deployment is isolated before running destructive tests.
1. Complete the full source review of platform/admin reconciliation, tenant operations, public/customer flows, and all scheduled/background communication paths. Record each family as Registry-owned, tenant-owned, or external-service work and verify the actual connection source.
2. Complete failure-path tests for Relay, workers, wake-up/scheduler, cleanup jobs, email verification and provider message delivery, using Staging test credentials and asserting no real customer notifications are sent. Verify retries preserve the originally resolved tenant target and cannot drift after the default policy changes.
3. Implement existing-business Move with source/target snapshots, business suspension/drain, tenant-scoped copy, sequence/FK/media validation, smoke tests, atomic Registry cutover, rollback before cutover, verification window, and separately approved source cleanup.
4. Extend cross-tenant verification beyond the SQL smoke fixture to API-level flows (customer, owner, admin, media, Push, booking and workers) under the actual `app_runtime` role. Run role audits and preflight on every existing tenant DB only with explicit Production authorization.
5. Wait for all CI checks for the final code head; inspect and fix failures in existing implementations rather than adding parallel mechanisms.
6. Deploy the reviewed candidate to isolated Staging and pass the complete server + code + lifecycle matrix before any Production integration. The matrix must include: initialize Shared target; create/delete multiple tenants in the same Shared DB without affecting neighbors; create/delete Dedicated on the same PostgreSQL server; test each distinct configured server; exercise owner signup and Super Admin creation/default override; test update and delete; verify RLS as app_runtime; test S3 partial failure/retry; and run Relay/Worker/Wakeup/cleanup with test-only integrations.
7. Only after the above, prepare the final Gemini review package from the exact final branch head and CI/Staging evidence. Production rollout is a separate gated phase: first register and verify the existing Production server without changing tenant assignments, then run read-only checks and a controlled pilot only after explicit approval.

### Deletion semantics — cross-system saga that still needs explicit acceptance

The current deletion path suspends the business on approval. During execution it resolves and validates the persisted target, records the operator's backup attestation, and blocks if central or tenant communication reservations/outcomes remain unsettled (it does not settle those reservations itself). It then captures the complete tenant-scoped media manifest and encrypted Google token, persists the immutable operation target snapshot, revokes external Calendar access, removes media objects, deletes Shared tenant rows or the exact Dedicated database, and finalizes Registry state. Media objects are removed before tenant rows/database so the code does not drop a Dedicated DB while its media objects are still present. The S3 adapter explicitly throws when a successful HTTP response contains per-object deletion errors; the deletion request remains approved/retryable and the business remains suspended.

This is **not an atomic transaction across PostgreSQL and external object storage**. If object deletion partially succeeds, some media may already be gone while the suspended tenant DB still exists; a retry uses the persisted manifest and continues. If a later DB deletion step fails, the business remains suspended and the operation is retryable. This is safer than losing the manifest or deleting the wrong target, but it is not a strict all-or-nothing rollback. Failure-injection tests and product acceptance of this recoverable-saga behavior remain open. Do not describe it as atomic deletion.

### Communication Safety Sweep — current implementation review (disabled by default)

The Safety Sweep is a Registry-driven recovery pass, not a separate per-database worker. It enumerates active businesses that have either a normalized `app.tenant_storage_assignments` row or a legacy `app.tenant_databases` mapping, then processes each business by tenant ID. The Registry query does not select or construct a database URL. Each tenant operation calls `withTenant(tenantId)`; the shared resolver then uses the persisted assignment's `server_id + database_name`, caches the pool by that physical target, and establishes transaction-local `app.current_tenant`. This is the intended path for Shared tenants on the same database, Shared tenants on different servers, and Dedicated tenants.

Each bounded invocation considers at most 50 tenants and processes up to 10 tenants concurrently. For each tenant it attempts Registry↔Outbox terminal-state reconciliation, Outbox relay, and monthly-summary reconciliation. A tenant with a missing, disabled, unready, malformed, or unreachable normalized target fails closed through the normal resolver; the sweep records the failure rather than silently falling back to another server. Failed cycles are not marked complete: the cursor is reset so the next scheduled attempt retries from the beginning. The Runner itself remains Registry-only; the API process executing the sweep must have correctly configured runtime connection credentials for every storage server represented by the assignments it may process.

**Operational state:** `COMMUNICATION_RELAY_SWEEP_ENABLED` defaults to `false`; when disabled, even a manual Runner trigger is skipped. No change to this setting or schedule is included in this PR. The existing source-level tests cover the disabled guard and Registry-only preflight, but do not yet prove the full Safety Sweep against two Shared tenants on one database plus Shared/Dedicated tenants on additional servers. That multi-target integration and failure-injection coverage is still required before enabling it.

**Recovery limitation:** the normal path relies on post-commit relay and central wakeup processing. If both the tenant relay attempt and the Registry wakeup write fail, the disabled-by-default Safety Sweep does not currently guarantee automatic discovery. This remains an explicit recovery gap; do not claim guaranteed recovery or enable the sweep as a workaround until the multi-target tests, operational schedule and failure policy are accepted.

### Deployment schedule boundary

The repository defines scripts for `start:crm-communication-runner`, `cleanup-expired-crm`, `process-communication-relay`, `process-push-outbox` and `sync-google-calendar`, and the API starts media cleanup internally. The actual Railway service start commands, cron schedules, wake/sleep settings and environment variables are external deployment configuration, not fully represented in this repository. They must be verified against the correct Production Railway project before rollout; do not infer that a script is scheduled merely because an npm command exists.

### Known scope boundaries

- The second database inside the same Railway project/service is only a logical database boundary; it does not prove independent server/compute/failure isolation.
- The user has not authorized live Railway role audits, production preflight, migration, data movement, deletion, storage reassignment, or merge.
- The external Gemini review package is a draft until the implementation and CI gates above are closed.

### Documentation hygiene

- Keep this index current when a decision or audit status changes.
- Add a new dated checkpoint only for genuinely new evidence; otherwise amend the existing canonical section.
- Do not copy the same finding into multiple sections. Link back to its canonical section.
- Label every statement as current code behavior, confirmed source finding, proposed design, or tested behavior. Source inspection is not a test result.
- If evidence conflicts, stop and inspect the exact source/DDL; do not choose the newest note merely because it is newest.
- The concise external-review artifact is `docs/BTIME_SHARED_STORAGE_REVIEW_PACKAGE.md`; it summarizes the settled decisions, process map, blockers, security findings and acceptance gates. This longer workstream remains the detailed evidence log. `docs/BTIME_INFRASTRUCTURE_EVOLUTION.md` is the current-state/media baseline and points back to this workstream.

## Scope
- Shared DB for new businesses after validation; Dedicated DB remains supported.
- Keep Registry at its current location initially. Independent Registry hosting is a future capability, not an MVP dependency.
- Keep existing tenants on their current databases. No automatic migration.
- Preserve product behavior and the separate feature-development branch.

## Work sequence
1. Define registry storage mapping and backward-compatible upgrade for existing dedicated mappings.
2. Implement shared/dedicated routing and provisioning, with per-tenant initialization separate from per-database schema migrations.
3. Adapt tenant schema constraints and migration backfills for shared data; review existing migration history before changing anything.
4. Validate both modes on an isolated test database, including concurrent provisioning, appointment overlap behavior and rollback.
5. Reconcile against the product branch before any proposed release.

## Test environment
The user confirmed that the candidate is the second PostgreSQL database inside the same Railway project/service. Treat it as a separate logical database only: it shares the PostgreSQL service, compute/resources and service-level availability with the primary database, so it cannot validate independent-server failure isolation or multi-server routing. First establish its exact database identity, current contents, backup/recovery state, capacity and credential/database mapping using read-only inspection. Do not overwrite, reset, restore, migrate or connect application traffic to it without explicit approval. A backup copy alone is not authorization to repurpose the database. Use test-only credentials and endpoints; do not send real customer notifications.

## Deployment boundary
No production database changes, migrations, merges or traffic switches from this branch without explicit approval. Document each change and test result. A future cutover requires a reviewed plan, verified backup, rollback procedure and explicit approval.

## Initial scoping assumptions — historical checkpoint (current open items are listed in the Working index)
- The exact Shared database name and server mapping remain an implementation detail to finalize after the target catalog and provisioning contract are approved.
- The secondary database is still only a candidate test target; preparation requires a separate review and explicit approval.
- Capacity and cost should be evaluated from observed usage, not storage size alone.

## Implementation progress — storage target contract
- Added storageTarget.ts: shared/dedicated target type, legacy dedicated mapping conversion and server+database pool identity.
- Added unit tests for legacy mapping and pool identity. Tests have not been executed in this session.
- This is an isolated foundation only: no runtime routing, provisioning, SQL or database changes yet. Existing production behavior is unchanged.
- Next: design and implement backward-compatible registry schema and resolver together; do not activate shared routing before provisioning, constraints and integration tests are ready.

## Isolated mapping contract
- Added storageMapping.ts and unit tests. Legacy mappings resolve to primary/dedicated; incomplete or mismatched mappings fail rather than silently falling back.
- New shared mappings are a proposed contract only. No runtime caller, registry schema, provisioning, existing database, or production configuration was changed.
- Tests were added but not executed in this session. The shared database naming convention is provisional until provisioning and migration design is reviewed.
- Next: review an additive registry migration and its compatibility with the existing runtime before wiring any routing. Do not alter existing mappings or activate shared storage on production.

## Isolated provisioning plan
- Added storageProvisioningPlan.ts and unit tests. This pure function proposes a target for a new tenant using an explicit policy; it does not create a database or change any existing mapping.
- Dedicated remains the intended default until shared mode is validated and explicitly enabled. A policy change must affect only newly created businesses.
- Tests have not been executed in this session. No live provisioning, registry migration, runtime routing, database connection or production configuration was changed.
- Before integration: reconcile the target contract with the existing registry schema, verify legacy mappings and database naming, and design an additive migration that old runtime versions can continue to use. Do not deploy shared mappings to a runtime that only understands dedicated databases.
- Rollout gate: isolated integration tests for both modes, existing tenants, concurrent provisioning and rollback; explicit approval before any production migration or switch.

## Registry and provisioning review
- Existing provisioning creates a dedicated database, initializes it, then writes the registry mapping. Its failure cleanup can drop the newly created database. This code must NOT be reused unchanged for shared provisioning: a shared database may contain other businesses and must never be dropped as tenant rollback.
- Proposed additive registry change: nullable server identifier and storage mode, with existing rows interpreted as legacy dedicated on primary. Keep database_name intact. Review the existing unique constraint on database_name: shared tenants need multiple mappings to the same database, while dedicated targets must remain exclusive. Any replacement constraint requires a separate compatibility review.
- Old runtime only understands dedicated mappings. Keep shared creation disabled until every runtime reader, worker and administrative path supports the new mapping; do not assume additive columns alone make shared data backward compatible.
- Provisioning rollback must distinguish newly created dedicated resources from shared tenant rows. Never delete another tenant's rows or shared schema; define transactional tenant-only cleanup and recovery before enabling shared provisioning.
- No executable registry migration has been added or run. No live provisioning, database connection or production configuration changed. Next: verify actual registry DDL and migration runner, then prepare an isolated migration proposal and compatibility tests.

## Registry additive proposal (review only)
- Inspected backend/migrations/000_tenant_registry.sql: tenant_id is the primary key, database_name is UNIQUE and restricted to biz_ names.
- Added docs/sql/registry_storage_additive.proposal.sql outside the migration directory. It proposes nullable server and mode columns with a paired-value check; legacy rows remain untouched.
- Existing database_name uniqueness and name check are deliberately retained. Shared mappings remain impossible until a later, separately reviewed cutover.
- This proposal is not an approved migration, has not been executed or tested against PostgreSQL, and is not wired into the runner. The paired-value constraint is now guarded by a catalog check so a second application does not fail solely because the constraint already exists. This does not replace a future migration's need to validate the actual existing constraint definition.
- No production changes, runtime changes, or migration execution.

## Migration pipeline review
- Registry schema changes are applied only by backend/scripts/migrate-platform-registry.ts through the manual GitHub Actions workflow "Platform registry migrations". The script has an explicit numbered migration allowlist, a registry-specific ledger (public.platform_registry_schema_migrations), a PostgreSQL advisory lock, prerequisite checks, and a backup/no-backup approval gate. New Registry migration files must be added to that allowlist and to the smoke-test workflow; merely placing SQL in backend/migrations is not enough.
- The Registry workflow is manual-only (workflow_dispatch); the separate platform-registry-migration.yml pull-request workflow is a disposable PostgreSQL smoke test, not a production migration. Do not confuse the two.
- Tenant schema migrations use a different runner and per-database ledger (public.tenant_schema_migrations). The tenant runner enumerates tenant-NNN SQL files and applies them per mapped tenant database. The tenant migration deployment workflow is separate from the Registry workflow.
- The existing runtime lookup in backend/src/db.ts currently selects only database_name, validates the legacy biz_<24 hex> name and caches pools by database name. It does not yet read storage_server_id/storage_mode or connect to another PostgreSQL server. Therefore the additive Registry columns alone cannot safely activate shared or multi-server routing.
- The existing tenant migration runner is per database, not per tenant within a shared database. Before shared storage is enabled, we must add a database-level migration strategy (apply schema migrations once per shared DB) and a separate tenant initialization/backfill path for each tenant. Running the current tenant migration chain once per business against the same shared DB would be incorrect.
- The storage provisioning test previously imported vitest even though backend/package.json does not declare vitest and the repository test command is node:test via tsx. Reworked that test to use node:test and node:assert/strict, matching the existing test runner.
- This session did not execute tests or workflows because the repository is being edited through GitHub and no disposable PostgreSQL environment was started. No production migrations, DB connections, merges, or deployment actions were performed.
- Next: inspect all tenant-scoped tables, unique constraints, foreign keys, RLS policies, provisioning cleanup and worker entry points; then define shared-schema isolation and per-database migration behavior before writing a cutover migration.


## Shared-schema isolation review — first findings
- The base tenant schema already gives most business-owned rows an explicit `tenant_id`, uses composite tenant-aware foreign keys in important relationships, and applies `app.current_tenant_id()` RLS policies. This is a useful foundation for shared storage, but it is not sufficient by itself: every later-created table and every cross-table relationship must be audited as well.
- Critical exception: `appointments_no_reserved_overlap` currently excludes overlapping time ranges across the entire database, without including `tenant_id`. In a shared database, an appointment for Business A could therefore block the same time for Business B. The shared-schema design must replace this with a tenant-scoped exclusion rule (and validate the required PostgreSQL operator class/extension) before any shared tenant can book.
- The current schema comment explicitly assumes one business per tenant database for the appointment exclusion rule. That assumption must be removed only as part of the coordinated schema/runtime change, not by changing production schema independently.
- The tenant migration ledger `public.tenant_schema_migrations` is database-local. That is correct for schema migrations: each physical database should receive each schema migration once, not once per business. Shared storage additionally needs a separate per-tenant initialization/version mechanism for tenant-specific seed rows, settings and data backfills. Re-running the current tenant migration chain for every business in one shared DB is unsafe.
- Historical migration review found a concrete single-tenant assumption in `tenant-040-provider-response-and-monthly-summary.sql`: its monthly-summary backfill selects the first row from `public.businesses` as the tenant_id, while aggregating Outbox rows by month and channel without grouping by tenant_id. That is acceptable only under the historical one-business-per-database assumption. It must never be replayed over a populated shared DB; a shared-aware replacement/backfill must group by the actual `communication_outbox.tenant_id`.
- Several global uniqueness rules are intentionally still global and should remain so where the value is globally identifying (for example business slug, custom domain, storage object key, and token hash). Tenant-local uniqueness must be explicitly scoped by `tenant_id`. A full inventory of every later migration's unique indexes, foreign keys, triggers and RLS policies remains an implementation gate; this first review is not a complete certification.
- Existing runtime routing remains dedicated-only: `db.ts` derives a database URL from `APP_DATABASE_URL`, looks up only `database_name`, validates the legacy `biz_<24 hex>` pattern, and caches pools by database name. Multi-server routing must resolve a registered server configuration securely and key pools by both server identity and database name. A server ID must never be treated as an arbitrary URL supplied by a tenant mapping.
- These findings do not change production behavior. They define prerequisites for the next design stage: (1) complete schema/migration inventory, (2) tenant-aware appointment overlap constraint, (3) split database-level migrations from per-tenant initialization, (4) shared-safe provisioning and rollback, and (5) server-aware connection routing.


## Cross-component storage lookup inventory — first pass
The Registry mapping is consumed beyond the main request pool. These paths must be included in a server-aware rollout; changing only `db.ts` would leave maintenance and admin paths using the old single-server assumption:
- Request/runtime routing: `backend/src/db.ts` (tenant pool selection and cache).
- New business provisioning and rollback: `backend/src/provisioning.ts`.
- Super Admin tenant database access: `backend/src/routes/admin.ts` (its own `getTenantDatabase` helper and direct connection construction).
- Tenant schema migration runner: `backend/scripts/migrate-tenant-schemas.ts`.
- Legacy tenant extraction/migration utility: `backend/scripts/migrate-tenants-to-databases.ts` (currently assumes one admin server and one dedicated DB per business).
- Tenant maintenance/backfills: `backend/scripts/cleanup-expired-crm.ts`, `backend/scripts/backfill-customer-pii-indexes.ts`, and `backend/scripts/grant-lead-delete.ts`.
- Scheduled tenant integrations/workers: `backend/scripts/sync-google-calendar.ts`, `backend/src/mediaCleanup.ts`, and `backend/src/pushRecovery.ts`. Some workers resolve tenants centrally and then use tenant-aware runtime access; their tenant enumeration and batching still need to carry server/database target information where they connect directly.
- Central communication queue/relay remains Registry-owned and should continue storing routing references/metadata only. The tenant-side Outbox stays in the tenant DB; the relay must resolve the correct server/database through the shared storage resolver before a tenant worker action.
- The search inventory is a first pass, not proof that every SQL script or operational tool has been found. Before implementation, run a repository-wide search for every direct `app.tenant_databases` read, `database_name` mapping, `APP_DATABASE_URL`/ `DATABASE_ADMIN_URL` URL rewrite and `new pg.Client/Pool` connection built from a tenant mapping.


## Schema inventory — second pass (partial)
- Waitlist (008): active request uniqueness includes tenant_id.
- Google Calendar (009): connection keyed by tenant_id, sync jobs by (tenant_id, appointment_id); OAuth state hash is globally unique. Review enqueue triggers and per-tenant initialization when introducing shared DBs.
- Web push (013): subscription, capability, consent and delivery relationships include tenant_id. The push_settings seed uses existing businesses; a new tenant in a shared DB needs its own seed, not a replay of the migration.
- Communications (040/041): provider ledger and monthly summaries use tenant-scoped keys. 040's historical initial backfill assumes one business; 041 includes a tenant-grouped reconstruction. Review the full ordered migration chain and final schema before choosing a shared bootstrap strategy; do not infer final state from 040 alone.
- Reviews (059): review and report keys and relationship include tenant_id.
- Activity analytics (060): event idempotency and monthly summary keys include tenant_id.
- Base schema and later migrations must be assessed as a whole. These observations are not a complete inventory or validation of the final database schema.
- In particular, list all final unique/exclusion constraints, foreign keys, seed statements and triggers after applying the complete ordered chain to an isolated database. Check duplicate migration numbers (010 and 065 have multiple files) against the actual runner's ordering and ledger identity before designing new migrations.
- No SQL was executed and no production database was inspected or changed in this pass.


## Provisioning and migration ordering — findings
- `tenantMigrations.ts` sorts full filenames and records the full filename as the ledger key. Duplicate numeric prefixes (010, 065) are distinct migrations, not automatically a collision. Their lexical order matters; preserve existing names and verify ordering in tests.
- `provisioning.ts` creates a suspended Registry business, creates a dedicated database, applies the base schema and tenant migrations, inserts the business row and push settings, then commits the Registry mapping, owner, token and subscription and activates the business. The SMS initialization comment alone is not proof of an explicit SMS seed: verify defaults and later initialization paths.
- Shared provisioning needs an already-migrated shared database and a tenant-only initialization transaction. It must not run the entire schema chain for every new business. A failure must not drop the shared database or delete another tenant's rows.
- The existing cross-database workflow is not one atomic transaction. Design recovery for a crash between tenant initialization and Registry activation, including idempotent retries, suspended state and reconciliation. Verify all default settings and dependent rows, not only push settings.
- The Registry mapping is committed with activation. Do not expose a shared tenant to requests or background workers until its initialization and mapping are complete.
- Existing dedicated cleanup can issue DROP DATABASE WITH FORCE. Keep it isolated to a database proven to have been created by that operation; never use it for shared storage.
- No runtime changes or database operations in this review.


## Lifecycle and scheduled jobs — additional review
- Dedicated creation creates a database and applies schema; shared creation initializes only the new tenant in an already migrated database. Keep these as separate lifecycle operations behind a common business provisioning entry point.
- Business updates should distinguish Registry-owned metadata from tenant-owned settings. A shared database is not recreated for a business update. Business deletion must distinguish deleting a dedicated database from deleting only the selected tenant's records in shared storage; retain the existing business lifecycle and retention rules until explicitly reviewed. Never drop a shared database.
- Media cleanup and push recovery enumerate active Registry mappings. Media cleanup calls withTenant; push recovery calls the tenant-specific outbox processor. Google Calendar sync also enumerates active tenants and calls a per-tenant processor. Verify that all downstream access uses the common server-aware resolver and that inactive or initializing tenants are not processed.
- The expired-CRM cleanup script has its own PostgreSQL clients and tenant/database-name types. It needs explicit server-aware routing and a shared-safe execution plan, not just changes to the request pool. Verify that maintenance operates once per tenant and that a failure does not affect other tenants.
- Remaining review: trace update/delete paths, all direct connections and all scheduled jobs end to end, then test both storage modes on isolated infrastructure. No production operations performed.


## Existing deletion implementation — verified source behavior and gaps

Re-inspection of `backend/src/routes/admin.ts` (the current `POST /deletion-requests/:id/execute` handler) confirms that several safeguards the user expects already exist:

- The request must be approved and the operator must submit `backupVerified: true` plus a backup reference. The handler records the attestation and an audit event.
- A PostgreSQL advisory lock keyed by deletion-request ID prevents concurrent execution of the same deletion.
- It checks central communication dispatch work and outstanding provider inventory reservations before proceeding; it also checks tenant Outbox reservations/statuses when the tenant DB is reachable.
- Google Calendar OAuth revocation is attempted before database removal. If the integration is configured but revocation fails, execution stops with an error.
- It collects media storage keys and persists the manifest to the Registry before deleting media or dropping the Dedicated DB. It re-reads media keys on retry while the DB still exists.
- The final Registry business deletion, deletion-request completion status and audit event are committed together in one Registry transaction. The handler exposes a retryable failure response when an unhandled step fails.

However, the current implementation is **not a globally all-or-nothing transaction** and it does not yet satisfy the future Shared/multi-server contract:

- The physical target is currently only `database_name`, resolved through the legacy single-server `DATABASE_ADMIN_URL`; there is no persisted server ID, storage target ID or mode in the deletion request. The legacy `biz_<tenant UUID>` name is validated. This is the known Dedicated-only assumption.
- The media manifest query currently selects every `media_assets.storage_key` in the physical database without `tenant_id`. That is only safe under the current one-business-per-database model; Shared cleanup must explicitly filter by tenant and retain tenant-prefixed key validation.
- The handler deletes external media objects **before** `DROP DATABASE`. If media removal succeeds but the subsequent database drop fails, the business DB and Registry request remain, but some external media may already be gone. The persisted manifest makes retry possible, but it does not restore removed media. This is a recoverable partial cleanup, not an atomic rollback.
- Google token revocation is also an external irreversible side effect. If it succeeds and a later step fails, a retry must recognize that the integration is already revoked and continue safely.
- The existing preflight checks and durable manifest are valuable and should be preserved. The new implementation should add target resolution/validation and all tenant-specific Shared preflight checks before any irreversible side effect, keep the request/business in a non-completed recoverable state on failure, and make each cleanup step idempotent.

**Interpretation of the user's requirement:** “if a step fails, do not mark/delete the business as completed and do not remove its Registry identity; return an error and retain a safe retry path.” This is achievable and consistent with the current flow. “No external resource changes at all if any later step fails” is stronger than what the current code guarantees and cannot be achieved across PostgreSQL, object storage and Google OAuth with a single transaction. To guarantee that stronger interpretation, the workflow would need reversible staging/restore for external effects; otherwise document and test the recoverable partial-cleanup semantics explicitly.

## Confirmed deletion-location and failure policy

The user clarified the intended behavior:

- A business's physical location is determined by the storage assignment persisted for that business when it is created or deliberately moved/updated: storage mode, registered server identity, and storage target/database identity. Final deletion must look up that business's own assignment. It must not use the current Super Admin default, nor be redirected by a later change to defaults for new businesses.
- Resolve and validate the complete target before any destructive action. If the mapping is missing, ambiguous, inconsistent, the server is unavailable, or the target cannot be safely verified, stop before deletion and show an error. Do not guess a server or fall back to another database.
- Once a deletion operation starts, persist the resolved target as an immutable operation snapshot. This is not because Super Admin settings control deletion; it is a safety lock so a concurrent move or later mapping update cannot redirect an in-progress deletion or its retries.
- Perform all possible non-destructive preflight checks first (business status/eligibility, backup attestation, unsettled communication/provider reservations, target identity and connectivity, tenant-scoped row/media manifest, integration state, and permissions). If a preflight fails, do not start destructive cleanup.
- Keep the business and deletion operation recoverable until the required cleanup is confirmed. Never report success or remove the Registry identity/mapping merely because one subsystem was cleaned up.

**Important technical boundary — all-or-nothing across systems:** Registry, a remote tenant database, object/media storage and Google Calendar/provider services do not share one atomic transaction. Therefore the product cannot truthfully promise a single ACID rollback of every destructive side effect if a later external operation fails. The implementation must provide the closest safe equivalent: preflight before destructive work; transactional tenant-row cleanup within the tenant DB; durable deletion state/manifest and idempotent retries; retain the Registry tombstone/request and report an incomplete/error state until every required step is reconciled. If strict “no subsystem is changed unless every subsystem can be deleted” is required, external side effects must first be made reversible or staged; otherwise that absolute guarantee is technically unavailable. This limitation must be surfaced rather than hidden.

This policy supersedes any interpretation that deletion should consult the current Super Admin default or that a failed target lookup may fall back to a default server. It records the user's intended safety behavior while leaving the concrete distributed cleanup sequence subject to design and failure-injection tests.

## Admin business lifecycle — deletion review
- The admin creation route currently creates a suspended Registry business, creates a dedicated database and applies its schema/migrations. It must be adapted to the selected storage mode rather than always creating a database.
- Super Admin `GET /businesses` and `GET /overview` currently join businesses to `app.tenant_databases`. With the intended one-mapping-row-per-business model, this remains correct for Shared (it counts businesses, not physical DBs); however, businesses lacking a mapping are hidden from these views. Recovery/orphan visibility should be provided separately rather than silently treating a missing mapping as a normal business.
- Management-link lookup and association, owner email verification/association, and subscription changes are Registry identity/billing operations. They do not need a tenant DB connection merely because storage becomes Shared or multi-server. Preserve their Registry-only ownership and audit semantics.
- Super Admin status update is a cross-database operation today: it updates Registry `public.businesses.status` first, then connects directly to the tenant DB through the single `DATABASE_ADMIN_URL` and updates the tenant business row, then writes audit. These steps are not one transaction. If tenant connection/update fails after Registry succeeds, the two status copies can diverge and the audit may be absent. Future routing must use the selected server/target and preserve a defined repair/retry mechanism; do not claim atomicity.
- Deletion-request approval currently changes the Registry business status to `suspended` in the same Registry transaction as the request status/audit. It does not update the tenant-side business status in this route. Confirm whether tenant-side status is operationally authoritative for any runtime path; if so, add a safe suspension synchronization step or ensure the Registry gate blocks all tenant access immediately. Do not assume the current approval route suspends both copies.
- The deletion request is currently created with tenant ID/name/slug and reason only. On approval, the request and Registry suspension are committed together, but no physical target snapshot is persisted then. The executor later reads/resolves only the database name. Future schema must snapshot server ID, target ID, mode and database name in a durable operation record while keeping the business's own persisted placement as the source of truth.
- The approved deletion flow reads media assets, revokes the business's Google Calendar connection where applicable, persists a deletion manifest for retries, removes media, drops the dedicated database, and finally deletes the Registry business and records an audit event.
- This flow is dedicated-only: it validates a biz_ database name and drops the entire database. It cannot be reused unchanged for shared storage. The media asset query currently selects all storage keys without a tenant filter; shared mode requires tenant-scoped enumeration. Review every dependent query and cascade before implementing shared deletion.
- Shared deletion needs a tenant-scoped data removal plan, preserving other tenants and the deletion request/retry record. Do not drop the shared database. External media and Google revocation must remain part of the lifecycle; account for retries and partial failures.
- Business update paths include Registry and tenant status updates; inspect all admin and business-owner update paths before concluding the inventory. Do not assume a Registry update alone updates tenant settings.
- No database operations or production changes were performed in this review.

## Admin updates — status and subscription
- The admin status endpoint updates Registry business status and then the tenant business row via a separately constructed database connection. The two writes are not atomic; a failure between them can leave inconsistent status. Preserve existing behavior until a retry/reconciliation design is reviewed. Both modes need the correct server target and tenant-scoped update.
- Subscription updates are stored in Registry platform_subscriptions and audited there; the inspected endpoint does not create or migrate a tenant database. Owner email verification also uses Registry identity records.
- Business creation copies initial business fields into the tenant database; subsequent business-owner settings updates require a separate trace. Do not assume every field is mirrored or that changing a Registry row updates tenant settings.
- Admin overview counts businesses joined to storage mappings; this must continue to work with multiple businesses mapped to the same database. Deletion requests are Registry records and must retain their retry lifecycle in both modes.
- Remaining: trace owner settings and all other business update paths, then reconcile the full lifecycle inventory. No production operations performed.


## Clarification: dedicated storage can mean a separate server per business
- The target model is not limited to multiple databases on one PostgreSQL server. Each tenant mapping carries a named `server_id` plus `database_name` and `mode`; therefore a dedicated tenant database can be provisioned on any registered PostgreSQL server/provider.
- This allows (a) several dedicated tenant databases on one server, (b) one business on its own PostgreSQL server/instance, or (c) a mixture of shared databases and dedicated databases distributed across multiple servers.
- The admin-configured default server/mode applies to newly provisioned businesses only. An existing tenant retains its current target until an explicit controlled migration changes its mapping.
- A "separate server" here means a separately configured PostgreSQL server/managed database instance and its own connection credentials. It does not automatically promise a physically dedicated machine, disk, cloud account, or network boundary; those depend on the provider and deployment plan.
- The pure planning/mapping helpers currently model server ID, database name and storage mode, but runtime routing, registry server catalog/credentials, admin controls, provisioning, migration and operational workers are not yet wired to this contract. The current branch is groundwork, not a completed multi-server implementation.


## Repository-wide routing and operations inventory — additional findings
### Current behavior confirmed in code
- `backend/src/db.ts` uses the Registry pool from `APP_DATABASE_URL`, reads only `database_name`, validates the legacy `biz_<tenant-id>` name, and caches tenant pools by database name. It deliberately fails closed when the mapping is missing; this behavior must be preserved.
- `backend/scripts/migrate-tenant-schemas.ts` enumerates mappings and preflights tenant schema, tenant row and pending migrations before applying changes, but constructs every tenant connection from one `DATABASE_ADMIN_URL` and requires the legacy database-name pattern.
- `backend/scripts/migrate-tenants-to-databases.ts` is a one-server legacy extraction utility. It suspends a business, creates a dedicated database, copies a selected set of tables, writes the mapping and restores status. It is not a general shared/dedicated migration engine and its table list must not be mistaken for a complete business-data inventory.
- `backend/scripts/backfill-customer-pii-indexes.ts` derives tenant connection URLs from `APP_DATABASE_URL` and validates the legacy dedicated name. It must be routed to the registered server target and must process a shared DB safely per tenant.
- `backend/scripts/grant-lead-delete.ts` enumerates mappings but connects through one `DATABASE_ADMIN_URL` and only accepts dedicated names. Permission rollout needs server-aware routing and must distinguish shared DB one-time grants from tenant-level work.
- `backend/src/communicationQueue.ts` relays tenant outbox references through `withTenant` and stores central queue references in Registry. Preserve this split: outbox/content stays tenant-side; central queue metadata stays Registry-side. The relay's tenant enumeration and worker paths must use server-aware routing.
- Other direct mapping consumers identified by code search include `admin.ts`, `cleanup-expired-crm.ts`, `sync-google-calendar.ts`, `mediaCleanup.ts`, `pushRecovery.ts`, `migrate-tenants-to-databases.ts`, and the tenant migration runner. Each must be migrated to the common resolver; changing only request routing is insufficient.

### Compatibility requirements — do not break existing tenants
1. Legacy mapping rows with only `tenant_id,database_name` must continue resolving to the existing primary server and dedicated mode, without changing their database names or contents.
2. The new Registry server catalog must be additive. Existing environment variables remain the bootstrap connection for the current Registry and primary tenant server until an explicitly reviewed cutover; no silent URL rewrite or fallback to another tenant/database.
3. A tenant connection pool must be keyed by both server identity and database name. Existing pool behavior, retry behavior, bounded eviction and fail-closed missing-mapping behavior must remain covered by tests.
4. Shared database provisioning must initialize only that tenant's records and tenant-scoped defaults. Dedicated provisioning continues to create a new DB and run its schema/migration chain. Shared failure cleanup must never drop the shared DB or delete other tenants' rows.
5. Schema migration execution must be grouped by unique physical target: one schema migration pass per database, plus tenant-specific initialization/backfills where required. Do not run the entire tenant schema chain once per business inside a shared database.
6. Maintenance, calendar, push, media, CRM, communications and permission scripts must enumerate a tenant's full target (server, database, mode) and preserve per-tenant isolation. A shared physical DB must not be migrated or seeded repeatedly for every tenant.
7. Before enabling shared mode, final schema constraints, indexes, foreign keys, triggers, RLS policies, seed data and all queries that rely on database-per-tenant isolation must be checked. In particular, tenant-local unique/exclusion constraints must include tenant_id; global identifiers must remain global.
8. The initial rollout must leave all existing mappings on the current primary/dedicated target. Test new Shared and Dedicated tenants on the approved test target first; move an existing tenant only through a separate verified migration with reconciliation and rollback.

### Review status
This pass adds concrete code-path evidence but does not certify every endpoint, worker, SQL file or schema object. Continue tracing seller-side settings writes, remaining direct SQL connections, and the final migration chain before implementation approval. No runtime code, live database, or production configuration was changed.


## Seller settings and remaining admin synchronization — code-traced findings

### Seller business profile and operational preferences
- `backend/src/routes/manage.ts` exposes `GET /business` and `PATCH /business`. Both read/write the tenant-side `public.businesses` row through `withTenant(req.tenantId, ...)`; the patch locks the tenant row, validates merged config, and writes only the submitted profile/config fields. It does not update the Registry `public.businesses` row.
- This means the tenant database is the live source for the seller-editable profile fields (name, phone, WhatsApp, email, about text, locale/timezone/config as read). Registry copies initial values during provisioning, but a later seller edit is not automatically mirrored centrally. Do not add a second write merely for Shared mode: route the existing tenant operation to the selected target and preserve its tenant transaction/RLS context.
- SMS/communication preferences and reminder lead time are stored in tenant-side `customer_communication_preferences`; push preferences and subscriptions are tenant-side as well. The inspected seller endpoints use `withTenant` and tenant-scoped keys. These are good candidates for the common resolver with no change to their business semantics.
- Seller settings therefore do not require a separate Registry-to-tenant synchronization for every edit. The key requirement is that `withTenant` selects the right server/database and still establishes the current tenant context in Shared mode.

### Super Admin operations that bypass the common tenant accessor
- The Super Admin status endpoint in `backend/src/routes/admin.ts` reads the mapping through a local `getTenantDatabase()`, builds a connection from the single `DATABASE_ADMIN_URL`, then updates both Registry `public.businesses.status` and tenant `public.businesses.status`. It needs the full storage target and a shared-safe tenant-scoped connection; its two writes are currently not atomic. If the tenant write fails after the Registry update, the status copies diverge; audit insertion also occurs after both writes and is not in a transaction with them. Add explicit failure recovery/reconciliation and define which Registry status gate prevents access while the tenant copy is being repaired.
- Custom-domain administration also bypasses the common resolver. The Registry `public.business_domains` record is treated as central/authoritative, while a copy is written to the tenant DB. Add, verify and delete operations directly connect through `DATABASE_ADMIN_URL` and the dedicated-name mapping. Their repair/retry ordering is intentional: domain registration repairs a missing tenant copy; verification repairs the tenant copy before central activation; deletion removes the tenant copy before the Registry row.
- Shared mode must preserve that two-location behavior (unless a separately reviewed architecture change explicitly removes the tenant copy). The tenant-side copy must be accessed in the selected shared DB with tenant scoping. The global domain uniqueness/ownership checks remain central and must not become tenant-local duplicates.
- The admin deletion flow and deletion request record still carry a single `database_name` and require a `biz_` name before dropping a database. This is not just a routing refactor: deletion requests/manifests need to capture `server_id`, `mode` and the database name, and the execution branch must distinguish dedicated DROP from shared tenant-scoped cleanup. Never pass a shared target into the current DROP DATABASE path.

### Additional Super Admin tenant-connection paths verified

A second pass over every direct tenant connection in `backend/src/routes/admin.ts` confirms these paths must be included in the server-aware resolver work; changing only the main business CRUD routes would leave Super Admin partially Dedicated-only:

- Communication queue diagnostics can optionally open the selected tenant's Outbox directly for a tenant-specific detail/list view. It sets `app.current_tenant` on that connection and reads tenant Outbox alongside the Registry central dispatch queue. This must resolve the tenant's server + database + mode and preserve tenant context; it must not derive the target from the Registry URL.
- Communication quota adjustment/diagnostics, business status synchronization, custom-domain add/verify/delete, deletion execution, and the current admin provisioning flow all construct tenant connections from the single `DATABASE_ADMIN_URL` plus a database name. Each must be classified as tenant data access or privileged provisioning and routed accordingly.
- The custom-domain lifecycle has deliberate cross-store ordering: Registry is authoritative for global domain ownership/verification; add writes Registry then tenant and compensates a newly inserted unverified Registry row on failure; verify repairs/creates the tenant copy before enabling Registry verification; delete removes the tenant copy before the Registry row. Preserve these repair semantics and global uniqueness while adding Shared tenant scoping and server-aware access.
- The domain list endpoint reads Registry only; it does not need a tenant connection. Platform marketing/legal content and owner communications are also platform/Registry-owned and should remain on the Registry/platform connection, not be sent through tenant storage routing.

### Concrete implementation implications
1. Preserve the current seller-facing route contracts and update only the underlying `withTenant` resolver; seller profile and preferences remain tenant-owned.
2. Replace local admin helpers that return only `database_name` with the shared server-aware storage resolver. Do not create a second, subtly different resolver in `admin.ts`.
3. Keep Registry-owned subscription, owner identity, audit, domain ownership and deletion-request metadata in Registry. Keep seller-editable profile/config and operational customer data in the tenant target.
4. For operations that intentionally write to both Registry and tenant storage (status and custom domains), document and test partial-failure recovery before changing their connection code. Do not assume cross-database atomicity.
5. Admin domain operations, deletion retry, status changes, and all seller settings must be included in acceptance tests for both Shared and Dedicated targets.

### Review status update
- Seller profile, communication preferences and push settings have now been traced to tenant-side `withTenant` access.
- Super Admin status and custom-domain endpoints have been confirmed as direct single-server connection paths requiring conversion.
- The full admin route file, all direct `pg.Client/Pool` constructions, every migration and every scheduled worker are still not fully audited. This is an incremental code review, not a declaration that the inventory is complete.
- No runtime code, SQL migration, database, production configuration, or deployment was changed in this pass.


## Direct admin and maintenance connections — expanded route inventory

A further pass over the complete Super Admin route file found more direct tenant connections than the status/domain examples above. They all derive a tenant database name from the local legacy helper and build a URL from one `DATABASE_ADMIN_URL`:

- Communication queue diagnostics: tenant Outbox-only rows are read directly for queue listings and communication detail. Registry remains the source for central dispatch queue and provider inventory/settlement metadata; tenant Outbox remains the source for message content and tenant-side delivery state. Keep this split, but resolve the tenant's server/database/mode and set tenant context where RLS requires it.
- Communication quota adjustment: when an admin subtracts allowance, the route reads actual usage from tenant-side `communication_quota_counters` through a direct connection. This must query the selected tenant target, not the primary server by assumption.
- Admin business creation: this route independently implements the dedicated-only lifecycle (CREATE DATABASE, apply base schema and migrations, seed push settings, insert mapping, activate). It is separate from the owner self-registration path in `provisioning.ts`; both creation entry points must call the same storage-mode-aware provisioning service to avoid different behavior.
- Admin deletion: the existing approved deletion workflow directly checks `pg_database`, reads tenant Outbox/media rows, verifies reservations, and drops the database. It assumes a dedicated `biz_` database. The deletion manifest currently persists database name and storage keys but not server/mode. Shared deletion requires a separate branch and must never execute the database-drop logic.
- Admin overview and deletion-request lookup join Registry businesses to `app.tenant_databases`. Counting businesses remains correct when several tenants share one physical DB, but the mapping join must remain one row per tenant and should not accidentally count databases instead of businesses.
- Custom-domain add/verify/delete and status synchronization are already described above; they also use the same single-server helper.

### Operational scripts and scheduled jobs
- `mediaCleanup.ts`, `pushRecovery.ts`, and `sync-google-calendar.ts` enumerate tenant IDs from Registry mappings. Their enumeration must include the full target (server, database, mode), or call the shared resolver for each tenant. A tenant-ID-only list can remain acceptable only if every subsequent access is guaranteed to resolve through that common resolver.
- `cleanup-expired-crm.ts` is more strongly coupled: it selects `tenant_id,database_name`, constructs direct connections from one `APP_DATABASE_URL`, and performs separate preflight, cleanup and communication-retention passes. It must become server-aware and preserve one-tenant-at-a-time behavior in Shared mode.
- `backfill-customer-pii-indexes.ts` also selects only `tenant_id,database_name` and builds direct clients from the Registry URL. It needs server-aware routing and must ensure the backfill remains tenant-scoped when multiple tenants share one database.
- `grant-lead-delete.ts` opens one Registry client and one admin client, selects each mapping's database name, and connects to those databases. In Shared mode, physical database-level grants should be applied once per unique database where appropriate, while tenant-specific work remains per tenant.
- These scripts are not optional cleanup after launch: schema migrations, retention, privacy backfills, permissions, media cleanup, push recovery, calendar synchronization and communication processing are part of the live storage architecture and must be covered by the rollout plan.

### Design consequence
The common resolver must be usable both by request-scoped `withTenant` code and by operational/admin code that currently creates raw `pg.Client` instances. It should expose a validated target object and connection helpers rather than forcing every route/script to reconstruct URLs. Registry lookups must never accept an arbitrary URL from a tenant mapping. Any direct admin query that depends on tenant RLS must establish the same tenant context as the normal accessor.

This inventory remains incremental: the route and script paths listed above were inspected, but a repository-wide final proof of every direct connection and every SQL consumer is still required before implementation is considered complete.


## Tenant schema and migration-chain review — concrete Shared-mode blockers

### Findings confirmed in the base tenant schema
- The base schema explicitly documents the assumption that one tenant database contains one business. Most operational tables already carry `tenant_id`, have tenant-aware composite keys/foreign keys, and are protected by RLS using `app.current_tenant_id()`. This is a strong starting point for Shared mode, but it does not make the schema Shared-ready by itself.
- `public.appointments` has `tenant_id`, tenant-aware foreign keys and tenant-aware indexes, but its `appointments_no_reserved_overlap` GiST exclusion constraint currently compares only the time range. In a Shared DB, an appointment belonging to Business A would block Business B from booking the same time. This is a confirmed functional blocker. The constraint must include tenant identity equality as part of the exclusion key (and the required GiST operator support must be available) before Shared scheduling is enabled.
- `public.businesses.slug` is unique within a tenant database. This is compatible with a Shared DB, but it is not a substitute for global slug uniqueness across multiple storage servers; Registry must remain the global authority.
- `media_assets.storage_key` is globally unique within a physical DB. The base schema also requires the object key to begin with the tenant UUID prefix, so normal generated keys are naturally tenant-distinct. Keep validating that prefix on all write paths.
- Base-schema RLS covers the standard tenant tables and the business row; the base schema separately restricts access to domains and access tokens. Later migrations add RLS for additional tables. Shared readiness requires the final post-migration table inventory, not only the initial schema's policy loop.

### Migration-chain findings
- `tenant-002-booking-calendar.sql` creates the same unscoped appointment overlap exclusion constraint as the base schema. Fixing only the base schema would therefore be insufficient: the historical migration path and any upgrade path must converge on the same tenant-aware constraint.
- `tenant-034-channel-neutral-communication-model.sql` creates a unique provider-message index on `(provider_name, provider_message_id)`, without `tenant_id`. This is another Shared-mode collision point if two tenants on the same database can have overlapping provider identifiers (for example across provider accounts). The intended uniqueness scope must be decided explicitly and encoded consistently; a tenant-scoped key is the safe default unless the provider's global uniqueness contract is established.
- The same migration creates an Outbox idempotency index on `(tenant_id, channel, idempotency_key)`, which is already tenant-scoped and suitable for Shared mode.
- `tenant-040-provider-response-and-monthly-summary.sql` has a one-time backfill that assigns aggregated Outbox history to the first business in the database rather than grouping by `tenant_id`. That assumption is harmless only under the old one-business-per-database model. `tenant-041-communication-monthly-summary-triggers.sql` later contains a tenant-grouped backfill, but its conflict update only reconciles pending/unknown counts; it does not fully replace every incorrectly attributed aggregate from 040. Shared provisioning/migration must not rely on the 040 backfill as-is, especially when adopting or rebuilding a populated shared database.
- The 041 trigger itself writes summaries using `NEW.tenant_id` and its summary primary key is `(tenant_id, period_start, channel)`, which is structurally suitable for Shared mode.
- The reviewed waitlist, push, customer consent, communication preference, provider-event ledger, and business-activity keys generally include `tenant_id`. This is positive evidence, not a substitute for checking all SQL queries and all later migrations.

### Required schema work before enabling Shared
1. Add an additive, reversible migration that changes the appointment exclusion constraint to enforce overlap only within the same tenant; test two tenants booking the same interval and one tenant attempting an overlapping booking.
2. Review and correct the provider-message uniqueness scope and related indexes, including whether provider account identity belongs in the key.
3. Make monthly summary backfills tenant-grouped and idempotent; verify that no tenant's historical counts are attributed to another tenant and that re-running/rebuilding does not double count.
4. Build a final post-migration inventory of every table, primary/unique key, exclusion constraint, foreign key, trigger, RLS policy, grant, seed and backfill. Specifically flag global keys that are intentionally global versus keys that must be tenant-scoped.
5. Validate both schema paths: a newly provisioned database from `tenant-schema.sql` plus the full migration chain, and an already-existing database upgraded through the supported migration runner. They must converge to equivalent structures.

### What this means for the current system
The schema is not a blank slate: many tables and relationships already include `tenant_id`, and the RLS model is designed around a current-tenant context. This makes Shared mode feasible without redesigning every table. However, the appointment exclusion constraint is a concrete booking conflict between businesses, and the provider-message uniqueness/backfill assumptions need correction or explicit justification. Existing Dedicated databases must retain their current behavior; any schema adjustment should be additive, tested against a copy, and rolled out through the reviewed migration workflow.


## Additional Shared-mode migration audit — 2026-12-27

This section records only findings from the latest migration batch; it does not repeat the earlier findings about the appointment exclusion constraint, provider-message uniqueness, or the tenant-040 monthly-summary backfill.

### Confirmed tenant-aware migration patterns (positive findings)

- `tenant-006-crm-retention.sql` and `tenant-010-crm-retention-backfill.sql` initialize retention policy per business and update leads by joining `leads.tenant_id = crm_retention_policy.tenant_id`. This is compatible with multiple businesses in one physical database, assuming the source tables and RLS context are correct.
- `tenant-047-normalize-provider-lifecycle.sql` groups provider-failure and quota reconciliation by `tenant_id` (and channel/period where applicable), and updates quota counters using tenant-aware predicates.
- `tenant-056-provider-event-monthly-periods.sql` rebuilds accepted/delivered counts grouped by tenant, channel and event period; its updates and conflict keys include tenant identity. This is not the same defect as the earlier tenant-040 first-business backfill.
- `tenant-060-business-activity-analytics.sql` defines composite tenant keys, tenant-scoped idempotency, and FORCE RLS policies for both activity tables.
- `tenant-034-channel-neutral-communication-model.sql` has a tenant-scoped idempotency index and tenant-scoped communication-preference primary key/RLS. Its separate provider-message unique index remains the already-recorded exception requiring provider/account uniqueness review.
- `tenant-003-custom-domains.sql` has a tenant-scoped primary-domain constraint. Its domain column is unique within that physical tenant database; global uniqueness across multiple Dedicated servers must continue to be enforced by Registry, not by assuming a unique index on one tenant DB can see every other server.
- The default communication-preference trigger in tenant-034 inserts defaults using the newly inserted business row's `NEW.id`, so it naturally initializes each business independently in Shared mode.

### Additional implementation checks / guardrails

1. **Tenant identity must travel with every row operation.** For every Shared-capable repository/service/query, the business context must be resolved once from the authenticated/request context and carried explicitly as `tenantId`. Queries by a row ID alone are not sufficient where the row belongs to a tenant. Read/update/delete predicates should include `tenant_id = $tenantId`; inserts should set tenant_id explicitly (or rely on a verified tenant-context default and still validate ownership).
2. **Prefer composite relational integrity.** Where a child row references a tenant-owned parent, use a composite foreign key such as `(tenant_id, parent_id) REFERENCES parent(tenant_id, id)`, plus composite uniqueness on the parent. This prevents a row from tenant A referencing a parent belonging to tenant B even if application code makes a mistake. Existing migrations already use this pattern in several CRM/appointment relationships; inventory all remaining relationships before declaring the schema Shared-safe.
3. **RLS is defense in depth, not a replacement for explicit tenant predicates.** Every tenant-owned table must have RLS enabled and forced, with runtime policies restricted to the application runtime role and using `app.current_tenant_id()`. The connection/transaction must set the correct tenant context before any tenant query. Admin/background paths that bypass the normal `withTenant` helper need the same explicit tenant context or a narrowly scoped privileged operation with explicit tenant predicates and audit.
4. **Do not assume migration 022 covers every future tenant table.** It explicitly hardens only the waitlist and Google Calendar tables listed in that migration. Later migrations (for example tenant-060) add their own policies. The final audit must compare the complete post-migration table inventory against RLS enabled/forced state, policy roles, grants, and tenant_id presence; every new tenant table must include this in its migration checklist.
5. **Keep physical-database and logical-business scopes distinct.** Schema migrations and physical grants should run once per unique physical database. Tenant data backfills, tenant cleanup and tenant-level initialization must be grouped/filtered by tenant_id. A Shared database must never be dropped or treated as one business during tenant deletion.

### Status of this audit batch

No additional first-business selection defect was found in the reviewed migrations beyond the previously documented tenant-040 backfill. The CRM retention, provider lifecycle reconciliation, provider-event summary rebuild, and business activity analytics inspected here are tenant-aware in their key joins/aggregations. This is a scoped finding, not a completed proof of all migrations or all application queries. The remaining work is to finish the migration/table/RLS/constraint inventory and cross-check application code paths, including raw SQL and operational scripts.


## Application query audit — explicit tenant predicates versus RLS

A first targeted pass over application SQL found an important distinction: several statements select/update by a row ID alone, but execute inside `withTenant(tenantId, ...)`. The existing tenant schema applies FORCE RLS to the relevant tables, so these statements are not automatically cross-tenant vulnerabilities when the transaction context is correctly set. However, relying on RLS alone makes the safety less visible and easier to regress when code is moved to a raw client, privileged role, background worker, or a future table without the expected policy.

### Concrete query locations to normalize during the Shared integration

- `backend/src/pushService.ts`: delivery/subscription updates by `id`; appointment existence check by appointment `id`; push outbox event completion by `id`. These are currently wrapped in tenant-scoped operations in the reviewed paths. Add explicit `tenant_id = app.current_tenant_id()` predicates (or a verified `tenantId` parameter) to make ownership explicit.
- `backend/src/routes/waitlist.ts`: waitlist entry read/update and follow-up lookup by `id`; product selection by product IDs. The routes use `withTenant`, but Shared-ready SQL should explicitly scope the waitlist row and product rows to the current tenant as well.
- `backend/src/routes/appointments.ts`: the customer appointment-access insert selects the appointment's `end_at` by appointment ID alone. Add tenant equality to the source SELECT, in addition to the existing tenant context.
- `backend/src/crmLeadsQuery.ts`: nested `lead_items` and `lead_notes` lookups correlate by parent ID alone. Add `tenant_id` equality to each child correlation; this also documents the intended composite relationship and avoids depending solely on child-table RLS.
- `backend/src/routes/manage.ts`: lead status updates by lead ID alone should include tenant equality in the UPDATE predicate, even though the route uses the tenant-scoped database helper.

These are **hardening/refactoring candidates, not findings that those exact statements currently leak another tenant's data**. The correct implementation must preserve 404/not-found behavior and existing business logic while adding ownership predicates. For joins, use both tenant equality and row-ID equality. For mutations, use `WHERE tenant_id = ... AND id = ...` and verify the affected-row count before returning success.

### Required review rule for every future query

Classify each query into one of three categories:
- **Registry/global query:** explicitly scoped to the Registry-owned business/record identity; it must not accidentally read tenant operational data.
- **Tenant data query:** executed through the correct resolved target and transaction tenant context, and also includes explicit tenant ownership predicates wherever the table has `tenant_id`.
- **Cross-tenant operational query:** a narrowly defined worker/admin operation that intentionally iterates tenants; it must enumerate tenant IDs from Registry, resolve each target independently, then run one tenant-scoped operation per tenant. Do not replace this with an unscoped query against a Shared database.

The integration should centralize this in a small, typed tenant-scoped query/transaction helper where practical, but must not hide the SQL ownership condition behind a magic abstraction. The SQL should remain reviewable. Tests must deliberately insert identical or overlapping row IDs where schema permits and prove tenant A cannot read/update/delete tenant B's rows, even if the caller supplies tenant B's row ID while authenticated as tenant A.


### Further SQL matches from the targeted application search

The following additional patterns were found and should be included in the same tenant-predicate normalization pass:

- `backend/src/routes/catalog.ts`: asset activation/orphan checks and product ordering/move/patch statements use product or asset IDs without always spelling out tenant_id. The affected route operations use `withTenant` and current RLS; still add explicit tenant ownership to mutations and cross-table orphan checks. For image references, keep the existing composite `tenant_id` + asset ID joins.
- `backend/src/appointmentAvailability.ts`: availability/busy-range queries operate on tenant tables under the caller's tenant context. Confirm every call site uses `withTenant`; then make tenant scope explicit in the SQL or keep a typed helper that guarantees both context and predicate.
- `backend/src/routes/public.ts`: customer appointment-access lookup/insert and push-subscription updates include ID-based operations. Verify each is inside the resolved tenant transaction; add tenant equality to source-row lookups and mutations.
- `backend/src/routes/manage.ts` and `backend/src/routes/waitlist.ts`: status changes and row lookups by ID should scope the row to the current tenant, and must check affected-row counts. A preliminary SELECT followed by an UPDATE is not enough if the UPDATE itself is unscoped.
- `backend/scripts/backfill-customer-pii-indexes.ts`: it currently enumerates `app.tenant_databases`, assumes a dedicated `biz_<tenant-id>` database and connects to one database per tenant. This remains an already-known operational-script blocker for Shared/multi-server support; additionally, its waitlist backfill UPDATE correlates by row ID alone and should include tenant identity when generalized.

### Migration backfill correlation review

- `tenant-030-appointment-service-snapshot.sql` correctly correlates legacy CRM items with appointments using both `tenant_id` and `lead_id`.
- `tenant-061-crm-calendar-independent.sql` likewise groups/correlates legacy items by `tenant_id` and appointment ID.
- `tenant-066-appointment-buffer-snapshot.sql` correctly resolves selected service products using both product ID and appointment tenant ID. Its final update joins appointment IDs only; IDs are primary keys and therefore unique within the physical database, but carrying tenant_id through the CTE and matching both fields is clearer and consistent with the Shared integrity contract.
- `tenant-013-web-push.sql` has tenant-scoped subscription uniqueness and tenant-scoped composite foreign keys for delivery relationships. A few opaque capability/state token hashes are globally unique within the physical database; these are random opaque tokens rather than business-owned natural keys, so their global uniqueness is not itself a cross-tenant data join.

The search results are a triage list, not a substitute for reading each full function and all its callers. In particular, any statement using only an ID must be checked for the transaction role, `withTenant` wrapper, RLS policy, and whether it can be reused by a worker/admin path.


### Verified call-site context for the additional matches

A follow-up read of the full source files confirmed the following:
- `appointmentAvailability.ts` accepts a raw pool client and does not itself receive a tenant ID. Its callers must therefore be audited to prove they always pass a client obtained from `withTenant`; the query should also accept/carry tenant identity so it cannot silently be reused with an unscoped client.
- The catalog and seller/public route ID-only operations reviewed are currently in tenant-scoped request flows. This supports classifying them as defense-in-depth normalization, not confirmed exposure. Their SQL should still be made explicit before enabling Shared mode.
- `tenant-066-appointment-buffer-snapshot.sql` already scopes the product lookup by `p.tenant_id = a.tenant_id`; only its final CTE-to-appointment update omits tenant equality despite appointment IDs being primary keys.
- `backfill-customer-pii-indexes.ts` explicitly sets the current tenant in a transaction, so its present one-database-per-business behavior is scoped under the existing model. Its blocker is the previously documented topology assumption (one `biz_...` DB per tenant on one server); its ID-only UPDATE should be normalized when it is converted to the shared/server-aware resolver.

No code has been changed as part of this audit. These findings are being captured as implementation requirements so that future edits can be done as one controlled pass with regression tests rather than piecemeal changes.


## Registry and central communication path audit — 2026-12-27

This pass covers Registry/platform migrations and the central communication relay/worker. It builds on the previously documented server-routing and provisioning findings.

### Registry design: positive foundations

- The Registry is already treated as the central authority for business identity, subscriptions, owner accounts, access tokens, entitlements, global domain ownership, audit and communication provider configuration. These records are keyed by `tenant_id` where they belong to a business; this remains the correct model regardless of whether tenant operational data is Shared or Dedicated.
- The central communication dispatch queue uses `tenant_id` plus `communication_id` as its unique identity. The queue stores routing/message references and delivery state, not message body or recipient PII. The tenant-local Outbox remains the content/PII source of truth.
- The central monthly communication summaries and summary-event ledger are keyed by `tenant_id` (and period/channel or event key). The reviewed backfills aggregate by tenant. This central summary design naturally spans businesses on different tenant servers.
- Per-business provider routes and channel entitlements use tenant-scoped primary keys. They remain Registry data and should not be copied into each tenant DB as the authoritative provider routing configuration.
- Global email/slug/domain uniqueness and subscription/owner checks belong in Registry. A tenant database on another server cannot enforce global uniqueness across all businesses; keep Registry as the global authority.
- The Registry relay/wakeup cursors are global singleton coordination state, not business records. They should remain central and must not be duplicated per tenant.

### Critical signup provisioning gap confirmed in source

The current self-registration implementation in `backend/src/provisioning.ts` is still explicitly Dedicated-only:
1. It creates the business through Registry `app.create_business`, initially suspended.
2. It derives the canonical `biz_<tenant-id>` database name.
3. It connects to the single configured `DATABASE_ADMIN_URL`, executes `CREATE DATABASE`, grants database access, applies the full tenant schema and every tenant migration.
4. It seeds the tenant-side business row and Push settings.
5. It writes `app.tenant_databases`, owner, access token, subscription and audit records, then activates the business.
6. Its failure cleanup attempts `DROP DATABASE IF EXISTS ... WITH (FORCE)` for the derived database name.

This rollback is safe only while every signup creates a newly-created Dedicated DB. It must be redesigned before Shared provisioning: failure in a Shared tenant initialization must remove only that tenant's partially-created rows and Registry mapping/ownership artifacts, and must never issue DROP DATABASE against the shared physical database. Provisioning needs an explicit persisted target/mode state so a retry can distinguish "database created by this attempt" from "pre-existing shared target".

The same common storage-aware provisioning service must be called by self-registration and Super Admin creation. Self-registration uses the current admin-configured default; Super Admin may use that default or a permitted per-business override. The customer-facing registration form must not expose server/mode.

### Central communication worker compatibility requirements

- The central relay sweep currently enumerates tenants from `app.tenant_databases` in bounded batches, with a round-robin cursor. It then calls tenant-aware relay/reconciliation functions. This is compatible with Shared only if every provisioned business—Shared or Dedicated—has exactly one Registry storage mapping row and the new resolver can resolve that row to its server, mode and database.
- Relay and recovery functions call `withTenant(tenantId, ...)` to read/update tenant Outbox data. They should continue doing so after routing becomes server-aware; do not make the central worker connect to tenant databases by deriving URLs from the Registry connection string.
- Central dispatch rows are selected and updated with tenant-scoped predicates, and the queue identity includes both tenant and communication IDs. This prevents the same communication UUID in two businesses from colliding centrally.
- The central queue should not persist a stale physical server URL as its source of truth. It should carry the logical `tenant_id`; the resolver looks up the current placement at processing time. This allows a controlled tenant move without having old queue records permanently tied to the previous server.
- Any worker that has already loaded a tenant's storage target must not continue using an old pool after a placement change. The migration/cutover procedure must drain or fence in-flight work, invalidate the old cache entry, switch the Registry mapping atomically at the correct stage, and then allow workers to resolve the new target. Define recovery for a worker interrupted during cutover.

### Registry schema changes still required

- `app.tenant_databases` currently stores only `tenant_id` and a unique `database_name` constrained to the legacy `biz_<24 hex>` pattern. It cannot yet represent a Shared database name, a server/provider identity, or an explicit storage mode. The additive proposal and resolver design must preserve old rows as Dedicated on the existing primary server while allowing new Shared mappings.
- `business_deletion_requests` currently records `database_name` only. It must snapshot `server_id`, `storage_mode` and database name/target identity so delayed deletion retries cannot accidentally resolve a tenant to a different server after its mapping changes.
- Registry functions such as `app.create_business` create the central business record, not the full storage target/provisioning lifecycle. Keep them as low-level Registry operations or route both creation paths through one application provisioning orchestrator; do not allow a Registry trigger to create/drop physical databases implicitly.

### Scope / safety classification

The Registry/platform migrations reviewed in this pass are largely correctly tenant-keyed or intentionally global. No new cross-tenant business-row selection defect was confirmed in this batch. The main new actionable issue is the Dedicated-specific signup rollback described above; the broader provisioning and target-resolver work was already identified, and this section adds the concrete destructive rollback guard that Shared implementation must satisfy.

No runtime code, production database, migration, or deployment was changed.


## Tenant-table RLS coverage cross-check — migration source inventory

A source-level cross-check of the base tenant schema and migrations that introduce new tenant tables was completed for this batch.

### Positive findings

- The base `tenant-schema.sql` applies ENABLE + FORCE RLS and an `app_runtime` tenant-isolation policy to its standard tenant table set through a dynamic loop. It separately protects `businesses`, restricts `business_domains` to tenant reads for runtime, and enables/forces RLS on `access_tokens` without a runtime policy (token resolution is through the controlled Registry/SECURITY DEFINER entry point).
- The Google Calendar migration creates policies for all three tables: connections, OAuth states and sync jobs. The sync-job key is composite `(tenant_id, appointment_id)`; the trigger and upsert preserve tenant identity.
- The waitlist table has ENABLE + FORCE RLS and a tenant predicate.
- The device-consent migration, PII search-gram migration, customer appointment access, SMS/communication Outbox, customer SMS settings, communication preferences, communication quota counters, provider event ledger, monthly summaries, customer reviews/reports, and business activity analytics each create explicit tenant-scoped RLS policies. The inspected policies use `app_runtime` and both `USING` and `WITH CHECK` where applicable.
- Migration 026 renames the already-RLS-protected `sms_outbox` table to `communication_outbox`; PostgreSQL table rename preserves the table's RLS configuration and policies. Later migrations extend the same table rather than creating an unprotected replacement.
- Customer appointment access and customer review reports use composite tenant-aware foreign keys to their parent records. The Google Calendar queue is likewise tenant-keyed.

### Remaining verification limitation

This is a source-migration inventory, not a query against the actual production or test PostgreSQL catalogs. Before enabling Shared, run a post-migration catalog audit against a disposable database built from the exact migration sequence. Compare every physical tenant table against `pg_class.relrowsecurity`, `relforcerowsecurity`, `pg_policies`, grants, and the presence/shape of tenant_id. Also verify that no migration applied out of order or skipped leaves a table without its intended policy. Do not run this against the working production database as part of this review.

No additional missing-RLS table was identified in the table-creation migrations inspected in this pass. This does not clear the earlier cross-tenant uniqueness, backfill, explicit tenant-predicate, or direct-connection findings.


### Additional relationship findings from the FK cross-check

- Most normalized child relationships in the base schema use composite tenant-aware foreign keys, including product images -> products/media assets, lead items/notes -> leads/products, appointments -> leads/services, push deliveries -> Outbox/subscriptions, customer appointment access -> appointments, and customer review reports -> reviews. This is a strong Shared foundation.
- **Waitlist service selection is stored as `service_ids uuid[]` rather than a normalized child table or composite foreign key.** The public waitlist route currently validates each requested service by selecting products under `withTenant`, and waitlist-to-appointment conversion revalidates the stored IDs the same way. RLS currently prevents cross-tenant product rows from being returned, so the application check is meaningful. For Shared hardening, make the tenant predicate explicit and test both initial request and later conversion. Consider a normalized `waitlist_entry_services(tenant_id, waitlist_entry_id, product_id)` relation with composite foreign keys only if a future schema redesign is justified; it is not necessary to block the first Shared MVP if the validation path is consistently enforced.
- `google_calendar_sync_jobs` is a tenant-keyed operational queue with `(tenant_id, appointment_id)` primary key but no FK to appointments. This appears intentional to preserve delete/upsert work after appointment lifecycle changes; its worker must always process the tenant_id with the row and must not resolve an appointment by ID alone in another tenant context.
- `media_assets.storage_key` and `business_domains.domain` have uniqueness within a physical tenant database. In Shared, media object keys must retain the tenant UUID prefix on every creation path. Global custom-domain uniqueness must continue to be enforced by Registry because a per-tenant DB unique index cannot coordinate across separate servers.
- `waitlist_entries` itself has a global UUID primary key and tenant_id but no composite parent FK for each service ID in its array. UUID primary keys reduce accidental collision but do not replace ownership validation; keep tenant predicates and RLS as mandatory.


## Cross-document reconciliation and source-of-truth map — 2026-12-27

This section records where the storage architecture is documented elsewhere in the repository, so the current-vs-target review is not duplicated or lost.

### Document responsibilities

- `docs/BTIME_INFRASTRUCTURE_EVOLUTION.md` is the **baseline/current-state document** for this workstream. Its purpose is to describe what the code and infrastructure currently do (including one Dedicated DB per business on the current PostgreSQL service), then compare that baseline with the desired evolution. It is not merely an obsolete document and should not be deleted until its baseline facts have been reconciled and intentionally archived.
- This document, `docs/SHARED_STORAGE_MVP_IMPLEMENTATION.md`, is the **detailed implementation audit and readiness record**: code-path inventory, Shared/Dedicated blockers, Registry mapping, routing, provisioning/deletion, migration/RLS/constraint findings, tests and remaining work. It is the primary working source for the current storage-flexibility implementation effort.
- `SYSTEM_SPEC.md` remains the broad product/system specification. Its existing dedicated-only statements describe the current production behavior and earlier security requirements; they must not be read as approval to enable Shared or as the future architecture. The target is Shared + Dedicated with explicit tenant isolation and fail-closed routing, while current production remains unchanged until implementation, testing and approval.
- `docs/PR105_IMPLEMENTATION_PLAN.md` contains a historical implementation snapshot of the Registry/Tenant split and Dedicated provisioning. It is useful evidence of prior architecture and decisions, but it is not the active Shared/Dedicated implementation plan.
- `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` and `docs/BUSINESS_ACTIVITY_ANALYTICS_EVENT_MODEL.md` describe domain-specific data ownership/event behavior. They are not alternative storage architecture specifications; their Registry-vs-tenant ownership assumptions must be checked against this document when those areas are changed.
- `docs/sql/registry_storage_additive.proposal.sql` is a review-only SQL proposal. It is not an applied migration and does not enable Shared storage.

### Conflicts identified for reconciliation

1. `SYSTEM_SPEC.md` section 7.2 describes business creation as always creating a new Dedicated database, and section 19.1 states an absolute one-database-per-business rule. These are accurate descriptions of the current deployed model/security boundary, but conflict with the approved future target if read as permanent architecture. The spec must explicitly label them as current-state behavior and point to this document for the future target.
2. `docs/PR105_IMPLEMENTATION_PLAN.md` describes `app.tenant_databases` and one Dedicated database per business as the existing model. This is a historical/current-state snapshot, not a second target plan; preserve it as historical context unless a later documentation cleanup intentionally archives it.
3. `docs/BTIME_INFRASTRUCTURE_EVOLUTION.md` describes server portability and a per-business Dedicated layout, but predates the explicit Shared + Dedicated target and multi-target provisioning decisions. Retain it as the baseline comparison document; reconcile its target sections against the active decisions here before eventual archival.

### Consistency rule

When implementation begins, update this document first with verified findings and implementation decisions, then update the relevant baseline/system/domain document only where its current statements would otherwise become misleading. Do not maintain two competing copies of the detailed implementation checklist. Do not change the current production Dedicated mappings or storage target as part of documentation reconciliation.

No runtime code, production database, migration or deployment was changed by this documentation reconciliation.


## Additional repository-wide routing and test-harness cross-check — 2026-12-27

### Registry-only pools and identity resolution — keep them central

A follow-up inspection of the remaining runtime pool users found several direct Registry connections that are intentional and must remain Registry connections; they are not tenant-database routing gaps:

- `backend/src/tenant.ts` resolves public slug, verified custom domain and management token to a logical `tenantId` using Registry functions. This is the identity-resolution stage and must run before tenant access. It should not attempt to select a physical tenant database itself; downstream `withTenant(tenantId)` must resolve the current storage target.
- `backend/src/routes/auth.ts` uses a dedicated `SUPERADMIN_DATABASE_URL` pool for platform users, sessions, email verification, ownership claims, consent, subscriptions and deletion requests. These are Registry/platform records and remain central even when the tenant's operational database is Shared or Dedicated.
- `backend/src/routes/platformContent.ts` opens pools using `APP_DATABASE_URL` and `SUPERADMIN_DATABASE_URL` for platform marketing content and Super Admin contact information. These are Registry/platform data, not tenant data; they should not be redirected through the tenant storage resolver.
- `backend/src/communicationRunner.ts` uses `APP_DATABASE_URL` only for Registry preflight/coordination and calls the API's internal worker endpoints. Its comments and flow explicitly avoid opening tenant DBs or reading message content/recipient data. Tenant work remains inside the API's tenant-aware resolver.
- The relay sweep in `backend/src/communicationQueue.ts` enumerates logical tenant IDs from Registry and then invokes tenant functions that use `withTenant(tenantId)`. This remains valid for Shared and multi-server as long as every mapping is resolved by the new common resolver; the enumeration does not need to carry physical URLs or stale database names.

These are positive architecture boundaries: do not indiscriminately replace every PostgreSQL pool with a tenant resolver. The implementation must distinguish Registry pools, tenant-target pools, and privileged provisioning/admin connections.

### Integration-test coverage gap to close before Shared rollout

The current `backend/integration-tests/platformAuth.integration.ts` exercises the real Dedicated lifecycle against a disposable PostgreSQL instance. It explicitly expects `biz_<24 hex>` names, constructs tenant URLs by rewriting the test Registry URL, checks `app.tenant_databases.database_name`, and tears down test tenants using `DROP DATABASE`. It also covers Super Admin creation, deletion, deletion retries and partial initialization.

This is valuable Dedicated regression coverage, but it is not Shared coverage. Before Shared is enabled, extend the disposable integration suite (or add a dedicated Shared lifecycle suite) to prove at minimum:

1. Two businesses can be provisioned into the same Shared physical database and receive distinct tenant mappings/tenant contexts.
2. Both admin creation and self-registration use the same storage-aware provisioning orchestrator; default target changes affect new businesses only.
3. Tenant A cannot read, update or delete tenant B's records, including deliberate cross-tenant ID attempts.
4. A failed Shared provisioning attempt removes only its own tenant-scoped partial rows and Registry artifacts; it never drops or truncates the Shared database or affects another tenant.
5. Deleting one Shared tenant preserves the physical database and all other tenants, while Dedicated deletion continues to drop only the selected Dedicated DB.
6. The test harness itself distinguishes Shared and Dedicated cleanup and never executes a database-level DROP for a Shared target.
7. The same lifecycle tests cover Shared and Dedicated targets on different configured server profiles once multi-server support is implemented.

The existing test harness is a concrete implementation dependency, not a reason to weaken or replace the Dedicated regression tests. CI must continue proving the existing Dedicated path while adding the Shared path.

### Scope boundary

No new runtime data leak was confirmed in these Registry-only paths. No code, test, workflow, production database, migration or deployment was changed in this cross-check; the above items are implementation and test requirements.


## Postflight security verification gap — concrete follow-up — 2026-12-27

A direct comparison of `backend/src/tenantRlsPostflight.ts` with the tenant-table migrations found that the existing postflight is useful but does **not** yet implement the complete RLS inventory described above.

### RLS expectation list is incomplete

The `rlsExpectations` array currently checks 27 named tables. It does not include several tenant-owned tables that later migrations explicitly create with ENABLE + FORCE RLS and tenant policies, including:

- `crm_retention_policy` (tenant-006)
- `push_device_consents` (tenant-018)
- `lead_customer_search_grams` (tenant-024)
- `sms_outbox` (tenant-025)
- `customer_sms_settings` (tenant-027)
- `communication_provider_event_ledger` and `communication_monthly_summaries` (tenant-040)
- `customer_reviews` and `customer_review_reports` (tenant-059)
- `business_activity_events` and `business_activity_monthly_summaries` (tenant-060)

Consequently, a future regression that removes or weakens RLS on one of these omitted tables may still pass this postflight. Extend the expected-table inventory from the complete migration chain, and preferably make it data-driven or mechanically cross-checked so a new tenant table cannot be added without a corresponding security expectation. Include FORCE RLS, expected policy roles/USING/WITH CHECK, tenant_id presence, and the required runtime grants; explicitly document intentional exceptions such as `access_tokens`.

### Appointment overlap postflight validates existence, not tenant scope

In `backend/scripts/migrate-tenant-schemas.ts`, the current postflight only checks that a constraint named `appointments_no_reserved_overlap` exists. It does not inspect `pg_get_constraintdef` to prove the constraint includes tenant equality. Therefore, the current Dedicated-era constraint that compares only the time range could satisfy this check even after the Shared-mode migration was expected to run. The migration runner's postflight must validate the actual definition (tenant equality plus time-range overlap), not just the constraint name. Add an integration assertion that two different tenants can reserve the same interval while overlapping reservations for one tenant remain rejected.

### Rollout implication

This is a confirmed gap in the verification layer, not evidence that the listed tables currently lack RLS: the inspected migrations do create tenant policies for them. Before Shared is enabled, the postflight and disposable-database integration tests must be strengthened so they verify the final migrated catalog rather than a partial table list or constraint names alone.

No runtime code or tests were changed in this pass.


### Full tenant-migration table cross-check — additional omissions — 2026-12-27

A broader pass across the 67 numbered tenant migration files (including the tenant schema baseline) found three additional tenant-owned tables that are created with ENABLE + FORCE RLS and a tenant-isolation policy, but are not present in `rlsExpectations`:

- `crm_retention_policy` (tenant-006): keyed by tenant_id, protected by FORCE RLS and `tenant_isolation`; app_runtime currently receives SELECT only.
- `sms_outbox` (tenant-025): tenant-scoped SMS ledger, protected by FORCE RLS and `tenant_isolation`.
- `customer_sms_settings` (tenant-027): per-tenant customer SMS preferences, protected by FORCE RLS and `tenant_isolation`.

The earlier omissions list is therefore expanded from eight to eleven tables in total:
`crm_retention_policy`, `push_device_consents`, `lead_customer_search_grams`, `sms_outbox`, `customer_sms_settings`, `communication_provider_event_ledger`, `communication_monthly_summaries`, `customer_reviews`, `customer_review_reports`, `business_activity_events`, and `business_activity_monthly_summaries`.

The cross-check also confirmed that the original Push tables `push_booking_capabilities` and `push_consents` are renamed by tenant-018 to `push_target_link_capabilities` and `push_subscription_targets`; the postflight currently expects the post-rename names, so these are not additional omissions. The other push tables created in tenant-013 are likewise represented in the current expectation list.

This is a source-migration cross-check, not a live catalog audit: the complete post-migration database catalog, policy definitions, grants and tenant_id columns still need verification against a disposable fully migrated database. The postflight array itself was not changed in this documentation-only pass.


### Postflight assertion depth and automated-test gap — 2026-12-27

The next cross-check inspected the postflight implementation itself and the current backend test inventory:

- There is no dedicated test file for `assertTenantRlsSecurity`; `tenantMigrations.test.ts` tests migration discovery/version tracking, not the resulting PostgreSQL security catalog.
- `storageMapping.test.ts` and `storageProvisioningPlan.test.ts` are useful pure unit tests for Shared mapping/planning, but they do not provision two tenants in one physical database or prove row isolation.
- `migrate-tenant-schemas.ts` does perform some explicit privilege and trigger checks (notably for Google Calendar), but its overlap check still selects only the existence of the named constraint. It does not inspect `pg_get_constraintdef`; the previous finding is confirmed.
- The current RLS postflight checks that RLS and FORCE RLS are enabled, and that a named policy for `app_runtime` contains the text `current_tenant_id` in its USING/WITH CHECK expression. It does not currently verify that the table has a `tenant_id` column, that the policy command is the expected command (e.g. ALL for tenant-isolation policies and SELECT for the read-only exception), that the predicate actually compares `tenant_id` to `app.current_tenant_id()`, or that required runtime grants are present for every expected table.
- For the `access_tokens` exception, it verifies that no policy exists, but does not verify the intended grants/controlled access boundary. Keep this exception explicit and test it rather than silently treating every policy-free table as acceptable.

Recommended implementation for the later code phase: build an explicit expectation per table (policy name, command, tenant predicate, whether WITH CHECK is required, required grants, and documented exception type); assert the `tenant_id` column where applicable; inspect `pg_class`, `pg_policies`, `pg_attribute`, and `information_schema.role_table_grants`/privilege functions; and add PostgreSQL-backed tests that intentionally remove or weaken one control at a time and prove the postflight fails closed. Also test a fully migrated catalog so newly introduced tenant tables cannot silently fall outside the expectation set.

No source code, tests, database or deployment was changed in this pass.


## Storage helper scaffolding versus live runtime — verified branch state — 2026-12-27

A direct source read of `storageTarget.ts`, `storageMapping.ts`, `storageProvisioningPlan.ts` and `db.ts` confirms an important status distinction:

- `storageTarget.ts` defines the future `StorageTarget` contract (`serverId`, `databaseName`, `mode`) and a legacy Dedicated mapping validator. Its header explicitly says it is not connected to live routing.
- `storageMapping.ts` is currently a pure mapping validator. Its own comment says existing runtime routing does not use it yet. It supports the contract for Shared mappings pointing multiple tenants to one database, but it does not read Registry configuration or open a connection.
- `storageProvisioningPlan.ts` is also pure planning only; it computes a target from a policy but performs no Registry lookup, provisioning, or writes.
- The associated unit tests prove those pure contracts (including two Shared mappings referring to the same DB); they do not establish that a business can actually be created or served from Shared storage.
- `backend/src/db.ts` remains the live Dedicated-only resolver: it selects only `database_name` from `app.tenant_databases`, validates the legacy `biz_<24 hex>` naming convention, derives the connection URL by rewriting the path of `APP_DATABASE_URL`, and caches tenant pools by database name alone. It does not load `server_id` or `mode`, resolve credentials for multiple servers, or route Shared mappings.
- The existing `storage.ts` module is object/media storage (S3 or local disk), not PostgreSQL database placement. Its tenant-prefixed media keys are a separate concern and must not be mistaken for implementation of the DB storage target.

Therefore, the current branch has **design contracts and unit-test scaffolding**, but its live request path is still Dedicated-only. Shared storage is not operational yet. The next implementation dependency is a common Registry-backed resolver used by `withTenant` and by direct operational scripts, returning a validated target and a pool keyed by `serverId + databaseName`; until that is integrated, Shared mapping tests must not be interpreted as proof of Shared runtime support.

No runtime code, tests, Registry schema, production database or deployment was changed in this documentation pass.


## Admin-route direct tenant connections — additional Shared and security review — 2026-12-27

A focused read of `backend/src/routes/admin.ts` found that several Super Admin operations bypass `withTenant` and open tenant connections directly using `DATABASE_ADMIN_URL` plus `getTenantDatabase()`. The current helper reads only `database_name` from Registry and accepts only the legacy `biz_<24 hex>` name. This is another live Dedicated-only routing path that must move to the common server-aware resolver (or a narrowly scoped privileged resolver) during implementation.

Specific findings:

- Communication queue detail has two direct reads of `public.communication_outbox` filtered only by `WHERE id = $1` (around the detail paths in the current branch). One branch sets `app.current_tenant` only after opening the connection; the other does not set it at all. Neither query includes `tenant_id = $tenantId`.
- In Dedicated mode, the database selected by the Registry mapping currently narrows the physical scope. In Shared mode, IDs are not a sufficient tenant boundary: the query must include `tenant_id`, bind the tenant context transaction-locally, and verify the central queue item's tenant matches the requested tenant before returning message content/recipient data.
- These privileged direct reads need explicit security review even for current Dedicated mode: do not assume RLS protects a connection made with `DATABASE_ADMIN_URL`; verify the actual role's BYPASSRLS/superuser attributes and grants. The source review alone does not prove an exploitable cross-tenant disclosure, but it identifies a concrete missing defense-in-depth boundary.
- The admin communication queue list path does set the tenant context before reading tenant Outbox rows and derives central communication IDs for the selected tenant. Keep this distinction; do not label all admin direct access as defective.
- Admin quota subtraction also opens a direct tenant connection and reads `communication_quota_counters` using tenant_id/channel/period, but does not bind `app.current_tenant`. Its explicit tenant predicate is helpful; role privileges and transaction/context requirements still need verification.
- Other direct tenant operations in `admin.ts` (status changes, business creation/deletion, quota and communication diagnostics) must be classified individually as Registry-only, tenant read/write, or privileged provisioning. Do not blanket-replace Registry connections with tenant routing.
- Expanded endpoint trace: `GET /communication-queue` has a supplemental Outbox query that excludes IDs already present in the central queue but does not filter `o.tenant_id`; the route first selects a tenant-specific Dedicated DB, so the omission is hidden today. In Shared, this query can return other tenants' Outbox rows when a tenant filter is selected. Add `o.tenant_id = $inputTenantId` and keep the central queue tenant filter.
- Both queue-detail paths (`GET /communication-queue/:tenantId/:communicationId`, including the fallback/detail branch) read `communication_outbox` by `id` only. One sets a session-scoped `app.current_tenant`, the other does not. These use a privileged direct connection; do not assume RLS or `set_config` protects them. Require both `tenant_id` and `id` in SQL, validate the central queue tenant/communication pair, and bind tenant context transaction-locally.
- `POST /communication-queue/:tenantId/:communicationId/retry` and `/reconcile` keep central queue changes in Registry and delegate tenant Outbox work to the communication service (`reopenFailedCommunication` / reconciliation flow). Preserve the cross-database retry/reconcile ordering and idempotency; the two stores are not one transaction.
- `POST /businesses/:id/communication-allowances` reads `communication_quota_counters` directly when subtracting allowance. It already filters by tenant, channel and period, but resolves only a database name from one `DATABASE_ADMIN_URL`; it must use the registered target and preserve the explicit tenant predicate.
- `PATCH /businesses/:id/status` updates Registry first and then directly updates the tenant-side `businesses` row. A failure can leave the two copies divergent; use the resolved target and define an idempotent retry/reconciliation contract rather than pretending the writes are atomic.
- Domain list is Registry-only. Domain create, verify and delete directly access the tenant copy as well as Registry; preserve the existing compensation/repair order and global uniqueness, but resolve the exact server/target. Platform content, platform media, provider/account inventory and central queue configuration remain platform-owned and must not be redirected to tenant storage.

Implementation/test requirements:
1. Centralize the validated lookup of `tenant_id -> (server_id, mode, database_name)`; admin endpoints must not construct database URLs from `DATABASE_ADMIN_URL` and a database name themselves.
2. For every tenant-owned admin query, include tenant_id in the SQL predicate even when the route has already selected a tenant-specific connection; bind tenant context for RLS and verify the authenticated Super Admin action is scoped to the same tenant.
3. Add a Shared integration test with two tenants whose Outbox rows use colliding UUIDs (or otherwise test cross-tenant row-ID access), and prove a queue-detail request scoped to tenant A cannot return tenant B's message/recipient data.
4. Verify the effective DB role and RLS bypass behavior for `DATABASE_ADMIN_URL`; record whether the intended admin boundary is application authorization, SQL tenant predicates, RLS, or a deliberate combination.

No code or runtime behavior was changed in this review.


### Resolution of the historical admin-route findings — verified on PR #168 head (2026-12-28)

The preceding 2026-12-27 section is a historical finding log, not the current implementation status. A fresh read of the current PR #168 head confirms these changes:

- getTenantAdminConnectionString(registry, tenantId) now reads the normalized assignment (storage_mode, server_id, database_name, lifecycle/readiness and server-enabled state) and builds the privileged connection with adminConnectionStringForTarget(server_id, database_name, process.env). Only the documented legacy-backfill path falls back to the primary Dedicated mapping. The Super Admin communication detail/list paths therefore no longer select a tenant database from a primary-only URL.
- GET /communication-queue/:tenantId/:communicationId reads the central queue row scoped by tenant_id + communication_id, checks the business, resolves the tenant's actual target, and reads the Outbox with both tenant_id = $1 and id = $2. The fallback/orphan-Outbox path uses the same two-key predicate.
- The Outbox-only supplement in GET /communication-queue filters o.tenant_id = $1 and excludes IDs already represented in the central queue for that tenant. The older note claiming that this query omitted tenant_id is no longer current.
- Super Admin allowance subtraction uses the same target-aware privileged connection and filters quota counters by tenant_id, channel, and period_start.
- Business status and domain synchronization now use the durable Registry business-sync operation flow and the target-aware tenant connection helper. This is recoverable cross-database orchestration, not a single atomic PostgreSQL transaction; its failure/retry behavior remains covered by the business-sync recovery tests and still requires Staging fault-injection.
- These Super Admin connections are privileged by design and must not be treated as proof that runtime RLS protects them. The explicit tenant predicates, central queue tenant match, authenticated Super Admin boundary, and server-aware target resolver are the relevant controls. Live effective-role audit and adversarial API tests remain separate gates.

Accordingly, the old statements in the preceding section about ID-only Outbox reads, primary-only admin connection construction, and the missing Outbox tenant filter are marked **resolved in source on PR #168**. They are not marked as live-tested: add an API integration test proving a request for tenant A cannot return tenant B's Outbox body/recipient even if a different tenant's row is present in the same Shared database. The new Shared RLS fixture now covers direct runtime-role Outbox row isolation, but does not replace that Super Admin API test.

### Registry-versus-tenant route classification — confirmation — 2026-12-27

The route cross-check also confirmed several intentional central Registry reads that must remain central rather than being mechanically redirected to tenant storage:

- Seller-facing quota/entitlement checks in `routes/manage.ts` query Registry-owned subscriptions, plan limits, channel entitlements and retention policies; operational business settings/data are separately read through `withTenant`.
- Public push endpoints read platform channel entitlement from Registry, then read push settings, consent and subscriptions through `withTenant`.
- Onboarding completion timestamps/functions are Registry-side platform lifecycle data; business profile/configuration remains tenant-side.
- `routes/auth.ts` and `routes/platformContent.ts` use explicit central pools for platform accounts/sessions and platform content/contact data. Those are not tenant DB routing defects.

This confirms the implementation must distinguish at least three connection classes: central Registry, tenant-scoped operational data, and privileged provisioning/admin access. A blanket replacement of every use of `pool` or every PostgreSQL client would break valid Registry responsibilities.


## Business lifecycle convergence — admin creation, self-signup, status and deletion — 2026-12-27

A focused read of `backend/src/provisioning.ts` and the corresponding routes in `backend/src/routes/admin.ts` confirms that the current lifecycle is still implemented as separate Dedicated-only paths. This is a concrete implementation dependency for Shared mode, not merely a documentation preference.

### Two independent business-creation implementations

- Self-registration calls `provisionBusinessForOwner()` in `provisioning.ts`.
- Super Admin creation is implemented independently in `POST /businesses` in `routes/admin.ts`.
- Both create the Registry business as suspended, generate a `biz_<24 hex>` database name, issue `CREATE DATABASE` through `DATABASE_ADMIN_URL`, apply the complete tenant schema and migrations, seed the tenant-side `public.businesses` row and Push settings, create the Registry access token and `app.tenant_databases` mapping, then activate the business.
- Their validation and defaults are not identical (for example, admin creation accepts branding and optional contact fields, while owner signup has its own owner/subscription/trial flow). The goal should therefore be a shared storage-aware provisioning orchestrator with explicit flow-specific inputs/hooks, not blindly merging all business rules into one endpoint.
- The orchestrator should resolve the target once and persist a provisioning operation/target snapshot. It should support:
  - Dedicated: create the DB on the selected server, grant/connect, apply schema and migrations, initialize the tenant, then publish.
  - Shared: select an already migrated Shared database, create only tenant-scoped rows/defaults, and never issue CREATE DATABASE or run the full schema migration per business.
  - Both: create Registry identity and routing mapping, initialize owner/token/subscription/audit according to the caller's flow, and activate only after all required steps are verified.
- Self-signup should use the configured default target. Admin creation may accept an internal admin-selected target/override. No customer-facing storage selector should be introduced.
- Preserve the distinct business rules of each entry point (owner uniqueness, trial/subscription, admin branding/contact setup, audit attribution) while sharing target resolution, provisioning state, initialization, retry and rollback primitives.

### Rollback must be mode-aware and ownership-aware

Both current paths compensate failures by attempting `DROP DATABASE IF EXISTS ... WITH (FORCE)`. This is valid only when the operation created and owns a new Dedicated database. It is destructive and categorically invalid for Shared storage.

Required behavior:
- Record the selected `server_id`, `storage_mode`, `database_name`, and whether this operation created/owns the physical database before provisioning starts.
- Dedicated rollback may drop only the newly created DB on the exact selected server, after verifying the recorded operation/ownership.
- Shared rollback must delete only rows and dependent tenant-scoped records created for that tenant; it must never drop, recreate, migrate, or reset the shared physical database.
- If cleanup is incomplete, keep the business suspended and preserve the immutable target snapshot plus operation state for safe retry. Do not reconstruct the cleanup target from the current default server or a subsequently changed tenant mapping.
- Make retries idempotent and distinguish an ambiguous CREATE DATABASE outcome from a Shared initialization failure.

### Status updates need an explicit consistency/recovery contract

The current `PATCH /businesses/:id/status` route updates Registry `public.businesses.status` first and then directly updates the tenant database's `public.businesses.status`. If the second write fails, the two copies can disagree; the route currently has no durable repair record for that partial completion.

The new lifecycle should define which copy is authoritative for storefront availability and how tenant-side status is synchronized. At minimum:
- validate and resolve the tenant target through the common resolver;
- persist a status-change operation/audit intent before cross-database writes;
- apply the tenant-side update with explicit `tenant_id` and tenant context;
- mark the operation complete only after both sides are confirmed;
- retain a retryable pending state and observable diagnostics if one side fails.

Do not assume a transaction can atomically cover Registry and a tenant DB on another server. Use a small, idempotent saga/outbox-style repair process rather than pretending the two writes are one transaction.

### Deletion request must snapshot the physical target and mode

The current deletion executor reads `database_name` from `business_deletion_requests` (or resolves it from `app.tenant_databases`), validates the legacy `biz_<24 hex>` naming pattern, inspects tenant Outbox/media/Google Calendar data, removes media, and finally executes `DROP DATABASE ... WITH (FORCE)`. The deletion request stores `database_name` and `storage_keys`, but not the server or storage mode.

Required changes for the future implementation:
- Extend the deletion manifest/request with immutable `server_id`, `storage_mode`, and `database_name` (plus any stable storage-target identifier needed by the server catalog).
- Snapshot these fields when deletion is approved/execution begins, and use that snapshot for every retry. Never silently re-resolve a moved tenant to a different physical target during an in-progress deletion.
- Dedicated deletion may drop only the recorded Dedicated database on the recorded server after communication reservations, external integration revocation, and media cleanup checks succeed.
- Shared deletion must remove only the selected tenant's rows, tenant-owned media and Registry references. It must preserve the Shared database and all other tenants. The Shared cleanup must be tenant-filtered, idempotent, and ordered around foreign keys and durable retry state.
- Scope the media-assets query by `tenant_id`; the current source query reads all `media_assets` storage keys from the selected physical database. This is safe only under the current one-tenant-per-DB assumption and would collect other tenants' keys in Shared mode.
- Keep the current backup verification, unsettled communication checks, Google token revocation policy, and deletion lock, but make their tenant DB reads use the recorded server-aware target.
- Preserve the existing deletion safeguards; Shared support must not weaken them.

### Resulting implementation order

1. Introduce the Registry-backed server/mode-aware target resolver and durable provisioning/deletion operation snapshots.
2. Build one storage-aware provisioning orchestrator and route both admin creation and self-signup through it, preserving entry-point-specific rules.
3. Add Dedicated regression tests and Shared two-tenant creation/rollback tests before enabling Shared.
4. Make status synchronization retryable and observable.
5. Make deletion mode-aware and prove that deleting one Shared tenant leaves the Shared database and every other tenant intact.
6. Only after these tests and the actual RLS/catalog checks pass should Shared provisioning be enabled for any new business.

This review is source-level. No runtime code, tests, Registry schema, database, production storage, or deployment was changed.


## Background maintenance scripts — direct single-server assumptions — 2026-12-27

A source review of the CRM-retention, customer-PII-index backfill, and lead-delete privilege scripts confirms that background/maintenance work is another part of the storage-routing surface. These scripts are not all equivalent to API request handlers and should be migrated deliberately.

### Scripts that still construct tenant DB URLs themselves

- `backend/scripts/cleanup-expired-crm.ts` reads `APP_DATABASE_URL`, derives each tenant URL by replacing the database path, and validates the legacy `biz_<24 hex>` naming convention. It enumerates `app.tenant_databases` and opens direct clients for preflight and cleanup. It does bind `app.current_tenant` during destructive tenant work and uses tenant predicates in important cleanup queries; preserve those protections. However, its one-server URL construction and Dedicated-only mapping validation prevent Shared/multi-server operation. It also has separate CRM and communication-retention passes, both of which must route through the same validated target contract.
- `backend/scripts/backfill-customer-pii-indexes.ts` also derives each tenant connection from one `APP_DATABASE_URL` and enforces the `biz_<24 hex>` naming pattern. It starts a transaction and binds `app.current_tenant` before reading/updating tenant PII indexes, which is a useful isolation pattern to preserve. Its target lookup must become server/mode-aware; for Shared, each tenant backfill must run with that tenant's own context against the shared DB.
- `backend/scripts/grant-lead-delete.ts` enumerates all Registry mappings, validates each legacy Dedicated name, derives connections from one `DATABASE_ADMIN_URL`, and applies a grant to every physical tenant DB. This is a privileged schema/permission maintenance task, not ordinary tenant data access. Its future behavior must deduplicate by physical target: apply a database/table grant once per distinct database/server where appropriate, not once per tenant mapping (many Shared tenants can map to the same database). It must never treat a Shared mapping as a DB to create/drop or apply tenant-specific DDL repeatedly without an explicit reason.

### Workers already using the common tenant boundary

- `backend/src/mediaCleanup.ts` enumerates logical tenant IDs in Registry and performs media row selection/deletion through `withTenant`, with explicit `tenant_id = app.current_tenant_id()` predicates. This is the desired pattern for tenant data access; once the live resolver is multi-server/Shared-aware, this worker should inherit the routing behavior.
- `backend/src/pushRecovery.ts` enumerates active logical tenants in Registry and delegates per-tenant work to `processPushOutboxForTenant`. That service uses the tenant-aware data layer; keep the Registry enumeration separate from tenant work.
- The communication queue worker also delegates tenant Outbox operations through `withTenant` in the reviewed paths. Its central dispatch coordination remains Registry-owned. Preserve this division and do not move central queue coordination into tenant storage.

### Required migration rules for maintenance jobs

1. Use Registry to enumerate logical tenants and platform policy; resolve each tenant's physical target through the shared resolver rather than deriving a URL from `APP_DATABASE_URL` or `DATABASE_ADMIN_URL`.
2. For every tenant operation, bind that tenant's context transaction-locally and retain explicit tenant_id predicates for destructive reads/writes. Do not rely on RLS alone, especially for privileged connections.
3. A Shared physical database may appear in many tenant mappings. Run per-tenant data work once per logical tenant with the correct context; run physical schema/grant operations once per unique physical target unless the operation is intentionally tenant-specific.
4. Make scripts safe to resume: log logical tenant ID plus stable target identity (server ID and database name), report per-tenant failures, and avoid broad destructive retries against an inferred target.
5. Keep Registry-only maintenance on the Registry connection. Do not force every worker onto tenant pools.
6. Add tests for two Shared tenants in the same DB and Dedicated tenants on different server targets, including a maintenance operation that changes only the selected tenant's rows.

This source review did not find a reason to redesign `mediaCleanup.ts` or `pushRecovery.ts` away from `withTenant`; their routing correctness depends on the future resolver. It did find three maintenance scripts with direct single-server/Dedicated assumptions that must be addressed before Shared or multi-server tenants are supported.

No code, tests, database, production storage, or deployment was changed.


### Tenant schema migration and legacy extraction utilities

A further read of `backend/scripts/migrate-tenant-schemas.ts` and `backend/scripts/migrate-tenants-to-databases.ts` confirms two separate migration-tool constraints:

- `migrate-tenant-schemas.ts` reads all `(tenant_id, database_name)` mappings and connects by rewriting one `DATABASE_ADMIN_URL`. Its current per-tenant iteration assumes one Dedicated DB per tenant and a single PostgreSQL server. In Shared mode, multiple tenant mappings may point to the same physical database: schema migrations must be applied once per unique physical target, not repeatedly for each tenant. Tenant-specific data initialization/backfills, where needed, remain per logical tenant and must bind that tenant context.
- `migrate-tenants-to-databases.ts` is a legacy one-server extraction utility. It creates a database and copies a limited set of data before changing the mapping; it is not a general Shared/Dedicated or cross-provider migration engine. Do not reuse it as the future tenant-migration workflow without redesigning its scope, completeness, verification, cutover, rollback, and target snapshot semantics.
- `sync-google-calendar.ts` enumerates active logical tenant IDs from Registry and delegates actual work to the calendar service. Its safety and portability depend on that service using the common tenant-aware resolver; the enumeration itself should remain Registry-side.

For the future migration runner, separate three levels explicitly: (a) Registry/global migrations, (b) physical database schema migrations once per unique `(server_id, database_name)`, and (c) per-tenant initialization/backfill/verification with a bound tenant context. A cross-server tenant move must be a separate controlled workflow with source/target snapshots, copy/verification, write coordination or maintenance window, atomic Registry cutover, and a defined rollback path; it must not be conflated with schema migration.

No code or migration runner was executed or changed in this review.


## Registry DDL compatibility audit — exact current constraints — 2026-12-27

This is the next item in the documented work sequence: verify the real Registry DDL and compare it with the review-only proposal before designing the resolver. The source files were read on `implementation/shared-storage-mvp`; no live Registry database was queried.

### What the current Registry schema actually enforces

In `backend/migrations/000_tenant_registry.sql`, `app.tenant_databases` is currently:

- `tenant_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE`
- `database_name text NOT NULL UNIQUE`
- `database_name CHECK (database_name ~ '^biz_[a-f0-9]{24}$')`
- `created_at`

Consequences:
1. The primary key correctly guarantees one current storage mapping per tenant.
2. The global UNIQUE on `database_name` makes it impossible for two tenant rows to point to the same physical DB. This directly prevents Shared mode, even if the runtime resolver were implemented.
3. The `biz_<24 hex>` check rejects the proposed Shared DB naming convention `btime_shared...`.
4. The table has no server catalog foreign key and no physical storage-target identity. The current Registry cannot validate whether a server ID exists, is enabled, or is allowed for the selected storage mode.

### What the existing additive proposal does — and does not do

`docs/sql/registry_storage_additive.proposal.sql` adds nullable `storage_server_id` and `storage_mode`, plus a paired-value/check constraint. This is backward-compatible for old rows in the narrow sense that legacy `NULL/NULL` rows can still resolve as primary/Dedicated.

However, the proposal deliberately retains both existing constraints:
- `UNIQUE(database_name)` still prevents multiple Shared tenants from using one database.
- The `biz_...` name check still rejects the Shared database name used by `storageMapping.ts` and `storageProvisioningPlan.ts`.

Therefore the proposal is only a compatibility precursor; it is not a usable Shared mapping migration. The source comments already say this, but the exact blocker is now verified against the actual DDL. Do not run the proposal and do not enable Shared mappings on its basis.

### Additional contract gap: server identity is not validated against a Registry catalog

The current pure `storageMapping.ts` validator checks only the syntax of `serverId` and the mode/name pairing. The proposal stores a free-text server ID; the reviewed Registry migration set has no `storage_servers` catalog that constrains it. This means a future runtime must not treat a syntactically valid mapping as proof that a server is registered or configured.

Before runtime routing, add a Registry-owned server catalog containing non-secret server identity and operational metadata (for example, stable ID, provider/label, enabled/disabled state, and a secret/config reference). Connection strings and credentials remain in deployment Secrets/secret manager, never in Registry. The resolver must reject unknown, disabled, or incompletely configured server IDs. The existing default target must reference an enabled server and a valid storage mode.

### Physical target representation must distinguish Shared reuse from Dedicated exclusivity

The current tenant mapping conflates two concepts: the logical tenant-to-storage route and the physical PostgreSQL database. Shared requires many tenants to reference one physical DB, while Dedicated requires one tenant to own its physical DB.

The next schema design must express both rules without allowing a physical DB to be assigned conflicting modes. A normalized option to evaluate is:
- Registry server catalog: one row per registered PostgreSQL server.
- Physical storage-target catalog: one row per physical database, uniquely identified by `(server_id, database_name)`, with a fixed mode and lifecycle state.
- Tenant mapping: one row per tenant referencing one target.
- Enforce that a Dedicated target can be referenced by only one tenant, while a Shared target can be referenced by many tenants. Do not rely on application code alone for this invariant.

This is a design direction to validate against the existing callers and migration compatibility, not an approved schema or SQL migration. It avoids trying to encode a physical target's mode independently and inconsistently on every tenant row. If the review shows a simpler constraint model is safe, document that before implementation.

### Related Registry lifecycle schema constraint

In `backend/migrations/001_platform_accounts_subscriptions.sql`, `business_deletion_requests.database_name` independently has the same `biz_<24 hex>` CHECK. It stores no `storage_server_id` or `storage_mode`. This confirms that deletion's target snapshot requires a Registry schema change as well as route changes; changing only `app.tenant_databases` would leave deletion requests unable to represent Shared or multi-server targets.

### Migration and backward-compatibility requirements

- Registry migrations are not discovered automatically: `backend/scripts/migrate-platform-registry.ts` has an explicit filename allowlist. Any future migration must be added there and to the Registry smoke-test coverage.
- The runner uses the manual `Platform registry migrations` workflow, a separate Registry ledger, an advisory lock and explicit backup/no-backup authorization. Do not run it as part of this audit.
- Old runtime code selects only `database_name`, validates the per-tenant `biz_...` name, and caches by database name. It cannot read Shared mappings. Adding columns or relaxing constraints before all runtime readers/writers are upgraded would not make mixed-version deployment safe.
- Current provisioning, admin creation, legacy extraction, tenant migration, maintenance scripts, integration tests and deletion code contain old mapping/name assumptions. The previously documented inventory remains the required upgrade checklist; this section adds the precise DDL blockers rather than repeating that inventory.
- Existing Dedicated rows can remain compatible during an additive rollout, but Shared rows must not be inserted until every runtime instance, worker, admin route, migration tool and rollback path understands the new target representation.

### Verified outcome of this audit step

- The current DDL and the existing proposal do not permit Shared mappings.
- The proposal also lacks a server catalog / referential validation and a normalized physical target ownership model.
- Deletion request schema independently remains Dedicated-name-only.
- No Registry migration was added, registered, executed, or tested against PostgreSQL. No runtime code, production DB, secondary DB, or deployment was changed.

### Next exact task

Inspect all Registry migration consumers and all current `app.tenant_databases` readers/writers against the target-catalog design. Then write a single reviewed schema contract covering: server registration, physical target registration, default target for new businesses, per-tenant assignment, legacy Dedicated interpretation, Shared many-to-one mapping, Dedicated exclusivity, and immutable deletion/provisioning snapshots. Only after that contract is coherent should the additive Registry migration be drafted.


## Registry mapping readers and writers — compatibility trace after DDL review — 2026-12-27

The target-catalog question was cross-checked against the actual mapping writers and readers on this branch. This section records only the concrete persistence contracts that affect the schema design.

### Mapping writers

- `backend/src/provisioning.ts` (owner self-signup) inserts `(tenant_id, database_name)` late in a Registry transaction that also creates the owner link, management token, subscription and audit record, then activates the Registry business. Its recovery branches use `ON CONFLICT (tenant_id) DO UPDATE SET database_name = EXCLUDED.database_name` to preserve a mapping after failed cleanup.
- `backend/src/routes/admin.ts` (`POST /businesses`) has a separate writer. It creates the Dedicated DB and tenant schema first, then inserts `(tenant_id, database_name)`, activates the tenant copy and Registry business.
- `backend/scripts/migrate-tenants-to-databases.ts` inserts a mapping only after creating a Dedicated DB and copying its currently enumerated legacy tables. It is a one-server legacy extraction path, not a Shared-aware target assignment workflow.
- `backend/integration-tests/platformAuth.integration.ts` also creates manual mappings for its Dedicated lifecycle test and asserts the returned `database_name`.

All four currently write only the two-column mapping. None records a server, storage mode, physical target ID, provisioning operation ID, or proof of ownership of a newly created physical database.

### Mapping readers and consumers

- `backend/src/db.ts` is the live tenant resolver: selects only `database_name`, validates it equals the tenant-derived `biz_...` name, and caches by database name.
- `backend/src/routes/admin.ts` has a separate `getTenantDatabase()` helper with the same Dedicated-only name validation and direct URL construction. Its admin business list uses an inner join to `app.tenant_databases`, so the mapping also determines whether a Registry business appears in that list.
- `backend/scripts/migrate-tenant-schemas.ts`, `cleanup-expired-crm.ts`, `backfill-customer-pii-indexes.ts`, and `grant-lead-delete.ts` read both tenant IDs and database names and enforce the legacy Dedicated naming assumption.
- `mediaCleanup.ts`, `pushRecovery.ts`, `sync-google-calendar.ts`, and communication queue paths enumerate logical tenant IDs in Registry, then delegate tenant data access. These consumers need the resolver at the data-access boundary; their Registry enumeration must not become a physical DB enumeration by accident.
- The admin overview and other Registry-only features use business IDs, subscription/owner/domain data and should not be redirected to tenant DBs merely because they join or enumerate businesses.

### Important provisioning invariant to preserve

The current happy paths intentionally publish only after the tenant DB has been initialized and its Registry mapping is ready. The shared implementation must preserve this order: create suspended Registry identity -> resolve and persist an immutable target/provisioning operation -> initialize tenant rows/schema as appropriate for the mode -> create mapping and required owner/token/subscription state -> verify -> activate. For Shared, the target DB already exists and has its schema; initialization is tenant-scoped and must not run a full physical schema migration.

The current recovery upsert is not a suitable general-purpose remapping primitive. In the future implementation, a retry must preserve the target selected by the original provisioning operation; it must not overwrite a mapping with a newly calculated target after the default policy changes. A mapping conflict should be checked against the recorded operation/target and either be an idempotent match or fail for operator reconciliation.

### Schema consequence

A direct extension of `tenant_databases` can work only if its constraints enforce:
- exactly one active target mapping per tenant;
- registered server and physical target references;
- many tenants may reference a Shared physical target;
- a Dedicated physical target cannot be assigned to multiple tenants;
- a physical target cannot simultaneously be classified as Shared and Dedicated;
- legacy `NULL/NULL` rows are interpreted as primary/Dedicated during a safe transition, without allowing new ambiguous rows.

The normalized server + physical-target catalog described in the preceding section is the leading design to evaluate against these invariants. The next review must also trace every endpoint that joins `tenant_databases` and decide whether it needs only logical tenant existence, a resolved target, or an explicit provisioning-state check. Do not solve this by making every mapping reader open a tenant DB.

No code, schema, migration, test, database, or deployment was changed in this source trace.


## Registry mapping consumer semantics — logical tenant versus physical target — 2026-12-27

The remaining joins/enumerations of `app.tenant_databases` were checked so the future target catalog does not accidentally change business-level behavior into database-level behavior.

- `communicationQueue.ts` pages through Registry mappings by `tenant_id` (cursor and batch size are tenant-based), then processes each logical tenant's Outbox through the tenant-aware service. This must remain one pass per tenant even when several tenants share a physical database. Do not replace this with `DISTINCT storage_target_id`: that would skip tenants' Outbox work.
- `mediaCleanup.ts` and `pushRecovery.ts` enumerate active tenant IDs and process each tenant separately through the shared tenant boundary. Preserve per-tenant execution and tenant context.
- `sync-google-calendar.ts` enumerates active tenant IDs and calls `processGoogleCalendarJobs(tenantId, ...)`. It is also a logical-tenant worker, not a physical database worker.
- Super Admin `GET /businesses`, overview counts, and deletion-request creation join `tenant_databases` to identify businesses that have a storage mapping. The counts are business counts, so they should continue counting tenant mappings/businesses, not unique physical targets. A separate infrastructure view may count unique storage targets, but must not replace the business count.
- The admin deletion-request route first verifies that the business has a mapping, then creates a deletion request. Once a target catalog exists, it must snapshot the mapped physical target and mode at the point the deletion is approved/executed; it must not merely store a logical tenant ID and resolve a potentially changed mapping on retry.
- The migration and privileged grant scripts are different: schema migrations and physical grants are physical-target operations and must deduplicate by unique `(server_id, database_name)`. Per-tenant data backfills remain tenant operations and must not be deduplicated.

This gives a stable rule for the resolver/catalog design:
- Business lifecycle, communication, media, Push, Calendar, subscriptions and admin business counts are keyed by logical `tenant_id`.
- Pool identity, physical schema migration, database provisioning/drop, physical grants and infrastructure metrics are keyed by physical `(server_id, database_name)`.
- Per-tenant data operations against a Shared pool still require `tenant_id` context and tenant predicates. Sharing a connection does not merge tenant work.

The distinction must be represented in APIs/types rather than inferred from the number of Registry mapping rows. No source code or database was changed.


## Candidate Registry storage schema contract — design for review, not migration — 2026-12-27

Based on the verified DDL and consumer trace, the following is the candidate relational contract to review before drafting executable SQL. It retains exactly the two approved tenant storage modes: Shared and Dedicated. It does not move Registry in the MVP.

### 1. Registered PostgreSQL servers

Registry needs a server catalog, conceptually `app.storage_servers`:
- stable `server_id` primary key (for example `primary`, `test_secondary`);
- provider/label/region metadata and enabled/disabled lifecycle state;
- a non-secret configuration/secret reference understood by the backend deployment;
- timestamps and optional operational notes.

The table must not contain passwords, raw connection strings, certificates, or other credentials. The runtime must resolve a registered `server_id` to a configured secret/profile and fail closed if the server is unknown, disabled, or missing configuration. A syntactically valid string is not a valid server registration.

### 2. Physical database targets

Registry needs a physical target catalog, conceptually `app.storage_targets`:
- target identity represented by `(server_id, database_name)`;
- `storage_mode` fixed to `shared` or `dedicated`;
- lifecycle state such as provisioning, ready, migrating, deleting, or unavailable;
- schema version / last successful schema migration metadata as appropriate;
- foreign key to the registered server;
- unique physical identity on `(server_id, database_name)`, so the same physical DB cannot be registered twice or classified under two modes.

A Shared target is registered once and may be referenced by many tenant mappings. A Dedicated target is created for one tenant and must be assigned exclusively to that tenant.

### 3. Tenant-to-target mapping

Keep `app.tenant_databases` as the logical one-row-per-tenant routing table, but evolve it to reference a registered physical target. The current `tenant_id` primary key remains important. The mapping must not become one row per physical database: Shared requires multiple tenant rows pointing to the same target.

The preferred normalized relationship is a target reference (or the equivalent composite `server_id + database_name + mode` foreign key), rather than trusting free-form server/database values on every tenant row. The DB schema must enforce:
- one current target per tenant;
- referenced target exists and is ready before a tenant is activated;
- Shared target may have multiple tenant mappings;
- Dedicated target may have only one tenant mapping;
- target mode cannot disagree with mapping mode;
- a single physical DB cannot be registered as both modes.

If a target ID is used, the Dedicated-exclusive assignment must be enforced at the database layer (for example with a constrained mapping representation or a transaction-safe trigger/constraint strategy), not only by a check in the provisioning route.

### 4. Backward-compatible treatment of current Dedicated rows

Existing rows in `app.tenant_databases` currently contain only `tenant_id` and `database_name`. During an additive transition they must resolve as `primary + dedicated`, but the end state should make that interpretation explicit and validated against a registered `primary` server and target record.

Do not change the existing rows' physical destinations. The migration must register each existing `biz_<tenant>` database as a Dedicated target on `primary` and link its tenant mapping to that target, without creating, dropping, renaming, restoring, or copying any tenant database. This is Registry metadata only; it must not connect to or mutate the existing tenant databases.

Keep the old `database_name` value available during compatibility rollout if older Registry readers still need it. Do not insert Shared mappings until all old runtime versions are out of service: old `db.ts` validates the tenant-derived `biz_...` name and cannot route Shared.

### 5. New-business default and per-business override

Store one Registry-owned provisioning policy, conceptually `app.storage_provisioning_policy`:
- default mode: Shared or Dedicated;
- default server ID;
- when default mode is Shared, the selected ready Shared target;
- policy version / updated-at / updated-by audit fields.

For Dedicated, provisioning creates a new tenant-specific physical DB on the selected server and registers it as a Dedicated target. For Shared, provisioning uses the configured existing Shared target and creates only tenant-scoped rows/defaults.

An admin override for an individual business selects a different registered server/target internally. Self-signup uses the configured default. Changing the default policy must affect future provisioning only; it must never rewrite existing tenant mappings.

The initial production policy remains unchanged until isolated validation and explicit approval. The secondary PostgreSQL database remains only a candidate test target and is not to be reset or repurposed by this schema work.

### 6. Durable provisioning and deletion snapshots

Add a Registry provisioning-operation record before any physical or tenant initialization begins. It must snapshot the selected server, target/database, mode, whether this operation created the physical DB, operation status, and retry/error metadata. Recovery must use this immutable snapshot; it must not recalculate the target from the current default.

Deletion requests/manifests must similarly snapshot the server, database/target identity and mode. Their current Dedicated-only `database_name` check must be revised so Shared targets can be represented. Keep a historical snapshot even if the live tenant mapping later changes or is removed.

### 7. Constraint transition requirements

The final migration design must explicitly handle these existing constraints:
- replace global `UNIQUE(database_name)`, which currently blocks Shared and incorrectly treats same-named DBs on different servers as identical;
- replace the Dedicated-only `biz_...` name check with mode-aware target validation;
- add server and target foreign keys;
- enforce Dedicated exclusivity and Shared many-to-one assignment;
- update deletion-request target snapshot fields and its Dedicated-only name check;
- preserve `tenant_id` primary-key uniqueness and all current Registry business/owner/domain/subscription constraints.

The migration must be additive and staged so the currently deployed Dedicated runtime continues to work throughout the metadata preparation phase. Constraint relaxation and Shared mapping creation must happen only after the new resolver and all readers/writers are deployed and the mixed-version rollout risk is eliminated.

### 8. Registry migration and test gates

A future migration must be explicitly added to the filename allowlist in `migrate-platform-registry.ts`, its Registry smoke-test workflow, and the Registry migration ledger flow. It must have tests for:
- legacy Dedicated row interpretation and unchanged database name;
- two tenants mapping to one Shared target;
- rejection of a second tenant mapping to a Dedicated target;
- rejection of unknown/disabled server and target;
- rejection of mode mismatch or duplicate physical target registration;
- default-policy changes affecting new provisioning only;
- deletion/provisioning snapshots remaining stable after policy or mapping changes;
- old runtime compatibility before any Shared mapping is inserted.

This contract is a design checkpoint, not a finalized migration. The next review is to validate its constraints and deployment sequence against the actual Registry role grants, migration smoke-test fixtures and current manual workflow. No SQL was added to the migration directory or executed.


## Registry permissions and migration smoke-test gate — source verification — 2026-12-27

The candidate schema contract was checked against the actual Registry role grants, CI smoke-test fixture, and manual migration workflow.

### Current Registry mapping permissions

- `000_tenant_registry.sql` grants `SELECT` on `app.tenant_databases` to `app_runtime` and `app_superadmin`.
- It grants `INSERT, UPDATE, DELETE` on `app.tenant_databases` only to `app_superadmin`.
- The CI prerequisite fixture creates `app_runtime` and `app_superadmin` as NOLOGIN roles. The migration itself creates the relevant schema usage/table grants.
- The current `platform-registry-assertions.sql` fixture does not assert the tenant-mapping table's privilege boundary. It checks other Registry tables/functions, but not that runtime can read mappings and cannot mutate them.

For the new catalog, keep the same least-privilege intent:
- Runtime needs read access to registered servers, physical targets, tenant mappings and the active provisioning policy so it can resolve a tenant.
- Runtime must not register/disable servers, create/delete physical target records, change tenant placement or change the platform default.
- Super Admin/provisioning roles need only the DML privileges required for the controlled lifecycle. Consider a separate narrowly scoped provisioning role or SECURITY DEFINER functions for physical target lifecycle if that provides a clearer boundary than granting broad table DML to the application Super Admin role.
- Add explicit fixture assertions for every table and function: expected SELECT/EXECUTE, forbidden INSERT/UPDATE/DELETE, and no PUBLIC access to sensitive administrative operations.

### Existing CI smoke test structure

- `.github/workflows/platform-registry-migration.yml` is the PR smoke test. It creates a disposable PostgreSQL 16 service, applies the Registry migrations directly with `psql`, runs selected idempotence reruns, and executes `backend/tests/fixtures/platform-registry-assertions.sql`.
- Its `paths` filter explicitly enumerates Registry migration files and relevant fixtures/code. A new storage migration must be added to that list or changes to it may not trigger the Registry smoke test.
- The workflow currently applies migration files as explicit steps; the new storage migration needs an apply step and a second apply step to prove idempotence, plus assertions for legacy mappings and Shared/Dedicated target invariants.
- `.github/workflows/platform-registry-migrations.yml` is the separate manual production workflow. It accepts a verified-backup confirmation or explicit one-time no-backup approval, validates Registry secrets, and runs `npm run migrate-platform-registry:deploy`.
- `migrate-platform-registry.ts` has its own explicit migration filename allowlist and Registry ledger. The new migration must be added there as well. Adding a SQL file alone is insufficient.
- The PR smoke test currently executes SQL files directly; it does not prove that the manual runner's allowlist, pending-migration ledger selection, or workflow authorization path applies the new migration. Keep the existing manual production boundary, and add a disposable test of the runner's dry-run/ledger behavior if practical without exposing production secrets.

### Specific missing test coverage to add with the Registry migration

The existing assertion fixture does not currently cover `app.tenant_databases` privileges or any storage server/target catalog. Add assertions proving:
1. Existing legacy rows resolve to `primary + dedicated` and retain the exact database name.
2. Runtime can SELECT mapping/catalog/policy but cannot mutate them.
3. Super Admin/provisioning access is limited to intended operations.
4. A Shared target can be referenced by two distinct tenant IDs.
5. A Dedicated target cannot be referenced by a second tenant.
6. A target cannot be registered twice or be both modes on the same server/database.
7. Unknown/disabled server or non-ready target cannot be selected for activation.
8. Deletion request snapshots accept Shared and non-primary server targets while preserving required backup-verification checks.
9. Reapplying the migration is safe and does not rewrite existing tenant placements.

No workflow was run, no tests were run, no migration was added to the allowlist, and no database was changed in this review.


## Storage helper tests versus actual Registry enforcement — contract mismatch — 2026-12-27

The existing pure tests were compared with the verified Registry DDL. This exposes a gap that is easy to miss if only the helper tests are read:

- `backend/tests/storageMapping.test.ts` includes a test named `shared mappings can refer to the same database`. It calls the pure TypeScript resolver twice with two tenant IDs and the same Shared target. This proves only that the helper accepts the same target value for two logical tenants.
- The actual `app.tenant_databases.database_name UNIQUE` constraint rejects the second mapping at PostgreSQL level. The test never inserts either mapping into Registry, so it does not test persistence or the real uniqueness rule.
- `storageProvisioningPlan.test.ts` verifies only the pure choice of server/mode/database name. It does not verify that the selected server exists, that the Shared target is registered/ready, or that a Dedicated target is exclusively assigned.
- `storageTarget.test.ts` verifies legacy conversion and pool-key identity, not server registration or physical target ownership.
- No reviewed test currently creates two tenants against a real Registry schema and proves that both can reference one Shared target while a second tenant cannot attach to a Dedicated target.

This is not a defect in the pure helper tests themselves; their scope is unit-level. The problem would be treating them as proof that the Registry supports Shared. The Shared test must be a PostgreSQL-backed Registry integration test applying the actual new migration and asserting the catalog constraints.

Implementation gate: keep the helper unit tests, but add DB-level tests for all mapping invariants and run them against the same migration chain used by the Registry smoke test. These tests have not been executed in this review.


## Concrete Registry table shape — DDL blueprint for the next review — 2026-12-27

This converts the candidate contract into a concrete shape that can be checked before writing the executable migration. It remains a design blueprint, not SQL to run.

### Proposed relationships

```text
storage_servers
    1
    |
    +---- many storage_targets (one physical database per target)
                  1
                  |
                  +---- many tenant_databases (only when target.mode = shared)
                  |
                  +---- exactly one tenant_databases row (when target.mode = dedicated)

storage_provisioning_policy ----> selected default server / Shared target
business_provisioning_operations -> immutable target snapshot for retries
business_deletion_requests ------> immutable target snapshot for deletion
```

### Proposed columns and database invariants

**`app.storage_servers`**
- `server_id` primary key; stable, lowercase identifier.
- `provider_code`, `display_name`, optional region/notes.
- `status` such as enabled/disabled.
- `runtime_secret_ref` and `admin_secret_ref`: identifiers for deployment-managed connection profiles, not credentials.
- Do not delete a server record while targets or historical operations refer to it; disable it instead.

**`app.storage_targets`**
- `id uuid primary key`.
- `server_id` foreign key to `app.storage_servers`.
- `database_name` and `storage_mode` (`shared` or `dedicated`).
- `status` (provisioning/ready/migrating/deleting/unavailable).
- `schema_version`, `created_at`, `updated_at`.
- Unique physical identity: `(server_id, database_name)`. This ensures one physical DB cannot be registered twice or assigned two modes.
- A composite unique key including `id, database_name, storage_mode` allows the tenant mapping to reference the exact target and mode.

**`app.tenant_databases`**
- Keep `tenant_id` as the primary key.
- Keep `database_name` during the compatibility period because the currently deployed Dedicated runtime reads it.
- Add `storage_target_id` and `storage_mode`; use a composite foreign key to ensure the target ID, database name and mode all match the registered target.
- Replace global `UNIQUE(database_name)` with a partial unique index on `storage_target_id` for rows whose mode is Dedicated. Shared rows can then reference the same target, while a Dedicated target cannot be attached to a second tenant.
- Keep a mode-aware database-name check: Dedicated remains tenant-derived `biz_<24 hex>`; Shared uses the approved Shared target naming rule.
- Once all runtime readers use the target join, `database_name` can be considered a compatibility projection and potentially removed in a later cleanup migration, not in the first additive step.

The target catalog's unique `(server_id, database_name)` plus the mapping's partial unique Dedicated index and composite foreign key are the core DB-level invariants. The application must additionally refuse activation unless the referenced target is `ready`; a database constraint alone cannot safely infer a mutable target lifecycle state through a foreign key.

**`app.storage_provisioning_policy`**
- One active default policy row.
- `default_mode`, `default_server_id`.
- For Shared default, `default_shared_target_id` references a ready Shared target on that same server.
- For Dedicated default, `default_shared_target_id` is NULL and provisioning creates a new DB on `default_server_id`.
- Audit metadata: updated timestamp and actor. Changing this row affects new provisioning only.

**`app.business_provisioning_operations`**
- Operation ID, tenant ID, requested flow (self-signup/admin), target snapshot (server, database, mode, target ID where available), whether this operation created the physical DB, state, timestamps, retry count and sanitized error code.
- Target snapshot fields become immutable once provisioning starts. A retry may resume the same target or stop for operator reconciliation; it may not silently select a new default.
- A partial unique index should prevent two active provisioning operations for the same tenant.

**`public.business_deletion_requests`**
- Retain the existing backup verification fields and deletion audit.
- Add target snapshot fields: server ID, target ID, storage mode and database name.
- Replace the Dedicated-only database-name check with mode-aware validation.
- Preserve the snapshot for every retry even if the live tenant mapping later changes. Do not cascade-delete historical target/server identity from an in-progress deletion record.

### Important sequencing nuance

For legacy Dedicated mappings, the first metadata migration can register the `primary` server and create one Dedicated target per existing `database_name`, then link each existing tenant row to it. This must not connect to, alter, copy, or drop any tenant database. It is a Registry-only metadata backfill.

The migration must retain `database_name` and the current Dedicated routing behavior while the new runtime is rolled out. It must not insert Shared mappings or change the default provisioning policy as part of the metadata backfill. A separate, explicitly approved policy change can select Shared for new businesses only after Shared integration and isolation tests pass.

### Remaining design validation before SQL is drafted

- Confirm whether the current `app_superadmin` role should directly mutate server/target catalogs or whether narrowly scoped SECURITY DEFINER provisioning functions provide a safer boundary.
- Confirm how the runtime deployment maps `secret_ref` values to actual per-server connection strings, including separate runtime and admin credentials.
- Confirm the exact migration/backfill order and how the legacy runtime behaves while the new nullable columns and target catalog are introduced.
- Confirm that a target marked ready cannot be deleted or disabled while active tenants still map to it.
- Confirm the deletion snapshot lifecycle (request-time versus approval-time capture) and keep retries immutable thereafter.

No executable SQL was written from this blueprint, and no migration, test, database, or deployment was run.


## Registry migration compatibility detail — do not edit migration 000 — 2026-12-27

One deployment detail must be explicit before drafting the executable storage migration:

- `000_tenant_registry.sql` creates `app.tenant_databases` with `CREATE TABLE IF NOT EXISTS`. On a Registry where that table already exists and migration 000 is recorded, editing the old file to add columns or replace constraints will not alter the existing table.
- The platform Registry runner records migration filenames in `public.platform_registry_schema_migrations`. The correct approach is a new additive, numbered Registry migration after the current allowlist endpoint (currently `042_platform_optional_registration_phone.sql`), not rewriting 000 or relying on rerunning it.
- The new migration must preflight the actual `tenant_databases` constraint definitions before changing them. It should fail closed if the existing unique/check constraints are absent or materially different from the expected baseline; do not blindly drop a constraint by guessed name.
- Before backfilling target metadata, verify every existing mapping has the expected tenant-derived `biz_<24 hex>` name and that each maps to exactly one current Dedicated target. Preserve the existing names and tenant IDs byte-for-byte.
- Backfill the `primary` server and Dedicated target catalog entirely inside the Registry database. It must not issue tenant DB connections, schema changes, `CREATE DATABASE`, `DROP DATABASE`, copies, restores, or data rewrites.
- Because the runner executes each migration SQL transaction and writes the ledger entry afterward, the SQL must be safe to retry if the SQL commit succeeds but the ledger insert is interrupted. Use catalog-verified, idempotent DDL/backfill steps and assert the final constraints, rather than assuming the ledger alone guarantees exactly-once execution.

This means the existing review-only proposal is not a substitute for the next numbered migration. Keep it clearly marked as non-executable until its preflight, backfill, rollback and smoke-test assertions are complete.


## Multi-server connection profile feasibility — current environment contract — 2026-12-27

The server-catalog blueprint was checked against `backend/src/config.ts` and the actual connection setup. This reveals another prerequisite: the current application configuration has no per-tenant-server connection profile abstraction.

### Current environment variables and their roles

- `APP_DATABASE_URL`: required application Registry/runtime connection. `db.ts` also currently reuses its host/credentials as the base for every tenant DB URL by changing only the database path.
- `SUPERADMIN_DATABASE_URL`: optional central Registry connection used by privileged application routes and provisioning.
- `DATABASE_ADMIN_URL`: optional owner/CREATEDB-capable connection used by provisioning and the Registry migration runner. The Registry migration runner explicitly requires it to target the same PostgreSQL host/port as `SUPERADMIN_DATABASE_URL`, then switches only the database path to the Registry DB.
- `DATABASE_SSL`: one global SSL toggle.

There is no current configuration for `server_id -> tenant runtime connection profile` or `server_id -> tenant provisioning/admin profile`. Merely adding `storage_servers.secret_ref` to Registry would not make another server connectable.

### Required separation for the MVP

Keep the current Registry connection variables and Registry location unchanged. Add a separate server-profile resolver for tenant databases:
- Each registered tenant PostgreSQL server needs a runtime connection profile and a privileged provisioning/migration profile.
- Secrets must remain in the deployment secret store. Registry stores only stable server identity and a non-secret profile/secret reference.
- The profile resolver must allow only configured server IDs; it must not turn an arbitrary Registry string into an environment-variable name or URL without validation.
- The current primary tenant server must continue to resolve to the existing runtime/admin credentials, so existing Dedicated mappings remain on their current host.
- A secondary/test server can be configured independently and used only after its identity, contents, access and safety are reviewed. Do not derive its credentials from or overwrite the existing primary connection.
- The runtime pool cache key remains `(server_id, database_name)`; the server profile must be selected before a tenant pool is created.
- Tenant schema migration and physical provisioning must use the admin profile for the selected server; ordinary tenant requests must use only the runtime profile.

This is separate from the future capability to move the Registry itself. Registry remains on its current connection in this MVP, while tenant database targets may use multiple configured servers.

### Configuration/security tests required

- Unknown Registry server ID fails closed even if it matches the ID syntax.
- Registered but disabled server fails closed.
- Missing runtime profile prevents tenant request routing; missing admin profile prevents provisioning/migration, without falling back to primary.
- Runtime credentials cannot create/drop databases or alter schema; admin credentials are not used for normal tenant requests.
- Primary legacy mappings still resolve to the exact existing host/database.
- Two server IDs pointing to different connection profiles produce different pools even when database names match.
- Secrets/connection strings never appear in Registry rows, logs, API responses, or audit metadata.

No environment variables, secrets, connections, or databases were changed or accessed in this source review.


## Deletion execution timing — exact snapshot point and Shared cross-tenant interference — 2026-12-27

A closer read of `routes/admin.ts` lines 2527–2880 refined the deletion snapshot requirement and found an additional Shared-mode query issue.

### When the current code actually captures the database name

- `POST /businesses/:id/deletion-request` verifies that a tenant mapping exists, but inserts the deletion request without `database_name`.
- `PATCH /deletion-requests/:id/review` changes the request to approved and suspends the Registry business; it does not snapshot the tenant mapping.
- `POST /deletion-requests/:id/execute` initially reads the request's `database_name`; if it is null, it resolves the current mapping with `getTenantDatabase()`.
- Only after central unsettled-communication checks, tenant Outbox preflight, media-key collection and Google Calendar revocation does it persist `database_name` and `storage_keys` back to the deletion request, immediately before removing media and dropping the DB.
- Therefore a failure before that manifest update can cause a retry to resolve the then-current mapping again. After the update, retries reuse the stored database name, but still have no server ID or storage mode.

Required correction: at approval or at the very start of the first execution (before any tenant-side preflight), atomically capture a complete immutable target snapshot: target ID, server ID, database name and mode. Retries must use only that snapshot. If the target is already migrating or the mapping changed before approval, stop for explicit reconciliation rather than silently choosing the new target. Keep the later media-key manifest update as a separate idempotent checkpoint.

### Confirmed Shared cross-tenant interference in deletion preflight

- The tenant `communication_outbox` unsettled-reservation query (around lines 2742–2752) has no `tenant_id` predicate. In Dedicated mode the physical DB contains one tenant, so it checks the selected business by construction. In Shared mode it counts every tenant's unsettled messages and can block deletion of Business A because Business B has an unresolved provider result or reservation.
- The `media_assets` query (around lines 2784–2793) also has no `tenant_id` predicate. In Shared mode it would collect storage keys for every tenant in the physical DB and later remove all those objects from shared object storage. This is a destructive cross-tenant impact, not just an inaccurate count.
- The Google Calendar lookup in the same flow does include `WHERE tenant_id = $1`; preserve that explicit scope.
- The physical DB existence check uses `pg_database` on the Registry connection's PostgreSQL host, and the tenant connection/drop use the single `DATABASE_ADMIN_URL`. With multi-server targets, existence and deletion must be checked against the exact snapshotted server profile, not the Registry host or a primary-server default.

Required tests:
1. In one Shared DB, create unsettled Outbox rows for tenant B and verify deletion preflight for tenant A is not blocked by B.
2. Give tenants A and B distinct media keys and verify deleting A removes only A's keys and rows.
3. Fail deletion before and after target snapshot persistence, retry, and verify the same target is used every time.
4. Move/change the live tenant mapping after snapshot and verify the deletion retry still targets the recorded original target, or fails closed if that target is unavailable.
5. Verify Shared deletion never issues `DROP DATABASE`, while Dedicated deletion drops only the snapshotted DB on the snapshotted server.

This source review found a concrete Shared-mode destructive media-scope risk and a separate cross-tenant deletion-blocking risk. These are source-level findings; no live data was inspected or changed.


## Storage administration authorization and lifecycle — verified current boundary and required contract — 2026-12-27

This review validates the remaining authorization/lifecycle questions against `routes/admin.ts`, `config.ts`, the Registry migration and the manual migration runner.

### 1. Current application authorization boundary

- The entire `adminRoutes` plugin has one `preHandler`: requests pass if either the configured static `SUPERADMIN_API_TOKEN` matches or a valid, active, non-disabled `platform_users.role = 'super_admin'` session is found.
- This is a Super Admin boundary, not a per-capability authorization model. It does not distinguish routine business administration from infrastructure administration, server registration, default placement changes, target deletion, or tenant migration.
- Therefore any future storage-management endpoints placed in this plugin would inherit the general Super Admin gate. That may be an acceptable initial operator boundary if the platform has a deliberately small Super Admin group, but it is not a separate defense for high-impact infrastructure actions.
- `resolveSuperAdminActor()` records a session actor when a valid session is present; when access is via static API token it records the generic actor label `super_admin_api_token`. Storage mutations must record a real actor identity where possible, action, before/after values, target IDs and operation ID. Never log secrets or connection strings.
- Existing Registry SQL grants `app_runtime` SELECT on `app.tenant_databases` and grants `app_superadmin` INSERT/UPDATE/DELETE. The current Registry smoke-test fixture does not assert this table's grants. New server/target/policy tables need explicit privilege assertions; do not assume that role names alone provide the intended boundary.

### 2. Recommended authorization model for storage operations

Keep the normal Super Admin login/API-token gate, then introduce explicit storage capabilities at the route/service layer:
- `storage.read`: view registered server/target status and placement.
- `storage.server.manage`: register a server, update non-secret metadata, enable/drain/disable it.
- `storage.policy.manage`: change the default target for future businesses.
- `storage.tenant.assign`: override the target for a specific new business before provisioning.
- `storage.tenant.migrate`: start, approve and cut over an existing tenant move.
- `storage.target.destroy`: destructive removal of an unused physical target, separately gated and requiring explicit confirmation.

For the initial MVP, these capabilities may all be assigned to the small Super Admin role, but they must be explicit in code and audit events so a future role split is possible. Do not expose storage server IDs, connection profiles, or placement controls to business owners/customers.

All mutations must use server-side allowlisted IDs and validate target/server state. Do not accept a connection string, arbitrary host, port, database name for a destructive action, or secret reference supplied freely by a browser request. Secret/profile provisioning belongs to deployment/operator configuration; Registry administration selects among already configured IDs.

For high-impact operations (changing default policy, disabling a server with active targets, tenant migration/cutover, physical target destruction), require a confirmation step that displays the exact affected server/target/tenant and writes an audit record. The API must revalidate state at confirmation time; a stale UI confirmation is not authorization.

### 3. Database privilege boundary

Recommended privilege shape:
- `app_runtime`: SELECT only on the routing metadata required for tenant resolution. No DML on server catalog, target catalog, provisioning policy, provisioning operations, or tenant placement.
- `app_superadmin`: read metadata and perform only business-level actions that are already part of its duties. Avoid granting broad direct DML on server/target catalogs if storage state transitions can instead be exposed through narrow SECURITY DEFINER functions or a dedicated provisioning service role.
- Provisioning/migration worker credentials: separate privileged credentials per configured PostgreSQL server. Used only for CREATE DATABASE, schema migration, physical grants and DROP DATABASE when explicitly authorized. Never used for ordinary tenant requests.
- Registry migration runner: retain its separate explicit manual authorization, same-host Registry migration guard and advisory lock. It must not become a general tenant-server administration connection.

If SECURITY DEFINER functions are used, each must set a safe `search_path`, revoke PUBLIC execution, validate the caller/arguments and implement one narrow transition. Do not create one generic function that accepts arbitrary table/SQL actions.

### 4. Server lifecycle — distinguish disabled from unavailable

A single enabled/disabled boolean is insufficient. Use distinct operational states:
- `enabled`: eligible for new target assignments and normal routing.
- `draining`: no new assignments/provisioning; existing mapped tenants may continue routing while planned migrations/removals are prepared.
- `disabled`: no normal routing or new assignments; allowed only after no active tenant mappings, active provisioning operations, or in-flight migration/deletion snapshots depend on it.
- `unavailable` (operational health, not an administrative disable): health checks/connection failures indicate it cannot currently serve. Do not automatically move tenants to another server. Preserve mappings and fail closed with a controlled unavailable response; restore/reconcile the same target.

A temporary provider outage must never be treated as permission to change placement. Likewise, disabling a server must not silently reroute tenants to primary.

Server disable preconditions:
1. Set server to `draining`, preventing new placements.
2. Enumerate all mapped tenants, physical targets and nonterminal operations on that server.
3. Move tenants through the controlled migration workflow or explicitly resolve their lifecycle.
4. Verify no active mapping or immutable in-progress operation still needs the server.
5. Only then mark it `disabled`. Retain the server record for historical snapshots/audit; do not delete it.

If a server fails unexpectedly, mark health `unavailable`, keep its administrative assignment/state separate, alert the operator and leave every tenant mapped to its existing target until recovery or approved migration.

### 5. Physical target lifecycle

Recommended target states:
- `provisioning`: registered but not routable; provisioning operation owns the target.
- `ready`: schema and required grants/postflight are verified; can receive tenant mappings.
- `draining`: no new tenant assignments; existing tenants continue until moved.
- `migrating`: a controlled operation owns the target transition; ordinary writes must be coordinated/paused at the tenant cutover boundary.
- `unavailable`: physical DB cannot currently be reached; no fallback or reassignment.
- `deleting`: only after no tenant mappings or active operations remain and the deletion operation explicitly owns it.
- `deleted` (historical tombstone): identity retained for audit/snapshots; never reused for a new physical DB.

Only `ready` targets on `enabled` servers can receive new mappings. Existing tenant routing may continue on a `draining` target, but not on `deleting` or `deleted`. A `unavailable` target fails closed rather than silently selecting another server.

A Shared target cannot be physically deleted while any tenant maps to it. A Dedicated target cannot be deleted until its one tenant has completed deletion or migration. In-progress provisioning, migration, deletion, backup or reconciliation operations also block destruction. A database-level FK/restrict rule should prevent catalog deletion while mappings/history reference the target; application checks alone are insufficient.

### 6. Default policy and per-business assignment lifecycle

- Exactly one active default policy version is used to start each new provisioning operation.
- New provisioning reads the policy and creates an immutable operation snapshot in one Registry transaction (or with a version check) so a concurrent default change cannot split the decision.
- A policy change affects only operations created after the policy version changes. Existing operations retry against their stored snapshot.
- Per-business override is allowed only before provisioning starts and is recorded in the operation/audit trail. After a physical DB has been created or tenant initialization begins, changing target requires an explicit migration/reconciliation operation, not editing the assignment field.
- If the configured Shared target is not ready or its server is not enabled, new Shared provisioning fails closed. It must not silently create a Dedicated DB or choose a different Shared target.
- If the configured Dedicated server lacks a complete admin/runtime profile or cannot create the DB, provisioning remains suspended/failed with its operation snapshot intact; it must not fall back to primary.

### 7. Existing tenant migration lifecycle — safety contract

A tenant move between Shared/Dedicated targets or servers is a separate durable operation, not a direct update to `tenant_databases`:
1. Validate source mapping and destination target/profile; destination must be `ready` and compatible.
2. Acquire a per-tenant migration lock and prevent concurrent provisioning/deletion/second migration.
3. Snapshot source and destination identities; mark operation and relevant target states.
4. Copy tenant-owned data and required tenant metadata using tenant-scoped logic; do not copy Registry-owned business identity/owner/subscription/domain records into the tenant DB.
5. Validate row counts, tenant ownership, indexes/constraints/RLS, media references and integrations.
6. Establish a controlled write pause/final delta/cutover so no writes are lost between copy and route switch.
7. Atomically switch the tenant mapping in Registry only after validation and cutover conditions pass.
8. Verify routing against the destination, retain source in a recoverable state through the agreed rollback window, and only later schedule source cleanup as a separate approved operation.

Rollback before cutover discards only destination-side tenant data created by that operation; never drops a Shared DB. Rollback after cutover must be another controlled route/data operation, not merely changing the mapping back if writes have occurred on the destination. A failed move leaves the original mapping active unless the cutover transaction explicitly completed.

### 8. Required audit and failure tests

- Runtime role cannot mutate any storage catalog, policy or mapping.
- Unauthorized session/API token cannot invoke storage mutations; each capability is checked.
- Audit record captures actor, action, target/tenant, operation ID and old/new non-secret values.
- Server cannot be disabled while mappings or nonterminal operations depend on it.
- `draining` blocks new placements but permits existing tenant routing.
- `unavailable` causes fail-closed behavior and never triggers fallback.
- Target cannot leave `ready`/enter `deleting` while tenant mappings or operations still depend on it.
- Concurrent policy update and signup always bind the new business to exactly one policy version.
- Concurrent tenant migration, deletion and provisioning for the same tenant are mutually excluded.
- Failed migration before cutover preserves source routing; failed migration after cutover follows a tested rollback/reconciliation procedure.
- Historical operation/deletion records retain server/target identity after a server or target is disabled/deleted.

### Verified outcome of this review

- Current admin authentication is a single Super Admin gate; no storage-specific capability layer exists in the inspected admin plugin.
- Current config has no per-server connection-profile mechanism.
- Current Registry migration gives `app_superadmin` direct DML on tenant mappings and `app_runtime` read access; the smoke-test fixture does not currently assert those mapping grants.
- The server/target lifecycle and capability model above is a recommended contract for the storage feature, not behavior that exists today.

No routes, roles, grants, environment variables, secrets, databases, tests, migrations or deployments were changed or executed in this review.


## Existing-business move and tenant API routing — source trace checkpoint — 2026-12-27

This checkpoint starts the next audit stage: distinguish a logical tenant operation from a physical database operation, and verify what the current code actually copies or routes. This is a source review only; no application code, tests, databases, secrets or deployments were changed.

### 1. What the existing extraction script really migrates

The actual file is `backend/scripts/migrate-tenants-to-databases.ts`. It is a legacy one-server Registry-to-Dedicated extraction script, not a general tenant migration engine.

For each unmapped business it currently:
- Reads the business row from Registry and creates a new database named from the tenant UUID on the one `DATABASE_ADMIN_URL` server.
- Suspends the Registry business, waits a fixed six seconds, creates the DB, applies the tenant schema and all tenant migrations.
- Copies the business row into tenant `public.businesses`, initially suspended.
- Copies only these seven tables from Registry, in the listed order: `media_assets`, `products`, `leads`, `lead_items`, `lead_notes`, `portfolio_images`, `business_domains`. Each select is filtered by `tenant_id`.
- Inserts the two-column `app.tenant_databases(tenant_id,database_name)` mapping, restores the tenant and Registry business status, and logs success.
- On failure, removes the mapping, drops the newly-created database if it believes it created it, and restores Registry status.

Important consequences:
- This script does not copy appointments, waitlist entries, CRM history beyond the listed lead tables, communication Outbox/usage/quotas/provider ledgers, push settings/consents/subscriptions, Google Calendar connections/jobs, customer reviews/reports, business activity/analytics, or other tenant tables added by later migrations. The target schema may contain those tables, but their data is not copied by this script.
- It does not copy between two already-operational tenant targets, between Shared and Dedicated, or between different PostgreSQL servers. It derives every target from one admin URL and a tenant-derived database name.
- It has no durable operation ledger, source/destination snapshot, resumable per-table checkpoints, final write delta, per-tenant write lock, row-count/content reconciliation, or controlled mapping cutover.
- The fixed six-second suspension delay is not a write-drain protocol: it does not prove all in-flight requests/workers have stopped or prevent new writes through every path.
- It drops the destination DB on failure, which is only appropriate for a database newly created and exclusively owned by this Dedicated extraction. That rollback must never be reused for Shared targets.
- The script copies `business_domains` although the broader target architecture treats domain ownership/uniqueness as Registry responsibility; the canonical ownership and dual-copy/repair rules must be explicitly resolved before a future mover copies or omits it.
- It does not show a completeness guarantee for sequences, large objects, external media objects, encryption keys, integrations, or any data introduced after the explicit seven-table list.

Therefore the current script is not safe to repurpose as the Shared/Dedicated/multi-server move feature. It may remain a historical/legacy utility, but the new mover must be designed independently around an explicit tenant-data inventory and durable operation state.

### 2. Current live request routing — confirmed broad route-family sample

The seller/customer route files inspected in this checkpoint show the intended split in many ordinary flows:
- `appointments.ts`, `catalog.ts`, `public.ts`, `waitlist.ts`, and `googleCalendar.ts` use `withTenant(req.tenantId, ...)` for operational tenant data.
- `manage.ts` deliberately combines Registry reads (for platform subscription/entitlement/onboarding data) with `withTenant` reads/writes for operational business data. A direct `pool.query` in this file is not automatically a routing defect; each query must be classified by data ownership.
- `auth.ts` creates/uses a dedicated Registry pool for platform account identity and authentication. This is central data, not tenant operational data.
- `media.ts` did not show direct tenant-pool or Registry-pool access in the simple connection-pattern scan; its delegated service path still needs to be traced to the underlying storage/data owner before marking it complete.

This confirms that the ordinary route architecture already has a useful boundary: Registry-owned identity/entitlement data uses the Registry pool, while tenant-owned business operations use `withTenant`. Once `withTenant` resolves a validated `(server_id,target_id,database_name,mode)`, most callsites that truly use this helper should inherit Shared/Dedicated/multi-server routing without each route constructing a connection itself. That is a design target, not current behavior: today's `withTenant` remains Dedicated-only.

### 3. Confirmed exceptions requiring explicit conversion or review

The inspected `backend/src/routes/admin.ts` has a separate direct-connection pattern:
- `getTenantDatabase()` reads only `database_name` from Registry and enforces the tenant-derived Dedicated name.
- Multiple admin operations then construct tenant connections directly from the single `DATABASE_ADMIN_URL`, including provisioning, business detail/status operations, communication queue detail/usage, deletion, and other tenant-side admin actions.
- These paths bypass the live `withTenant` resolver and therefore will not automatically follow a future Shared target or secondary server. They must be classified individually: ordinary tenant data reads should use the common tenant resolver with an appropriate authorized context; truly privileged physical provisioning/deletion must use a separate server-profile admin resolver and immutable operation target.
- The two queue-detail ID-only reads and the deletion Outbox/media scope issues are already recorded in the earlier sections above; they remain blockers until fixed and tested.

The live resolver in `backend/src/db.ts` is still Dedicated-only:
- Registry lookup selects only `database_name`.
- It insists on `biz_<tenant UUID prefix>`.
- Tenant pools are keyed only by database name and derive host/credentials from `APP_DATABASE_URL`.
- `withTenant` binds `app.current_tenant` transaction-locally, which is an important isolation property to preserve in Shared mode.
Thus, no ordinary API route can currently reach a Shared tenant mapping or a tenant database on a different server, even if Registry metadata were manually added.

### 4. What “all API calls are audited” must mean before sign-off

The route-family sample above is not a complete API audit. Do not mark API routing complete based on a grep for `withTenant` alone. The remaining inventory must enumerate every route and delegated service and record:
1. Route/method and how tenant identity is authenticated/resolved.
2. Every data source touched: Registry, tenant operational DB, privileged tenant DB, object/media store, provider API, or external integration.
3. Whether each query is Registry-owned or tenant-owned, and whether tenant-owned reads/writes use the common resolver and bind tenant context.
4. Any direct `pg.Client`, pool, connection-string construction, database-name derivation, `DATABASE_ADMIN_URL`, or raw tenant mapping lookup.
5. Any asynchronous follow-up (queue, worker, webhook, cron, cleanup) and how it retains the logical tenant ID and resolves the physical target at execution time.
6. Whether a query uses both `tenant_id` and the business object ID where appropriate; whether privileged roles bypass RLS; and whether cross-tenant negative tests exist.
7. Whether media keys, Calendar jobs, Push, Outbox, reminders, reviews, analytics, and retention are tenant-scoped independently of physical DB placement.

The inventory must include all route files (including webhooks and platform/admin routes), shared service modules, worker/queue handlers, scheduled scripts, migration/provisioning scripts, tests and operational workflows. Each item will be marked `Registry`, `Tenant via resolver`, `Privileged physical operation`, `External provider/object store`, or `unresolved`. Only after every item is classified and direct connection exceptions are resolved can we claim complete API/background routing coverage.

### 5. Migration design gates before implementation

A general tenant mover must not start by copying a guessed list of tables. First build a schema-derived inventory from the complete migration chain and classify each table as:
- Registry-owned (must remain central; do not copy as tenant data).
- Tenant-owned rows (copy only the selected tenant, preserving IDs, relationships, timestamps and encrypted payloads).
- Shared physical infrastructure (schema, extensions, indexes, constraints, RLS, triggers and grants; provision/verify once per physical target, not once per tenant).
- External/object data (media objects, provider credentials/tokens, webhook subscriptions and other resources requiring separate transfer/rebinding).
- Derived/rebuildable data (only rebuild if the owning service has a documented idempotent rebuild path; otherwise copy and reconcile).

Then the mover needs an immutable manifest and durable checkpoints for source/destination target IDs, server IDs, mode, schema version, per-table counts/checksums, external-object actions, and operation state. It must support dry-run, retry, reconciliation, controlled write pause/final delta, validation, atomic Registry mapping cutover, post-cutover verification and an agreed rollback window. No Shared database may be dropped as part of a tenant-level rollback.

### 6. Current checkpoint conclusion

- Confirmed: the legacy extraction utility copies only seven explicitly listed tables plus the business row; it is not a full migration feature.
- Confirmed: normal seller/customer route families often use `withTenant`, while platform Registry queries are intentionally separate.
- Confirmed: admin routes have many direct single-server tenant connections that bypass `withTenant` and need systematic conversion/classification.
- Confirmed: current `withTenant` and pool resolution cannot yet route Shared or multiple tenant servers.
- Not yet confirmed: exhaustive coverage of every route, delegated service, webhook, worker, script and query. The next audit must complete that matrix rather than imply it is already done.
- No source/runtime code, tests, database, migration, secret, or deployment was changed or executed in this checkpoint.


## Tenant service and worker routing scan — second pass — 2026-12-27

A second source scan extended beyond HTTP route files into shared services and background workers. This remains a classification checkpoint, not an exhaustive sign-off: finding `withTenant` in a module does not prove every query in that module is tenant-scoped, and finding a Registry pool does not by itself indicate a defect.

### Service modules with explicit tenant-resolver usage

The inspected service files call `withTenant` for tenant-owned work:
- `communicationQueue.ts`: tenant Outbox, appointment and usage work uses `withTenant`; central queue coordination, locking and tenant enumeration use Registry connections/queries. It must continue iterating logical tenant IDs even when multiple tenants share one physical database. Registry work must not be deduplicated by target.
- `pushService.ts`: per-tenant push state and outbox work uses `withTenant`.
- `googleCalendarService.ts`: per-tenant connection/job work uses `withTenant`.
- `mediaCleanup.ts`: enumerates tenant IDs from Registry and delegates tenant-side cleanup through `withTenant`.
- `pushRecovery.ts`: enumerates logical tenants from Registry and delegates to the per-tenant recovery flow; its tenant DB operations must continue to use the shared resolver.
- `communicationOutbox.ts`: tenant-side outbox operations use `withTenant`.

The key distinction is logical-vs-physical iteration:
- Per-business queue/recovery/cleanup/calendar/push work generally runs once per logical tenant, even if several tenants map to one Shared database.
- Physical schema migrations, physical grants and database-level maintenance run once per unique `(server_id,database_name)` target.
- Admin business counts, subscriptions, entitlements, ownership and audit remain per logical business in Registry, not counts of unique databases.

### Additional modules requiring deeper query-by-query classification

The scan also found modules that do not themselves call `withTenant` in the inspected source:
- `communicationRunner.ts` creates a PostgreSQL pool from its configured `APP_DATABASE_URL`; this is the central runner/Registry connection in the current design. Confirm every query remains central coordination/configuration and does not read tenant operational tables directly.
- `tenant.ts` uses the exported central `pool`; verify each helper is explicitly Registry-only before treating it as safe.
- `appointmentAvailability.ts`, `crmLeadsQuery.ts`, `customerReviews.ts`, and `businessActivity.ts` did not show direct resolver/pool construction in the simple scan. Their callers and injected DB clients must be traced; in particular, any function accepting a raw `pg.PoolClient` must be proven to receive a client from `withTenant` with tenant context bound.
- `storage.ts` is object/media storage rather than PostgreSQL tenant placement. It still needs tenant-key ownership validation at callsites and in deletion/cleanup workflows; it must not be confused with the future database server catalog.

### Script inventory to retain in the audit matrix

The repository currently has these operational scripts:
- `backfill-customer-pii-indexes.ts`
- `cleanup-expired-crm.ts`
- `grant-lead-delete.ts`
- `migrate-platform-registry.ts`
- `migrate-tenant-schemas.ts`
- `migrate-tenants-to-databases.ts`
- `process-communication-relay.ts`
- `process-push-outbox.ts`
- `sync-google-calendar.ts`
- plus platform bootstrap/token/key-generation scripts.

The first five tenant maintenance/migration scripts must be treated as routing-sensitive: the earlier audit already found one-server URL derivation or Dedicated-name assumptions in cleanup, PII backfill, grant and tenant schema migration. The communication relay, push outbox and Calendar scripts must preserve tenant IDs end-to-end and route each logical tenant through the common resolver. The platform Registry migration script is a separate Registry-only operation and must not be repurposed to migrate tenant databases.

### Updated audit status

The review now covers:
- The live core resolver (`db.ts`) and tenant transaction context.
- The major seller/customer route families and the mixed Registry/tenant design in `manage.ts`.
- The Super Admin direct-connection exceptions in `admin.ts`.
- The legacy tenant extraction script and its incomplete copy list.
- Core communication, Push, Calendar, media-cleanup and recovery service families.
- The list of operational scripts that require separate classification.

Still open before claiming exhaustive coverage:
1. Trace every route handler and every delegated helper, including webhooks and platform routes, not just connection-pattern matches.
2. Inspect every script and worker query, including all registry enumeration and tenant-client creation paths.
3. Trace injected raw clients in availability/CRM/review/activity helpers back to their callsites and confirm transaction-local tenant context.
4. Inventory all tenant-owned tables from the full migration chain and map each to route/service/worker/script read-write paths.
5. Add automated checks/tests that fail when a new tenant-owned table or direct connection path is introduced without an explicit routing classification.

No application code, tests, DB objects, secrets or deployments were changed or executed in this pass.


## End-to-end business workflow audit — appointment lifecycle — 2026-12-27

This checkpoint follows one complete business process through customer-facing API, seller API, database constraints/triggers, communication, Push, Google Calendar, reminders and activity analytics. It is a process trace, not an exhaustive audit of every endpoint in the repository.

### 1. Entry points and ownership — appointments

| Flow | Entry point | Data path |
|---|---|---|
| Public availability | `GET /availability/month`, `GET /availability` in `routes/public.ts` | Tenant business settings, appointments and blocks through `withTenant`. |
| Public booking | `POST /leads` with `route=reserve` in `routes/public.ts` | Despite the legacy route name, creates a reserved appointment directly in the tenant DB; it does not create a CRM lead for the calendar path. |
| Seller calendar read | `GET /appointments` in `routes/appointments.ts` | Tenant appointment and block rows through `withTenant`; decrypts customer PII using the logical tenant ID. |
| Seller manual booking | `POST /appointments` | Tenant products/business/appointments/access rows through `withTenant`; records activity and schedules reminder intent. |
| Seller update/cancel | `PATCH /appointments/:id` | Locks and updates tenant appointment; supersedes pending communication; may enqueue Push, activity, customer notification and reminder; DB trigger queues Calendar sync. |
| Seller hard delete | `DELETE /appointments/:id` | Writes cancellation activity/communication/Push intent, revokes customer access, detaches waitlist reference, deletes appointment; then dispatches side effects and cleans Push target links. |
| Seller time blocks | `POST/DELETE /appointment-blocks` | Tenant DB through `withTenant`; create serializes with booking using tenant-scoped advisory lock. |
| Customer appointment capability | `GET /customer-appointments/:token`, `POST .../cancel`, `POST .../update` | Tenant DB through `withTenant`; token hash is checked against the current tenant and the access row is joined to its appointment. |
| Platform eligibility | Push/communication entitlement checks in public/manage routes | Registry pool, keyed by tenant ID. This is intentional central platform data, not a tenant DB lookup. |

### 2. Confirmed positive routing properties

- Every appointment route entry point inspected in `appointments.ts` and the corresponding public/customer-capability flows in `public.ts` enters tenant work through `withTenant(req.tenantId, ...)`.
- `withTenant` starts a transaction and binds `app.current_tenant` transaction-locally. The same tenant context is therefore available to RLS and trigger functions for the complete database transaction.
- Appointment customer PII encryption/decryption is keyed with the logical tenant ID, not the physical database name. That identity must remain stable when the tenant moves between Shared/Dedicated targets.
- Appointment activity events and monthly summaries are inserted in the same tenant transaction as the appointment change, with `tenant_id = app.current_tenant_id()` and tenant-scoped idempotency.
- Reminder scheduling writes an intent to the tenant communication Outbox in the same transaction. It checks appointment status, tenant ID, configured reminder preference and phone availability; delivery remains the responsibility of the existing central relay/dispatch flow.
- Google Calendar sync is enqueued by a database trigger on appointment INSERT/UPDATE/DELETE. The job key is `(tenant_id, appointment_id)`; the worker resolves the logical tenant with `withTenant` and scopes job reads/updates by `app.current_tenant_id()`. Calendar credentials also remain tenant-scoped.
- Push events and target links carry tenant IDs; per-tenant processing is performed through `withTenant`. A Shared worker must continue processing each logical tenant separately rather than processing one physical DB once.
- Customer appointment access uses composite tenant-aware foreign keys and tenant-scoped unique constraints for appointment/token. The API checks `c.tenant_id = app.current_tenant_id()`; the token grants only the appointment capability, not seller access.
- Platform subscription/channel entitlement reads use Registry, while appointment, preference and usage rows use the tenant resolver. This Registry/tenant split is intentional.

### 3. Shared-mode blockers and security dependencies

**A. Appointment overlap exclusion constraint is physically cross-tenant.** The base schema currently defines `appointments_no_reserved_overlap` as a GiST exclusion over the time range only. It has no `tenant_id WITH =` term. In a Shared DB, a reserved appointment belonging to business A can therefore conflict with a same-time appointment belonging to business B, even though application advisory locks are tenant-keyed. This is a confirmed Shared blocker, not merely a theoretical concern. The fresh schema and historical upgrade migration must both be changed to a tenant-aware exclusion constraint (with the required GiST equality operator support), and tests must prove: same-tenant overlap rejected; cross-tenant same-time booking allowed.

**B. Many appointment queries use object ID without an explicit tenant predicate.** Examples include appointment row lookups/updates/deletes and availability range queries. These currently execute inside `withTenant`, so their isolation depends on correctly enabled and forced RLS policies on every involved table. The code path is not automatically unsafe, but it is RLS-dependent. Before Shared sign-off:
- verify actual catalog state for `appointments`, `appointment_blocks`, `products`, `customer_appointment_access`, `waitlist_entries`, and all related side-effect tables;
- add explicit `tenant_id = app.current_tenant_id()` predicates to ID-based appointment mutations/joins where practical, as defense in depth;
- test a tenant A request using a real tenant B appointment ID and token, including update, cancel, delete and read;
- prove the runtime role cannot bypass RLS.

**C. The availability helper accepts a raw PoolClient.** `loadBusyMinuteRanges(db, ...)` does not accept tenantId or create its own context. All inspected call sites invoke it from a `withTenant` callback (seller create/update, public availability/booking, customer reschedule). Keep this helper's contract explicit: it must only receive a client whose transaction has already bound tenant context. A future callsite outside `withTenant` would silently violate that assumption unless guarded by tests or a narrower typed wrapper.

**D. Shared concurrency needs two layers.** The advisory lock hashes `app.current_tenant_id()`, which correctly serializes a single business's booking/block operations without serializing unrelated tenants. The database exclusion constraint must independently include tenant equality. The current range-only constraint defeats this intended isolation in Shared mode.

### 4. Functional issue discovered while tracing the same lifecycle

Migration `tenant-025-sms-dry-run-and-customer-appointment-access.sql` installs `appointments_revoke_customer_access`, which revokes an access token whenever appointment service/time/status/customer phone changes. In customer self-rescheduling (`POST /customer-appointments/:token/update`), the route updates `appointments.start_at/end_at`, then updates the access row's expiry, but does not clear or replace `revoked_at`. The trigger has already set `revoked_at`, so the old link remains revoked after the successful reschedule. This appears to be a functional defect in the existing lifecycle and should be fixed separately with a deliberate capability policy (for example, rotate/reissue the token or explicitly preserve/refresh the capability inside a narrowly scoped trusted operation). Do not simply clear `revoked_at` for every appointment update, because seller-side changes are intended to invalidate previously issued links.

### 5. Data that must move with a tenant

A complete appointment-domain move must include, tenant-filtered and with stable IDs:
- `businesses` tenant row and appointment-related business configuration (unless provisioned separately by the chosen Shared-target initializer);
- `products` and service rows referenced by appointments;
- `appointments`, `appointment_blocks`, `customer_appointment_access`;
- waitlist references to appointments and service/product relationships;
- `business_activity_events` and `business_activity_monthly_summaries`;
- tenant communication Outbox rows, quota/usage reservation state, and any tenant-side provider event ledger rows associated with appointments;
- Push outbox/delivery/subscription-target/capability rows associated with appointment IDs;
- Google Calendar connection and sync-job rows, preserving tenant ID and pending job state;
- any tenant media referenced by products or business profile (external object copy/verification is a separate step; do not assume DB row copy moves the object);
- relevant tenant-side preferences/settings and encryption compatibility (PII and Calendar tokens must remain decryptable after move).

Registry subscription/owner/domain/identity records are not appointment-domain rows and must not be blindly copied with tenant data. Their cross-location behavior must follow the separate Registry ownership contract.

### 6. Appointment lifecycle checkpoint result

- **Routing baseline:** good for the inspected appointment endpoints; they consistently enter tenant DB work through `withTenant`.
- **Current production mode:** still Dedicated-only because `withTenant` resolves only the legacy `biz_...` DB on the primary configured server.
- **Shared readiness:** not ready until the exclusion constraint is tenant-aware, actual RLS/catalog/grants are verified, and cross-tenant negative tests pass.
- **Multi-server readiness:** the appointment route code can remain mostly target-agnostic if the central resolver is upgraded, but every asynchronous worker must resolve by logical tenant ID at execution time and all encrypted payloads/keys must remain portable.
- **Outstanding functional defect:** customer reschedule revokes its own appointment capability and does not reissue it.
- **Scope limitation:** this checkpoint did not yet trace waitlist conversion, all communication provider callbacks, every appointment-related admin endpoint, or every worker recovery edge. Those remain separate process checkpoints.
- No application code, tests, migrations, databases, secrets or deployments were changed or executed in this checkpoint.


## End-to-end business workflow audit — waitlist lifecycle and conversion — 2026-12-27

This checkpoint traces the current waitlist process from public request creation through seller review, rejection/closure, appointment conversion, notification and later appointment deletion. It is based on the current route implementation, ordered tenant migrations, Push/communication helpers and the existing integration-test source. No tests were executed in this checkpoint.

### 1. Entry points and ownership — waitlist

| Action | Entry point | Data path |
|---|---|---|
| Customer joins waitlist | `POST /waitlist` in `routes/waitlist.ts` (public business route) | Validates business calendar setting and active service IDs; creates a row in tenant `waitlist_entries`; writes tenant activity and seller Push intent. |
| Seller lists requests | `GET /waitlist` | Reads tenant waitlist rows and left-joins the associated tenant appointment; decrypts customer name/phone for display. |
| Seller changes request status | `PATCH /waitlist/:id` | Locks and updates one tenant request; records rejection/closure activity; optionally writes a tenant communication Outbox event for rejection. |
| Seller schedules request | `POST /waitlist/:id/schedule` | In one tenant transaction creates a reserved appointment, activity, customer management capability, optional confirmation Outbox intent, reminder intent, closes/links the waitlist row, transfers Push target capability/link and creates a customer Push event. |
| Seller deletes request | `DELETE /waitlist/:id` | Revokes the request's Push capability and subscription target, then deletes the tenant waitlist row. |
| Calendar attention count | `GET /calendar/attention` in `routes/manage.ts` | Counts waiting, unlinked waitlist requests in the tenant DB; no Registry waitlist copy. |
| Appointment later deleted | `DELETE /appointments/:id` | Detaches the waitlist row from the appointment before deleting the appointment; waitlist status is not changed by this path. |

All inspected waitlist route entry points use `withTenant(req.tenantId, ...)`. No waitlist operational row is stored in Registry. Registry is consulted indirectly by downstream Push/communication dispatch for platform business status and entitlement; tenant request, appointment, activity, Outbox and Push state remain in the tenant database.

### 2. Request creation and duplicate protection

- Public input requires a normalized Israeli phone, 1–20 unique service UUIDs, a valid calendar date, optional time, optional name/note and language. The request is rejected if the preferred date is in the past, calendar booking is disabled, or any selected service is missing/inactive/not a service.
- The flow explicitly treats waitlist requests as calendar operations, not CRM inquiries. It does not create a CRM lead.
- Services are loaded from `products` under the tenant transaction and ordered by ID. That produces a canonical service-ID/name ordering before storing the arrays.
- Duplicate protection uses a tenant-keyed advisory transaction lock based on the logical tenant ID and a tenant-scoped phone lookup hash, followed by a comparison of active requests with the same service array/date/time. Encrypted phone values are decrypted and normalized for the final equality check. The database also has a tenant-scoped partial unique index for active `waiting` requests; the encrypted lookup index is added by migration 024.
- Customer name and phone are stored encrypted; legacy plaintext columns are NULL on new writes. The phone lookup hash is tenant-keyed. The note remains a separate free-text field and is not part of the PII encryption shown here.
- Creation records `waitlist_requested` activity and creates a seller Push event. The Push capability token is returned to the public caller so the customer can later opt in for updates about this specific request. The Push event is dispatched after the tenant transaction commits.

### 3. Seller status management and customer communication

- Current supported statuses are `waiting`, `rejected`, `closed`, and `scheduled_without_booking`. The API accepts seller transitions to `waiting`, `rejected`, or `scheduled_without_booking`, but refuses to modify a request already `closed` or already linked to an appointment.
- A transition to `rejected` or `scheduled_without_booking` writes a corresponding tenant activity event. Rejection can create an SMS communication intent only when the caller has not opted out, a phone can be decrypted, and the communication authorization/preference/quota helper permits it.
- Rejection uses a stable idempotency key `waitlist:<id>:waitlist_rejected`; repeated status changes do not create repeated rejection messages for the same request. Rejection SMS has no appointment ID and no appointment-management URL.
- `scheduled_without_booking` deliberately does not send a customer message. Joining the list also does not send an SMS to the customer. This is consistent with the communication plan: only actual scheduling produces an appointment confirmation; rejection is the only standalone waitlist SMS event.
- The communication Outbox is written within the tenant transaction; dispatch is attempted after commit and remains recoverable through the existing central relay/tenant worker architecture. A provider delivery is not treated as synchronously guaranteed by the route.

### 4. Conversion to an appointment

The conversion route locks the waitlist row with `FOR UPDATE`, verifies that it is still `waiting` and not already linked, then validates the selected services again. This prevents a request from being scheduled against a service that has since become inactive or changed kind.

- Combined duration is the sum of selected service durations; the buffer is the maximum selected-service buffer, applied once. The route validates the date/time and timezone. Seller-confirmed waitlist scheduling intentionally ignores explicit calendar blocks, as documented in the code; it still checks appointment overlap and buffer.
- It acquires the same tenant-scoped advisory transaction lock used by public booking and other reservation paths. This prevents a concurrent public booking and waitlist conversion in the same tenant from both winning the same slot.
- The new appointment is a reserved row with `source='manual'`; therefore source alone must not be used to identify a waitlist-origin appointment. The durable relationship is `waitlist_entries.appointment_id`.
- Customer name and phone are decrypted in the waitlist context and re-encrypted under the appointment table/field context. The logical tenant ID remains the crypto context, so moving the tenant to another physical database does not by itself change the encryption identity.
- The route writes both `appointment_booked_from_waitlist` and `waitlist_converted` activity events with separate idempotency keys, creates a personal customer appointment-management token regardless of SMS choice, optionally writes an appointment-confirmation SMS intent, and schedules the normal appointment reminder.
- It then changes the waitlist row to `closed` and sets `appointment_id`; transfers the Push capability and customer subscription-target row from target type `waitlist` to target type `appointment`; and creates a `customer.waitlist_scheduled` Push event targeting the appointment.
- The persistent device-level Push consent is attached to the tenant's subscription, not to the waitlist target ID. The target-specific subscription link is what moves to the appointment. This distinction is important: the conversion should move the target link/capability without creating new consent or silently broadening consent to other appointments.
- After commit, the route attempts Calendar job processing, communication dispatch and Push dispatch. Calendar sync itself is trigger/job based on the new appointment; the worker must resolve the logical tenant through the future server-aware resolver.

### 5. Delete and later appointment lifecycle edges

- Deleting an unconverted waitlist request revokes its outstanding Push capability and target link before deleting the row. Its related activity history is not deleted by this route.
- Deleting an appointment that originated from a waitlist explicitly sets the linked waitlist row's `appointment_id` to NULL before deleting the appointment. The status remains `closed`. The normal waitlist PATCH and schedule endpoints reject `closed` rows, so the request remains a historical closed request and cannot be reactivated through the current API. This may be intentional (the request was already successfully scheduled) but should be confirmed as a product rule; do not silently reopen it during storage migration or appointment deletion.
- The appointment's customer management capability and appointment-target Push capability are handled by the appointment deletion path, not by waitlist deletion. Related Push cleanup is deferred until outstanding event/delivery work is terminal.
- Waitlist rows also participate in the configurable retention policy through the existing tenant cleanup process. The cleanup script must be routed once per logical tenant, and its direct physical connections need the same future server-aware resolution as other maintenance scripts.

### 6. Shared-storage and multi-server implications

**A. Tenant isolation currently depends on RLS for several ID-only queries.** Waitlist list, lock, update, duplicate-check and delete statements generally omit an explicit `tenant_id` predicate. They execute inside `withTenant`, so current isolation depends on the final table RLS policy and runtime role behavior. The product/service lookups and appointment conflict query have the same RLS dependency. Before Shared sign-off, verify the live catalog for `waitlist_entries`, `products`, `appointments`, `push_target_link_capabilities`, `push_subscription_targets`, `push_outbox` and activity/Outbox tables; add explicit tenant predicates to ID-based mutations where practical; and test cross-tenant IDs under the actual runtime role.
 
**B. The service-ID array is not a relational FK.** `waitlist_entries.service_ids` is a UUID array. The route validates every service on creation and revalidates on conversion, but the database does not enforce a tenant-aware FK from each array member to `products`. This remains a known schema-level integrity dependency; Shared must not assume the array itself provides referential isolation. Preserve the stored service-name snapshot and appointment service-item snapshot during tenant moves.
 
**C. Appointment overlap is still a Shared blocker.** The waitlist conversion conflict query sees only the current tenant under RLS, but the physical GiST exclusion constraint currently applies across the whole database without tenant equality. A booking for another tenant can therefore still cause a false exclusion conflict in a Shared DB. The tenant-aware exclusion fix and cross-tenant integration test already recorded in the appointment lifecycle checkpoint apply equally to this conversion route.
 
**D. Unique request protection is already tenant-scoped.** The active waitlist unique indexes include `tenant_id`, so their uniqueness model is compatible with multiple tenants sharing one physical DB, subject to verifying the final migrated index definitions. The advisory lock also includes the logical tenant ID and does not serialize unrelated tenants.
 
**E. The conversion transaction is the key consistency boundary.** Appointment insert, activity, customer access, communication/reminder intent, waitlist closure/link and Push target transfer all occur inside the same `withTenant` transaction. A failure before commit rolls back those tenant-side writes together. Post-commit delivery/Calendar processing is asynchronous and must remain idempotent/recoverable after a tenant is moved.
 
**F. Logical vs physical worker execution.** Push, communication, Calendar and retention processing must continue by logical tenant ID even when multiple businesses share one DB. Schema migrations and physical grants are once per unique storage target; waitlist processing, tenant Outbox, customer PII, appointment rows and per-business notification state remain per tenant.

### 7. Existing test coverage observed (not executed in this audit)

The source contains PostgreSQL integration coverage that:
- creates a waitlist conversion and checks the appointment's combined duration, maximum buffer snapshot, end time and closed/link state;
- races waitlist conversion against ordinary public booking and asserts exactly one request wins the overlapping slot;
- checks that rejection can succeed when SMS preference is disabled and that `notify_customer=false` creates no rejection Outbox event;
- tests Push/communication platform flows elsewhere in the same integration suite.

These are source-level test observations only. This audit did not run the integration suite, migrations, database queries, or any worker.

### 8. Waitlist lifecycle checkpoint result

- **Current routing:** all inspected waitlist route entry points use `withTenant`; operational waitlist data belongs in the tenant DB, not Registry.
- **Current mode:** runtime remains Dedicated-only. The waitlist route can remain mostly target-agnostic only after the common resolver supports Shared and multiple servers.
- **Shared readiness:** not ready until RLS/catalog/grants are verified, the appointment overlap exclusion is tenant-aware, and cross-tenant negative tests cover waitlist reads/updates/deletes/conversion and service IDs.
- **Data movement:** include `waitlist_entries`, referenced service/product rows or verified destination references, linked appointments, activity events, tenant communication Outbox/usage state, Push capabilities/target links/device consents/outbox/deliveries, customer appointment access, reminder state and any Calendar jobs. Preserve IDs, tenant IDs, encrypted payloads and external delivery state. Registry entitlement and central dispatch records follow their separate Registry ownership contract.
- **Product-policy clarification:** after a linked appointment is hard-deleted, the waitlist row remains `closed` with a NULL appointment link and cannot be scheduled again. Confirm that this is the intended historical behavior before changing it.
- No application code, tests, migrations, databases, secrets or deployments were changed or executed in this checkpoint.



## End-to-end business workflow audit — communication Outbox, Relay, Worker, provider and recovery — 2026-12-27

This checkpoint traces the current SMS delivery lifecycle from tenant-side intent creation through central Registry queueing, quota/inventory reservation, provider submission, provider webhook/status reconciliation and operational recovery. The code reviewed includes `communicationOutbox.ts`, `communicationQueue.ts`, `communicationInventory.ts`, `vibrateSms.ts`, `routes/vibrateWebhook.ts`, `routes/communicationRecovery.ts`, `communicationRunner.ts`, the Super Admin communication-queue routes in `routes/admin.ts`, the relevant Registry/tenant migrations and existing test sources. No tests were executed.

### 1. Ownership boundary: what lives where

**Tenant DB — authoritative message record and customer data**
- `communication_outbox` owns the message intent, encrypted recipient phone, encrypted message body and management URL, language, event/channel, idempotency key, appointment snapshots, internal lifecycle status, provider status snapshot, BTime quota reservation/consumption and supplier billing evidence.
- `customer_communication_preferences` owns per-business event/channel preferences.
- `communication_quota_counters` owns the business's monthly quota counters and reservations.
- `communication_provider_event_ledger` owns normalized, deduplicated provider events for that tenant; it intentionally does not store raw webhook bodies, message content, recipient phone or credentials.
- `communication_monthly_summaries` is the tenant-facing monthly read model. The quota counter and Outbox lifecycle remain the operational source of truth.

**Registry DB — central dispatch, routing and provider inventory**
- `platform_communication_dispatch_queue` stores tenant ID + communication ID, channel/event, priority, availability, attempts/leases, central processing status, provider account/run/message identifiers, provider status mirror, reconciliation state and inventory reservation/settlement metadata. The migration explicitly excludes phone numbers and message bodies.
- `platform_communication_relay_wakeups` stores one targeted recovery marker per tenant, including generation/lease/retry metadata; it contains no message content.
- Provider catalog, provider accounts, default channel routes and optional tenant-specific provider routes live centrally. API credentials are not stored in the DB; the Registry stores a reference to a managed secret/environment variable.
- Central monthly admin summary events and the append-only provider inventory movement ledger are Registry-owned.

This is the correct ownership split for the target architecture: keep message content, customer PII and business quota inside the tenant's selected storage target; keep cross-tenant scheduling, provider account routing and shared provider inventory in Registry.

### 2. Intent creation and first dispatch handoff

- Business routes call `writeAuthorizedCommunicationBestEffort` inside the same tenant transaction as the booking/change/rejection action. It first uses a savepoint so an optional communication failure does not roll back the business operation.
- The helper checks the central Registry for active business + channel entitlement + accessible subscription. Registry errors or missing entitlement result in no Outbox intent; the appointment/business operation itself is preserved.
- `writeCommunicationOutbox` currently accepts SMS only. WhatsApp is intentionally not active: new WhatsApp intents are rejected before insertion, and legacy WhatsApp rows are blocked by Relay rather than silently routed to an unsupported provider.
- The helper checks the tenant's event preference, validates the appointment's current/future state (except the waitlist rejection event), normalizes the phone, requires SMS-length metadata and encrypts recipient, body and management URL using the logical tenant ID as the PII crypto context.
- A tenant-scoped unique key `(tenant_id, idempotency_key)` prevents duplicate Outbox rows on API/browser retries. The Outbox row begins as `pending_dispatch`; quota and provider inventory are not reserved at this stage.
- After the business transaction commits, the route nudges Relay. If that best-effort call fails, it records a central tenant wakeup. If the initial bounded relay is full, it schedules a further wakeup. Thus the business operation does not depend on immediate provider availability.

### 3. Tenant Outbox → central Registry Relay

- `relayTenantCommunicationOutbox(tenantId)` opens the tenant through `withTenant(tenantId)`, locks a bounded batch of `pending_dispatch` rows with `FOR UPDATE SKIP LOCKED`, and inserts a central queue reference using `(tenant_id, communication_id)` idempotency.
- Ordering is deliberately central insert first, tenant marker second. If the process stops between them, the next scan sees the same tenant Outbox row, finds the existing central reference and can safely finish marking the tenant row `queued`. Duplicate central references are prevented by the unique tenant/message key.
- The central row receives only tenant/message IDs, channel/event, priority, quota units and `available_at`. Future reminders are inserted into the central queue immediately but retain their future availability time; they do not block that tenant's FIFO while not yet due.
- Relay does not reserve capacity or call the provider. It records central summary events after the relevant tenant transaction has committed. Unsupported channel rows are blocked on the tenant side with a clear reason and any applicable reservation is released.
- Targeted Relay Wakeups are claimed centrally with a lease and generation counter. The worker reconciles Outbox/central queue mismatches, settles pending inventory where evidence permits, repairs monthly projections, relays the tenant's Outbox and runs the normal Worker. A newer wakeup generation cannot be deleted by an older in-flight wakeup.

### 4. Central Worker, fairness and capacity reservation

- The central Worker claims due queue heads using a Registry transaction, `FOR UPDATE SKIP LOCKED`, a round-robin tenant cursor and a bounded lease. It keeps FIFO within a tenant, allows different tenants to progress in parallel, and refuses a second active unexpired processing lease for the same tenant. Expired leases are reclaimable after a crash.
- Every claimed job then resolves its logical tenant through `withTenant(job.tenant_id)` before reading or changing the authoritative Outbox. It rechecks message status, channel/event, expiry, appointment state/time/update snapshot, seller preferences and current Registry entitlement/subscription. This prevents stale confirmation/reminder/update/cancellation messages from being sent after the appointment changes.
- The Worker resolves the provider account from Registry. An explicit tenant+channel route overrides the global channel default. If an explicit tenant route is disabled, sending is blocked; it does not fall through to another business's or the global account. A global default is used only when no tenant route row exists.
- The Worker reserves provider-account inventory centrally with an idempotency key, then attaches the reservation reference to the central queue row. It separately reserves the business's monthly quota in the tenant DB using a guarded atomic upsert. If either capacity is unavailable, the message waits for capacity; the provider is not called.
- If the tenant quota reservation fails after central inventory was reserved, the central provider inventory is released. If the process crashes between these independent database operations, the persisted central reservation reference/idempotency key and the recovery path allow the same reservation to be reused or settled rather than silently double-reserved.
- Only after both reservations succeed does the Tenant Outbox move to `ready_for_provider`. This status means internal preparation is complete; it does **not** mean Vibrate accepted or delivered the SMS. The central queue's `completed` status at this stage is likewise separate from provider delivery status.
- Capacity is retried on the normal bounded schedule (10-minute next attempt in the current path); the intent expires after 24 hours while waiting for capacity, except reminders whose due-time validity is checked against their appointment-specific window. The provider inventory reservation is not consumed merely because it was reserved.

### 5. Provider submission and ambiguous outcomes

- The current live adapter path in code is Vibrate SMS. Provider account credentials are loaded by the configured secret reference from the API process environment; the raw token is not stored in Registry or Tenant DB.
- Immediately before submission the code re-reads the already-bound provider account and verifies it is still enabled, supports SMS, has a valid credential reference/token and sender identity. It does not re-route a queued message to a different account if its bound account was disabled.
- The provider send uses the communication UUID as the provider idempotency key. A successful HTTP 202 is recorded as provider `accepted` with a run ID; it is not called `sent` or `delivered`.
- A documented pre-acceptance rejection (current adapter classifies Vibrate 400/403 as `not_accepted`) is recorded as rejected with explicit zero-billing evidence. Network errors, unexpected responses and accepted-without-usable-run-ID are recorded as `unknown`; reservations remain held because the send may have reached the provider.
- The code does not blindly resend known accepted runs. A known run is queried read-only for status. Only an `unknown` request with no run ID may replay the same idempotent request, and only within the provider idempotency safety window (20 hours). If that window expires, or an accepted run has no run ID, the case goes to manual review instead of risking duplicate SMS.
- The current internal Worker has bounded infrastructure retries; provider-side retry of a definitive failure is not a general automatic resend feature. The code distinguishes an internal preparation retry from provider acceptance/reconciliation.

### 6. Webhook and provider-status reconciliation

- The Vibrate webhook is registered at `POST /api/webhooks/vibrate/sms-status`. It uses a scoped raw-body parser, verifies HMAC-SHA256 over timestamp + raw request bytes with constant-time comparison, requires a timestamp within five minutes, and checks the event and message-ID headers against the signed JSON body before any Registry lookup.
- Dashboard test events are acknowledged without touching a communication. Unsupported/non-final status shapes are acknowledged without changing the message.
- Correlation uses the Registry central queue's provider name + run ID + SMS channel. If the run ID is not yet mirrored, the webhook returns 503 so the provider can retry; it does not guess a tenant or search arbitrary tenant DBs.
- A valid correlated event calls `recordCommunicationProviderResponse`, which opens the identified tenant with `withTenant`, locks the Outbox row, accepts provider updates only after internal state is `ready_for_provider`, and inserts a tenant-scoped provider event ledger key. The event ID is deterministic from provider message ID + status, so duplicate callbacks do not apply billing or quota changes twice.
- Provider state is monotonic: late/out-of-order events cannot move a terminal or more advanced status backwards. The provider status remains a separate field from the internal Outbox/central queue status.
- The tenant Outbox commits first and remains authoritative. The code then mirrors provider status/run/message identifiers to Registry. If the Registry mirror fails, it enqueues a targeted tenant wakeup; the next reconciliation copies the authoritative tenant state back to the central row.
- Billing evidence is explicit. BTime quota is consumed on sent/delivered, not merely accepted. Provider inventory is consumed only when supplier billing evidence or sent/delivered proves consumption; a failed/rejected response releases inventory only when the supplier explicitly confirms zero billing. Missing billing evidence is retained for manual review, not treated as a free failure.
- Refunds for provider-internal/pre-carrier failure codes are recorded separately from gross billing and added back to the central provider inventory through an idempotent movement. The code does not refund ordinary carrier delivery failures.

### 7. Scheduled recovery and operator controls

- `communicationRunner.ts` is a separate HTTP-only runner. Defaults are Worker every 10 minutes and targeted Relay Wakeups every 30 minutes. It performs indexed, read-only Registry preflight checks and wakes the API only when due work exists; it does not open tenant DBs or read message content/recipients. HTTP requests use a bearer recovery token, bounded transient retries and timeouts.
- The full Relay safety sweep is disabled by default. If explicitly enabled, its default interval is 20 hours and each invocation processes one bounded batch. This is not the normal immediate delivery path; targeted wakeups and the 10/30-minute tasks remain the normal recovery mechanisms.
- The Worker reclaims expired processing leases, reconciles provider runs, expires provider-ready rows older than 24 hours when no provider response exists, and repairs unsettled provider inventory reservations. A missing tenant Outbox row is not silently interpreted as successful delivery.
- Super Admin queue search is opt-in (at least one filter is required) and displays central operational/provider metadata. A separate detail endpoint retrieves the tenant Outbox and decrypts phone/body for authorized operational inspection. Manual retry is restricted to a definite internal failure before any provider response/run ID and with no outstanding provider reservation; the Outbox must also be safely reopenable. Manual provider reconciliation only schedules a read-only lookup/reconciliation and explicitly does not create a new send.
- Retention is state-aware: ordinary blocked/terminal rows have bounded cleanup windows, but submitted/unknown provider outcomes and rows with unsettled BTime/provider reservations are retained until resolved. Monthly summaries and provider inventory movements remain historical ledgers.

### 8. Shared-storage and multi-server blockers discovered in this workflow

**A. Confirmed legacy target enumeration in the full safety sweep.** `runCommunicationRelay()` enumerates tenants directly from `app.tenant_databases` and then calls per-tenant reconciliation/Relay. This assumes the current Registry mapping table is the complete tenant directory. The future server-aware/Shared design must update this discovery query to enumerate every eligible logical tenant from the canonical Registry routing catalog, including Shared tenants, and carry the full target metadata where physical connections are opened. The cursor/fairness model should remain keyed by logical tenant ID, not by physical database.

**B. Confirmed direct tenant connection in the Super Admin detail endpoint.** `GET /communication-queue/:tenantId/:communicationId` reads the central Registry row, then calls `getTenantDatabase` and creates a raw `pg.Client` from `DATABASE_ADMIN_URL` + the returned database name to read the tenant Outbox. This bypasses `withTenant` and assumes one admin connection URL/database-name mapping. It will not support Shared or multiple servers as-is. Replace the physical connection construction with the common storage resolver (and an explicitly authorized tenant-scoped inspection context); do not make this route infer the target from the old database name.
 
**C. Runtime Worker routing is logically tenant-keyed but currently Dedicated-only underneath.** Most Worker, Relay, webhook and reconciliation code correctly passes `tenantId` into `withTenant`; this is good abstraction at the call-site, but the current `withTenant` implementation still resolves only the legacy dedicated `database_name` and one configured server. The storage resolver must become server/mode aware without changing the communication callers' logical tenant identity.
 
**D. Keep the two databases' roles distinct after migration.** Registry queue claims, provider accounts/routes, inventory reservations/settlements, wakeup leases and admin projections stay in Registry. The tenant Outbox, customer PII, event ledger, preferences and BTime quota counters move with the tenant. Never copy the tenant's message body/phone into the central queue as a shortcut to multi-server operation.
 
**E. Multi-tenant correctness requires physical-target-aware operations.** Schema migrations and grants for Outbox/provider-event tables are once per unique physical target; tenant initialization, tenant preferences/quota seeds, per-tenant summaries, Outbox relay, reconciliation and retention remain per logical tenant. A Shared database cannot be processed by rerunning the full tenant migration chain per business.
 
**F. Historical summary backfill warning remains.** Tenant migration 040's original monthly summary backfill assumes one business per physical database. The later ordered migration/fix is documented in the migration inventory; do not replay 040 as a Shared bootstrap/backfill. Shared initialization must create the new tenant's summary/quota/default rows without attributing existing businesses' history to it.

### 9. Existing test coverage observed (not executed)

Source tests cover:
- Relay preserving scheduled `dispatch_not_before`; central provider mirrors updating provider fields without changing internal queue status; tenant Outbox/central queue status mapping; bounded technical attempts; and unknown-run replay safeguards.
- Webhook raw-body HMAC verification, stale timestamp rejection, invalid signature rejection before Registry lookup, dashboard test-event handling, missing run correlation returning 503, normalized provider event correlation, and selective refunds only for explicitly refundable error codes.
- Recovery endpoint bearer authentication, hidden 404 for missing/invalid authorization, sanitized 503 failures, runner 10-minute/30-minute defaults, transient HTTP retries and non-overlapping task triggers.
- Integration source exercises central queue preparation, provider-ready status, provider acceptance/status changes, capacity waiting, inventory reservation and reconciliation flows.

These are source-level coverage observations only. No unit/integration tests, HTTP provider calls, migrations, database queries, runner processes or webhook deliveries were executed in this audit.

### 10. Communication workflow checkpoint result

- **Ownership split:** conceptually correct and compatible with the target architecture; central queue is metadata/reference-only and Tenant Outbox remains authoritative for message content and business state.
- **Current runtime mode:** Dedicated-only. The communication logic is mostly target-agnostic at its call sites because it uses logical tenant IDs + `withTenant`, but `withTenant` is not yet Shared/multi-server aware.
- **Confirmed implementation blockers:** full Relay safety-sweep tenant enumeration still reads the legacy `app.tenant_databases` directory; Super Admin communication detail still constructs a raw tenant connection from one `DATABASE_ADMIN_URL` and database name. Both need the common storage resolver.
- **Provider safety:** no blind retry of accepted runs; unknown outcomes retain reservations and use bounded reconciliation/manual review; provider route disabling does not silently fall back; HMAC webhook correlation and idempotent tenant ledger protect provider callbacks.
- **Feature scope:** SMS/Vibrate adapter is the only active code path. WhatsApp remains deliberately blocked even though generic channel/account structures exist.
- **Data movement:** move tenant Outbox, preferences, business quota counters, provider event ledger, monthly summary and related tenant indexes/triggers together with the tenant. Keep central queue, provider accounts/routes, provider inventory ledger, wakeups, admin summary events and Registry entitlement/subscription data in Registry. Preserve communication IDs, tenant IDs, provider run/message IDs, idempotency keys, billing/refund evidence and outstanding reservations.
- No application code, tests, migrations, databases, secrets, provider settings or deployments were changed or executed.



## End-to-end business workflow audit — CRM inquiries and product/service catalog

Audit scope: seller catalog CRUD/media, public catalog rendering, product inquiry and service contact/reservation submission, CRM listing/search/notes/status/deletion, retention reporting/cleanup, and the relationship between catalog snapshots, CRM, appointments and waitlist. Source review only; no application code, tests, migrations, databases, credentials, provider settings or deployments were changed or executed.

### 1. Catalog ownership and seller workflows

- The seller catalog API is in `backend/src/routes/catalog.ts`; the inspected handlers use `withTenant(req.tenantId, ...)` for product/service list, create, reorder, move, patch, delete and image relationship changes.
- `products` is the shared catalog table for both `kind='product'` and `kind='service'`. It stores name, description, structured details, price in agorot (NULL means quote), active state, sort order, and service duration/buffer fields. The API normalizes appointment duration/buffer for ordinary products; service booking logic uses service duration and the maximum selected buffer.
- Seller API currently caps catalog entries at 200. The product list supports search and active/all status. Ordering operations validate that the submitted IDs represent the complete tenant catalog.
- Product image ownership is represented by `media_assets`, `products.image_asset_id` (primary image), and `product_images` (up to two additional images, positions 2 and 3). `product_images` has composite tenant-aware FKs to both product and media asset. Media object keys are globally unique and constrained to begin with the owning tenant UUID plus slash.
- Image upload first records a pending-deletion media row, then uploads processed image variants. Activation and product-image association occur in a tenant transaction. Replaced/deleted assets are marked pending deletion only when no product/gallery reference remains; object deletion failure leaves a retryable row. Product deletion cascades additional image relationships, then performs orphan checks for primary/additional media.
- Public storefront catalog is loaded by `loadPublicCatalog` in `backend/src/routes/public.ts`, under `withTenant`, filtering active rows and returning product/service pages separately. Main and additional media joins include tenant equality. Public result includes price, details, duration, primary image and additional images. The storefront page consumes separate product/service catalog collections.
- Registry does not own catalog records or product images. It owns business identity/routing/entitlement; product/service rows and media metadata are tenant-owned. Binary media is in the external media storage provider, with tenant-prefixed keys.

### 2. Public product inquiry, service WhatsApp and calendar booking

- Public submission is `POST /leads` in `backend/src/routes/public.ts`, protected by a per-route rate limit and executed inside one tenant transaction.
- The server re-reads selected IDs from the current tenant's active `products` table; it does not trust client-supplied names/prices. It rejects unknown/inactive IDs and mixed product/service carts, derives the route domain from the actual catalog kind, and validates the enabled contact route and required phone rules.
- Product inquiries support website CRM and WhatsApp. WhatsApp without CRM does not create a lead; WhatsApp+CRM requires a callback phone even if the client bypasses the storefront UI. Product website inquiry requires phone. Service WhatsApp CRM is optional and only applies to WhatsApp. Service reservation is a separate calendar route; product reservation and service website inquiry are rejected.
- The server computes totals from current catalog prices and quantity, handles quote-only items, caps the total, and stores whether quote items exist. The lead stores encrypted customer name/phone, optional email and message, submission channel/status, estimated total and metadata identifying domain/action/quote state. Customer name/phone encryption uses the logical tenant UUID as authenticated-encryption context; encrypted PII therefore remains decryptable after a physical DB move as long as the same tenant identity and key material are preserved.
- When CRM is enabled, selected items are copied into `lead_items` with item name, unit price and quantity snapshots. The nullable product_id is a tenant-aware FK with ON DELETE SET NULL, so deleting a catalog item does not erase the historical item snapshot. Lead idempotency is tenant-scoped; duplicate requests return the existing lead and avoid duplicate CRM records.
- For `route='reserve'`, the API independently creates an appointment with service item/name snapshots, customer data, time, duration and buffer. Appointment creation and CRM lead creation are separate records within the same tenant transaction when the selected service contact settings require a CRM lead. Calendar-only booking does not create a CRM lead. Existing appointment logic also records activity, customer management capability, reminder/communication intents and push/calendar work where configured.
- The current code explicitly treats appointments and CRM inquiries as independent lifecycles. Migration `tenant-061-crm-calendar-independent.sql` first preserves historical service snapshots, then clears old nullable appointment/waitlist lead links. Migration `tenant-014-waitlist-crm-link.sql` originally added an optional composite link, but the later independent-lifecycle migration clears those links; do not rebuild a coupling during Shared conversion.
- Waitlist remains its own tenant-owned lifecycle. The current CRM/calendar split means deleting a lead must not delete appointments or waitlist rows.

### 3. CRM seller workflows and PII

- Seller `GET /leads` uses `withTenant`, supports status filtering and bounded pagination (maximum 25 rows), and decrypts customer name/phone only for the seller response. Search uses tenant-keyed HMAC n-gram tokens in `lead_customer_search_grams`, then decrypts a bounded candidate stream for exact substring matching. Legacy plaintext fallback remains for older rows.
- Lead list results include item snapshots and note history. The shared SQL query in `crmLeadsQuery.ts` selects `lead_items` and `lead_notes` by lead ID; these subqueries do not repeat tenant predicates. Their safety currently relies on transaction-local tenant context and forced RLS. For Shared readiness, retain that context and verify actual runtime-role RLS; preferably make child-table tenant predicates explicit as defense in depth.
- Seller can read/add notes, patch the lead status, and permanently delete a lead. Notes are plain text. The database privileges intentionally restrict the runtime seller role to status-only lead updates, insert/select/delete leads, and insert/select/delete notes plus body-only note updates. Customer name/phone are not seller-editable through this API.
- Lead deletion cascades to `lead_items`, `lead_notes`, and search grams through tenant-aware FKs. The code comment and later migration establish that appointments are independent; deletion does not remove appointments. The old optional waitlist link is also not an active workflow dependency.
- PII encryption currently covers lead customer name and phone. Email and free-text message are stored as ordinary columns in the inspected schema/API; note bodies are also plaintext. Do not describe the entire CRM payload as encrypted. Preserve the existing key and AAD contract; do not change the tenant UUID crypto context when moving storage.
- Search index tokens are HMACs scoped by tenant ID and purpose. Move `lead_customer_search_grams` with leads; never reuse or regenerate another tenant's tokens under the wrong tenant context.

### 4. Retention and deletion

- Seller `GET /crm-retention` reads plan and policy from Registry, then calculates lead expiry from tenant-side retention timestamps/statuses. Registry owns plan/policy configuration; lead rows and retention timestamps remain in the tenant database.
- `backend/scripts/cleanup-expired-crm.ts` is a material Shared/multi-server blocker: it enumerates businesses through `app.tenant_databases`, derives the database URL by rewriting one `APP_DATABASE_URL`, validates the legacy `biz_<tenant>` name, and opens raw PostgreSQL clients. It then binds tenant context and deletes expired tenant records. This must be converted to the canonical server-aware target resolver and enumerate every eligible logical tenant, including multiple tenants sharing one physical database. It must run retention once per logical tenant, not once per physical target.
- Cleanup also processes central communication queue references separately from tenant Outbox rows and preserves uncertain provider outcomes/reservations; keep that already-audited communication retention boundary intact.
- Deletion policy must continue to distinguish lead retention from appointment/waitlist retention. A lead's deletion cannot be used as a shortcut to delete related calendar records.

### 5. Shared-storage constraints and implementation requirements

- The base schema has tenant-aware uniqueness and relationships for products (`UNIQUE(tenant_id,id)`), product images, media assets, leads, lead items, and search grams. `lead_items.product_id` uses composite (tenant_id, product_id) FK and ON DELETE SET NULL while retaining item name/price/quantity snapshots. `lead_items.lead_id` cascades only within the same tenant.
- RLS is enabled/forced for products, media assets, product images, leads, lead items, lead notes and lead search grams in the base schema / later migrations. Runtime queries are commonly ID-only and rely on the `withTenant` transaction context plus RLS. Shared enablement must verify the final migrated catalog/CRM RLS policies, FORCE flags, grants and runtime role's NOBYPASSRLS behavior on a real isolated database; source DDL alone is not runtime proof.
- Shared schema requires tenant-aware predicates in every catalog/CRM join and subquery. Existing public catalog image joins already include tenant equality; the CRM child aggregation and some seller catalog CRUD queries rely on RLS. Add explicit `tenant_id = app.current_tenant_id()` where practical and retain composite FKs.
- Physical schema migrations for products, leads, media and indexes run once per unique physical target. New-business initialization must not replay the full tenant migration chain for each Shared tenant. Existing tenant data, including product/service catalog, media metadata, lead snapshots, lead notes, encrypted PII, search grams and retention timestamps, stays grouped by logical tenant ID.
- Binary media migration is a separate concern from SQL routing. A database move alone does not move image objects; preserve storage keys, tenant prefix, variants and media provider configuration, or perform a separately planned object-storage migration with verification.
- Registry remains responsible for business slug/domain/owner/subscription/retention policy and routing. Do not move tenant catalog/CRM rows into Registry as a shortcut.

### 6. Coverage and limits of this checkpoint

- Source review confirms catalog CRUD and media handlers, public catalog reads, product/service contact routing and submission, CRM list/search/notes/status/delete, CRM retention display and cleanup enumeration. It does not establish live DB RLS/grants, deployed migration state, provider/media storage integrity or production behavior.
- No tests were executed. Test files and integration coverage were not exhaustively traced in this checkpoint; treat test coverage as unverified rather than claiming the flows are tested.
- No application code, tests, migrations, database connections/queries, data, secrets, provider settings or deployments were changed or executed.

### 7. CRM + catalog workflow checkpoint result

- **Ownership:** product/service catalog, media metadata, lead records, item snapshots, notes, PII search grams and retention timestamps are tenant-owned; Registry owns identity, routing, subscription and retention policy.
- **Behavior:** product inquiries and service calendar bookings are intentionally different workflows. CRM is optional for WhatsApp routes and not a prerequisite for appointments. Lead item snapshots preserve the submitted catalog state independently of future catalog edits/deletion.
- **Current runtime:** all inspected request paths use logical tenant ID + `withTenant`, but the resolver remains Dedicated-only.
- **Confirmed migration blocker:** the scheduled CRM cleanup script directly enumerates `app.tenant_databases` and constructs connections from one server URL. It must be made server-aware and per-logical-tenant before Shared/multi-server activation.
- **Shared safety gate:** verify final catalog/CRM RLS and runtime grants in an isolated migrated DB, add explicit tenant predicates where current correctness relies only on RLS, and test cross-tenant CRUD/read/search/media/delete isolation. These checks were not executed in this audit.
- **No code/runtime/test/database/deployment changes were made.**


## End-to-end business workflow audit — customer interactions and seller-controlled settings — 2026-12-27

Scope: customer-facing storefront payload and public interactions beyond the already-audited appointment/waitlist/CRM/catalog workflows; seller-editable business profile/configuration, portfolio gallery, communication and Push preferences, Google Calendar connection, and their data ownership/routing. Source review only.

### 1. Customer → business: public storefront and legal content

- Public storefront `GET /` resolves the business from the tenant context and assembles one payload from tenant-owned business profile/config, active product/service catalog, portfolio gallery/media, opening hours, contact routes, announcement, reviews and SEO/OG metadata.
- Public `GET /catalog` separately pages/searches the active product/service catalog. These are tenant operational reads; no customer account or central customer profile is created by these reads.
- Public `GET /legal/:doc` returns the business-specific `config.legal[doc].custom_text` for terms, privacy and accessibility. Platform legal base documents are centrally published platform content; the business custom text remains tenant-owned. The existing localization/legal documentation describes this split and language fallback. Keep platform base and tenant custom text separate in Shared.
- Storefront presentation fields include storefront language (he/en/ru), business profile/address visibility, branding colors/fonts/layout, hero/icon gallery references, social links, announcement, opening hours, quote label, SEO title/description/image, and product/service contact options. These are tenant business configuration, not Registry routing metadata.
- The OG image is resolved from `media_assets` using the configured asset ID. The current query is ID-only and relies on tenant RLS; Shared hardening should make the tenant predicate explicit and verify the selected asset belongs to the same tenant before emitting its URL.

### 2. Customer reviews: submission, public display, report and seller moderation

- Public review submission is `POST /reviews`, rate-limited to 3 requests/hour per route. It validates rating 1–5, optional display name (max 80) and body (max 500), checks the business review setting and schema availability, then inserts a tenant-owned `customer_reviews` row.
- Public review report is `POST /reviews/:id/report`, rate-limited to 5/hour. It validates reason/details and inserts a tenant-owned report only for an existing visible review. Review ID lookup is currently ID-only and depends on tenant RLS.
- Storefront reads at most the latest 10 visible reviews plus aggregate count/average; seller `GET /reviews` reads moderation rows and report counts; seller can hide/unhide with PATCH and permanently delete with DELETE. All seller reads/writes use `withTenant`.
- `tenant-059-customer-reviews.sql` creates tenant-scoped review and report tables with composite tenant-aware relationships and RLS. Reviews are independent of CRM leads and appointments; do not merge them into CRM or calendar lifecycle.
- Review display defaults to enabled for legacy tenants when the config flag is absent; explicit `reviews.enabled=false` disables submission/display. Preserve this compatibility behavior during config migration.
- The public API has rate limits but the inspected flow does not establish a verified customer identity or a one-review-per-customer identity rule. Do not assume reviews are authenticated or unique per customer; any future anti-abuse/identity enhancement is a separate product/security decision.

### 3. Customer Push consent and opt-out

- Customer Push is not a general blanket opt-in from the storefront. A customer receives a capability token associated with a specific appointment or waitlist target. `POST /push/consent` validates that tenant-scoped capability, checks the platform Push entitlement and business customer-Push setting, saves the browser subscription, and requires explicit device consent unless a valid active consent already exists.
- `push_device_consents` is the durable device-level consent record. `push_subscription_targets` links that subscription to a specific appointment/waitlist target; the target capability is separate. Waitlist-to-appointment conversion moves the target link/capability while preserving the device consent, as already documented in the waitlist workflow.
- Customer `POST /push/subscriptions/customer/status` updates language only for an active tenant subscription with unrevoked device consent. Customer unsubscribe disables the subscription, revokes device consent and revokes its target links.
- Tenant owns Push settings, subscriptions, device consents, target links/capabilities, outbox and deliveries. Registry owns only platform entitlement and central dispatch. Never move customer subscription/device data into Registry.
- Push API queries use tenant context and several explicit tenant predicates; preserve consent boundaries and capability scope when moving or replaying events. A tenant move must preserve subscription IDs, consent/revocation timestamps, target links/capabilities and outstanding delivery/outbox state.

### 4. Business → itself: editable profile and configuration

- Seller `GET /business` and `PATCH /business` are protected by the seller manage token and use `withTenant` for the operational `businesses` row. Editable top-level fields are name, phone, WhatsApp number, email and about text; locale/timezone/config are returned by GET but are not top-level PATCH fields in the inspected schema. Config patches are merged at the top-level section: a submitted section replaces that entire section, while other sections are retained.
- The merged config is validated against `backend/src/schema/business_config.schema.json` and then checked by `validateContactOptions`. The schema covers storefront language/type/mode, order-flow text/flags, opening hours, branding/layout/colors, social links, legal custom text, business profile/address visibility, reviews flag, announcement, and per-kind contact options.
- Changing opening hours returns a warning count for future reserved appointments; it does not automatically cancel or move those appointments. Public availability/booking revalidates hours at booking time.
- This seller edit writes the tenant-side business row only; it does not mirror the change to Registry. That is intentional based on the existing seller settings ownership decision. Registry retains platform identity/routing/subscription fields; tenant owns operational/public profile/config.
- Preserve config merge semantics and schema validation during Shared integration. Avoid replacing the entire config JSON from a stale frontend snapshot or unintentionally resetting unrelated sections.

### 5. Business → itself: portfolio and media

- Seller gallery API in `catalog.ts`: list, upload (maximum seven images), reorder, edit alt text/caption, delete. It uses a tenant transaction and tenant-keyed advisory lock to allocate positions safely.
- Portfolio metadata (`portfolio_images`) and `media_assets` are tenant-owned; binary objects live in external media storage. Hero/icon/OG configuration stores references to gallery/media IDs. Media object keys are tenant-prefixed; a database move does not move image bytes.
- The existing product/service image lifecycle is separately audited in the CRM/catalog section. For the full tenant move inventory, include portfolio rows, media metadata, all referenced product images and gallery assets, and external object variants; verify every config reference still resolves after movement.
- Current gallery SELECT/ordering and some media lookups omit explicit tenant predicates and rely on `withTenant` + RLS. Add explicit tenant filters for Shared defense in depth and verify RLS on the actual runtime role.

### 6. Business → itself: communication preferences and Push controls

- `GET/PATCH /communication/settings` reads/writes tenant `customer_communication_preferences`. It exposes SMS preference per event and reminder lead minutes (30–240 minutes). Registry supplies plan/channel entitlement and quota policy; tenant stores event preference and reminder lead time.
- `GET/PATCH /sms/settings` is a compatibility projection over the same channel-neutral preference table. It must not become a second independent source of truth.
- `GET/PATCH /push/settings` combines Registry Push entitlement and deployment configuration with tenant `push_settings`. It has separate seller/customer enabled flags; effective state is entitlement + server configuration + tenant preference.
- Seller Push subscriptions and customer Push subscriptions/consents are tenant-owned. Turning a preference off is distinct from deleting historical delivery/outbox records or revoking a customer's consent; preserve those lifecycle semantics.
- Communication Outbox/Relay/Worker and provider ownership are already audited in the communication workflow section. This checkpoint adds the seller preference/settings entry points, not a second audit of delivery mechanics.

### 7. Business → itself: Google Calendar integration

- Seller routes `GET /google-calendar/status`, `POST /google-calendar/connect`, `POST /google-calendar/sync`, and `POST /google-calendar/disconnect` are in `routes/googleCalendar.ts`.
- Connection credentials, OAuth state/verifier, sync jobs and sync status are tenant-owned. Connect uses OAuth state bound to logical tenant ID, a random nonce and PKCE; the callback verifies signed state then consumes the tenant's pending OAuth state. Refresh tokens are encrypted.
- Sync is queued/job-driven and appointment triggers are covered in the appointment lifecycle audit. Manual sync requeues failed jobs and processes a bounded batch.
- Disconnect attempts Google token revocation, deletes tenant sync jobs/OAuth state/connection, and explicitly reports that already-created Google events remain. Do not imply disconnect deletes events from the customer's/business's Google Calendar.
- The Google API credentials/client configuration are deployment-level secrets/config, not tenant DB data. Per-tenant OAuth credentials and jobs must move with the tenant and remain encrypted with the existing key contract.

### 8. Shared-storage implications and gaps

- The customer-facing and seller settings paths reviewed generally use logical tenant ID + `withTenant`; current resolver still targets Dedicated-only. No route-level changes should be needed solely to select Shared if the resolver preserves transaction-local tenant context, but each direct query and delegated service still requires classification.
- Shared correctness depends on RLS for ID-only reads/updates in reviews, gallery, media, and some profile asset lookups. Explicit tenant predicates should be added to all ID-based lookups/mutations and joins where practical. Composite tenant-aware FKs and tenant-scoped uniqueness must be retained.
- Public routes are unauthenticated by design; isolation must be guaranteed by trusted hostname/domain → logical tenant resolution before `withTenant`. Customer-provided IDs/tokens must never select a physical database or tenant. Capability tokens must be checked inside the already-resolved tenant.
- Keep ownership split: platform legal base/entitlements/provider configuration in Registry/platform layer; business custom legal text, profile/config, reviews, portfolio, Push consent/state, communication preferences and Google Calendar connection/jobs in tenant storage; binary media and Google/provider resources remain external.
- Cross-tenant negative tests required: public hostname A cannot read B's profile/catalog/gallery/reviews/legal; customer A's appointment/waitlist Push capability cannot subscribe to B; seller A cannot change B's config/gallery/reviews/communication/Push/Calendar; media asset IDs from B cannot be attached to A's profile or OG metadata.
- No live RLS/grants/catalog verification or tests were executed in this checkpoint. No code, migration, DB, provider, secrets or deployment changes were made.

### 9. Checkpoint conclusion and remaining scope

- Customer interactions now reviewed beyond the separately documented booking/waitlist/CRM/catalog flows: public storefront/legal, customer reviews, customer Push consent and opt-out, and customer appointment self-management cross-referenced to the appointment audit.
- Seller self-service settings now reviewed: business profile/config, branding/public presentation, contact routes/opening hours, portfolio gallery, SMS/communication preferences, Push controls and Google Calendar connect/sync/disconnect.
- **Not yet a complete end-to-end frontend audit:** this checkpoint traces backend route/schema/ownership behavior. The corresponding frontend settings panels and every API call/cache invalidation path still need a separate UI-to-API trace if the goal is to certify every screen and request.
- **No code/runtime/test/database/deployment changes were made.**


## Frontend → API storage-routing checkpoint

Scope: static source inspection of the storefront entry, routing middleware, API proxy and API helpers, and the management panels listed below. This is not a browser/network execution or an exhaustive frontend certification.

### Routing and caching
- `web/middleware.ts` rewrites non-platform hosts to `/biz/_site` and sets x-original-host. It chooses among forwarded host headers and host, excluding configured platform hosts. `web/lib/host-routing.ts` has a related host resolver; keep these implementations aligned.
- `web/lib/api.ts` builds either /api/site with a host query parameter and host headers, or /api/biz/{slug}. Storefront fetch uses revalidate 0; legal fetch uses 300 seconds. Verify legal text freshness after settings updates.
- `web/app/api/[...path]/route.ts` proxies to backend /api/{path}, forwards cookie and x-forwarded-host, and uses no-store. It does not forward x-original-host. Verify end-to-end custom-domain resolution for browser /api/site requests against backend host selection; do not assume SSR and browser paths resolve identically. The proxy excludes browser Authorization for admin paths.
- `web/lib/manageApi.ts` uses /api/manage/{token}/{path} with no-store; uploads use multipart. Management token is a capability, not a physical database selector. Backend must resolve authorized business before storage routing.
- Frontend host headers, slug, token, IDs and query parameters are untrusted inputs. Verify trusted proxy/header handling and backend domain lookup; do not infer isolation from frontend routing alone.

### UI paths traced
- Storefront page passes the same ctx.path to service/product OrderSection, CustomerAppointmentManager and reviews. OrderSection calls catalog, availability/month, availability, leads, waitlist and customer Push endpoints. Customer appointment management calls availability and appointment update/cancel endpoints. These requests must resolve the same logical tenant as the storefront.
- BusinessPanel, DesignPanel, HoursPanel and LegalPanel call manage business. GalleryPanel calls gallery list/upload/order/update/delete and business config for hero/icon selection.
- CommunicationSettingsPanel calls communication/settings; PushSettingsPanel calls push settings and subscription endpoints; GoogleCalendarPanel calls status/connect/sync/disconnect; ReviewsPanel calls reviews and review update/delete.
- ProductsPanel calls product list/create/update/delete/move and image upload/delete. CalendarPanel calls appointments, appointment-blocks, products and communication settings. WaitlistPanel calls waitlist list/update/schedule/delete; LeadsPanel calls leads list/update/delete. Dashboard also loads business, calendar attention, CRM retention, product count and gallery, and calls onboarding/complete and auth claim-business.
- These management calls use the common management helper and proxy. Business-specific data must stay in the selected tenant storage; platform identity, entitlements and routing remain Registry-owned as documented above.
- Follow-up component check: OrderSection's WhatsApp-resume sessionStorage key includes catalog kind, API base/path and current pathname; the item is removed when read, expires after two hours, and is cleared on cart/contact changes or successful non-WhatsApp completion. No cross-business key collision was identified for distinct business slugs/API paths. This is a static source finding, not a browser test.
- AccountDashboard's owner business-creation request sends only business name, slug, storefront language and optional WhatsApp number. OwnerBusinessInput is strict and has no storage fields. The customer cannot choose storage in the current UI or API contract.
- Super Admin's create form sends business identity/contact/branding fields only. The current CreateBusiness schema does not yet accept a storage mode/server/target, and the UI has no such selector. This is a confirmed implementation gap, not merely a UI omission: both frontend and backend contracts must be extended when storage provisioning is implemented.

### Shared acceptance criteria
- For two businesses on the same physical database, exercise storefront SSR and browser API, management token and customer capability flows; verify no cross-tenant reads/writes, including same local identifiers where feasible.
- Verify custom-domain and platform slug paths separately, including spoofed forwarded headers, missing/disabled mappings and no fallback to another tenant.
- Check UI refresh after mutations, legal cache TTL, client state and session storage on business/account switching. OrderSection uses sessionStorage for WhatsApp resume; its key and cleanup need further review for tenant isolation.
Historical checkpoint at the time of the first frontend pass. Follow-up checks now include account self-signup payload/schema, Super Admin create payload/schema and OrderSection WhatsApp-resume sessionStorage scope. Still open: remaining component-by-component request/state review, legal and appointment entrypoints, proxy/custom-domain behavior and browser E2E in an approved isolated environment. This is not a frontend security certification.
- No runtime tests, application code, database, migration, provider settings or deployment changes were made.

## Super Admin checkpoint — initial inventory

Static inventory only; detailed per-endpoint and UI trace remains open. No runtime tests or storage changes.

- `web/app/platform-admin/page.tsx` calls auth/me, business create/list, overview, status, subscription, owner-email verification, management-link association, deletion request/review/execute, and domain setup/verification. Separate screens exist for platform content, retention, channels, communication inventory and queue.
- `backend/src/routes/admin.ts` includes business provisioning, business status/subscription, domain management, deletion workflow, management links, communication allowances/usage and queue retry/reconcile. Platform content/media and inventory are platform-level; business-specific usage and queue detail require the business storage target.
- Provisioning currently requires SUPERADMIN_DATABASE_URL and DATABASE_ADMIN_URL and derives tenant connections by database name. This is Dedicated-specific; target selection, shared provisioning and rollback must be reconciled with the new Registry catalog before implementation.
- Queue detail and usage paths open direct tenant connections using DATABASE_ADMIN_URL; these need the common target resolver and tenant-scoped execution for Shared and multiple servers. Do not treat database name alone as a globally unique storage target.
- Remaining: inspect each admin screen and endpoint, deletion/retention and retry/reconcile paths, account/auth and all seller settings frontend calls. Previous seller checkpoint covers backend workflows and a frontend inventory, not every possible UI state or API call. No exhaustive certification yet.

## Super Admin UI and route inventory — follow-up

- Historical UI checkpoint: owner self-signup uses the administrator-configured default; Super Admin selects the permitted mode/server/target for the business being created. Existing mappings do not change when the default changes. These storage controls are not implemented in the current admin provisioning endpoint. The full creation workflows remain separate; only storage provisioning is shared.
- UI pages: channels calls entitlements, plan limits, business allowances, usage and queue retry; inventory calls provider/account configuration, routing and movements; queue calls detail, reconcile and retry; retention calls policy read/write; content component calls marketing/legal content, media and messages. These are separate from the main business administration screen.
- Platform-wide policies, content, provider accounts, inventory and central queue belong to Registry/platform storage. Business-specific quota counters, queue detail, retry/reconcile and business data require resolved tenant target. Classify each operation before changing it; never use a database name alone.
- Admin business status writes Registry and tenant separately; domain create/verify and deletion also have direct single-server assumptions. Deletion execution checks approved request and uses advisory locking; shared mode requires tenant-only deletion and target snapshot, never DROP shared database. Retention policies are Registry data; actual cleanup must resolve each tenant target.
- UI inventory is not a complete end-to-end certification. Further trace needed for content component internals, queue retry/reconcile, all domain operations and deletion failure recovery, plus account/auth and remaining seller UI. No runtime tests or production changes.


## Super Admin — business, domains and deletion trace

- Main admin status PATCH writes registry first then tenant copy using a single DATABASE_ADMIN_URL; failure can leave divergent status. Design retry/reconciliation and resolve target per business. Subscription PATCH is Registry-only; preserve existing subscription semantics.
- Domain list is Registry; create, verify and delete maintain both Registry and tenant copies. Create compensates a newly inserted unverified registry row on failure; verify writes tenant before enabling registry routing; delete removes tenant copy first for retryability. Preserve ordering and global domain uniqueness, and scope tenant writes through resolved target. DNS verification is external; web hosting domain attachment remains separate.
- Deletion execution requires approved request and operator backup attestation; checks unsettled communication and inventory reservations, collects media keys and revokes Google Calendar access before destructive steps. It persists a manifest for retries and validates legacy biz_ name before dropping a dedicated DB. Current database existence checks and drop assume one server. Shared requires a separate tenant-only deletion path, no DROP, and a durable target snapshot before removing registry mapping. Reconcile partial failures and preserve other tenants' data.
- Queue retry reopens the business outbox and updates central queue; central transaction cannot by itself make cross-database changes atomic. Reconcile schedules a provider status inquiry, not a new send. Preserve eligibility, inventory, idempotency and audit behavior when routing outbox operations through target resolver. Usage screen reads central monthly summaries.
Historical checkpoint: the main dashboard, channels, communication inventory, queue, retention and platform content screens were inventoried. Account/auth UI and owner business creation were subsequently cross-checked in the later Account, authentication and business lifecycle section. Remaining work is targeted content-editor/queue action reconciliation and runtime tests; no runtime tests or production changes were performed.

## Super Admin — remaining platform content and UI checkpoint

- Main screen calls business create, overview/list, status, subscription, owner email verification, management-link lookup/association, deletion request/review/execute and domain registration/verification. Creation starts suspended in Registry during provisioning. The current form does not yet expose the planned storage target selection; default and override must be added with server-side validation.
- PlatformAdminContent loads marketing page, legal documents, business list and messages; saves marketing/legal content, uploads platform media and sends messages. Platform content/media are platform-level, not business tenant data; message delivery and recipient selection must retain their existing semantics. Do not route platform media to a business DB.
- Channels page: plan limits and entitlements are Registry policy; business allowance/usage and retry must be traced to the correct storage when accessing tenant data. Inventory page manages provider/account configuration, channel routes, per-business routes and inventory movements in platform storage. Retention page edits plan/status policies in Registry; cleanup execution is separate.
- Queue page: central search and provider reconciliation are platform operations; detail and retry can access tenant outbox. A central transaction does not cover tenant writes. Preserve retry safety and reconciliation semantics across storage modes.
- Scope of this checkpoint: static UI action inventory and targeted route trace, not exhaustive runtime verification. Account/auth, remaining UI state and full cross-check of platform message delivery and cleanup still require review. No tests run or production changes.


## Account, authentication and business lifecycle cross-check

- Account/auth routes in `backend/src/routes/auth.ts`: register, resend/verify email, login, session/me, account access, language, consent read/write, logout, forgot/reset password, owner business creation, management-link create/associate, business claim, subscription cancellation, deletion request, platform legal and notifications/read. Account UI calls these routes; identity, sessions, consent, owner association, subscriptions, access tokens, deletion requests and notifications are Registry/platform records.
- UI/API contract cross-check: AccountDashboard exposes owner self-signup only when the signed-in user has no business, and sends name, slug, storefront language and optional WhatsApp number. The strict OwnerBusinessInput schema rejects unrecognized storage-selection fields. The owner flow must resolve the current administrator default server/mode on the backend; it must not trust a client-supplied target.
- Super Admin create UI currently sends business identity/contact/branding only; the strict CreateBusiness input has no storage mode or server/target selector. Add the selector and validation as part of the future implementation, not as an assumption about current behavior.
- Owner self-signup business creation calls `provisionBusinessForOwner`; it currently provisions a Dedicated DB using one DATABASE_ADMIN_URL, applies tenant schema/migrations, copies the business row, initializes Push, then writes tenant_databases, owner mapping, seller token and trial subscription to Registry before activating the business. Admin creation follows a parallel but separately implemented Dedicated-only flow. Both need a shared storage-provisioning service to avoid duplicated storage lifecycle logic, while their complete business workflows remain separate. Owner self-signup uses the administrator-configured default; Super Admin explicitly selects a permitted target for the new business. See the authoritative clarification at the end of this document.
- Both provisioning paths compensate failures: drop generated DB; if cleanup fails, preserve a suspended business and mapping for recovery; otherwise remove Registry business. In Shared, compensation must delete only the newly-created tenant's rows, never drop the shared DB. Provisioning should record an idempotent operation/target snapshot before side effects and recover partial schema/data initialization safely.
- Owner subscription cancellation changes Registry subscription status only; owner deletion is a request requiring Super Admin approval, not immediate deletion. Keep this approval and backup gate. Management-link, claim and owner association remain Registry identity/access functions; any tenant data reads invoked by them must use resolved tenant target.
- Deletion implementation currently insists on a legacy `biz_<uuid>` mapping, validates its name, inspects tenant outbox/media/Google Calendar, stores media deletion manifest, drops the database through one DATABASE_ADMIN_URL and finally deletes the Registry business. It cannot handle Shared or remote Dedicated targets today. Target snapshot must include immutable server/target IDs and mode, and destructive action must branch: Shared tenant-scoped purge; Dedicated drop only the exact DB on the exact server. Do not drop a server or shared DB. Retain unresolved provider reservations, backup verification, Google token revocation, media manifest, advisory lock and retry safety.
- Super Admin static route/UI inventory and targeted backend trace is now documented across the main dashboard, content, retention, channels, inventory and queue pages. Account/auth and owner lifecycle are cross-checked. This is a source review, not proof of runtime correctness: end-to-end tests for both modes, failure injection, domain routing and cleanup remain required in an approved isolated environment.
- No application code, tests, migrations, database contents, provider settings, production storage or deployment were changed or executed.

## Clarification — separate business-creation flows, shared storage provisioning

The Super Admin creation flow and owner self-signup flow must remain distinct business workflows. They are not required to have identical steps, because their surrounding identity and ownership semantics differ: Super Admin-created businesses are not necessarily linked to a personal user account at creation time, while owner self-signup creates/associates the personal account, owner mapping, seller access token and trial subscription as part of its flow.

The shared part is the storage-aware tenant provisioning mechanism, not the entire business-creation workflow:

- **Super Admin flow:** the administrator explicitly selects the storage mode and a connected/registered storage target (server) for the new business, subject to server-side validation and compatibility/capacity checks. The flow then performs its own Registry status, platform administration, and any applicable ownership steps.
- **Registered customer / owner self-signup flow:** the customer does not select a server or storage mode. The flow obtains the currently configured administrator-defined default storage mode and target for new businesses, then invokes the same storage provisioning mechanism. Changing this default later affects future creations only; it must not silently relocate or alter existing businesses.
- **Common provisioning contract:** both callers pass a validated storage target contract to the shared provisioning layer. That layer handles the storage-specific work (Dedicated database creation and schema migration, or Shared tenant initialization in an already-migrated database), durable operation/target snapshot, Registry storage mapping, idempotency and recovery/compensation. Caller-specific identity, owner association, subscription, permissions, audit and activation steps remain in their respective workflows.
- The Super Admin may override the default for an individual business. Self-signup uses the configured default only; no storage selection is exposed to the customer.
- Default-target changes must be versioned/audited and apply only to new provisioning operations. An in-progress operation must retain the target snapshot with which it started, even if the administrator changes the default while provisioning is underway.

This supersedes any wording elsewhere in this workstream that could be read as requiring the two complete creation flows to be merged. The earlier recommendation to avoid duplicated provisioning logic refers only to the shared storage provisioning responsibility; it does not mean merging the full Super Admin and owner-signup workflows.

No application code, tests, migrations, database contents, provider settings, production storage or deployment were changed by documenting this clarification.


### Expanded worker and maintenance cross-check — 2026-12-27

The previous inventory was rechecked against the current branch source, including the actual connection creation and tenant-context setup rather than filenames alone:

| Component / entry point | Current connection and data behavior | Required Shared / multi-server treatment |
|---|---|---|
| `src/db.ts` | Registry pool uses `APP_DATABASE_URL`; tenant lookup reads only `database_name`; tenant pools are keyed only by database name and derive their URL from the same `APP_DATABASE_URL`. `withTenant` begins a transaction and uses `set_config('app.current_tenant', ..., true)`. | Replace mapping lookup with validated `(tenant_id, mode, server_id, target_id/database_name)`; resolve secrets by registered server; key pools by `(server_id,database_name)`; preserve transaction-local tenant context. Never fall back to Registry or another tenant. |
| `scripts/cleanup-expired-crm.ts` | Uses `APP_DATABASE_URL` both as Registry base and as the base for each tenant URL; enumerates `tenant_databases`, validates `biz_<24 hex>`, and opens one direct `pg.Client` per tenant. CRM retention runs for active tenants; communication retention also iterates mapped suspended tenants. Destructive tenant cleanup runs in a transaction with local tenant context and explicit tenant predicates. After COMMIT, orphan central-queue cleanup restores a session-scoped tenant setting on that dedicated client, which is closed at the end of the tenant pass. | Resolve server/target per tenant; preserve the active-vs-suspended behavior and all retention eligibility/notification guards. Shared tenant cleanup must remain per logical tenant, with explicit tenant predicates. Prefer transaction-local context for post-COMMIT work too; do not share a session-scoped context across tenant work. Keep Registry queue deletion scoped by tenant. |
| `scripts/backfill-customer-pii-indexes.ts` | Opens a direct client per mapped tenant using one `APP_DATABASE_URL`; begins a transaction and sets tenant context locally before reading/writing lead and waitlist search grams. | Use target resolver; process each logical tenant with its own transaction/context even when multiple tenants share one DB. Verify encryption/index backfill counts per tenant and make the script resumable. |
| `scripts/grant-lead-delete.ts` | Uses privileged `DATABASE_ADMIN_URL`, enumerates every tenant mapping and connects by database name to grant a table privilege. | This is physical-target maintenance: group by unique `(server_id,database_name)` and grant once per physical DB. It is not a per-tenant data task. Validate the role and least privilege; do not grant through customer-facing runtime credentials. |
| `scripts/migrate-tenant-schemas.ts` | Enumerates `(tenant_id,database_name)` and applies tenant schema migrations by deriving connections from one `DATABASE_ADMIN_URL`. Existing runner is mapping/tenant oriented and single-server. | Apply schema migration once per unique physical target; keep tenant initialization/backfill/version checks separate and per logical tenant. Shared schema migrations must not be re-run once per tenant. |
| `scripts/migrate-tenants-to-databases.ts` | Legacy extraction utility creates one Dedicated DB from one admin URL, copies a limited set of tables and updates mapping. | Do not use as the future cross-server move engine. Build a separate staged move workflow with source/target snapshots, complete data/media inventory, write coordination, verification, atomic Registry cutover, retry and rollback. |
| `scripts/sync-google-calendar.ts` + `googleCalendarService.ts` | Script enumerates active logical tenant IDs in Registry; service performs per-tenant job/connection work through `withTenant`. | Keep central enumeration; process once per logical tenant through the target-aware resolver. Do not deduplicate by physical database because each tenant has its own OAuth connection/jobs. |
| `scripts/process-push-outbox.ts` + `pushRecovery.ts` + `pushService.ts` | Recovery holds a Registry advisory lock, enumerates active tenant IDs, and delegates per-tenant Push work through `withTenant`. | Keep Registry lock/enumeration central and per-tenant Push processing separate. Resolver must support Shared and remote Dedicated targets; test that a tenant's Push state cannot affect another tenant in the same DB. |
| `scripts/process-communication-relay.ts` + `communicationQueue.ts` + `communicationRunner.ts` | Runner's configured pool is central Registry-only coordination. Relay manages central queue/wakeups/leases in Registry and tenant Outbox operations through `withTenant`. | Keep central queue/locks/leases/inventory/account policy in Registry; route each Outbox access by logical tenant. Preserve fair scheduling, reservation lifecycle, idempotency and provider reconciliation across targets. |
| `src/mediaCleanup.ts` | Enumerates logical tenants centrally and uses `withTenant` with explicit tenant predicates for media metadata cleanup. Binary deletion is delegated to the media storage layer. | Retain this pattern; target-aware resolver handles database location. Validate tenant-prefixed object keys and ensure media references/variants move or delete only for the selected tenant. |

#### Additional security findings in privileged Super Admin access

- The admin routes' direct tenant clients use `DATABASE_ADMIN_URL`, not the ordinary `app_runtime` connection. Therefore RLS and `app.current_tenant` must not be assumed to enforce isolation until the actual role attributes are verified. Every privileged tenant query must include an explicit tenant predicate and validate the tenant ID against the Registry operation.
- The supplemental Outbox query in `GET /communication-queue` filters out centrally indexed communication IDs but otherwise searches the entire selected physical database; it lacks a tenant predicate. This becomes a cross-tenant data exposure in Shared unless explicitly constrained.
- Queue detail reads Outbox rows by communication UUID only. Add `tenant_id` to the predicate and bind tenant context within a transaction; verify the central queue row's tenant and communication ID match before decrypting or returning recipient/message fields.
- Deletion preflight currently counts tenant Outbox reservations without `tenant_id`. In a Shared DB, another business's unresolved reservation could block this business's deletion. Scope by the deletion request's tenant ID.
- Deletion media collection currently selects every `media_assets.storage_key` in the physical database without a tenant predicate. In Shared, it could add other businesses' object keys to the deletion manifest and remove their files. This is a critical Shared-mode blocker: select only the deleting tenant's assets, validate tenant-prefixed keys, and verify the manifest contains no other tenant's objects before deletion.
- Deletion checks `pg_database` through the Registry connection and drops through the single `DATABASE_ADMIN_URL`. Both checks are local to one PostgreSQL server. Resolve/connect to the exact persisted target server before checking existence or dropping; Shared mode must purge only tenant rows and never drop the shared database.
- Status mirror, domain create/verify/delete, queue diagnostics and quota subtraction all have direct target access. Convert each to the same server-aware target resolution while preserving their current operation-specific Registry/tenant ordering and recovery behavior.

#### What remains unverified

This is a static source review. We have not verified the effective database role's `rolsuper`/`rolbypassrls` attributes, actual grants, runtime tenant context, or the behavior of these paths against two tenants in one database. Those require catalog inspection and negative integration tests in an approved isolated environment. No scripts, workers, tests, databases, migrations or production services were run or changed during this source pass.


## Frontend action-to-API reconciliation — Super Admin, account and tenant panels — 2026-12-27

This pass cross-checked the primary React pages/components against the actual Fastify route families. It is a static source reconciliation, not browser E2E:

### Super Admin business dashboard — `web/app/platform-admin/page.tsx`

| UI action | API operation | Data ownership / storage consequence |
|---|---|---|
| Load dashboard/businesses/deletion requests | `GET /admin/overview`, `GET /admin/businesses`, `GET /admin/deletion-requests` | Registry-owned. Business listing currently joins `tenant_databases`; a recovery view is needed for businesses with missing/incomplete storage assignments. |
| Create business | `POST /admin/businesses` | Current UI and strict API schema do not expose mode/server/target. Add Super Admin selector and server-side validation; retain admin-specific creation workflow. |
| Change business status | `PATCH /admin/businesses/:id/status` | Registry + tenant business status mirror; direct single-server write and non-atomic ordering are already documented above. |
| Change subscription | `PATCH /admin/businesses/:id/subscription` | Registry-only subscription state. Do not route it to tenant DB. |
| Verify owner email | `PATCH /admin/businesses/:id/owner-email-verification` | Registry identity/account state. |
| Read/create/associate management link | `GET /admin/businesses/:id/management-link`, `POST /admin/businesses/:id/management-link/associate` | Registry identity/access. Management token authorizes a logical business; it is not a storage target selector. |
| Request/review/execute deletion | `POST /admin/businesses/:id/deletion-request`, `PATCH /admin/deletion-requests/:id/review`, `POST /admin/deletion-requests/:id/execute` | Registry workflow + tenant/external cleanup; use the business's persisted target snapshot, not current defaults. |
| Register/verify domain | `POST /admin/businesses/:id/domains`, `POST /admin/businesses/:id/domains/:domain/verify`; list uses `GET` | Registry routing authority + tenant mirror + external DNS verification. Preserve current write/repair order. |

### Separate Super Admin modules

| UI page/component | API operations | Storage ownership |
|---|---|---|
| `platform-admin/channels/page.tsx` | Channel entitlement list/update, platform plan limits, per-business communication allowance, usage, business queue retry | Plan/entitlement/allowance policy and monthly summaries are Registry-side. Allowance subtraction reads tenant quota counters and therefore needs target-aware access. Retry changes central queue plus tenant Outbox via the communication service. |
| `platform-admin/communication-inventory/page.tsx` | Inventory list, provider/account create/update, global channel routes, per-tenant provider routes, inventory movements | Provider accounts, global routes, per-business route configuration, inventory ledger and reservations are platform/Registry-owned. Per-business route records remain keyed by logical tenant ID; do not confuse that with tenant operational DB placement. |
| `platform-admin/communication-queue/page.tsx` | Central queue search, tenant queue detail, retry, reconcile | Central queue/lease/provider reconciliation is Registry-side. Outbox detail and retry are tenant-side and must use the target resolver + explicit tenant filters. |
| `platform-admin/retention/page.tsx` | Read/update retention policies | Registry policy only. Scheduled cleanup executes separately against each tenant target. |
| `PlatformAdminContent.tsx` | Read/update marketing/legal content, upload platform media, list/send platform messages, load businesses for audience selection | Platform content/media and platform messages are not business tenant data. Owner/business recipient identity comes from Registry. Do not store platform media in a tenant DB or apply business media deletion rules to it. |

### Account and business-owner dashboard — `AccountDashboard.tsx`

The account UI calls account access/session, notification list/read, consent read/write, owner business creation, management-link creation/association, subscription cancellation, deletion request and logout endpoints. These are Registry/platform identity and lifecycle operations. Owner business creation submits only name, slug, storefront language and optional WhatsApp number; the backend must derive the default storage mode/target. The account UI must never accept or forward customer-selected storage placement.

### Tenant-facing frontend boundary

- `manageApi.ts` routes seller panel calls through `/api/manage/:token/:path`, uses `no-store`, and treats the token as an access capability only. Backend authorization must resolve the logical tenant before target resolution.
- Storefront `api.ts` resolves a slug or host-based API context. Host-based requests depend on trusted middleware/proxy headers and Registry domain resolution; browser proxy and SSR header behavior still require E2E verification.
- The catch-all Next API proxy forwards `x-forwarded-host` but not `x-original-host`. Do not assume custom-domain SSR and browser API resolve identically. Confirm the trusted-header chain end-to-end before cutover.
- The seller panels previously inventoried (Business, Calendar, Design, Gallery, Hours, Legal, Leads, Products, Push, Reviews, Waitlist, Google Calendar, communication settings and dashboard) call tenant-facing manage APIs. Their backend route families mostly use `withTenant`; continue to use logical tenant IDs and the shared resolver, not storage IDs supplied by the browser.

## Injected database-client and object-storage contract — additional security cross-check — 2026-12-27

- `tenant.ts` uses the central Registry pool only to resolve a logical tenant by slug, verified host/domain or management-token/session authorization. This is an intentional pre-storage identity boundary. A failed lookup returns not-found; it must not fall back to a physical database chosen by the request.
- `appointmentAvailability.loadBusyMinuteRanges` accepts an injected `pg.PoolClient` and reads appointments/blocks without explicit tenant predicates. The inspected appointment/public route callsites supply a client from `withTenant`; in current code, RLS + transaction-local context is the isolation boundary. For Shared defense in depth, add tenant predicates to both SELECT branches and keep tests proving callers cannot pass an unscoped client.
- `CRM_LEADS_LIST_SQL` similarly omits explicit tenant predicates on leads and its nested lead_items/lead_notes subqueries. It is used with a tenant-bound DB client in the seller CRM flow, so its safety depends on all three tables having correct FORCE RLS policies. Normalize to explicit tenant predicates and tenant-aware joins where feasible; test parent/child cross-tenant attempts.
- `recordBusinessActivity` accepts an injected client and derives tenant ID from `app.current_tenant_id()`; its documented contract requires the same `withTenant` transaction as the business state change. Preserve this atomicity and tenant-scoped idempotency key when changing the resolver.
- `storage.ts` is object storage (S3-compatible or local disk), not PostgreSQL placement. Keys are designed as `<tenant_id>/<asset_id>...` and the tenant schema has a key-prefix check. The storage adapter itself accepts arbitrary keys; authorization and tenant-prefix validation must therefore happen at every read/delete callsite. A DB move does not move object bytes. Keep external object storage in the tenant-move manifest and validate all variants before deleting or copying them.
- The S3 adapter checks per-object errors returned by a bulk delete and throws on partial deletion. Preserve this so deletion remains retryable. Local-disk path traversal is guarded by resolving the path under the configured root.
- The current `withTenant` implementation is a strong positive foundation: it starts a transaction before setting `app.current_tenant` locally, sets a statement timeout locally, and commits/rolls back before releasing the pooled client. Do not weaken this to a session-scoped setting in the future resolver.

### Remaining security verification

The source-level cross-check does not establish actual role attributes, grants, RLS enforcement on a live database, trusted proxy-header behavior, or the correctness of all frontend states. Those remain explicit isolated-environment test gates. No application code, tests, database, migrations, external storage or deployment were changed or executed in this review.


## API bootstrap, host resolution and webhook trust boundary — security source review — 2026-12-27

A read of `backend/src/server.ts`, `tenant.ts` and the webhook route implementations closes another part of the API/security inventory:

### API registration and middleware

- `server.ts` registers public storefront routes twice: slug-based `/api/biz/:slug` with `resolveBySlug`, and host-based `/api/site` with `resolveByHost`. Seller routes are under `/api/manage/:token`; Super Admin under `/api/admin`; account/auth under `/api/auth`; Google Calendar callback, platform content and webhooks are separate route families. The common resolver must remain the only route to tenant operational storage.
- Fastify is configured with `trustProxy: true`. Host resolution in `tenant.ts` reads `x-original-host`, then `x-forwarded-host`, then `host`. The Next API proxy forwards `x-forwarded-host` but not `x-original-host`. This chain depends on ingress/proxy behavior; it is not safe to assume forwarded headers are trustworthy merely because they are present.
- Required security work: establish which ingress is trusted, ensure it strips/replaces client-supplied forwarded host/IP headers, configure Fastify's trusted proxy boundary instead of trusting arbitrary hops where feasible, and test direct-backend requests with spoofed `Host`, `X-Forwarded-Host`, `X-Original-Host` and `X-Forwarded-For`. Confirm SSR and browser proxy select the same verified domain/tenant.
- Global API rate limiting is 120 requests/minute. Auth endpoints apply tighter per-route limits. The public media route disables per-IP rate limiting because Next image optimization centralizes requests; preserve that product requirement while ensuring the CDN/object layer has suitable abuse controls. CORS defaults to disabled unless `CORS_ORIGINS` is configured.
- Server request logging redacts management tokens, Brevo webhook URL tokens and several customer capability tokens. Preserve this redaction and add any new credential-bearing route formats to the redactor.

### Webhook and internal worker trust

- Brevo webhook: token is compared in constant time; callback updates platform message recipient status in Registry only. It is not a tenant database route. URL token redaction is already present in server logging.
- Vibrate webhook: validates HMAC over the raw request bytes, requires a timestamp within five minutes, uses constant-time comparison, validates event/header/message-ID consistency, ignores signed test events, and resolves provider run ID through the central Registry queue. Ambiguous/non-unique run IDs are rejected as unresolved; provider event/refund writes delegate to tenant-aware communication services. Preserve retry responses when the central mirror or tenant update is not ready.
- Internal communication recovery routes (`/internal/communication/worker`, `relay-sweep`, `relay-wakeups`) use a bearer recovery token with constant-time comparison. They invoke central worker/relay functions; they are not customer-facing tenant routes. Keep the token secret out of logs and browser configuration, and retain the separate worker/relay operation semantics.
- Google Calendar callback is a separate external OAuth callback, but the OAuth state is signed and bound to the logical tenant; callback consumes the tenant's pending state through `withTenant`. The callback must continue to use the tenant resolver after server placement changes.

### Public media route boundary

- `GET /media/:tenantId/:file` is intentionally public for storefront images and does not resolve a tenant through Registry. It validates tenant UUID and strict filename patterns, then constructs the object key from that path tenant ID; the caller cannot supply an arbitrary path or object key. This is public media, not a private tenant API.
- Product/gallery upload creates tenant-prefixed keys from the already-resolved request tenant and writes matching tenant metadata inside `withTenant`. Keep the DB storage-key prefix check and add a negative test that one tenant's seller API cannot register/delete another tenant's media key. Public image retrieval is expected to remain unauthenticated; do not accidentally expose private CRM/customer files through this route.

### Classification

This review confirms the Registry/tenant boundary for the webhook and internal recovery flows at source level. The forwarded-header trust chain remains an explicit security gate; no request-spoofing, live proxy, signature, rate-limit or OAuth callback tests were run in this documentation pass. No code, configuration, secrets, database or deployment was changed.


## Full backend PostgreSQL connection-constructor inventory — 2026-12-27

A branch-level source pass enumerated all files in `backend/src`, `backend/src/routes` and `backend/scripts`, then inspected direct `pg.Pool`/`pg.Client` construction, connection strings, and injected `PoolClient` use. This closes the earlier question about hidden DB constructors outside the already-known route families:

### Runtime constructors found

| File | Connection purpose | Required action |
|---|---|---|
| `src/db.ts` | Registry pool + tenant pool cache | Core resolver change: server/target lookup, pool key by server+DB, local tenant context |
| `src/routes/admin.ts` | Registry clients + privileged direct tenant clients + provisioning/drop clients | Convert each tenant path to server-aware target access; keep Registry-only actions central; audit privileged predicates |
| `src/provisioning.ts` | Owner signup Registry, admin and tenant clients | Shared storage provisioning layer, distinct caller flow, immutable target snapshot |
| `src/routes/auth.ts` | Account/session Registry pool | Remains Registry-only except owner provisioning delegation |
| `src/routes/platformContent.ts` | Platform content pool on APP_DATABASE_URL and platform contact pool on SUPERADMIN_DATABASE_URL | Remains platform/Registry-owned; verify the two connection roles and intended grants |
| `src/routes/brevoWebhook.ts` | Registry pool for platform message recipient delivery status | Remains Registry-only |
| `src/communicationRunner.ts` | Registry pool for central due-work checks | Remains Registry-only; tenant Outbox work stays in communicationQueue/withTenant |

### Script constructors found

- Tenant-target/single-server clients: `cleanup-expired-crm.ts`, `backfill-customer-pii-indexes.ts`, `grant-lead-delete.ts`, `migrate-tenant-schemas.ts`, `migrate-tenants-to-databases.ts`. Their individual behavior and Shared conversion requirements are recorded in the Background maintenance section above.
- Registry-only clients: `bootstrap-superadmin.ts`, `issue-token.ts`, `migrate-platform-registry.ts`. Keep these on the Registry connection. Registry migration runner uses the privileged connection only after validating it targets the same host/port and database as the Registry URL.
- `generate-web-push-keys.ts` has no PostgreSQL connection.
- `sync-google-calendar.ts`, `process-communication-relay.ts` and `process-push-outbox.ts` do not create their own tenant clients; they enumerate or invoke shared services that use the common resolver.

### Injected-client helpers and classification

- `communicationInventory.ts` receives a `PoolClient`; its caller is the Super Admin inventory route and the client is Registry-side. It is platform inventory, not tenant DB inventory.
- `appointmentAvailability.ts`, `businessActivity.ts`, `appointmentReminderScheduling.ts`, `pushService.ts`, `googleCalendarService.ts`, `communicationQueue.ts` and `communicationOutbox.ts` receive/invoke tenant-bound clients through `withTenant` for tenant-owned work; central coordination queries are explicitly routed through Registry helpers.
- `tenant.ts` uses the Registry pool for slug/domain/token resolution only. It must not be converted into a physical-target selector based on request input.
- Other top-level service helpers in the inspected source do not construct their own PostgreSQL pools/clients; they are pure logic, crypto, media processing/storage adapters, or use an injected client.

This is a source-constructor inventory, not proof that every SQL statement is correct. The remaining query-by-query security work is tracked separately: explicit tenant predicates, RLS catalog verification, privileged-role bypass behavior, and two-tenant integration tests. No source code, tests, database, migration or deployment was changed or executed by this inventory.


## 2026-12-27 — External review reconciliation and mandatory execution order

This section reconciles the independent Gemini review against the branch source and the existing audit. It is a planning/documentation update only; no application code, SQL migration, database, credentials, workflow or deployment was changed.

### A. Findings verified against this branch

| Topic | Verified source fact | Classification / required handling |
|---|---|---|
| Registry additive SQL proposal | `docs/sql/registry_storage_additive.proposal.sql` adds nullable server/mode columns but intentionally leaves the legacy UNIQUE(database_name) and `biz_*` CHECK intact. Its comments explicitly say it does not enable Shared. | It is a compatibility sketch only, not a valid Shared-enabling migration. Marked DO NOT EXECUTE as a Shared solution. Replace with a separately designed and reviewed Registry DDL contract before implementation. |
| Scaffolding | `storageTarget.ts`, `storageMapping.ts`, and `storageProvisioningPlan.ts` are pure helpers; live resolver, provisioning, Registry readers and pools do not call them. | Not a feature and not evidence of partial runtime support. Keep as isolated design scaffolding until Phase 1 integrates or deliberately removes/reworks it. |
| Pool limits | Current `db.ts`: Registry pool max=10; tenant pool max=2 each; cache cap=100 tenant pools with idle LRU eviction. | The theoretical configured tenant-pool ceiling is up to 200 tenant connections across cached pools, plus up to 10 Registry connections, before considering any other direct pg clients/process replicas. This is a configuration ceiling, not observed usage or a safe capacity guarantee. Shared DB tenants should reuse one physical pool per (server,database), not create one pool per logical tenant. |
| Pool identity | Current runtime cache key is database name only. | Multi-server target must key by stable server ID + physical database name. Eviction must close only idle pools and must account for in-flight leases. |
| Tenant context | Current `withTenant` begins a transaction and sets `app.current_tenant` and statement_timeout using `set_config(..., true)`, then commits/rolls back before releasing the client. | Preserve transaction-local context. Any future transaction-pooling proxy must be tested to ensure the entire transaction remains on one backend connection and no session-scoped tenant state is relied upon. No claim is made that a pooler is currently deployed. |
| Migration concurrency | Registry migration runner has an advisory lock and separate migration ledger. Direct inspection of `backend/src/tenantMigrations.ts` found a per-database version ledger but no advisory lock around the tenant migration application path. Therefore concurrent tenant-schema migration runs against the same physical database are not currently proven serialized; add a database-scoped advisory lock (or equivalent serialization) before Shared target migrations can be considered safe. | Shared target readiness must be explicit: physical target lifecycle, applied schema version, migration lock, migration runner compatibility and postflight all pass before tenant assignment/provisioning. Schema migration runs once per physical target; tenant initialization remains per logical tenant. |
| External deletion effects | Existing deletion uses a durable media manifest and retryable workflow, but Google OAuth revocation and object deletion are external effects outside the DB transaction. | Specify compensating/recovery actions, durable step state, idempotent retries and a retained Registry tombstone. Do not describe this as a full rollback or restoration of already deleted external objects. |
| Environment boundary | Existing docs prohibit production changes and require isolated test credentials, but detailed operational guardrails were not yet consolidated. | Add mandatory environment identity checks, separate credentials/secrets, network/access separation where available, explicit target allowlists, and migration preflight that prints/validates environment + server + database before any destructive or schema operation. |

### B. Separate current Dedicated risks from Shared-only blockers

**Risks that already exist in the current Dedicated deployment and should be addressed independently of Shared:**
- Privileged/admin PostgreSQL role may bypass RLS; actual role attributes and grants have not been queried in an isolated environment. Treat as unverified, not as a proven bypass. Explicit tenant predicates are required for privileged tenant-data queries.
- Deletion Outbox reservation preflight currently lacks a tenant predicate. In Dedicated this can create false blocking if unexpected cross-tenant rows exist; in Shared it becomes a cross-tenant correctness/isolation issue.
- Deletion media manifest currently selects keys without tenant predicate. Dedicated's one-business-per-DB assumption limits current exposure; Shared makes cross-tenant deletion a critical blocker.
- Appointment exclusion constraint lacks tenant equality. In Dedicated it is effectively scoped by physical DB; in Shared one tenant can block another tenant's slot.
- Registry/Tenant business status and domain dual-writes can diverge on partial failure.
- Business list/overview INNER JOIN can hide businesses with missing mappings from normal management views.
- Self-reschedule token lifecycle bug: revoked_at is not cleared when a new token expiry is written.
- RLS postflight omits 11 tenant tables and existing postflight checks do not fully verify policy predicates, commands, WITH CHECK and grants.

**Blockers introduced or made materially more severe by Shared/multi-server:**
- Registry schema must allow multiple tenants to map to one Shared physical target while preserving Dedicated exclusivity.
- All tenant queries, constraints, unique indexes, foreign keys, triggers, backfills, cleanup and media manifests must be tenant-safe within one physical DB.
- Pool identity and server-specific credentials/connection limits must be resolved by target.
- Schema migrations and readiness must be once per physical target; initialization/backfills and maintenance remain per tenant.
- Deletion must purge only the selected tenant in Shared and must never drop a Shared database.
- Workers must enumerate logical tenants without repeating physical schema operations.

### C. Required implementation sequence — gates, not a flat feature list

**Phase 0 — current-system safety gate (before Shared implementation):**
1. [x] Fix tenant predicates in deletion reservation checks and media manifest; validate media-key tenant prefix before object deletion. Completed in `backend/src/routes/admin.ts` with `backend/src/tenantStorageKeys.ts` and `backend/tests/tenantStorageKeys.test.ts`.
2. [x] Make appointment overlap constraint tenant-aware and verify its exact catalog definition, not just its name. Completed with `tenant-067-appointment-overlap-tenant-scope.sql`, `btree_gist`, exact postflight validation and cross-tenant negative tests.
3. Inspect actual DB roles/grants in an isolated environment; explicitly classify every admin connection as RLS-bypassing or not and add explicit tenant predicates where required.
4. Complete RLS/postflight coverage, including the 11 previously identified tables, and test the actual policies/grants.
5. Fix the reschedule token bug and add failure reconciliation for Registry/Tenant dual writes, plus a recovery view for missing mappings.

Exit gate: code review + tests/negative isolation tests on a disposable database. Do not change production or activate Shared as part of this gate.

**Phase 1 — Registry and physical-target contract:**
- Approve normalized server/target/tenant-assignment schema and constraints. A Shared target can have many tenant assignments; a Dedicated target can have exactly one. Enforce target mode and server/database uniqueness; store no credentials in Registry.
- Define immutable provisioning/deletion/migration operation snapshots and idempotency/lease state.
- Replace the current SQL sketch with a new migration proposal that removes the blocking constraints safely while preserving legacy Dedicated mappings. The old sketch remains explicitly non-executable for Shared.
- Define target lifecycle/readiness and schema-version semantics.

**Phase 2 — isolated Shared pilot:**
- First validate one new test business in one explicitly isolated Shared target, while Registry remains on its current server and production mappings remain untouched.
- Verify creation, tenant routing, read/write isolation, booking overlap, CRM, media, communications, Push, Calendar, admin actions, deletion, cleanup and failure/retry behavior.
- Only after the new Shared business is stable, plan one existing-business move as a separate controlled test with source/target snapshots, backup/restore verification, write freeze or change capture, reconciliation and retained source.
- Do not build a fully automated general migration engine before the pilot demonstrates the exact required semantics. Keep the future engine as a separate phase with its own acceptance criteria.

**Phase 3+ — broaden rollout and automate migration:** only after pilot evidence, capacity limits, observability, rollback/recovery and explicit user approval.

### D. Pooling, capacity and environment controls required before rollout

- Set a global connection budget across all app replicas, Registry pools, tenant pools, admin clients, workers and migration jobs; do not multiply per-process maxima without calculating the total against PostgreSQL/provider limits.
- Add pool acquisition/queue metrics, active/idle/waiting counts, connection errors, target-level connection counts and safe shutdown/eviction behavior.
- Shared tenants on one physical target must share one pool per (server ID, database name). Do not allocate a pool per tenant for a shared DB.
- Set per-target connection caps and reserve headroom for migrations, workers and emergency administration. Evaluate PgBouncer/provider pooling only with an explicit transaction-mode compatibility test; do not assume a pooler is present.
- Readiness requires target enabled, credentials resolvable, connection check, expected physical database identity, schema version current, migration not in progress, required extensions/roles/grants present, and postflight passed.
- Separate test and production secrets/credentials. Test credentials must not have production network/database access. Migration/deletion scripts must require an explicit environment and target allowlist and fail if the resolved host/port/database does not match the approved environment. Never infer environment solely from a branch name.
- Before each operation, log a redacted target identity (environment, server ID, database name, mode, operation ID); never log credentials. Destructive operations require a second confirmation/approval gate and a verified backup reference.

### E. Evidence still required before implementation approval

- Full DDL design and constraint/index/FK/exclusion inventory across all tenant migrations.
- Add and test a database-scoped advisory lock for tenant schema migrations: direct inspection found a per-database migration ledger but no advisory lock around migration application. Also verify schema-version/readiness behavior.
- Isolated catalog evidence for `rolsuper`, `rolbypassrls`, memberships, grants, RLS enabled/forced, and policy definitions.
- Calculated connection budget using actual number of app replicas and worker processes plus provider limits; current pool constants alone do not establish safe capacity.
- Negative tests for cross-tenant reads/writes, appointment overlap, media deletion, queue retry, cleanup, provisioning concurrency, migration concurrency and target misconfiguration.
- Backup/restore drill and evidence that the selected test target is isolated from production.

Status remains: source review and planning only. No runtime, database, production, migration, deployment or merge action was performed by this reconciliation.


## 2026-12-27 — Phase A: Registry contract design closure

### Scope and status

Phase A is the Registry data-contract design, not the runtime resolver or an executable migration. The new proposal is `docs/sql/registry_storage_contract.proposal.sql`. It is intentionally outside `backend/migrations/` and is not registered in the migration runner. The older `registry_storage_additive.proposal.sql` remains a historical sketch and is explicitly not a Shared-enabling migration.

**Phase A status: closed as a Registry contract/design and disposable-CI phase (2026-12-27).** The proposal remains review-only and outside the numbered migration runner; no persistent database has been modified. The expanded PostgreSQL smoke tests passed, including idempotent re-application, grants and lifecycle guards. This does not approve a numbered migration or Runtime cutover.

### Registry entities and ownership

| Entity | Purpose | Important rules |
|---|---|---|
| `app.storage_servers` | Registered PostgreSQL servers | Stable `server_id`; enabled flag; secret-manager/environment reference only; never credentials or connection strings. |
| `app.storage_targets` | One physical database on one server | Unique `(server_id, database_name)`; fixed mode; lifecycle; schema version; migration/readiness markers. |
| `app.tenant_storage_assignments` | Authoritative logical tenant → physical target mapping | Exactly one assignment per tenant; composite FK enforces target mode; new assignments reference an immutable provision operation; moves reference matching source/target snapshots; Dedicated target is exclusive; Shared target can have many tenants. |
| `app.storage_default_policy` | Platform default for new owner self-signups | One policy row; default server + mode; Shared mode must name the designated Shared target. No default row is seeded automatically. |
| `app.storage_operations` | Provision/delete/move/repair operation ledger | Unique idempotency key; immutable source/target snapshots; lease, attempts, status and error state. |
| `business_deletion_requests.storage_operation_id` | Connects a controlled deletion request to its immutable target snapshot | Legacy `database_name` and `storage_keys` remain during compatibility period; the operation ledger becomes the durable target identity. |

### Confirmed contract decisions

1. **Legacy compatibility:** every existing `app.tenant_databases` row is interpreted as Dedicated on server ID `primary`. The proposal backfills a Dedicated target and assignment for each legacy row. It does not rename, move, drop or rewrite any tenant database.
2. **No early cutover:** `app.tenant_databases` and its existing UNIQUE/`biz_*` constraints remain unchanged in this additive design. Old runtime continues using the old mapping. New Shared assignments must not be created or served until Phase B migrates every runtime reader/writer and the cutover is explicitly approved.
3. **Shared vs Dedicated:** multiple assignments may reference one Shared target. A partial unique index permits only one assignment to a Dedicated target. Composite foreign keys prevent an assignment from claiming a mode different from its target.
4. **Multiple Shared targets:** the target catalog can contain several Shared DBs per server. At most one is marked as the server's designated default Shared target. In the MVP, Super Admin chooses Shared + server and the system resolves that designated target; the UI does not ask for a database name.
5. **Creation policy:** Super Admin's explicit choice remains separate from owner self-signup. Self-signup reads the single platform default policy for new businesses only. Changing the default never changes existing assignments. The policy table is deliberately not seeded until an administrator explicitly selects a valid target.
6. **Credentials:** Registry stores a secret reference, not a URL, password, certificate or credential material. Runtime resolves the reference through server-side secret configuration.
7. **Readiness:** a target is eligible only when enabled, in `ready` lifecycle, connected using the configured secret, verified as the expected server/database, at the required schema version, with no migration in progress and all required roles/extensions/grants/postflight checks satisfied. DB constraints alone cannot establish operational readiness; the resolver/provisioner must fail closed.
8. **Operations:** the target snapshot captures environment, server ID, target ID, database name, mode and schema version before side effects. Snapshot identity and idempotency key are immutable; retries continue against the same snapshot and never re-read a changed default. Move operations carry both source and target snapshots.
9. **Deletion:** deletion resolves the persisted assignment, not the current default. Shared cleanup is tenant-only; Dedicated cleanup may drop only the exact DB on the exact server after full preflight. The assignment is retained until required cleanup succeeds; the operation ledger keeps its audit tenant UUID even if the business Registry row is later removed.
10. **Lifecycle and capacity:** target lifecycle states are provisioning/ready/disabled/deleting/error. Capacity policy, connection limits and readiness thresholds are operational settings to be finalized with Phase B pooling and the selected provider limits; the Registry schema does not pretend to know live capacity.

### Backfill and migration order

- The proposal inserts the `primary` server using the non-secret reference `env:APP_DATABASE_URL`, creates one Dedicated target per existing legacy database, then creates matching assignments. Imported server/targets are deliberately disabled/provisioning, not marked ready, until a separate readiness check verifies the secret reference, actual physical server/database identity, schema version and grants.
- It fails closed if an existing assignment disagrees with the legacy mapping; it does not silently overwrite a conflicting assignment.
- It does not create a default policy, alter old mapping constraints, or enable Shared.
- Registry migration **043** is now separately allocated to the Phase 0 business-sync recovery ledger (`043_business_sync_recovery.sql`); it is not the Shared/Dedicated contract. If the storage proposal is approved and converted into a numbered migration, its next available Registry migration number is **044**. The proposal remains outside the production migration runner until explicit approval.
- The review-only proposal is wired into the disposable PostgreSQL Registry smoke workflow (not the production migration runner). The expanded fixture covers first/second apply, legacy backfill, Shared multi-assignment, Dedicated identity/exclusivity, operation-linked provision/move, readiness/default guards, immutable snapshots, ACLs and backup-attested deletion release. The earlier version passed CI; the latest expanded run is pending. No persistent database or Production migration has been run.

### Phase A acceptance matrix

| Test | Expected result |
|---|---|
| Two tenants assigned to one Shared target | Both assignments accepted. |
| Two tenants assigned to one Dedicated target | Second assignment rejected; the tenant-derived database identity trigger and partial unique index both protect exclusivity. |
| Same database name on two different servers | Allowed; target identity is server + database. |
| Duplicate database name on same server | Rejected. |
| Assignment mode differs from target mode | Rejected by composite FK. |
| Dedicated target uses a Shared naming pattern, or vice versa | Rejected by mode/name CHECK. |
| Two default Shared targets on one server | Second designation rejected. |
| Default Shared target belongs to a different server than policy | Rejected by composite FK. |
| Delete a business while assignment remains | Restricted. A SECURITY DEFINER release function removes the assignment only after a matching delete operation succeeds and an approved, backup-attested deletion request matches the snapshot. |
| Update operation target/source snapshot or idempotency key | Rejected by immutability trigger. |
| Disabled/unready target selected for assignment or default policy | Database trigger rejects; target must be on an enabled server and be ready with schema version + readiness timestamp. Runtime still must perform live credential/identity/schema/extension/postflight checks. |
| Owner signup while no default policy exists | Fails closed; it must not guess a target or fall back to legacy Dedicated. |

### Remaining Phase A review gates

- [x] Technical review of the least-privilege GRANT matrix: Runtime receives read-only routing metadata and column-only server identity/enabled access (never secret_reference); Super Admin receives control-plane SELECT/INSERT/UPDATE but no DELETE; only the infrastructure owner can run the controlled assignment-release function. The disposable ACL fixture checks positive and negative privileges.
- [x] Database guards enforce enabled/ready assignment, designated Shared default, tenant-derived Dedicated DB identity, immutable provision/move snapshots, and backup-attested deletion release. Row-level locks serialize assignment/default validation against concurrent target/server changes.
- [x] Reviewed the expanded disposable PostgreSQL run and logs; all eight PR #168 workflows passed at commit `880f4766da70d5614933d51ce439399a705874d0`.
- The exact compatibility/cutover sequence for legacy `tenant_databases` belongs to Phase B; do not remove its constraints in Phase A.
- CI negative tests are in `backend/tests/fixtures/registry-storage-contract-assertions.sql` and are executed by `.github/workflows/platform-registry-migration.yml`.

**Phase A conclusion: CLOSED for contract/design/CI.** The logical Registry contract, lifecycle/authorization guards, least-privilege GRANT review and disposable acceptance matrix are complete. All eight PR #168 workflows passed at commit `880f4766da70d5614933d51ce439399a705874d0`. The proposal remains unnumbered and has not been applied to a persistent database; Runtime routing remains unchanged. This is not Production migration approval.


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
- יעד אינו יכול להיכנס ל־`ready` ללא `readiness_verified_at` ו־`schema_version`; יעד חדש/לא מאומת נשאר `provisioning` או `disabled`.
- זהות פיזית של `storage_servers.server_id` ושל `storage_targets.(target_id, server_id, database_name, storage_mode)` אינה ניתנת לשינוי במקום. מעבר שרת/DB יוצר יעד חדש ומשנה שיוך דרך Operation מתועד; הוא לא משנה בדיעבד את זהות היעד הישן.
- `storage_operations` ניתן לקריאה/הוספה/עדכון מצב על ידי Super Admin, אך לא למחיקה. ה־trigger מונע שינוי של סוג הפעולה, tenant, מפתח idempotency ותמונות מקור/יעד.
- בדיקות ה־CI בודקות גם הרשאות חיוביות ושליליות וגם ניסיון לשנות זהות של יעד. הן עדיין בדיקות Disposable בלבד.
- ה־fixture מנקה בסיום את המיפוי הישן והנתונים הזמניים שיצר, כדי שלא יפריעו ל־integration tests מאוחרים יותר שמריצים workers על `app.tenant_databases`.

סטטוס סגירה:
- [x] טבלאות Registry, קשרים ואילוצי Shared/Dedicated.
- [x] Backfill שמרני: Dedicated על `primary`, במצב disabled/provisioning, ללא שינוי DB קיים.
- [x] ברירת מחדל ל־signup אינה נוצרת אוטומטית; נדרשת קביעת מדיניות מפורשת.
- [x] הרשאות Runtime / Super Admin / provisioning מופרדות.
- [x] זהות שרת ויעד פיזי מוגנת משינוי במקום; שיוך חדש דורש Operation תואם, ומעבר דורש Snapshot מקור/יעד תואם.
- [x] שיוך חדש ו־default policy דורשים שרת enabled ויעד ready; אי אפשר לבטל את ה־default הפעיל בלי להעביר קודם את המדיניות.
- [x] שחרור שיוך במחיקה דורש Operation delete שהצליח ובקשת מחיקה מאושרת עם אישור גיבוי.
- [x] בדיקות CI ייעודיות ל־ACL ולזהות נוספו ל־fixture.
- [x] גרסת CI קודמת עברה ב־PR #168 (commit `44d16b9155a62f8da22585852a896041627056af`).
- [ ] גרסת CI מורחבת אחרונה לאחר הוספת Operations, move, readiness ו־deletion-release עדיין בהרצה/בדיקה.
- [x] בוצע review טכני של מטריצת ה־GRANTs וה־triggers; נותרה הרצת CI מורחבת לפני סגירת השלב.
- [x] Migration 043 שייך בנפרד ליומן התאוששות Registry של שלב 0; חוזה האחסון נשאר Proposal. אם יאושר כמיגרציה ממוספרת, המספר הבא יהיה 044.

**Phase A סגור מבחינת חוזה Registry, בדיקה טכנית ו־CI Disposable.** כל שמונת ה־workflows עברו. החוזה נשאר Proposal בלבד, לא מיגרציה ולא שינוי Runtime; אין בכך אישור Production. אין להפעיל Runtime Resolver ואין להריץ את הקובץ על Registry מתמשך.


### Phase 0 progress — deletion preflight and media manifest (2026-12-27)
- Completed: `communication_outbox` reservation preflight now filters by `tenant_id`; `media_assets` manifest query now filters by `tenant_id`.
- Completed: deletion requires a tenant ID and verifies the exact expected `biz_<tenant UUID prefix>` database name before connecting to it or revoking Google OAuth.
- Completed: persisted and newly collected media keys are validated against the deleting tenant and the only persisted key formats served by the API (`<tenant>/<asset UUID>.jpg` and `.og.jpg`). The full manifest is checked before OAuth revocation and again immediately before object deletion.
- Tests: `backend/tests/tenantStorageKeys.test.ts`; latest PR #168 CI at commit `fb4639d4cd768eec300bca3965ec68bfcaac60a5` passed Backend build, Validate, Platform Registry smoke and Business provisioning/deletion integration.
- Remaining Phase 0 items are not yet closed; proceed next to the tenant-aware appointment overlap constraint.


### Phase 0 progress — appointment overlap isolation (2026-12-27)
- Completed: fresh tenant schema now creates `btree_gist` and defines `appointments_no_reserved_overlap` over `(tenant_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&)` for `status = 'reserved'`.
- Completed: tenant migration `tenant-067-appointment-overlap-tenant-scope.sql` repairs existing Dedicated databases and makes the constraint tenant-aware for future Shared databases. It is idempotent and does not rebuild the GiST index when the correct definition is already present.
- Completed: migration postflight checks the actual `pg_get_constraintdef` output and verifies `btree_gist`; it no longer accepts a constraint merely because the name exists.
- Tests: Disposable PostgreSQL confirms same-time reservations across two tenants are allowed, same-tenant overlap is rejected, adjacent half-open intervals are accepted, cancelled appointments do not block, and re-running the migration is safe. Fresh provisioning ledger includes migrations 066 and 067.
- CI at commit `202de461a5938f69dc377d690b50c4cd9c32a853`: Backend build, Validate, Registry smoke, Tenant Web Push/schema smoke, appointment-buffer smoke and Business provisioning/deletion integration all passed.
- Remaining Phase 0 items: DB role/grant/RLS verification, complete RLS postflight, reschedule token lifecycle, and Registry/Tenant dual-write reconciliation/recovery visibility.


### Phase 0 progress — database role boundaries and privileged query review (2026-12-27)

| Connection | Expected PostgreSQL role | RLS behavior | Approved use |
|---|---|---|---|
| `APP_DATABASE_URL` | `app_runtime` | `NOBYPASSRLS`; no superuser/CREATEDB/CREATEROLE; must not inherit a privileged role | API runtime pools and tenant-aware background scripts. Tenant queries use `withTenant` transaction-local context; cleanup/backfill scripts set tenant context and rely on RLS. |
| `SUPERADMIN_DATABASE_URL` | `app_superadmin` | `BYPASSRLS`; not superuser and no CREATEDB/CREATEROLE | Central Registry and platform administration only. This role is cluster-wide; do not point this URL at a tenant database. |
| `DATABASE_ADMIN_URL` | Separate infrastructure administrator (`postgres` in the current example) | RLS-bypassing: superuser, or BYPASSRLS + CREATEDB + CREATEROLE | Database creation/drop, schema migrations, approved deletion and explicitly privileged admin operations. Never ordinary customer request queries. |

Connection/code inventory:
- `backend/src/db.ts` derives tenant pools from `APP_DATABASE_URL`; `withTenant` sets `app.current_tenant` transaction-locally. Missing tenant mapping fails closed; there is no Registry fallback for tenant data.
- `cleanup-expired-crm.ts` and `backfill-customer-pii-indexes.ts` use `APP_DATABASE_URL`/`app_runtime`. They set tenant context and use RLS; cleanup DELETEs and PII-index writes also include explicit tenant predicates where mutating rows.
- `SUPERADMIN_DATABASE_URL` in `admin.ts`, `auth.ts`, `platformContent.ts`, `issue-token.ts` and platform messaging/token flows is used for Registry tables, not tenant operational tables.
- `DATABASE_ADMIN_URL` in `provisioning.ts` creates the Dedicated DB, applies schema/migrations and seeds the single tenant; `migrate-tenant-schemas.ts` is DDL/catalog postflight; `grant-lead-delete.ts` is grants-only; `migrate-tenants-to-databases.ts` is a legacy one-time copy and filters copied rows by `tenant_id`.
- `admin.ts` privileged tenant reads now explicitly filter `communication_outbox` by `tenant_id` in list/detail queries, deletion reservation preflight and media manifest. Google Calendar reads and tenant writes also filter by tenant. The domain collision lookup by `domain` is intentionally global because domain uniqueness is platform-wide; it returns only the conflicting tenant ID and no customer data.
- `tenantRlsPostflight.ts` now fails closed if `app_runtime` is superuser/BYPASSRLS/CREATEDB/CREATEROLE or inherits a privileged role; requires `app_superadmin` to be BYPASSRLS-only; checks the migration connection is a separate infrastructure admin; and verifies key table/column grants.
- `npm run audit:db-roles` is a read-only audit of the three configured URLs. It prints role/database flags only, never connection strings or passwords. Disposable CI uses separate roles and passed. **Still required:** run this command in the actual Railway environment with the real three URLs before Phase B; no Production secrets or databases were accessed from this review.
- Latest CI commit `84454ca608e6f3170fd081452762e02d536aa4a2`: Database role boundary smoke, Backend build, Validate, Registry smoke, Tenant Web Push/schema smoke, appointment-buffer smoke, CRM PostgreSQL integration and Business provisioning/deletion integration all passed.


### Phase 0 progress — complete tenant RLS coverage (2026-12-27)
- The explicit `rlsExpectations` list now covers all 34 active tenant tables after the full migration chain. It verifies RLS enabled + FORCE RLS and the expected `tenant_isolation`/`tenant_read` policy for `app_runtime`.
- Added the previously omitted active tables: `lead_customer_search_grams`, `communication_provider_event_ledger`, `communication_monthly_summaries`, `customer_reviews`, `customer_review_reports`, `business_activity_events`, and `business_activity_monthly_summaries`.
- Added a dynamic catalog scan of every `public` table containing a `tenant_id` column. It fails if RLS/FORCE RLS is missing or if the expected policy is absent. Only documented exceptions are `access_tokens` (no policy and no runtime grant) and `business_domains` (`tenant_read`). This prevents a future tenant table from silently escaping the checklist.
- Postflight also verifies key `app_runtime` and `app_superadmin` table/column grants, including that runtime cannot read `access_tokens`, cannot write `business_domains`, and cannot update business `slug` or `status`.
- Legacy names intentionally excluded: `crm_retention_policy` was dropped; `sms_outbox` was replaced by `communication_outbox`; `customer_sms_settings` was dropped; `push_booking_capabilities`/`push_consents` were renamed to `push_target_link_capabilities`/`push_subscription_targets`; `push_device_consents` was already covered.
- All eight CI workflows passed at commit `1bf44e04b2a03bd95596bce51ef623ef100ddbc3`, including fresh tenant provisioning and RLS postflight.


### Phase 0 progress — customer appointment token lifecycle (2026-12-27)
- The active trigger contract is defined by migration 031: customer/seller rescheduling does not revoke the link; cancellation and service/contact changes do. The postflight now checks the actual trigger and function definition, including that start/end changes are not revocation conditions and cancellation is.
- Customer self-reschedule now updates expiry only for the same tenant, appointment and still-active access row. It never clears `revoked_at`; a token revoked by cancellation or service/contact change must not be revived.
- Integration coverage now verifies direct reschedule, customer self-reschedule, seller reschedule, 90-day expiry extension after the new end time, cancellation revocation, and rejection of a self-reschedule attempt using a revoked token.
- The full provisioning/deletion integration and all eight CI workflows passed at commit `cc212624f9258c9cdf34526681ca9ca7e8fb8b7e`.
- Historical limitation: links already revoked by the older pre-029 trigger are not automatically reactivated. The revocation reason cannot be reconstructed safely; clearing those flags could revive links intentionally revoked after service/contact changes or cancellation. A new-link recovery flow would be a separate product decision.


### Phase A contract hardening — operation and readiness guards (2026-12-27)
- New assignments must reference an immutable `provision` operation whose tenant and target snapshot exactly match the assignment. Assignment changes require a `move` operation whose source snapshot matches the previous target and whose target snapshot matches the new target.
- Legacy backfill is a narrow infrastructure-only exception and remains Dedicated on a disabled server with a provisioning target. It cannot be used by `app_superadmin` to create new assignments.
- The designated Shared default must be ready and on an enabled server. Triggers prevent silently clearing the designation, downgrading its readiness, or disabling the server while it is the active signup default. Row locks serialize these checks.
- A business assignment cannot be released merely by deleting a row. The controlled release function requires a succeeded delete operation with a matching immutable target snapshot and an approved deletion request with backup attestation. The business FK therefore remains protected until cleanup completes.
- The proposal's SQL fixture now tests Shared multi-tenant assignment, Dedicated identity/exclusivity, unready-target rejection, missing-operation rejection, valid move snapshots, default invalidation protection, immutable operation identity, ACLs and backup-attested assignment release.
- Migration `043_business_sync_recovery.sql` is a separate Phase 0 migration, not the Shared/Dedicated contract. The storage proposal remains unnumbered; if approved later, it would be Registry migration 044.


### Phase 0 — shared-tenant integrity and verification (2026-12-27)
- Migration 068 changes provider message ID uniqueness to (tenant_id, provider_name, provider_message_id). Existing same-tenant duplicates must be checked before deployment.
- Migration 069 validates waitlist service UUID arrays against products belonging to the same tenant and kind=service on insert/update. It does not provide a foreign key for subsequent product deletion; deletion and service-kind changes still require review.
- CRM list SQL now explicitly scopes leads, item snapshots and notes to the active tenant. PostgreSQL integration coverage includes foreign-tenant rows.
- Migration 040's fresh-install backfill now groups by tenant_id as well as month and channel. Previously applied migrations are not automatically rerun by the migration ledger; verify existing summaries separately before any Shared rollout.
- Tenant migration runners now serialize on a physical-database advisory lock; a disposable PostgreSQL integration test covers concurrent execution and lock release after failure.
- Registry business synchronization and recovery are tracked separately by migration 043. Recovery is visible in Super Admin; it is not a cross-database atomic transaction.
- CI is being re-run after fixes to failed integration tests. No production migration or merge is authorized by these changes. Phase 0 and Phase A remain open pending verification and remaining review gates; Phase B has not started.

---

### Audit checkpoint — Phase 0 + Phase 1 status (2026-12-27, PR #168 head `6b8ea0220ed1a5c5c0f1de5fa51ae634e44da71c`)

This checkpoint supersedes earlier generic statements that the latest CI was merely "being re-run". It records the actual GitHub Actions results inspected for the current PR head. It is a source/CI review only; it does not certify the live Railway PostgreSQL roles or any persistent database.

#### Current PR / safety boundary
- PR #168 remains open as Draft, targeting `main`; no merge was performed.
- No production database was connected to, inspected, migrated, modified, reset or deleted during this review.
- No production secrets were read. No production SQL or migration was run.
- The Shared/Dedicated Registry contract remains a review proposal at `docs/sql/registry_storage_contract.proposal.sql`, not a numbered migration and not connected to runtime routing.

#### Phase 1 — Registry contract
**Assessment: the defined Registry contract and its disposable PostgreSQL acceptance fixture passed on the current PR head; runtime integration and production activation are intentionally out of scope.**

Verified in the current Platform Registry migration smoke workflow:
- Migration 043 business-sync recovery applied twice successfully; its fixture assertions and least-privilege grants passed.
- The Shared/Dedicated Registry proposal applied twice successfully in disposable PostgreSQL.
- `registry-storage-contract-assertions.sql` passed, including legacy Dedicated backfill, two tenants on one Shared target, Dedicated exclusivity, target/mode identity, operation snapshots, and related Registry guards.
- These are disposable CI results, not evidence that the proposal was applied to any persistent Registry.
- The workflow later failed in a separate end-to-end platform account API integration test, not in the Registry proposal/backfill/contract steps.

**Phase 1 can be considered complete for the agreed Registry contract/design/SQL-fixture scope.** It does not authorize a numbered migration, runtime resolver, deployment, or Production change. The overall PR CI is still red, and the general merge/release gate is not satisfied.

#### Phase 0 — existing risks
**Assessment: substantial fixes and disposable checks are present, but Phase 0 is NOT closed.**

Source and test evidence currently recorded:
- Deletion preflight/media manifest tenant scoping and tenant-specific media-key validation were added.
- Appointment overlap is tenant-scoped in fresh schema and migration 067; the dedicated appointment-overlap PostgreSQL fixture passed.
- DB role audit and RLS postflight code now check role flags, privileged-role membership, RLS/FORCE RLS, policies and selected grants. The dedicated role-boundary smoke workflow passed.
- The RLS expectation list covers 34 active tenant tables and has a dynamic scan for tenant_id tables.
- Customer appointment token lifecycle checks cover reschedule, cancellation and revoked-token behavior.
- Migration 068 scopes provider-message uniqueness by tenant/provider; migration 069 validates waitlist service IDs against same-tenant service products and protects referenced services from deletion or tenant/kind changes.
- CRM list query explicitly scopes leads, item snapshots and notes by active tenant.
- Migration 040 fresh-install summary backfill groups by tenant, and tenant migration execution uses a physical-database advisory lock.
- Migration 043 adds durable Registry/Tenant business-sync recovery visibility, but is not a cross-database atomic transaction.

#### Latest CI on the PR head
Commit: `6b8ea0220ed1a5c5c0f1de5fa51ae634e44da71c`. Ten PR workflows were found: six passed and four failed.

Passed:
- Backend build
- Database role boundary smoke
- Web build and lint
- Tenant appointment buffer migration smoke
- Validate
- Platform account accessibility smoke

Failed:
1. **CRM PostgreSQL integration checks** — `crmLeadsQuery.integration.ts` creates `app.current_tenant_id()` using `AS $ SELECT ... $`; PostgreSQL reports syntax error at or near `$`. This is a test-fixture SQL quoting defect; the function body needs a valid dollar-quote delimiter (for example `$$ ... $$`).
2. **Tenant Web Push migration smoke** — `tenant-push-assertions.sql` inserts a service into `public.products` without its required `name`; the fixture fails its NOT NULL constraint before completing the remaining assertions. Supply a valid fixture name and rerun.
3. **Business provisioning/deletion integration** — the comprehensive `platformAuth.integration.ts` test fails at line 4112 when inserting `communication_outbox` rows because the fixture violates `communication_outbox_channel_metrics_check`. The test data must include values consistent with the current channel-metrics constraint; inspect the exact constraint definition before changing the fixture.
4. **Platform Registry migration smoke** — the Registry proposal, migration 043, idempotence and Registry assertions all passed earlier in this workflow. The workflow later fails in the same `platformAuth.integration.ts` account lifecycle test at the same `communication_outbox_channel_metrics_check` violation noted above. This is the same underlying blocker as item 3, not a second independent Registry-contract failure.

The failing logs also contain expected negative-test errors (for example duplicate-key, immutable-ledger, foreign-tenant waitlist and negative inventory attempts). Those log entries are not themselves failures; the actual failed assertions/steps are the four items above.

#### Mandatory remaining Phase 0 gates
- Fix the three distinct test blockers above (CRM dollar quoting, Push fixture product name, outbox channel-metrics fixture) and rerun all affected workflows until green.
- Re-run the complete Phase 0 PostgreSQL isolation/integration suite after those fixes, not only the individual migration smoke steps.
- Run the read-only `npm run audit:db-roles` against the actual Railway environment using the three configured connection URLs, with the owner executing it and sharing only sanitized role/database results. No credentials or connection strings should be shared. This review did not access Railway secrets or the live database.
- Confirm the production-equivalent role grants and RLS postflight in an approved isolated environment; CI-created roles do not prove the deployed Railway roles are configured correctly.
- Review migration 068's precondition for existing same-tenant duplicate provider message IDs before any deployment. Verify already-applied migration 040 summary data separately; the migration ledger will not replay it automatically.
- Close the waitlist service lifecycle decision explicitly: migration 069 blocks deletion/kind/tenant changes while referenced; confirm the intended user-facing cleanup/replacement behavior.
- Review Registry/Tenant dual-write recovery visibility and operational recovery procedure for migration 043; it is not atomic across databases.
- Resolve the historical revoked-token limitation through a separate explicit product decision if recovery of old links is required; do not revive old tokens automatically.

#### Gate decision
- Phase 1: complete for Registry contract/design and disposable SQL acceptance only; no runtime/production activation.
- Phase 0: open; the latest CI has unresolved failures and the live Railway role audit is outstanding.
- Phase 2 (isolated Shared pilot): not started and must not start until Phase 0 is closed and the Registry/runtime integration plan is separately approved.
- Phase 3 (existing-business move): not started.
- Do not merge to `main`, create/run a production migration, or change the active production storage configuration based on this checkpoint.


---

### Audit checkpoint — CI green, Phase 0 external/data gates remain (2026-12-27, PR #168 head `f651eb37af98efaed636256a760af942c57a0392`)

This checkpoint supersedes the older checkpoint above for current CI status. It does not certify live Railway role configuration or existing persistent tenant data.

#### Current CI
All 10 PR workflows completed successfully on commit `f651eb37af98efaed636256a760af942c57a0392`:
- Backend build
- Web build and lint
- Validate
- Database role boundary smoke
- Platform Registry migration smoke
- Platform account accessibility smoke
- Business provisioning and deletion integration
- CRM PostgreSQL integration
- Tenant Web Push migration smoke
- Tenant appointment buffer migration smoke

The two previously failing lifecycle workflows now pass. The latest test-only change gives each injected request in the long platform lifecycle integration test a distinct synthetic remote address. This avoids unrelated integration assertions consuming the same per-IP quota. It does not change the server's production rate-limit policy or appointment logic.

The separate manual tenant-communication migration workflow was also observed on the push event and reported failure, but its job result did not expose a failing step. It is not one of the ten PR validation workflows and must be inspected separately before treating that migration workflow as green. No migration was run against a persistent or production database.

#### Phase 1 / Registry
**Closed for the agreed contract, design, technical review and disposable PostgreSQL acceptance scope.** The Registry contract remains an unnumbered proposal. No runtime resolver, persistent Registry migration or production activation is authorized. Later Phase B work must include actual API/lifecycle tests against the selected isolated Shared target; that is validation of integration, not a reason to reopen the already accepted logical contract unless evidence contradicts it.

#### Phase 0
**Still open.** Source fixes and disposable CI evidence are substantial, but the following gates require external evidence or an explicit product decision:
1. Actual Railway role audit: run `npm run audit:db-roles` in the intended Railway environment using the configured APP_DATABASE_URL, SUPERADMIN_DATABASE_URL and DATABASE_ADMIN_URL. The command is read-only and prints role/database flags, not secrets. Do not paste URLs, passwords or environment dumps. Share only its sanitized output.
2. Existing-data preflight for migration 068: check duplicate `(tenant_id, provider_name, provider_message_id)` groups in every existing tenant database before applying the migration.
3. Existing-data validation for migration 040: compare existing `communication_monthly_summaries` with aggregates from `communication_outbox`; the migration ledger will not replay the corrected fresh-install backfill automatically.
4. Waitlist/service lifecycle decision for migration 069: currently referenced services are protected from deletion or kind/tenant changes. Define the intended seller-facing cleanup/replacement flow before declaring this product edge closed.
5. Migration 043 operational recovery runbook: document who retries a failed Registry/Tenant sync, how to inspect both copies, how idempotency is preserved, and how unresolved cases are escalated. The two databases are not one atomic transaction.
6. Historical revoked-token limitation: no automatic revival is safe. Decide whether a new-link recovery flow is required; otherwise record the limitation as accepted for the pilot.

The code-side RLS postflight and role-boundary smoke are green, including the dynamic tenant_id-table scan and expected FORCE RLS/policy checks. This is not a substitute for checking the actual Railway roles and grants.

#### Phase B gate
Do not start the isolated Shared pilot until the Phase 0 gates above have either passed or been explicitly dispositioned. Phase A/Phase 1 contract work is complete at its agreed scope. Phase B will require an executable test plan covering two-business isolation, same-business appointment conflicts, CRM, waitlist, messages/Outbox, Push, Calendar, business profile/service lifecycle, provisioning failure cleanup and tenant-scoped deletion. Existing Dedicated production tenants remain untouched.

#### Safety boundary
PR #168 remains Draft and unmerged. No production DB was accessed, migrated, reset, deleted or modified. No production deployment or storage switch was performed.


#### Read-only data preflight prepared
- Added `docs/sql/phase0_existing_tenant_preflight.sql`. Run it separately against each existing tenant database in DBeaver. It reports (1) duplicate provider message IDs relevant to migration 068, (2) differences between existing monthly summaries and the corrected migration-040 source aggregate, and (3) waitlist entries still referencing services protected by migration 069.
- The script is SELECT-only and contains no DDL/DML. Empty result sets for the first two queries mean no duplicate-key blockers and no summary drift according to the migration's source calculation. The third query is an inventory, not an error: each returned service needs a product decision before hard deletion/kind change.
- The actual data results are still required; source code cannot establish the contents of existing databases.


---

### Audit checkpoint — secondary PostgreSQL target clarified; CI workflow structure corrected (2026-12-27)

- Environment clarification: the candidate test target is a second database in the same Railway PostgreSQL project/service, not a second PostgreSQL server. It can support a logically separate Shared pilot after its identity and data are inspected, but it does not prove multi-server routing, separate compute capacity, or independent failure isolation. No connection, inspection query, reset, restore or migration was performed.
- Source confirmation: `backend/src/db.ts` still resolves each tenant only through `app.tenant_databases.database_name`, derives the expected `biz_<tenant-id>` database name, and builds tenant connection URLs from the single `APP_DATABASE_URL`. Runtime routing is therefore Dedicated-only and single-server today.
- Recovery source review: `backend/src/businessSync.ts` records durable Registry-side operations with a 15-minute lease and retryable `needs_attention` state. The Super Admin recovery endpoint can replay status, profile and domain synchronization against the tenant database resolved by the current Dedicated-only lookup. This is useful recovery infrastructure, but it is not a cross-database atomic transaction and it cannot yet resolve Shared or alternate-server targets. The operational runbook must state the exact manual inspection, retry, duplicate-prevention and escalation sequence before Phase 0 is closed.
- Workflow source review found duplicate `env` and `run` keys inside the same step in `.github/workflows/tenant-communication-migration.yml`. The assertion for encrypted appointment customer-name storage was separated into its own named step in commit `85cd8caec9031e7111c6c9f51752eeaa589b9fef`. The push-triggered run for that commit still reports failure, while the GitHub jobs endpoint returns no jobs; therefore the workflow is **not certified green** and its failure reason remains unverified. Do not infer that the YAML correction alone resolved the workflow.
- The ten PR validation workflows were green on the preceding code/docs head `915c04ce072e509320464c67ded95fb78e63a9a2`. No PR-event workflow results were returned for the subsequent workflow-only commit, so the new head still needs CI evidence.
- Scope remains unchanged: no production connection or database action, no migration, no reset, no deployment, no merge, and no Shared routing activation. Full application-flow audit remains in progress; do not start Phase B yet.


### Audit checkpoint — provisioning and Registry recovery path review (2026-12-27)

#### Current source behavior confirmed

- Owner self-signup enters through `POST /api/auth/business` and calls `provisionBusinessForOwner` in `backend/src/provisioning.ts`. The function creates a suspended Registry business, creates a dedicated `biz_<tenant-id>` database through the single `DATABASE_ADMIN_URL`, applies the complete tenant schema and per-database migration chain, inserts the tenant business and Push defaults, then writes the tenant mapping, owner, permanent management token, subscription and audit record before activation.
- Super Admin creation enters through `POST /api/admin/businesses` in `backend/src/routes/admin.ts`. It independently repeats the same dedicated-database creation, schema/migration, tenant-row initialization, token and Registry-mapping pattern. The two caller workflows correctly have different surrounding policy, but their physical storage provisioning code is duplicated today. The future implementation should share a storage-target/provisioning service while retaining the separate owner and Super Admin authorization, ownership, subscription, audit and activation steps.
- Both current provisioning paths derive the database name from the tenant UUID and connect through one configured PostgreSQL admin URL. Both use compensating cleanup across Registry and tenant DBs; they are not a single atomic transaction. Their cleanup currently assumes a newly created Dedicated database and may issue `DROP DATABASE`. That cleanup must be mode-aware before Shared is enabled: Shared rollback must delete only rows/resources owned by the new tenant and must never drop the shared database.
- `backend/scripts/migrate-tenants-to-databases.ts` is a legacy one-time migration path that creates a dedicated database per unmapped business, copies a fixed list of Registry tables, and writes a `tenant_id → database_name` mapping. It is not a general storage-placement/move engine and must not be used as a Shared or multi-server migration tool.
- `backend/src/tenantMigrations.ts` correctly serializes schema migrations with an advisory lock scoped to the physical database and a database-local migration ledger. For Shared, this runner must execute once per physical Shared database; tenant-specific initialization/backfills need a separate tenant-level mechanism. The existing runner's lock is useful but does not provide tenant initialization semantics.
- Migration `043_business_sync_recovery.sql` currently records immutable desired state and a lease for status/profile/domain sync recovery. Its `v_tenant_storage_recovery` view validates database existence through `pg_database` on the Registry PostgreSQL server and expects the legacy `biz_<tenant-id>` name. This is only meaningful under today's single-server Dedicated model. Once storage servers/targets are introduced, recovery inventory must resolve each assignment against its registered server/target and must not query the Registry server's `pg_database` catalog for a database that may live elsewhere.
- The Super Admin recovery retry endpoint currently calls the Dedicated-only `getTenantDatabase` helper and connects via `DATABASE_ADMIN_URL`. Status/profile/domain recovery therefore also needs target-aware resolution before Shared or alternate-server tenants can be safely supported.

#### Consequence for implementation sequencing

1. Do not add a second copy of the current Dedicated code for Shared. First define one server/target resolver and one storage provisioning contract with explicit mode-specific create, initialize, rollback and delete behavior.
2. Keep the two business-creation workflows separate above that service; only the physical storage operations are shared.
3. Update all readers, writers, workers, recovery endpoints, migration runners and maintenance scripts to resolve the persisted assignment. A change limited to `withTenant` or the main API pool is insufficient.
4. Preserve the existing Dedicated path as a compatibility baseline and add Shared behavior behind an explicit admin-controlled policy. Do not change the default or any existing tenant assignment during this implementation phase.

These are source-review findings, not runtime test results. No database was connected, no migration was run, and no production behavior was changed.


#### Follow-up — communication migration workflow structural cleanup (2026-12-27)

- A second inspection found an empty duplicate step named `Verify optional encrypted appointment customer-name storage` left immediately after the actual assertion step. GitHub Actions steps must contain a `run` or `uses` action; the empty duplicate was removed in commit `27d6395b9eb69b1e6502aac95ae6de686a4400a8`.
- The workflow now has the migration/assertion commands split into distinct named steps. A structural scan found no remaining action steps with duplicate `env`/`run` keys or missing `run`/`uses`.
- GitHub has not yet returned a new push or pull-request workflow run for this latest correction. The earlier run for commit `85cd8caec9031e7111c6c9f51752eeaa589b9fef` remained failed with no job details exposed. Treat the workflow as pending verification, not passed.


### Audit checkpoint — workers, schedulers and maintenance scripts (2026-12-27)

#### Runtime resolver and pool cache

- `backend/src/db.ts` is still the single tenant-routing choke point for most API and worker code: `withTenant(tenantId)` reads only `app.tenant_databases.database_name`, enforces the legacy `biz_<tenant UUID>` name, derives the connection string by changing the pathname on the one `APP_DATABASE_URL`, and caches pools by database name only.
- This gives useful fail-closed behavior today: missing or malformed mappings return `tenant_database_unavailable`; there is no fallback to the Registry or another tenant. Keep that property in the new resolver.
- For multiple PostgreSQL servers, pool identity cannot remain `database_name` alone. It must include the immutable registered server/target identity (or a canonical target ID) so two servers with the same database name cannot share a pool accidentally. Connection credentials must be selected from deployment-managed secret references; never persist URLs/passwords in Registry or pass them from the browser.
- For Shared, `withTenant` must continue to establish `app.current_tenant` transaction-locally on every acquired connection. The same tenant context must be used by every query path; no helper may use a raw pool connection for tenant tables without binding the tenant context. The existing transaction wrapper is a good base, but its target lookup and pool selection must change.

#### Worker and scheduler paths

- **Communication relay / recovery:** `backend/src/communicationQueue.ts` enumerates tenants from Registry `app.tenant_databases`, then performs tenant-local work through `withTenant(tenantId)`. This is the right logical shape for Shared, provided Registry enumeration moves to the canonical assignment view and the resolver returns the physical Shared target. Physical schema migration and monthly summary reconciliation must be run once per physical target where appropriate; message/outbox processing remains per tenant.
- **Push:** `backend/src/pushService.ts` performs outbox claiming, delivery updates and cleanup through `withTenant(tenantId)`. No separate database URL construction was found in this service. It should inherit target routing from the resolver; test two tenants sharing one physical database to prove claims, subscriptions, deliveries and RLS never cross tenant boundaries.
- **Google Calendar:** API routes and `backend/src/googleCalendarService.ts` use `withTenant(tenantId)` for OAuth state, encrypted connection tokens, sync jobs and appointment-event processing. This should inherit the resolver, but Shared tests must verify OAuth callback tenant resolution, job claims, retries and disconnect behavior for two tenants in the same database.
- **Media cleanup:** `backend/src/mediaCleanup.ts` enumerates active tenant IDs from Registry and uses `withTenant` for tenant-local media metadata; object deletion uses storage keys prefixed by tenant ID. Preserve the per-tenant metadata scope and tenant-prefixed object key convention. Verify a cleanup run for one tenant cannot remove another tenant's objects or metadata.
- **CRM/communication retention cleanup:** `backend/scripts/cleanup-expired-crm.ts` is a significant direct-connection exception. It reads `database_name` for each tenant, checks the legacy `biz_<uuid>` naming convention, and constructs a URL by changing the path on `APP_DATABASE_URL`. It also performs database-specific schema preflight and retention deletion. This script must be made target-aware before Shared is enabled. For Shared, physical schema/permission preflight should run once per target, while record deletion remains tenant-scoped and binds `app.current_tenant` in each transaction. Registry queue/summary retention stays in Registry and must not be confused with tenant Outbox retention.
- **Schema migration runner:** `backend/scripts/migrate-tenant-schemas.ts` enumerates `tenant_id,database_name`, validates the legacy dedicated name, connects directly, applies numbered migrations and performs schema/RLS postflight. In Shared mode, apply the physical schema migration chain once per Shared target, not once per tenant. Any tenant-specific data backfill or initialization must be a separate tenant-scoped pass. The runner must never infer a target from a database name.
- **PII index backfill:** `backend/scripts/backfill-customer-pii-indexes.ts` directly constructs a per-tenant database URL and verifies/backfills customer indexes. It needs target-aware connection selection and explicit per-target versus per-tenant execution semantics to avoid repeating physical DDL or skipping tenant-specific rows in Shared.
- **Grant script:** `backend/scripts/grant-lead-delete.ts` iterates `tenant_databases`, constructs one connection per legacy database name and applies grants. It must operate once per physical target, with server-specific credentials and an explicit grant inventory; do not grant by tenant if multiple tenants share the same database.
- **Legacy database migration script:** `backend/scripts/migrate-tenants-to-databases.ts` creates and may drop dedicated databases. It remains a legacy Dedicated-only one-time migration tool. It must refuse Shared assignments and must not be reused as a generic move/placement engine.

#### Required implementation safeguards

1. Make a single authoritative resolver return `tenant_id → storage_mode + server_id + target_id + database_name`, validated against the Registry assignment and ready target.
2. Keep tenant-facing database access behind `withTenant` (or a deliberately equivalent transaction-scoped helper). Retain transaction-local RLS context and fail-closed behavior.
3. Key pools by physical target identity, not by tenant ID or database name alone; pool lifecycle must support credential rotation and target retirement without reusing stale pools.
4. Classify every maintenance operation as either **physical-target scope** (schema migrations, extensions, grants, readiness checks) or **tenant scope** (row backfills, retention, Outbox processing, business cleanup). A script may need both passes, but they must be explicit.
5. Store/resolve a target snapshot for long-running worker claims and destructive operations so a retry cannot silently move to a new target after an admin changes defaults or a business assignment.
6. Add a static audit guard/test that rejects new direct `database_name → URL` construction outside the resolver and approved provisioning/migration infrastructure.

These are source-review findings. No workers were run, no external provider was contacted, no media object was deleted, and no database was connected or modified.


## Source-audit checkpoint — Super Admin lifecycle, direct database access and operational scripts (2026-12-27)

This checkpoint records source inspection only. It does not certify runtime behavior and does not authorize migrations, DB access, cleanup, or rollout.

### Super Admin tenant-database access

The current `backend/src/routes/admin.ts` contains a second tenant-connection implementation separate from `backend/src/db.ts`:

- `getTenantDatabase()` reads only `app.tenant_databases.database_name` and rejects anything outside the legacy `biz_<24 hex>` convention.
- `databaseUrl()` changes the pathname of one `DATABASE_ADMIN_URL`; several admin handlers then create direct `pg.Client` connections.
- This is used by communication queue detail/reconciliation paths, business status/profile synchronization, and deletion/recovery paths. It is not sufficient for a target-aware server catalog.
- The privileged admin connection is not equivalent to the normal `withTenant` path. Some direct tenant queries explicitly set `app.current_tenant`; others rely on explicit `tenant_id` predicates while connecting with the privileged role. The future implementation must make tenant context explicit and consistent, and must not rely on the fact that the current credential bypasses RLS.
- Communication inspection has more than one direct-query branch (including outbox-only fallback when a central queue row is absent). Both must resolve the same immutable target snapshot and apply tenant context before reading PII/outbox rows.
- The current Super Admin create-business handler independently creates a database, applies tenant migrations, initializes the tenant row and then writes `app.tenant_databases`. Its compensation path can `DROP DATABASE`. That branch must call a shared physical-storage provisioning service, but retain Super Admin-specific authorization, selected server/mode, account ownership, subscription, audit and activation semantics.
- Business status/profile/domain recovery must resolve the persisted business assignment, not infer a database from the current default. Recovery retries must retain the target snapshot captured when the operation began.
- Final business deletion currently resolves the legacy database name and performs tenant cleanup followed by physical database drop and Registry completion. The new flow must branch by storage mode: Shared = tenant-scoped row/resource cleanup only; Dedicated = drop only the exact validated Dedicated target from the immutable operation snapshot. If target validation or cleanup fails, do not complete Registry deletion. Existing backup verification and deletion approval remain mandatory.
- Registry overview/listing/recovery endpoints can continue to read Registry metadata, but any displayed storage fields must be derived from the authoritative assignment rather than the legacy mapping alone.

### Owner registration and account routes

- `backend/src/routes/auth.ts` owns platform account/session/email/token flows through the Registry pool; it does not construct tenant database URLs itself.
- The owner business-creation route delegates to `provisionBusinessForOwner()` in `backend/src/provisioning.ts`. That function is still Dedicated-only: it uses one `DATABASE_ADMIN_URL`, creates a database, applies the full tenant migration chain, initializes the business row, then writes the legacy `app.tenant_databases` mapping.
- Owner self-signup must use the administrator's default storage policy for new businesses only. It must not expose storage choices to the owner. The account/session/email verification and owner association behavior remain separate from the storage layer.
- The provisioning compensation path includes `DROP DATABASE IF EXISTS`; it is safe only for a newly-created Dedicated DB owned by that operation. Shared rollback must remove only the new tenant's rows/resources and must never drop or reset the shared target.
- Registry-side account/session/token operations remain Registry-scoped; they must not be redirected to a tenant target when storage placement changes.

### Operational scripts — confirmed direct-connection assumptions

| Script | Current behavior | Required Shared/multi-server adaptation |
|---|---|---|
| `cleanup-expired-crm.ts` | Enumerates active tenants and communication tenants from Registry, constructs tenant URLs from one base URL and legacy database names, then performs tenant-scoped retention with `app.current_tenant`. | Resolve each persisted target; perform schema/permission preflight once per physical target; run retention per tenant with transaction-local tenant context. Keep Registry retention in Registry. Do not double-run physical checks for every tenant in a Shared DB. |
| `migrate-tenant-schemas.ts` | Enumerates each mapping, requires `biz_<tenant>`, connects per tenant and runs the full numbered migration/postflight chain. | Group by physical target and run schema migrations/postflight once per target. Separate tenant-specific backfill/initialization from physical schema migration. Refuse ambiguous or incomplete assignments. |
| `backfill-customer-pii-indexes.ts` | Enumerates legacy database names and opens a direct connection per tenant; binds tenant context for its DML. | Resolve target-aware connections and keep the backfill tenant-scoped. Decide explicitly whether duplicate/index/schema checks are per physical target or per tenant; never treat a Shared DB as a per-tenant database. |
| `grant-lead-delete.ts` | Enumerates mappings and grants privileges on each legacy DB using one admin URL. | Apply the grant once per physical target, using that server's managed admin credential; verify role existence/privileges before reporting success. |
| `migrate-tenants-to-databases.ts` | Legacy one-time migration into Dedicated databases. | Keep Dedicated-only; add an explicit guard that refuses Shared assignments and never interprets a Shared target as a tenant database. |

### Other connection and access boundaries

- `backend/src/routes/platformContent.ts` has a separate Registry pool for platform content and a Super Admin Registry pool for public contact information. These are Registry-only paths, not tenant-storage routes; keep them on Registry when tenant placement changes.
- Public storefront, appointments, catalog, manage settings, waitlist, Google Calendar, Push, communication Outbox/queue and media cleanup paths inspected in this workstream predominantly enter tenant data through `withTenant(tenantId)`. Their main required change is central resolver support plus cross-tenant Shared isolation tests, not endpoint-specific database URLs.
- The Registry account routes use `SUPERADMIN_DATABASE_URL`; the tenant resolver must not replace or absorb this distinct account/Registry boundary.
- Source searches show the remaining production database URL construction is concentrated in the central tenant DB module, provisioning, Super Admin direct tenant access and the operational scripts listed above. This is not yet a certified exhaustive static scan; add a CI guard after the resolver lands to prevent new unapproved `database_name → URL` construction.

### Required acceptance coverage before Phase B

1. Every Super Admin direct tenant read/write/recovery/deletion path resolves the persisted storage assignment and uses a captured target snapshot.
2. Super Admin communication detail fallback and ordinary detail paths cannot read another tenant's Outbox/PII when two businesses share a physical DB.
3. Super Admin create-business supports explicit mode/server selection without changing owner self-signup semantics; Shared rollback is tenant-only; Dedicated rollback drops only the operation-created DB.
4. Owner self-signup reads the configured default at operation start; changing the default later cannot redirect an in-flight provisioning or recovery operation.
5. Status/profile/domain sync and retries use the existing business assignment and never the current default.
6. Final deletion verifies approval, backup attestation, target identity and tenant cleanup; Shared never executes DROP DATABASE.
7. Cleanup, migration, PII backfill and grants are tested with two tenants on one Shared target and at least two distinct server targets. Physical operations run once per target; row operations remain tenant-scoped.
8. A static source guard rejects new direct URL construction from `database_name` outside the approved resolver/provisioning/migration infrastructure.
9. Runtime and Super Admin roles are tested separately. Privileged admin credentials must not silently substitute for tenant-context/RLS tests.

### Status after this checkpoint

- Super Admin and owner provisioning source paths: inspected; still Dedicated-only in executable code.
- Admin lifecycle, recovery, communication detail, deletion and direct tenant connection assumptions: inspected; require target-aware refactor before Shared activation.
- Operational scripts listed above: inspected; still single-server/Dedicated assumptions.
- Registry-only account and platform-content pools: classified and should remain Registry-scoped.
- Phase B: **not started**. This checkpoint does not close Phase 0 external data/security gates and does not claim a complete application-wide static scan.
- No database connection, query, migration, reset, restore, deployment, merge or production change was performed.


## CI follow-up — communication fixture correction (2026-12-27)

The PR validation run on commit `a7ca8d8` completed the backend build, web build/lint, DB role-boundary smoke test, appointment-buffer migration, tenant Push migration, Registry migration, CRM integration, provisioning/deletion integration and platform-account accessibility checks successfully. The communication migration smoke test failed in its legacy-preview assertion.

The failing fixture had been extended to seed a second tenant's `dry_run/preview` row for Shared monthly-summary coverage, but the assertion still expected only two legacy rows. The migration correctly converted all three seeded legacy preview rows (two for the first tenant and one for the second) to `expired/simulation`. The assertion was updated from 2 to 3 and its message now explicitly describes all three rows across both tenants. No application migration or production code was changed for this correction.

A new run was triggered for the fixture change on commit `a670c1a`; at the time of this note, Backend build and Tenant communication schema migration smoke test were still running. Do not mark the final CI gate green until both runs finish successfully.


## Source-audit checkpoint — background recovery, scheduler and Super Admin UI (2026-12-27)

This is a further source-only pass over remaining Registry references and the Super Admin frontend. It does not certify runtime behavior or close Phase 0.

### Background workers and tenant enumeration

- `backend/src/pushRecovery.ts` enumerates active businesses through `app.tenant_databases` and invokes `processPushOutboxForTenant(tenantId)`. Tenant processing enters `withTenant` in `pushService.ts`. Preserve per-tenant processing and error isolation; a Shared target must not cause the worker to process a tenant's Push outbox without tenant context.
- `backend/scripts/sync-google-calendar.ts` enumerates active tenant IDs from Registry and calls `processGoogleCalendarJobs(tenantId)`. The service performs tenant data work through `withTenant`. Preserve the tenant ID as the work unit; do not collapse two businesses on one Shared DB into a single business job.
- `backend/src/mediaCleanup.ts` similarly enumerates tenants from Registry, then uses `withTenant` and tenant-prefixed object keys. Cleanup remains per tenant.
- `backend/src/communicationQueue.ts` uses central Registry queue/relay state and tenant-scoped `withTenant` operations for Outbox work. Shared support belongs in the central resolver; central fairness/claim state remains Registry-scoped.
- These enumerators currently use `app.tenant_databases` as the list of tenants with a storage mapping. In the future, the canonical assignment table/view must retain this enumeration contract (or update all enumerators together), and it must include both Shared and Dedicated assignments. Avoid enumerating from a physical-target list alone because one Shared target can contain many businesses.

### Super Admin frontend — currently no storage placement controls

Inspection of `web/app/platform-admin/page.tsx` confirms:
- The create-business form currently collects business name, slug, design/branding, phone, WhatsApp and email. It sends no storage mode, server ID or target ID.
- The UI currently displays the result as a dedicated database name and its submit state says it is creating a database.
- The existing-business management UI handles business status, subscription, owner/domain operations and deletion/recovery. It has no current controls to inspect or change a business's storage assignment, select a target for a new business, set the default target for future signups, or initiate a controlled move.
- Recovery UI currently displays legacy `database_name` and `expected_database_name` values. It will need to show canonical mode/server/target/database identity and a safe remediation status, without exposing connection strings or credentials.
- Therefore, the requirement that Super Admin chooses storage for admin-created businesses, while owner self-signup uses the configured default, is a **product requirement not yet implemented in the UI/API**. The new-business default must be explicitly configured and apply only to future business creation; changing it must not move existing tenants.
- Customer-facing business settings should not expose storage selection.

### Super Admin API implications confirmed

- `POST /businesses` currently has no mode/target input in the frontend and creates a Dedicated DB directly using `DATABASE_ADMIN_URL`; it initializes schema/migrations and has a Dedicated-specific compensation path.
- The API list and recovery payloads are currently based on the legacy mapping. They need canonical assignment projections before Shared/Dedicated status can be safely administered.
- Communication allowance reduction, Outbox detail/fallback, business profile/status/domain mirror updates and recovery contain direct tenant database connections. All must use the same server-aware resolver and captured assignment snapshot. Do not assume that the presence of an explicit `tenant_id` predicate alone replaces RLS tenant context.
- Registry-only operations (account sessions, subscriptions, platform allowances, domains' central index, platform audit and deletion request metadata) remain on Registry. Mirrored tenant data must use the tenant's assignment.

### Revised acceptance coverage

10. Push recovery and Google Calendar scheduled sync enumerate all active businesses independent of storage mode, and process each tenant separately through tenant-scoped context when several tenants share one DB.
11. Media cleanup, communication relay and all scheduled scripts retain per-tenant isolation while deduplicating physical schema/permission operations per target.
12. Super Admin UI/API exposes the selected server/storage mode only to Super Admin; owner signup uses the configured new-business default; customer storefront/manage UI never exposes placement.
13. Super Admin business list and recovery views show the canonical assignment (mode, server, target, database) and never display credentials or connection URLs.
14. Changing the default target affects future provisioning only. Existing business assignments remain immutable until an explicit migration operation.
15. A business move requires a separate reviewed workflow with source/target validation, quiescence/snapshot, copy/verification, atomic routing cutover, rollback plan and operation ledger; changing a dropdown or default is not a migration.

### Current conclusion

The broad route and worker paths inspected here mostly centralize tenant access through `withTenant`, while the unresolved direct-connection exceptions and operational scripts are listed in prior checkpoints. The Super Admin UI currently does not implement storage target selection or migration controls. The architecture cannot be called Shared-ready until those API/UI changes and cross-tenant acceptance tests are implemented.

Phase B remains **not started**. No database connection/query, migration, reset, restore, deployment, merge or production assignment change was performed.


## Final Phase 0 / Phase A reconciliation — 2026-12-27

This checkpoint is authoritative over earlier progress notes in this file.

### Phase A — closed at the agreed scope

- The Registry contract proposal, ownership model, immutable operation snapshots, readiness/default guards, legacy Dedicated backfill design, ACL matrix and disposable PostgreSQL assertions are complete.
- The latest PR head before this reconciliation, `c96186437b36295c3b1fd86821887d3ef652bdd0`, had all 11 PR workflows completed successfully. This evidence covers the proposal and the code as of that head; the follow-up API error-mapping change in this checkpoint requires a fresh CI run.
- Closure is limited to contract/design and disposable CI. The proposal is not a numbered production migration; no Registry migration, Runtime resolver or storage cutover is authorized.

### Phase 0 — source-side work completed; external gates remain

The mapped source review now covers Registry and tenant routing, owner signup, Super Admin create/update/status/domain/deletion/recovery, appointments, waitlist and conversion, CRM/catalog, customer storefront and seller settings, media, Push, Google Calendar, communication Outbox/Relay/Worker/provider recovery, frontend routing, scheduled jobs and direct-connection maintenance scripts. The remaining direct tenant connection paths and Dedicated-only assumptions are explicitly inventoried; Shared runtime implementation is Phase B work, not a Phase 0 source-audit item.

Completed source-side safeguards and CI coverage include:
- tenant-scoped appointment overlap constraint and postflight;
- database role boundary audit command and disposable role smoke test;
- FORCE RLS/policy coverage checks for active tenant tables and tenant_id-bearing public tables;
- customer appointment-token lifecycle checks;
- tenant-scoped provider-message uniqueness and monthly-summary backfill correction;
- waitlist service UUID validation and protection against deleting/changing the kind or tenant of a service that is still referenced;
- business sync recovery ledger and a dedicated operational runbook at `docs/BUSINESS_SYNC_RECOVERY_RUNBOOK.md`.

A final API gap was found while reconciling migration 069 with the catalog routes: the database correctly rejected deletion or kind changes for a service referenced by waitlist entries, but the route did not translate that database guard into a stable client conflict. The route now maps only the exact `23503 / service_referenced_by_waitlist_entries` error to HTTP 409 and preserves unrelated database errors. Unit coverage was added in `backend/tests/catalogMutationErrors.test.ts`. Fresh CI is required for this final code change.

### Waitlist/service lifecycle rule

The safe behavior is now explicit: a service referenced by any waitlist entry cannot be hard-deleted, transferred to another tenant, or changed from service to product. The seller must first resolve the affected waitlist entries through the existing waitlist workflow (schedule, reject/close, or delete the entry); no cascade may silently erase or rewrite historical customer intent. The API returns a specific 409 conflict. The existing-data preflight remains necessary to inventory current references before migration 069 is deployed to a persistent tenant database.

### Remaining Phase 0 gates — not executable from this repository session

1. **Actual Railway role audit:** `npm run audit:db-roles` must be run in the intended Railway app environment using its configured APP_DATABASE_URL, SUPERADMIN_DATABASE_URL and DATABASE_ADMIN_URL. The script is read-only and does not print secrets. This repository session has no SQL execution/terminal action against the live Railway app environment, so no result is claimed.
2. **Existing tenant data preflight:** run `docs/sql/phase0_existing_tenant_preflight.sql` read-only against each existing tenant DB. The first result set (duplicate provider message IDs) and second (monthly-summary mismatches) must be empty or explicitly investigated and repaired under a separately approved plan. The third result set is the inventory of services referenced by waitlist entries and must be reviewed before migration 069.
3. **Migration 043 recovery procedure:** the runbook is now documented. The live operator procedure still needs to be validated against the deployed Registry/tenant state before any manual recovery is performed.
4. **Historical revoked appointment links:** old links revoked by the pre-029 trigger cannot safely be reactivated because the original reason is unknowable. Recommended pilot disposition: keep them revoked; do not clear revoked_at. A customer needing a new link must obtain a newly issued booking capability. Any dedicated seller-facing recovery feature is a separate product decision.
5. **Secondary PostgreSQL test DB:** exact identity, contents, backup/recovery state and credential mapping remain unverified. It is a second logical database in the same Railway PostgreSQL service, not a separate server. It must not be reset, restored, migrated or used for the Shared pilot until the user explicitly approves after read-only inspection.

### Gate decision

- Phase A: **closed** at Registry contract/design + disposable PostgreSQL CI scope.
- Phase 0 source audit and code-side fixes: **completed for the mapped scope**. All 11 PR workflows passed on code commit `27fe64e312b1a0c636ab649facfc5e67a06f150a` after the catalog API error mapping change.
- Phase 0 overall: **not closed** until the actual role audit and existing-data preflight are verified and the historical-token limitation is explicitly accepted (the waitlist behavior is now defined in code and documentation).
- Phase B: **not started**. No Shared pilot, no live database connection/query, no persistent migration, no reset/restore, no deployment, no merge and no production assignment change.


## Operational deviation log — unintended production redeploy (2026-12-27)

This note supersedes any earlier statement in this workstream that no production deployment occurred during the session.

- A GitHub file-create call for `backend/src/catalogMutationErrors.ts` was mistakenly issued without the PR branch parameter. It created one commit on the default `main` branch. The mistake was immediately corrected by deleting the file in a second `main` commit; the helper was then created on `implementation/shared-storage-mvp` with the branch explicitly specified.
- GitHub compare confirms that the tree at the corrective `main` commit `919ef62a7c26c22c24df68d18a38aca32404ad3f` has **no file differences** from the pre-incident main commit `e70fbc861cd772913fedae1f37532bf690761e8f`. The two commits remain in history, but the net source tree is unchanged.
- The Railway production project `resilient-healing` auto-deployed the temporary add commit and then the corrective delete commit to three source-connected services: the BTime API, Google Calendar worker and CRM retention cleanup. The second deployment (corrective commit `919ef62`) completed successfully for all three.
- A read-only Railway environment health check after the corrective deployment reported all five services Online, zero warnings/criticals, zero recent failures and no pending work. Both PostgreSQL services retained their prior deployment IDs; neither database service was redeployed.
- No SQL query, migration, database reset/restore, data mutation, storage assignment change or manual rollback was performed. Because the active corrective commit's source tree is identical to the pre-incident baseline and the environment reports healthy, no further rollback/redeploy was initiated; another deployment would add operational risk without changing the code tree.
- This was an execution error and violated the intended no-production-deploy boundary. It is recorded here for auditability. All subsequent GitHub file writes in this workstream must explicitly name `implementation/shared-storage-mvp`.



## CI closure addendum — final Phase 0 code fix (2026-12-27)

All 11 PR workflows completed successfully on code commit `27fe64e312b1a0c636ab649facfc5e67a06f150a`, including Backend build, Web build/lint, Validate, database role boundary, Registry migration smoke, provisioning/deletion integration, CRM integration, communication migration, Web Push migration, appointment-buffer migration and platform accessibility. The current PR head `522bee89fc6549564684231ec67f94a07ceedbd2` contains subsequent documentation-only commits. PR #168 remains Draft/open/unmerged.

This closes the code/CI gate for the mapped Phase 0 fixes and the Phase A proposal. It does not close the external Railway role audit, persistent tenant-data preflight, historical-token disposition or secondary-database inspection.


## Railway read-only database inspection — 2026-12-27

Inspected the two PostgreSQL services in Railway project `resilient-healing`, production environment, using Railway's read-only database description, database health audit and backup inventory.

### Primary Registry service — `Postgres`

- PostgreSQL 18, standalone service; live and no staged changes.
- Registry-like catalog is present, including `app.tenant_databases` (5 rows), `public.businesses` (5 rows), `public.business_domains` and Registry/platform tables.
- One manual volume backup exists: `Pre-Security-Patch Backup`, created 2026-12-13; listed expiry 2027-01-12.
- No automatic backup schedule; PITR disabled.
- Health snapshot: 1 active connection at audit time, no blocked queries, deadlocks, invalid indexes or vacuum/freeze warnings. `pg_stat_statements` is not installed.

### Secondary service — `btime-temp-backup-postgres`

- This is a separate Railway PostgreSQL service in the same project, not a second logical database within the primary Postgres service.
- PostgreSQL 18, standalone service; live and no staged changes.
- It is not empty: its Registry-like catalog includes `app.tenant_databases` (4 rows), `public.businesses` (4 rows), domains, sessions, audit and other platform tables.
- No volume backups are listed; no automatic backup schedule; PITR disabled.
- Health snapshot: 1 active connection at audit time, no blocked queries, deadlocks, invalid indexes or vacuum/freeze warnings. `pg_stat_statements` is not installed.
- Its resource limits are smaller than the primary service (0.5 vCPU / 0.5 GB memory versus 4 vCPU / 2 GB on the primary).

### Interpretation and guardrails

- The secondary service is a separate PostgreSQL instance at the Railway service level, but shares the same Railway project and environment. It is not an independent project or failure domain.
- The visible table catalog/row estimates show it contains a Registry-like copy and business metadata. They do not prove that its tenant operational data is complete, current, or safe to discard.
- No database names, tenant rows, customer data, credentials, or SQL contents were queried by these Railway read-only health tools. Exact per-tenant preflight is still pending.
- Do not reset, restore, migrate, or use this secondary service as the Shared target yet. First create/verify a recoverable backup and establish an empty, explicitly disposable database/target while preserving the existing contents. Any such write action requires explicit approval.
- The Railway `audit_database` health report is not a substitute for the application's `npm run audit:db-roles` or the SQL preflight file. Those remain unexecuted because this session has no shell/SQL execution channel attached to the deployed app.


## Checkpoint — credential handling and Phase B readiness (2026-12-27)

- The optional live Railway role-audit job that briefly referenced GitHub Actions Secrets was removed. Database connection strings remain in Railway-managed variables; they must not be copied into repository files or duplicated into GitHub Secrets for this workstream.
- The Database role boundary CI workflow runs against its own disposable PostgreSQL service. On commit `94a5363fd8fcc4002723e71e1ea29a8365acc03f`, all 11 PR checks passed, including that disposable role-boundary test, Registry contract migration smoke test, tenant shared-integrity fixture, provisioning/deletion integration, backend/web builds and related migration checks.
- The passing disposable role-boundary test is not evidence that the live Railway APP_DATABASE_URL, SUPERADMIN_DATABASE_URL and DATABASE_ADMIN_URL roles are correctly configured. The live audit remains a read-only external validation and has not been executed. Do not move secrets to GitHub to close it.
- The Registry contract SQL proposal and its assertions are already executed twice in disposable PostgreSQL CI, including idempotence, legacy Dedicated backfill, two tenants assigned to one Shared target, immutable operation snapshots and Dedicated-target exclusivity.
- The tenant Shared-integrity fixture is run by the tenant communication migration CI workflow after migrations 068 and 069. The disposable SQL assertion `backend/tests/fixtures/tenant-shared-rls-assertions.sql` switches to the actual `app_runtime` role and verifies business/product isolation plus communication_outbox read/update/delete/insert isolation for two tenants in one physical database, including no-context behavior. The earlier dedicated CI pass on commit `4feca95aff7a8313780d98905b9d62d8e7a1e003` covered the prior business/product-only fixture; the Outbox assertions were added afterward and still await the current branch CI. The tenant Web Push migration workflow separately exercises tenant-scoped appointment overlap.
- The second PostgreSQL instance is a separate Railway service with its own volume, not another logical database inside the primary PostgreSQL service. It contains stale business data and is not empty. No reset, write, migration or application traffic switch was performed. Do not treat it as disposable until an isolated copy or a newly created empty database is positively identified.
- **Phase B is not yet a working Shared pilot.** The runtime still resolves only `app.tenant_databases.database_name`, assumes the primary host, and caches tenant pools by database name. The storage target/mapping helpers and Registry contract tests do not change that. Shared provisioning, target-aware routing, per-physical-target schema migration and tenant-only rollback are still implementation work.
- The live role audit is not a prerequisite for CI-only Shared implementation tests. It remains a gate before production changes, existing-tenant moves or production activation. The next safe work is to implement target-aware runtime routing and Shared provisioning on the PR branch, add disposable PostgreSQL integration tests for two tenants sharing one database while Dedicated remains intact, and only then prepare an isolated Railway pilot using an empty target. No Registry migration, production environment change, merge or deployment is authorized by this checkpoint.


## Numbered Registry migration 044 — implementation checkpoint (2026-12-27)

- Converted the previously CI-tested Registry contract SQL into `backend/migrations/044_storage_target_registry.sql`.
- Registered migration 044 in `backend/scripts/migrate-platform-registry.ts` and in the Registry migration pull-request smoke workflow. The workflow now applies the numbered migration twice and then runs the existing Registry storage-contract assertions.
- The migration is additive and deliberately conservative: existing `app.tenant_databases` mappings are not changed; they are represented in the new catalog as Dedicated assignments on `primary`, but the imported server stays disabled and the targets remain unready/provisioning. It does not set a new-business default, enable a target, activate Shared routing, or change production traffic.
- The migration is not run on Production, and PR #168 remains unmerged. The workflow must pass before this migration is considered validated even for disposable Registry use.
- This closes the gap between a design-only SQL proposal and a numbered migration artifact. It does **not** close runtime routing/provisioning: `backend/src/db.ts` still uses the legacy primary-server Dedicated lookup. Phase B pilot remains blocked on target-aware runtime resolution, provisioning and physical-database migration handling.


## Shared RLS test addition (2026-12-27)

- Added `backend/tests/fixtures/tenant-shared-rls-assertions.sql` and wired it into the tenant communication migration workflow.
- Unlike the existing Shared integrity fixture, which validates tenant-aware uniqueness and waitlist/service constraints while running as the migration role, this new test explicitly switches to `app_runtime`, sets tenant A and tenant B context in turn, and asserts that each sees exactly its own product row. It also asserts that an empty tenant context sees no rows.
- This is a disposable PostgreSQL test only. Its dedicated CI execution passed on commit `4feca95aff7a8313780d98905b9d62d8e7a1e003`; the schema-level Shared RLS assertion gate is closed. It does not yet exercise the application's live `withTenant` resolver, which remains Dedicated-only.


## Phase B — first runtime resolver slice (2026-12-27)

- Added `backend/src/storageTargetResolver.ts` with pure, unit-testable resolution rules for ready Dedicated and Shared targets.
- Updated `backend/src/db.ts` so `withTenant` now consults `tenant_storage_assignments → storage_targets → storage_servers`. A target is routable only when the server is enabled, the target lifecycle is `ready`, a schema version exists and readiness was verified.
- Migration-044 backfill rows marked `legacy-backfill` remain intentionally unready; they continue to use the exact legacy `app.tenant_databases` mapping on the primary server. If Migration 044 tables are not yet present, the resolver also retains the legacy Dedicated path. This preserves existing production routing without requiring Migration 044 to have been applied.
- An explicitly assigned non-legacy target that is missing, disabled, unready or misconfigured fails closed; it never silently falls back to a different database.
- Connection URLs remain server-side environment variables. The resolver uses `STORAGE_SERVER_<SERVER_ID>_DATABASE_URL`; `primary` may continue to use the existing Railway `APP_DATABASE_URL`. No URL or credential is stored in Registry or GitHub.
- Tenant pool identity is now `server_id:database_name`, allowing tenants assigned to one Shared target to reuse the same physical pool while keeping separate physical servers distinct. The existing transaction-local `app.current_tenant` setup remains in place for every `withTenant` transaction. `backend/tests/storageTargetResolver.test.ts` now explicitly resolves two different tenant IDs against the same Shared assignment and asserts an identical pool key; the same database name on another server remains a different pool identity.
- Added unit tests for Dedicated compatibility, Shared routing to a second server, pool identity, readiness gates, tenant/database identity validation and fail-closed missing server credentials.

### Scope boundary — not yet Shared-pilot ready

This is only the central `withTenant` routing slice. It does not yet make every direct `pg.Client` / `pg.Pool` path, provisioning/deletion workflow, tenant schema migration, maintenance script, communication worker, Push/Google Calendar worker or Super Admin operation target-aware. Shared provisioning and tenant-only rollback are also not implemented. Do not create Shared assignments or enable any default policy until those paths and integration tests are completed. The initial default mode/server is deliberately undecided and is a later operator decision, after both modes are implemented and verified. The resolver unit tests and all 12 PR checks passed on commit `26e720c1854fe1e181dd523548fa61b93f522996`; the Backend build also passed on the source commit `e6f86f3cca64490ee9ed0dff2f0ac1af46b2aaad`. This validates the resolver slice only, not end-to-end Shared readiness.

No Railway database was queried or changed, no migration was run on Production, no existing tenant assignment was changed, and no database was reset or moved. PR #168 remains Draft/open/unmerged.


### Resolver build correction

- The first Backend build for the resolver slice exposed two compile-time mistakes in the initial integration: a stale local type declaration duplicated the imported resolver type, and the pool-eviction branch still referenced the former database-name variable after the cache key was renamed.
- Both were corrected in commit `e6f86f3cca64490ee9ed0dff2f0ac1af46b2aaad`: the resolver type is imported from the pure helper module, and eviction now deletes by the exact `poolKey`.
- The failed run was for the intermediate commit before this correction. The corrected source commit passed Backend build, and the subsequent PR head passed all 12 CI checks. This closes the compile/test issue for the resolver slice, not the remaining Shared-pilot work.


### Phase B next-path inspection — provisioning and scheduled maintenance

The first target-aware resolver must not be mistaken for end-to-end storage support. The next implementation units were checked against source:

1. **Owner self-signup — `backend/src/provisioning.ts`:** currently requires `DATABASE_ADMIN_URL`, creates a new `biz_<tenant>` database, applies the full tenant schema/migrations, seeds the business row, then inserts only the legacy `app.tenant_databases` mapping. Its compensation path issues `DROP DATABASE IF EXISTS`. It is Dedicated-only and must be refactored into a storage-operation workflow before Shared signup can be enabled. A Shared rollback must remove only the newly created tenant's rows and Registry records; it must never drop the Shared database.
2. **Super Admin create — `backend/src/routes/admin.ts`:** contains a separate provisioning/deletion implementation and a legacy `getTenantDatabase` helper. Keep the Super Admin creation flow separate from owner signup. Adapt each independently to storage targeting, preserving their different business rules. Super Admin supplies server/target choice and audit attribution.
3. **Tenant schema migration — `backend/scripts/migrate-tenant-schemas.ts`:** enumerates `app.tenant_databases` and derives every tenant connection from one `DATABASE_ADMIN_URL`. This must migrate each physical target once (Shared schema once per target) and keep per-tenant readiness/seed checks separate. It must not apply a tenant schema repeatedly for every tenant sharing the same database.
4. **CRM retention cleanup — `backend/scripts/cleanup-expired-crm.ts`:** enumerates legacy tenant mappings and connects using the primary `APP_DATABASE_URL`; it also sets a session-scoped tenant setting on its direct client. Shared support requires target grouping plus a fresh tenant-scoped transaction/context for each tenant, not one physical DB pass with a stale session identity.
5. **PII backfill and seller grant scripts — `backfill-customer-pii-indexes.ts`, `grant-lead-delete.ts`:** also enumerate legacy mappings and assume one admin/primary connection profile. They need an explicit Dedicated-only guard until converted to target-aware operations; they must not accidentally treat a Shared database as one tenant.

Implementation order: (a) central provisioning/operation primitives and target-aware direct-client factory, (b) owner + Super Admin creation and safe rollback, (c) target-aware schema migration and one-time-per-target schema verification, (d) cleanup/PII/grant maintenance, (e) communication/Push/Calendar workers and remaining admin direct paths, then cross-mode integration tests. Shared default and Shared tenant assignment remain disabled until all listed paths are covered.


### Default placement decision intentionally deferred

No initial default mode or default server is selected by this implementation. The Registry schema supports a future operator-controlled policy, but it is intentionally left unseeded. The immediate goal is to implement and validate both Shared and Dedicated paths, including separate physical servers; only after that is complete will the operator choose the initial default (which may be Shared on a different server). No customer-facing storage choice is planned.


### Phase B — server-specific provisioning connection foundation

- Added `backend/src/storageAdminResolver.ts`. It resolves privileged database-admin connection strings from server-side `STORAGE_SERVER_<SERVER_ID>_ADMIN_DATABASE_URL` variables, with the existing `DATABASE_ADMIN_URL` retained only as the compatibility fallback for server `primary`.
- The resolver validates server/database identifiers and PostgreSQL URL protocols, overrides only the database path, and refuses to use primary admin credentials for a non-primary server.
- Added unit tests for the primary compatibility path, secondary-server credentials, fail-closed missing secondary credentials and invalid identifiers/protocols.
- Owner self-signup (`backend/src/provisioning.ts`) and Super Admin create (`backend/src/routes/admin.ts`) now use this resolver when opening the newly created tenant database. At this stage both callers explicitly pass `primary`; this preserves existing Dedicated behavior and does **not** imply that server selection, Shared provisioning or a default policy has been implemented.
- Next step is to extract the common provisioning lifecycle so both callers invoke one service, then pass an explicit immutable target selection into each existing flow independently. Shared provisioning must initialize/verify the Shared schema once and insert only the new tenant's rows; its rollback must never drop the Shared physical database.


- The admin resolver also exposes a server-level connection (without replacing its configured maintenance database path), for the future privileged `CREATE DATABASE` step on a selected physical server. The target-specific connection helper separately overrides the path to the target database after creation. Both helpers require an explicit server ID and never fall back to primary credentials for another server.


### Phase B — safe deletion guard before Shared deletion support

- The existing Super Admin deletion path still collects tenant media/Google Calendar state and then physically executes `DROP DATABASE` using the primary admin connection. That implementation is valid only for a Dedicated database on the primary server.
- Updated `getTenantDatabase` in `backend/src/routes/admin.ts` to inspect the Migration-044 assignment before returning a database name. A non-legacy assignment is accepted for physical deletion only when it is a fully-ready Dedicated target on `primary` and the database name exactly matches the tenant UUID. Shared, remote-server, disabled, provisioning or otherwise unready assignments are rejected with an explicit conflict instead of reaching `DROP DATABASE`.
- Legacy-backfill assignments retain the validated legacy Dedicated mapping path so existing businesses remain deletable while their imported catalog rows are intentionally unready. If Migration 044 is not installed, the pre-existing legacy mapping remains the compatibility path.
- This is a protective guard, **not** Shared deletion support. The future Shared deletion workflow must use the immutable storage-operation snapshot, backup-attested approval, tenant-scoped cleanup, and the Registry completion function; it must never drop the shared physical database.


### Operator decision — two distinct creation flows (2026-12-28)

Owner self-signup and Super Admin creation MUST remain separate. Do not merge or replace their business logic with a single provisioning flow. Adapt each existing flow independently to the storage contract; shared low-level connection/target helpers are acceptable. Preserve existing differences and test each path separately.

### Super Admin storage selection — required UX and scope

This is the intended design, not a claim that the UI or API is already implemented:

- Show only registered, connected and eligible storage servers. Server onboarding and infrastructure creation are separate operator tasks; selecting a server must not create a new PostgreSQL service or provision infrastructure automatically.
- After server selection, show only storage services supported and ready on that server. Dedicated means creating a new business-specific database on that selected server. Shared means selecting an existing, ready shared database target on that server.
- If the server has no eligible service/target, explain why creation cannot proceed. Do not silently choose a different server or fall back to primary.
- Validate server, service and target again on the backend at creation time. Record the selected placement in the Registry and operation history; credentials remain in server-side configuration.
- Self-signup does not expose storage choices to customers. Its placement policy and the initial default remain undecided until both modes are complete.
- The Super Admin flow and owner signup each need independent integration coverage, including failure and rollback. Existing production assignments must remain unchanged.

Implementation and verification of this UI, API validation and both provisioning paths remain pending.


## Implementation checkpoint — registered-server planning

- Added `backend/src/provisioningStoragePlan.ts`: explicit server + mode planning. It requires an enabled registered server. Shared resolves the server's designated ready Shared target; Dedicated returns the selected server for later database creation. No implicit default or primary fallback is used by this planner.
- This is a planning primitive only, not yet connected to either creation flow or the Super Admin UI. It does not create infrastructure, write assignments, or activate Shared. The caller must authorize and revalidate the plan in the operation transaction before use.
- Owner signup and Super Admin creation remain separate workflows; only storage-level primitives may be reused. No change to their current behavior in this step.
- On PR head `50a216e2d7b5e2a2bb2faf7e7e9b74c2bd15e85a`, all 12 GitHub Actions checks completed successfully. This result does not cover the new planner commit; its build and integration checks must be verified separately.


## Checkpoint — Super Admin storage catalog (read only)

- Added authenticated `GET /storage/creation-options` in the existing admin router. It lists enabled registered servers and the designated ready Shared target, if any. No connection strings or secret references are returned.
- The catalog does not provision servers or databases, change defaults, or assign tenants. Enabled is a registry flag, not a live connectivity check. Dedicated availability and credentials must still be validated before provisioning; the endpoint does not certify either.
- Added configuration validation for the explicit storage plan (server-specific admin and runtime URLs, no credentials in the plan), with unit cases. This validates configuration only, not connectivity or privileges.
- The UI and both separate creation workflows are not wired to the catalog yet. Shared provisioning, rollback, deletion, workers and cross-mode integration remain open. No default was selected and no production operation was performed.
- All 12 checks passed on `af117145c038fe89560fd266f99f3441d1560daf` (planner checkpoint). Later configuration validation and catalog changes require their own CI verification.


## Phase B checkpoint — physical-target tenant schema migrations (2026-12-28)

- Added `tenantSchemaMigrationTargets.ts` to resolve each logical tenant's validated storage assignment and group tenants by the physical PostgreSQL identity `server_id + database_name`.
- Legacy and `legacy-backfill` tenants remain mapped to their existing primary Dedicated database. New assignments are accepted only when the server is enabled, the target is ready, schema version and readiness timestamp exist, and the mode/database identity is consistent.
- Updated `migrate-tenant-schemas.ts` to enumerate both legacy and Migration-044 assignments. When the Registry catalog is not installed yet, it retains the old legacy-only inventory path. A Shared target is preflighted once, each mapped tenant's business row is checked independently, and schema migrations plus postflight run once per physical database rather than once per tenant.
- Connection selection now uses the registered server's server-side admin URL configuration; non-primary targets do not inherit primary credentials.
- Added unit coverage for Shared grouping, Dedicated separation, legacy compatibility and fail-closed invalid/unready assignments.
- This is code implementation, not a live migration. No database was connected, no schema was changed, no target assignment was created, and no Production resource was modified. CI for this checkpoint is pending; do not treat it as verified until the new commit's workflows complete.
- Remaining: the owner signup and Super Admin create flows still do not write these new assignments; this migration capability is preparatory and must not be activated against an unvalidated Shared target. Runtime creation, tenant-only rollback and the other direct DB consumers/workers remain open.


## Storage default policy decision and Super Admin controls (2026-12-28)

- Product decision: the platform default for new businesses is **Shared**. The Super Admin may change the default to Shared or Dedicated; the selected mode and server are persisted in `app.storage_default_policy` and remain active until the admin changes them again.
- A default Shared policy can be saved only when its selected server is enabled and has a designated Shared target whose lifecycle is `ready`, with schema version and readiness verification recorded. Dedicated default requires an enabled server and no Shared target.
- Added authenticated Super Admin API endpoints `GET/PUT /storage/default-policy`. The write is transactional, validates the server/target against the Registry, relies on the Registry constraint trigger as a second guard, and records a platform audit event. It changes only the policy for future provisioning; it does not move or rewrite existing tenant assignments.
- Added a Super Admin UI panel to view/change/save the persistent default mode and server. It starts with Shared selected when no policy exists and offers only registered enabled servers; Shared can be saved only when a ready target is available.
- Important implementation boundary: this policy control is now persisted, but **the two business-creation flows have not yet been wired to consume it**. Owner signup must read the saved policy independently; Super Admin manual creation must retain its own per-business storage choice and only use the default when the admin leaves that choice at its default. Do not treat the UI policy as active provisioning behavior until both flows and their rollback paths are implemented and tested.


## Phase B checkpoint — Super Admin creation flow connected to storage targets (2026-12-28)

- The manual Super Admin create route now accepts an explicit per-business `storage_mode` + `storage_server_id`. If the pair is omitted, it reads the saved `app.storage_default_policy`; the explicit per-business selection takes precedence and does not mutate the global policy.
- The route uses the selected server's admin connection. Dedicated creates a new per-business database and applies the tenant schema/migrations; Shared connects to the designated ready Shared target and does not rerun schema migrations per business.
- Both modes create an immutable `storage_operations` provision record and a `tenant_storage_assignments` row. Dedicated targets are marked ready only after their schema is applied. Assignment insertion is committed only after the target and tenant row are ready.
- Rollback is mode-aware: Dedicated attempts to drop only the generated tenant database; Shared attempts to delete only the newly inserted business row from the shared database. Failed compensation keeps the Registry business suspended and records the failed operation for recovery. No existing tenant assignment is modified.
- Super Admin business listing and overview counts now include both legacy `tenant_databases` and new `tenant_storage_assignments`. The UI exposes per-business mode/server selection and shows placement in the business list.
- Important boundary: this does **not** complete Shared end-to-end readiness. Owner signup still needs its independent integration with the persisted default policy. Other admin lifecycle operations, deletion, sync recovery, workers and direct database consumers still contain Dedicated/legacy assumptions and must be adapted or safely reject Shared before the platform can enable Shared provisioning broadly. Keep PR #168 Draft and do not merge/deploy until those consumers and the owner path have been completed and tested.
- CI must be checked against the newest branch head after these changes; earlier green runs do not validate this checkpoint.


## Phase B checkpoint — owner signup and Super Admin tenant operations (2026-12-28)

- Owner signup now reads the persisted `app.storage_default_policy` independently of the Super Admin create flow. If Migration 044 is absent, it preserves the old primary/Dedicated compatibility path; once the new Registry contract exists, a missing policy is a hard error rather than silently creating a Dedicated tenant against the Shared default decision.
- Owner signup uses the selected server's admin URL. It creates a physical DB and applies schema migrations for Dedicated, or connects to the pre-ready Shared target without rerunning schema migrations. It writes an immutable provision operation and a tenant storage assignment as part of the Registry commit, and preserves the separate owner, subscription and audit behavior.
- The Super Admin create route accepts per-business mode/server overrides. When omitted it uses the saved global policy. Its manual creation path remains separate from owner signup.
- Super Admin communication outbox/detail, quota usage, business sync/status/profile and custom-domain operations now resolve the tenant's actual assigned server instead of constructing a primary-only database URL. Destructive full-business deletion remains intentionally restricted to ready primary Dedicated until the Shared/remote deletion workflow is complete.
- Business listing and overview count both legacy mappings and new assignments; the UI shows each business's mode/server.
- The lifecycle CI fixture now applies Migration 044 and seeds a persisted Dedicated policy for its isolated owner-provisioning test. The test asserts the new assignment and physical target, not the legacy `tenant_databases` mapping.
- Remaining before Shared can be safely enabled broadly: migrate all non-admin direct DB consumers, workers/queues/cleanup scripts and external integrations to target-aware resolution; implement full Shared/remote deletion and recovery; add Shared end-to-end provisioning and rollback tests; finish server registration/connectivity readiness workflow; verify the owner and Super Admin flows on both modes; and run the complete CI suite on the final head. Existing production tenants remain untouched.

## Phase B checkpoint — shared-aware maintenance and lifecycle consumers (2026-12-28)

- Updated the expired CRM/communication retention job to enumerate businesses through both tenant_storage_assignments and legacy tenant_databases, resolve the actual server/database, and process each logical tenant under its own tenant context. Shared tenants can share one physical database without being mistaken for separate databases; legacy-backfill mappings retain the exact old Dedicated resolution. The script validates the full inventory before its first cleanup operation.
- Updated the customer PII search-index backfill to resolve Shared and Dedicated assignments and to process each tenant independently. It validates the complete inventory before changing any index rows.
- Updated the lead-delete permission maintenance script to resolve server-specific admin credentials and grant once per unique physical target, including Shared targets.
- Hardened the old one-time tenant-to-database migration so it skips any business that already has a normalized storage assignment (including Shared), rather than accidentally creating a second Dedicated database. It retains compatibility with Registries that predate migration 044.
- Super Admin deletion-request lookup now recognizes businesses mapped through either the legacy table or the normalized assignment table. This only permits opening a request; physical Shared/remote deletion is still explicitly blocked until its dedicated deletion and recovery flow is implemented.
- Latest CI failure analysis found two TypeScript identifier mistakes in the new owner/admin provisioning changes and a missing Dedicated default-policy seed in the platform-auth integration fixture. These were corrected; the next backend build run has been queued. Earlier runs are not treated as verification for these subsequent changes.
- No live Registry, tenant database, Railway service or production resource was accessed or modified.

### Still open before Shared can be enabled for general use

1. Complete mode-aware business deletion and recovery, including Shared-row deletion (never drop a shared database) and remote Dedicated deletion with idempotent operation state and compensation.
2. Audit remaining admin lifecycle paths and all operational scripts against the new storage assignment contract, with fail-closed handling for unready/unknown targets.
3. Add integration coverage for owner signup and Super Admin creation in both Shared and Dedicated modes, including explicit Super Admin overrides and rollback failures.
4. Complete target registration/connectivity/readiness and provisioning workflows for additional PostgreSQL servers.
5. Verify the new CI runs on the final branch head, then run the read-only production preflight and DB-role checks only with explicit operational authorization.

## Phase B checkpoint — Super Admin storage setup and Shared deletion (2026-12-28)

- Added Super Admin server registration. It accepts only a server identifier and display metadata; credentials remain in deployment environment variables. Registration verifies the configured admin connection and requires the runtime URL configuration before enabling the server. No connection strings or credentials are returned to the browser or stored in Registry.
- Added an explicit Shared-target initialization action for an enabled server. It reserves the target as provisioning, records an immutable storage operation, creates only the fixed `btime_shared` database when that name is unused, installs the tenant schema and numbered migrations, runs the tenant RLS/role postflight, verifies the runtime connection, and marks the target ready only after all checks pass. Failed initialization attempts compensate by dropping only the database created by that operation; failed compensation is recorded and leaves the target in error state.
- Added Super Admin UI controls to register a configured server and initialize its Shared target. The UI never accepts database credentials. Once ready, the target becomes selectable for the persisted global default and per-business manual creation.
- Added mode-aware deletion. Dedicated businesses drop only their assigned database on the assigned server. Shared businesses delete rows belonging to that tenant inside a transaction, preserve the Shared database and other tenants, and verify that no tenant-owned rows remain. Both paths use an immutable delete operation snapshot, backup-attested deletion request, idempotent recovery state, and the Registry's `complete_tenant_storage_deletion` guard before removing the assignment.
- Added a Shared storage integration test covering server registration, target initialization, explicit Shared choice without changing the global policy, saving Shared as the default, per-business Dedicated override without changing that default, and deleting one Shared tenant while preserving another business and the Shared target.
- Added RLS/role postflight before a Dedicated target is marked ready in both owner signup and Super Admin manual creation. The default Shared target initialization uses the same postflight.
- The new integration and backend CI runs are pending. Do not treat this checkpoint as verified until the final branch-head workflows complete.
- No live production Registry, tenant database, Railway service, or customer data was accessed or modified.

### Remaining before production activation

1. Complete and pass CI for the latest code, including the new Shared provisioning/deletion integration test; fix any failures before advancing.
2. Add end-to-end coverage for owner self-signup using the persisted Shared default, including rollback and retry behavior. Super Admin Shared/Dedicated flows are covered separately.
3. Complete safe business migration/move between registered servers and storage modes, with source/target snapshots, consistency checks, cutover, and rollback. No existing business is moved by current code.
4. Review remaining operational consumers and lifecycle paths against Shared and remote targets, especially provider integrations and any remaining primary-only assumptions.
5. Complete production operational gates (per-server role audit and read-only preflight for each existing tenant) only with explicit authorization. Existing production businesses remain on their current Dedicated databases.

## Policy bootstrap and retry clarification (2026-12-28)

- The Registry migration itself intentionally does not insert a default policy because no Shared target is ready at migration time. When the first Shared target completes provisioning and all postflight/runtime checks pass, the provisioning transaction inserts a Shared default policy only if no policy row exists. If the Super Admin already saved Dedicated or another explicit policy, it is preserved unchanged.
- Super Admin can subsequently change the default mode/server/Shared target through the persisted policy API. A per-business override during manual creation never changes this global policy.
- Shared-target provisioning can safely retry after a failed attempt only when compensation removed the database and the target is recorded in `error`. If the physical database remains after failed compensation, automatic retry is blocked for manual recovery rather than adopting or overwriting it.

- The Shared provisioning integration test also creates a verified owner identity and calls the independent owner provisioning flow after the persisted default is Shared. It verifies that owner signup writes the Shared assignment and business row to the same ready target, without using the Super Admin manual creation route.

- Server runtime URLs must authenticate as `app_runtime` with a configured non-placeholder password. During target initialization, the password is synchronized from that server's runtime URL into the PostgreSQL role (it is never stored in Registry), `app_runtime` is constrained to non-superuser/non-BYPASSRLS privileges, and CONNECT is granted only after the role exists. Runtime readiness is tested using the resulting `app_runtime` connection.
- The `app_superadmin` role is left as a login only when the Registry connection uses that role on the same server, or when the explicit server environment override `STORAGE_SERVER_<ID>_APP_SUPERADMIN_LOGIN=true` is set. Otherwise its login is disabled on that storage server; its BYPASSRLS role attribute remains for administrative schema semantics.

- The same isolated integration suite also registers a second logical PostgreSQL server and provisions/deletes a Dedicated business through that server's own admin/runtime URLs. This validates server-specific routing and that deletion drops only the assigned remote database; the CI fixture points both logical servers at its disposable PostgreSQL cluster, not production.

- After each physical target migration and full postflight, `migrate-tenant-schemas.ts` now updates the matching Registry `storage_targets.schema_version` to the latest applied tenant migration. This metadata update is skipped when Migration 044's target catalog is not installed, preserving the legacy-only migration path.

## Existing business move — implementation contract (not yet enabled)

Migration 044 already makes a direct placement change impossible: an update to `tenant_storage_assignments` must reference a running/succeeded `move` operation whose immutable source snapshot matches the current assignment and whose target snapshot matches a ready target. The operational move workflow is not implemented yet; no existing business has been moved.

The move implementation must follow this sequence:

1. Resolve and lock the current source assignment; validate the selected enabled target and schema version. Reject same physical target and any in-progress operation.
2. Create a `storage_operations` row with `operation_type='move'`, immutable source and target snapshots, and an idempotency key. Do not change the assignment yet.
3. Suspend the business for writes and drain or pause tenant-specific workers, message dispatch, push recovery, calendar sync, and cleanup jobs. Existing in-flight work must be reconciled before copying.
4. Prepare the target: create and migrate a new Dedicated database, or use an already-ready Shared target. Copy only this tenant's rows, preserving IDs and foreign-key order; never truncate or replace a Shared database.
5. Validate the copy before cutover: tenant row counts, key relationships, required schema version, storage-object references, and tenant-scoped read/write smoke tests. The source remains authoritative during this phase.
6. In one Registry transaction, update the existing assignment to the target with the `move` operation ID; the Migration-044 trigger verifies the source snapshot. Only after this commit may traffic be routed to the new target.
7. Keep the source data intact and read-only through a verification window. Source deletion is a separate, explicitly approved cleanup operation with its own backup evidence and recovery record.
8. If copying or validation fails before cutover, keep the source assignment unchanged and clean only the target rows/database created by this operation. If cutover succeeds but source cleanup fails, keep the new assignment active and retain the source for recovery.

Open engineering work: implement bounded/streamed row transfer for Shared-to-Shared, Shared-to-Dedicated, Dedicated-to-Shared, and Dedicated-to-Dedicated; handle sequences and dependent tables; add rollback/retry integration tests; and expose the operation in Super Admin. Do not implement this as a blind reassignment or `DROP DATABASE` shortcut.

## Progress reconciliation — 2026-12-28 09:40 Israel time

This checkpoint reconciles the current branch and the existing implementation notes to prevent duplicate implementation.

### Current branch state
- PR: #168, Draft, base `main`, head `de61902fab772bd4898484346469fdb0638f47c7`.
- The branch already contains the owner-signup and Super Admin provisioning paths, Shared target initialization, persisted default policy, per-business override, Shared and Dedicated deletion paths, remote Dedicated target handling, and the operational consumer/script changes described above.
- The separate owner-signup and Super Admin flows remain separate. Do not create a second implementation of either flow; extend the existing path only when a concrete gap is identified.
- Existing businesses remain on their current Dedicated targets. No production database or Railway resource has been accessed or changed.

### Verification status at this checkpoint
The latest branch-head Actions checks were created for commit `de61902fab772bd4898484346469fdb0638f47c7` and are still queued. This includes Backend build/tests, Web lint/build, Shared RLS isolation, provisioning/deletion lifecycle, Registry migration, DB role boundary, communication and Web Push migration smoke tests, CRM integration, appointment-buffer migration and accessibility checks. No result from these latest runs is being represented as passed.

### Next work — in this order
1. Wait for and inspect the latest branch-head CI results. Fix failures in the existing implementation and rerun the affected checks; do not start a duplicate provisioning/deletion implementation while those checks are pending.
2. After CI is green, perform a gap-only inventory of all tenant database access paths and operational consumers against the current resolver. Record each path as covered by an existing change, still primary-only, or not applicable. Only implement confirmed uncovered paths.
3. Only after that inventory, begin the separate existing-business move workflow already specified in the section above. This is new work, not another provisioning implementation: copy tenant data, validate, cut over transactionally, preserve source for rollback, and test retry/recovery.
4. Keep production role audits and read-only preflight as explicit operational gates. Do not connect to or modify Production without the user's separate authorization.

### Anti-duplication rule
Before adding a new function, route, migration, test, or UI flow, search the existing branch for the corresponding implementation and tests. Prefer extending the existing storage resolver/provisioning/deletion primitives. Do not duplicate owner signup, Super Admin creation, Shared initialization, deletion, or server registration under a second name. Update this document in the same change whenever the status or scope changes.

## Tenant database access audit — pass 1 (2026-12-28)

Scope checked directly on the current branch:
- Core tenant connection resolver: `backend/src/db.ts` and `storageTargetResolver.ts`.
- Tenant-facing route modules: public, manage, catalog, waitlist, appointments, Google Calendar, media, auth, communication recovery, Brevo/Vibrate webhooks.
- Tenant workers/services: communication queue/runner, Push service/recovery, Google Calendar service, media cleanup, business activity, CRM communication runner.
- Operational scripts: tenant schema migration, legacy tenant migration, CRM cleanup, PII index backfill, lead-delete grants, Google Calendar sync, communication relay, Push outbox.

### Findings / classification
- Tenant-facing SQL in `public.ts`, `manage.ts`, `catalog.ts`, `waitlist.ts`, `appointments.ts`, and `googleCalendar.ts` is executed through `withTenant(tenantId, ...)`, which resolves the normalized storage assignment and binds the tenant context inside a transaction.
- `db.ts` uses the Registry pool only for assignment/legacy mapping lookups. Tenant SQL uses a separate cached pool keyed by the resolved physical server/database. A present but unready or malformed normalized assignment fails closed; it does not silently fall back to the legacy mapping.
- Communication queue and Push service paths use Registry queries for central queue/entitlement metadata and `withTenant` for tenant outbox/data operations. Google Calendar jobs and media cleanup likewise resolve tenant work through `withTenant`.
- `routes/auth.ts`, `routes/brevoWebhook.ts`, `routes/platformContent.ts`, `tenant.ts`, and the worker Registry pools are control-plane/Registry access, not tenant business-data access. They are not candidates for tenant routing, but still require their own Registry connection/security review.
- `routes/media.ts` reads object storage using tenant-scoped object keys and does not open a PostgreSQL tenant connection in the inspected handlers.
- The reviewed maintenance scripts (CRM cleanup, PII-index backfill, lead-delete grants, tenant schema migration) resolve normalized assignments and server-specific credentials, while retaining only the documented legacy fallback. Google Calendar sync enumerates tenants from Registry and delegates tenant SQL to the target-aware service.

### Boundaries of this pass
- This is a source-level routing audit, not a live connectivity, RLS penetration, role privilege, or production data test.
- This pass does not yet certify every one of the 86 TypeScript files under `backend/src` and `backend/scripts`. Remaining route/service modules and any direct SQL/Pool construction must be checked before calling the inventory complete.
- CI for the branch-head code commit `de61902fab772bd4898484346469fdb0638f47c7` remains queued at the time of this pass; none of the pending checks is marked passed based on this source review.

### Next audit slice
Continue with the remaining backend route modules and service files, especially any direct `pg.Pool`/`pg.Client` construction, raw `APP_DATABASE_URL` use, and queries that combine Registry tenant IDs with tenant-owned tables. For each hit, classify it as Registry-only, target-aware tenant access, or a confirmed gap before changing code. Do not change already target-aware paths merely to make them look different.

### Tenant database access audit — pass 2 (2026-12-28)

Additional modules inspected: `server.ts`, `crmLeadsQuery.ts`, `crmRouting.ts`, `storage.ts`, `customerReviews.ts`, appointment availability/overlap services, `businessActivity.ts`, `crmCommunicationRunner.ts`, `communicationRunner.ts`, `routes/platformContent.ts`, and `tenant.ts`.

- No new direct tenant-database connection path was identified in these additional modules.
- `communicationRunner.ts` creates a Registry connection for central queue scheduling/coordination; tenant-specific work is delegated to the target-aware communication services and `withTenant`.
- `routes/platformContent.ts` uses separate Registry pools for platform content/contact data; these are control-plane data paths, not tenant business database connections.
- `tenant.ts` resolves tenant/domain identity through the Registry pool; it does not read tenant-owned business tables.
- The appointment, review, CRM query/routing, storage-object, and business-activity helpers are invoked with tenant-scoped database clients or operate on non-PostgreSQL storage; no independent tenant connection was found in the inspected files.

Audit conclusion so far: the inspected application route and worker paths show no confirmed remaining primary-only tenant SQL connection. This is a source inspection conclusion only, not a full audit sign-off: finish reviewing the remaining backend modules and deployment scripts, then validate with tests/CI. Do not refactor Registry-only pools into tenant pools.

### Legacy migration script safety guard (2026-12-28)

- Source review found that `backend/scripts/migrate-tenants-to-databases.ts` is a legacy one-time migration: for a business with no legacy or normalized assignment it creates a primary Dedicated database. That behavior is not the current Shared/Dedicated placement-policy workflow.
- Added a fail-closed operator opt-in: the script now exits unless `ALLOW_LEGACY_TENANT_DATABASE_MIGRATION=true` is explicitly set. This prevents an accidental routine invocation from creating primary Dedicated databases under the current Shared default.
- The script still skips businesses already represented by a legacy mapping or normalized assignment. The guard does not run the script, change any existing business, or access Production.
- Use this legacy script only for a specifically reviewed legacy migration plan. It is not the mechanism for new business signup, Super Admin provisioning, or moving an existing business between storage targets. New placement and future moves must use the normalized storage workflow.
- This code change is branch-only and awaits CI verification.

## Tenant-routing inventory — consolidated pass (2026-12-28)

### Scope
Completed a repository-tree inventory of all 86 TypeScript/JavaScript files under `backend/src` and `backend/scripts`. Each file was checked for direct PostgreSQL Pool/Client creation, raw connection environment variables, Registry storage-catalog lookups, and SQL query entry points. Higher-risk route, worker, provisioning, resolver and migration files were then inspected in context, including the callers of the central communication-inventory and tenant outbox paths.

### Final classification from source review
1. **Tenant business data:** route handlers and services use `withTenant(tenantId, ...)` or receive a tenant-scoped `PoolClient`. The resolver selects the normalized server/database target. The Registry pool is used to look up the assignment and, only for legacy businesses, the existing legacy mapping.
2. **Central Registry/control plane:** owner and Super Admin provisioning, storage catalog, platform accounts, domain/token resolution, communication dispatch queue, provider inventory, push/communication tenant enumeration, business-sync ledger and platform content use Registry connections by design. These must not be redirected to tenant databases.
3. **Operational target-aware access:** tenant schema migration, CRM cleanup, PII index backfill, lead-delete grants and Google Calendar sync use the normalized assignment/server-aware resolver or delegate tenant SQL to target-aware services. Legacy fallback is retained only for the documented pre-normalized businesses.
4. **Object storage:** media routes use tenant-scoped object keys; no direct PostgreSQL tenant pool is opened in those handlers.
5. **Legacy one-time migration:** `migrate-tenants-to-databases.ts` was the only confirmed operational path whose unassigned-business behavior could create a primary Dedicated database outside the new policy. It is now disabled unless `ALLOW_LEGACY_TENANT_DATABASE_MIGRATION=true` is explicitly provided. It is not called by the new provisioning flows or by the reviewed GitHub Actions workflows. The tenant schema deployment workflow uses the separate target-aware `migrate-tenant-schemas:deploy` command.

### Conclusion and limitations
- No additional confirmed primary-only tenant-data connection was found in the 86-file source inventory.
- No further tenant routing refactor was made: Registry-only and target-aware paths were left intact to avoid duplicating or destabilizing working code.
- This is a code-routing inventory, not proof of live server connectivity, runtime role privileges, RLS isolation under adversarial conditions, or Production readiness.
- The CI runs for the current branch head are still queued; no pass/fail conclusion is drawn from them. CI must finish before the move workflow work begins.
- Production role audit (`npm run audit:db-roles`) and the read-only existing-tenant preflight remain explicit activation gates requiring the user's authorization and are not run by this source audit.

### Next engineering sequence
1. Obtain green CI for the latest code commit; inspect and repair any failures.
2. Complete any CI-only or test-coverage gaps revealed by those runs.
3. Begin the separately scoped existing-business move workflow using the previously documented snapshot/copy/validate/cutover/rollback contract. No direct assignment update or destructive source cleanup is permitted.
4. Produce a consolidated Gemini review package after the implementation and verification pass: architecture decisions, exact implemented paths, migrations, tests and results, remaining operational gates, and known limitations. The PR and docs can be shared for read-only review; no GitHub write permission is needed for Gemini to review exported documents.

### PR base drift and unrelated waitlist API fix — review before merge (2026-12-28)

- Current comparison reports the PR branch is 2 commits behind current `main` and 511 commits ahead (existing branch history). The two commits present on `main` but not on the branch are `9b9fc247` (waitlist service FK error mapped to HTTP 409) and `919ef62a` (revert removing that helper from main). This drift must be reconciled and reviewed before merge; no rebase/merge was performed in this pass.
- The PR branch contains the equivalent helper as commit `27fe64e` in `backend/src/catalogMutationErrors.ts`, imported by `routes/catalog.ts`. It is an independent waitlist/catalog API behavior fix, not part of Shared/Dedicated storage. Because current main explicitly reverted the helper, do not silently drop or reintroduce it during branch synchronization. Confirm with the product owner whether it should remain in this PR or be moved to a separate PR.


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

Source inspection confirms the routing calls above, but the existing communicationQueue.integration.ts and communicationRunner.test.ts do not by themselves prove the complete Worker → tenant Outbox → central queue → Wakeup recovery path with two tenants sharing one physical database and a second Shared target on another server. The Shared provisioning integration test does not currently exercise communication Outbox/Worker behavior. Add an integration test using the existing storage resolver and real PostgreSQL test fixtures (provider adapter stubbed; no external SMS send) that proves:

- two tenants on one Shared target can relay and process their own messages without cross-tenant reads/updates;
- one tenant on a second server/Shared target is resolved correctly by the same Worker;
- a failed post-commit Relay creates a central Wakeup, then targeted Wakeup recovers the correct tenant only;
- duplicate Relay/Wakeup retries are idempotent, generation fencing preserves concurrent wakeups, and >25 / >100 pending rows are drained in bounded follow-up batches;
- tenant database unavailability keeps the central job recoverable and does not mark the Outbox terminal while its state is unknown;
- The SQL fixture now verifies cross-tenant Outbox reads and writes are denied at the app_runtime/RLS boundary; the end-to-end API test must additionally prove that privileged Super Admin detail reads remain tenant-scoped.

Do not create a second communication worker or a second relay implementation. Extend the existing communication queue/outbox tests and Shared storage integration harness. This is a test-coverage gap, not evidence of a confirmed routing defect. CI is still pending; no live Staging or Production validation has been performed.


### Safety Sweep — provisioning/readiness lifecycle cross-check (2026-12-28)

A follow-up read of both `backend/src/provisioning.ts` and the Super Admin business-creation route in `backend/src/routes/admin.ts` confirms neither supported creation flow intentionally exposes a newly provisioned tenant to the Safety Sweep while its storage target is still provisioning:

- The Registry business is initially created as `suspended`.
- For a new Dedicated target, schema setup, tenant migrations, RLS audit, and an `app_runtime` connection probe run before the target is marked `ready`.
- For Shared, signup selects an already initialized target and calls `assertProvisioningTargetReady` before inserting the tenant assignment.
- The storage operation is marked succeeded and the tenant assignment is written before the Registry and tenant business rows are changed to `active`.

Therefore, a normal successful owner-signup flow should not create an active tenant assignment pointing at a target that is still in its initial provisioning state. This check does not certify the separate Super Admin creation path, later server disablement, manual lifecycle edits, or every failure-recovery state; those remain separate review/test items.

The Safety Sweep intentionally enumerates active businesses with a normalized assignment (or eligible legacy mapping), not only assignments currently marked ready. If an active tenant's target is disabled, malformed, or no longer ready, `withTenant` fails closed and the sweep records a failure rather than silently skipping the tenant. The failed cycle is retried from the beginning on a later scheduled run. This is safer than hiding an active tenant with an invalid assignment, but can keep a full sweep from completing until the assignment/server is repaired. No automatic skip, lifecycle mutation, Safety Sweep enablement, or schedule change was made.


### Safety Sweep and targeted Wakeup failure matrix — source review (2026-12-28)

This section records the detailed failure-path review of `backend/src/communicationQueue.ts`, `backend/src/communicationRunner.ts`, `backend/src/routes/communicationRecovery.ts`, and their current tests. It is source-level verification only; no live storage target or Production process was exercised.

#### Safety Sweep cursor and retry behavior

- The Safety Sweep uses a Registry advisory lock, enumerates active businesses with either a normalized `tenant_storage_assignments` row or an eligible legacy `tenant_databases` row, and processes at most 50 tenants per invocation with concurrency 10.
- Each tenant's status reconciliation, Outbox relay, and monthly summary repair is isolated in its own error-handling block. One tenant failure does not prevent the other tenants in that batch from being attempted.
- The cursor is persisted only after the entire concurrency chunk has been attempted. If the process exits before that checkpoint, the next invocation starts from the prior cursor and safely repeats the chunk.
- A failure in any chunk sets the persistent `sweep_has_failures` flag. When the cursor reaches the end, the sweep does not advance `last_full_sweep_at`; it resets the cursor so the next scheduled cycle retries from the beginning. Only a full cycle without current or prior-cycle failures advances the completion timestamp.
- If a tenant's active assignment points to a disabled, malformed, or unavailable target, target resolution fails closed through `withTenant`. The sweep records the failure; it does not silently fall back to another server or mark the tenant processed successfully.
- The Runner preflight reads only Registry state. A transient Registry preflight error receives five bounded checks (with 1s, 3s, 7s, and 15s delays); if still unavailable, the Runner skips that trigger and waits for the next configured interval. It does not call the API without confirmed Registry work.

#### Targeted Wakeup lease and recovery behavior

- The Runner checks the central Wakeup table every 30 minutes by default. The API claims at most 50 due Wakeups, sets a 180-second lease, and processes at concurrency 10.
- A process crash after claiming a Wakeup leaves the row leased; after the lease expires, it is eligible for another claim. Reprocessing is designed to be safe because the central queue insert is idempotent on `(tenant_id, communication_id)`.
- A concurrent new Wakeup increments the row's generation. A worker deletes only the generation it claimed; if a newer generation exists, the stale delete cannot remove it and the worker releases the lease for prompt processing.
- A successful pass that relays a full 100-row batch makes the Wakeup immediately eligible for another bounded pass. A processing failure attempts to release the lease and reschedule with exponential backoff capped at 30 minutes.
- If the Registry is unavailable during that failure-reschedule write, the code logs that manual recovery may be required. If the process crashed instead, the existing lease expiry allows another attempt after 180 seconds.
- Normal post-commit relay failure is supposed to create a central Wakeup. If both the tenant relay and the subsequent Registry Wakeup insert fail, there is no durable central recovery marker for that tenant. Because the Safety Sweep is currently disabled by default, automatic discovery of that particular double-failure case is not guaranteed until another mechanism or an enabled sweep finds the pending tenant Outbox row. This is a known recovery gap, not a confirmed data leak or cross-tenant routing defect.

#### What the existing tests actually prove

- `communicationQueue.integration.ts` verifies central Wakeup generation increments and that an older generation cannot delete a newer one. It also exercises central dispatch queue claiming and expired job-lease recovery. It does not invoke the real `runCommunicationRelayWakeups` processor or inject a simultaneous tenant-relay + Registry-Wakeup failure.
- `communicationRecovery.test.ts` verifies the Runner schedules Worker and targeted Wakeups while the Safety Sweep is disabled, and that an enabled Sweep invocation processes only one 50-tenant batch. These are Runner scheduling tests, not multi-target tenant-routing integration tests.
- `communicationRunner.test.ts` verifies Registry-only preflight and the disabled-Sweep guard. `communicationQueue.test.ts` verifies the isolated Outbox relay helper and related lifecycle logic; it does not provide full Wakeup processor failure-injection coverage.
- No existing test currently proves the real Safety Sweep across two tenants sharing one physical Shared database plus a tenant on a second Shared server and a Dedicated target. No existing test injects a mid-sweep process interruption and then asserts the real cursor resumes correctly.
- Consequently, the previously documented multi-target end-to-end and failure-injection test requirement remains open. The current source review supports the routing design, but does not certify its behavior across real multi-target PostgreSQL fixtures.

#### Safety boundary

No code, migration, Runner environment variable, Safety Sweep enablement, schedule, or Production configuration was changed as part of this review. The Safety Sweep remains disabled by default. The separate `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` remains read-only and unchanged until the explicitly authorized post-Production documentation pass.


#### Safety Sweep cadence and recovery latency

- The configured default interval is 20 hours. The Runner schedules one Safety Sweep invocation per interval; it does not immediately loop through all remaining batches when the API reports `hasMore=true`.
- Each invocation processes at most 50 tenants. Therefore, for example, 100 eligible tenants require at least two scheduled invocations (roughly 40 hours from the first batch), and 200 require at least four (roughly 80 hours), assuming no failures. A failed full rotation restarts from the beginning on the next scheduled invocation.
- This is a low-frequency safety net, not a prompt delivery/recovery mechanism. The normal path remains post-commit Relay, central Worker, and the 30-minute targeted Wakeup schedule. Because the Safety Sweep is disabled by default, it currently provides no automatic fallback unless explicitly enabled in a separately approved environment/configuration.
- No cadence, batch size, or schedule was changed. Any future adjustment must account for Registry load, target-server availability, API wake-up cost, and the fact that one sweep invocation may touch up to 50 businesses across multiple storage servers.


#### Existing shared-storage integration fixture — physical-server limitation (2026-12-28)

A further check of `backend/integration-tests/sharedStorageProvisioning.integration.ts` found that the test config assigns the same `STORAGE_INTEGRATION_DATABASE_URL` value to both `STORAGE_SERVER_PRIMARY_ADMIN_DATABASE_URL`, `STORAGE_SERVER_PRIMARY_DATABASE_URL`, `STORAGE_SERVER_SECONDARY_ADMIN_DATABASE_URL`, and `STORAGE_SERVER_SECONDARY_DATABASE_URL`.

Accordingly, this integration test verifies that the application:
- persists and resolves distinct logical `server_id` values (`primary` and `secondary`);
- selects the requested server for owner signup and Super Admin creation;
- provisions a Dedicated database on the logical secondary target and can complete its deletion flow.

It does **not** prove connectivity, provisioning, migration, or runtime routing across two physically independent PostgreSQL servers. Both logical server credentials point to the same PostgreSQL instance in this fixture. The existing test therefore must not be counted as the required second-server integration test.

The missing test needs two isolated PostgreSQL endpoints (or two independently addressable PostgreSQL services), with separate admin/runtime credentials and explicit assertions that the same database name on each server is a different physical target. This remains an integration-environment requirement; it must not be simulated by simply aliasing both server variables to one URL.



### Runtime process and credential wiring — source review (2026-12-28)

This section distinguishes which executable needs Registry access, tenant runtime credentials, or storage-admin credentials. It is based on the current branch source and package scripts; it is **not** proof of the environment variables configured in Railway.

#### API process

- `backend/src/server.ts` starts the HTTP API. The API imports the shared database module, whose central `pool` uses `APP_DATABASE_URL` for Registry access.
- Tenant requests are routed lazily by `backend/src/db.ts`: it reads the tenant's normalized storage assignment from Registry, then calls `resolveReadyStorageAssignment(..., process.env)`.
- `backend/src/storageTargetResolver.ts` expects a runtime connection variable named `STORAGE_SERVER_<NORMALIZED_SERVER_ID>_DATABASE_URL`. The legacy `APP_DATABASE_URL` fallback is only for server ID `primary`; a non-primary server has no implicit fallback.
- The runtime URL must use the least-privileged `app_runtime` login. The resolver rewrites its database path to the assigned database name and keys pools by `server_id:database_name`. Shared tenants on the same server/database reuse a pool; a different server remains a different pool even if the database name is the same.
- The API does not enumerate every enabled Registry server and validate all its runtime URLs at process startup. A missing/malformed URL is discovered when a tenant assigned to that target is first routed, and that request fails closed as `tenant_database_unavailable`. Therefore, deployment readiness must verify every enabled server that has active tenant assignments, not just that the API process starts.

#### Communication Runner

- The executable is `backend/src/crmCommunicationRunner.ts`, exposed as `npm run start:crm-communication-runner`.
- `parseCommunicationRunnerConfig` requires `APP_DATABASE_URL`, `COMMUNICATION_API_URL`, and `COMMUNICATION_RECOVERY_TOKEN` (plus optional scheduling/SSL settings). Its Registry preflight uses `APP_DATABASE_URL`; its work is sent to the API over HTTPS.
- The Runner does not import `db.ts` or `storageTargetResolver.ts`, and it never opens a tenant pool. It therefore does **not** need `STORAGE_SERVER_*_DATABASE_URL` or storage-admin credentials. Its database permission should remain Registry-only.

#### Tenant-aware standalone jobs

- `npm run process-push-outbox` runs `backend/scripts/process-push-outbox.ts` → `runPushRecovery()`. It enumerates active businesses from Registry, then calls `processPushOutboxForTenant` for each tenant; that service uses `withTenant`. This process needs Registry access and runtime URLs for every server on which an enumerated tenant may reside.
- `npm run process-communication-relay` runs `backend/scripts/process-communication-relay.ts` → `runCommunicationRelay()`. The relay performs tenant Outbox work through `withTenant`; it likewise needs Registry access and runtime URLs for every server it may visit.
- These are explicit one-shot package scripts, not the HTTP-only Runner. The current API startup comment says Push Recovery remains event-driven and its 24-hour full-tenant scan is disabled; the existence of the standalone script must not be mistaken for an automatically scheduled Production service. Any future scheduled deployment of either script must receive the same complete runtime-server credential set as the API, and must be separately approved/configured.
- The scripts do not require storage-admin URLs for ordinary runtime reads/writes. Admin URLs are for provisioning/schema/role administration and must be kept separate from `app_runtime` URLs.

#### Credential matrix

| Process | Registry URL | Runtime URL for every assigned/enabled server | Storage-admin URL |
| --- | --- | --- | --- |
| API | `APP_DATABASE_URL` | Yes | Only for routes/operations that provision or administer targets |
| Communication Runner | `APP_DATABASE_URL` | No | No |
| Push Recovery one-shot | `APP_DATABASE_URL` | Yes | No |
| Communication Relay one-shot | `APP_DATABASE_URL` | Yes | No |
| Provisioning/migration job | Registry plus its operation-specific configuration | Where it runs runtime probes | Yes, for each target it provisions/administers |

#### What remains unverified

- Repository source and package scripts do not reveal the actual Railway service start commands or the environment-variable values/availability on the live API and Runner services. No Railway environment or Production service was inspected or changed in this review.
- No startup-wide preflight currently proves that every Registry server with active assignments has a valid `STORAGE_SERVER_<ID>_DATABASE_URL` and correct `app_runtime` credentials. Runtime resolution validates the selected server on demand.
- The physical-secondary integration fixture limitation recorded above still applies: primary and secondary URLs point to the same PostgreSQL endpoint. Thus source review proves the per-server environment-variable lookup design, but not independent second-server connectivity.
- Before Production sign-off, verify the API service has the runtime URL for every assigned server; verify Runner has Registry/API/token settings only; and verify any separately scheduled tenant-aware job has Registry plus all required runtime URLs. Do not copy storage-admin credentials into the Runner. Perform these checks in an explicitly isolated Staging environment first; no Production inspection or change is authorized by this document.

No application code, deployment command, Railway variable, credential, schedule, Safety Sweep setting, or Production resource was changed as part of this review. `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` remains unchanged pending the post-Production documentation authorization.


### Super Admin target routing — functional source review (2026-12-28)

Reviewed the target-selection calls in `backend/src/routes/admin.ts`. This is a source-level functional routing review, not a live integration test or a security certification.

- `getTenantAdminConnectionString` reads the normalized tenant assignment and target/server state from Registry, checks readiness and expected database naming, then resolves the admin URL for the selected server and database. The eligible legacy mapping uses the primary server.
- The business status update and business-sync recovery paths use this helper. Domain creation, verification and deletion also use it.
- Communication queue detail and Outbox-only lookup use the same helper; the detail lookup includes both tenant ID and communication ID.
- Business creation and deletion use the selected placement's server and database directly. Shared deletion invokes the tenant-row deletion routine; Dedicated deletion drops the dedicated database. These paths must still be exercised in isolated integration tests.
- Registering a storage server checks the admin connection and checks that a runtime URL is configured. The registration check alone does not establish that the runtime URL successfully connects to every assigned database; provisioning and deployment verification need their own runtime probes.
- The review does not establish that all possible routes are covered, nor that real multi-server execution succeeds. Existing CI and isolated multi-server integration gates remain open. No Production operation or configuration change was made.



### Follow-up review and current CI status (2026-12-28)

- Rechecked PR #168 after the Super Admin functional routing review. The current HEAD remains `e0b6e8dd3e9c6e288cf5a1e9a94b56f8b1dee6bf`; the PR remains Draft/open/unmerged.
- Requeried GitHub Actions for that exact HEAD: all 12 workflows are still queued; none has completed. The PR description's earlier CI snapshot referred to an older commit and was corrected to the current HEAD. No check is represented as passing.
- The Super Admin source review identified verification boundaries, not a confirmed code defect that can safely be patched from source inspection alone: storage-server registration checks configuration, while each actual target provisioning path performs its own runtime connection probe; the live Railway start commands and environment values remain unverified. Do not treat registration alone as proof that all assigned databases are reachable.
- The remaining communication-document discrepancies are deliberately deferred: `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` is unchanged per the explicit instruction to wait until after Production activation. Its retry wording and stale PR references must be reconciled only at that authorized documentation stage.
- No application code, migrations, environment settings, Safety Sweep enablement/schedule, Production database, or tenant assignment was changed in this follow-up.


### Owner-signup Runtime activation gate — functional defect fixed (2026-12-28)

A source review of `backend/src/provisioning.ts` found an asymmetry in the owner self-signup path:

- Dedicated provisioning configured the tenant runtime role and attempted a runtime connection, but its probe only ran `SELECT 1`.
- Shared owner signup did not perform a runtime connection probe before the final Registry transaction activated the business and inserted its storage assignment.

This meant the owner-signup flow could proceed to activation without proving that the configured `app_runtime` connection could enter the new tenant context and read the newly initialized tenant business row on the selected target.

**Fix committed:** `001f82d7bcf0aeb715a65843b9101b73e58e9b0c`.

- Added `verifyTenantRuntimeAccess(serverId, databaseName, tenantId)` in `backend/src/provisioning.ts`.
- The probe connects using `runtimeConnectionStringForTarget`, opens a transaction, sets transaction-local `app.current_tenant`, and requires exactly one matching `public.businesses` row.
- The same probe now runs after tenant business and Push initialization and before the final Registry assignment/activation transaction, for both Shared and Dedicated owner-signup paths.
- On failure, provisioning enters its existing cleanup/recovery path and does not activate the business.
- The existing `sharedStorageProvisioning.integration.ts` exercises owner Shared signup and owner Dedicated signup; when the integration suite runs, both now pass through this runtime access gate. The integration fixture still aliases primary and secondary URLs to one physical PostgreSQL endpoint, so it does not validate independent physical servers.

**Verification status:** source change and documentation only at this point. CI has not yet reported a build or integration result for this commit. No Production database, Railway setting, storage assignment, Safety Sweep setting, or live tenant was changed.


### Combined CRM/communication Runner — cleanup child credential correction (2026-12-28)

A follow-up executable-path review found an important qualification to the earlier credential matrix:

- `backend/src/crmCommunicationRunner.ts` starts the HTTP-only communication Runner **and** schedules `backend/scripts/cleanup-expired-crm.js` as a child process at the existing 22:00 and 23:00 UTC schedule. The child inherits the parent environment (`env: process.env`) and is launched with `--apply`.
- The communication Runner loop itself uses the Registry/API/token settings and does not open tenant pools.
- The scheduled CRM cleanup child is different: it requires `SUPERADMIN_DATABASE_URL` for Registry inventory/coordination and the runtime URL `STORAGE_SERVER_<ID>_DATABASE_URL` for every storage server hosting an active assigned tenant. It resolves each tenant using the normalized assignment and processes each tenant under its own tenant context. It does not need storage-admin URLs for this cleanup.
- Therefore, describing the deployed combined `start:crm-communication-runner` service as needing only `APP_DATABASE_URL`, `COMMUNICATION_API_URL`, and `COMMUNICATION_RECOVERY_TOKEN` is incomplete. Those are the communication loop's required settings; the combined service also needs the cleanup child's Registry and per-server runtime settings, or the scheduled cleanup will fail when invoked.
- The previous statement that the Runner service needs no tenant runtime URLs is true only for the communication HTTP loop, not for the combined executable that also launches CRM cleanup.

No Railway environment was inspected or changed. The actual service configuration remains unverified and must be checked in isolated Staging. `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` remains unchanged per the explicit post-Production documentation restriction.


### Background maintenance and migration scripts — functional routing review (2026-12-28)

Reviewed the current branch implementations of `cleanup-expired-crm.ts`, `sync-google-calendar.ts`, `process-push-outbox.ts`, `process-communication-relay.ts`, `grant-lead-delete.ts`, `backfill-customer-pii-indexes.ts`, `migrate-tenant-schemas.ts`, and `migrate-tenants-to-databases.ts`.

- CRM cleanup builds each tenant connection from the normalized assignment (server + database) and runs each tenant's work under that tenant's own context. Its central communication-queue cleanup is Registry-scoped by tenant ID. It validates the full physical-target inventory before starting destructive cleanup. Shared tenants may share a physical database but are processed as separate logical tenants.
- Google Calendar scheduled sync enumerates active Registry businesses and delegates each tenant's jobs to `processGoogleCalendarJobs`, which uses `withTenant`; the sync script closes tenant pools on exit.
- Push Recovery and Communication Relay one-shot scripts call the target-aware services and close tenant pools. Their actual scheduling remains a separate deployment concern.
- `grant-lead-delete.ts` resolves normalized targets and deduplicates grants by physical `server_id/database_name`, so a Shared target receives the grant once rather than once per tenant.
- `backfill-customer-pii-indexes.ts` resolves normalized Shared/Dedicated assignments and sets the tenant context inside a transaction before rebuilding that tenant's indexes.
- `migrate-tenant-schemas.ts` groups logical assignments by physical target, validates every mapped business row, and applies/postflights schema migrations once per physical target. It uses the selected server's admin URL.
- `migrate-tenants-to-databases.ts` is explicitly documented and gated as a legacy one-time migration. It requires `ALLOW_LEGACY_TENANT_DATABASE_MIGRATION=true`, skips businesses already assigned in the normalized catalog, and is not a routine Shared/Dedicated provisioning path.

No additional confirmed routing defect was found in these inspected scripts. This is source review only; no maintenance script, migration, or live database was executed. In particular, the legacy migration script must not be enabled as part of normal Shared rollout.


### Business status synchronization and recovery — focused source review (2026-12-29)

- Reviewed the Super Admin status route and the business-sync recovery retry implementation in `backend/src/routes/admin.ts`, and the lease/journal helpers in `backend/src/businessSync.ts`.
- Status changes create a durable sync operation. For non-active states the Registry is updated first; for activation the tenant business row is updated first. A failure after operation creation is marked for recovery where possible, and the API reports pending recovery rather than success.
- The retry handler resolves the tenant target from the Registry and supports status, profile and domain operations. Status/profile completion is recorded in a Registry transaction; domain retry uses its own sequence of writes. The lease helper allows retry of pending, needs-attention or expired-running operations.
- This is a source-level confirmation of the status and retry paths, not a full verification of all profile write entry points, concurrent operations, or crash recovery. Those remain open. Deletion lifecycle cross-check remains open as well.
- CI correction: at HEAD `bf7b854d7d200d9175fb703102060c3500e055fe`, a fresh PR workflow query returned 12 queued runs, including provisioning/deletion integration and Shared tenant isolation smoke tests. No completed results or commit statuses were returned. Queued is not passed; the cause of the queue is not established. No Production changes or migrations were performed.

### Owner business-profile update path — focused source review (2026-12-29)

Reviewed `backend/src/routes/manage.ts`, `backend/src/schemas.ts`, and the owner-facing `web/components/manage/BusinessPanel.tsx` save flow on the Shared/Dedicated implementation branch.

- The owner-facing business settings panel sends the business name, phone, WhatsApp number, email, about text, and its supported configuration sections through the single `PATCH /business` route. The route runs tenant reads/writes through `withTenant(req.tenantId, ...)`; it does not use the primary/default database directly for tenant profile data.
- The route locks the current tenant business row, merges only the supplied top-level config sections with the existing config, validates the merged config, and creates a durable `business_profile` sync operation before updating the tenant row. The desired full profile is persisted in the Registry operation journal.
- After the tenant transaction succeeds, the route mirrors the profile fields into `public.businesses` in the Registry and completes the operation in that Registry transaction. If the mirror/completion step fails, it marks the operation for recovery where possible and returns a pending-recovery response; the Super Admin retry path reviewed above resolves the tenant target from its Registry assignment and reapplies the recorded desired profile.
- The inspected owner UI uses this same route for its visible profile/config save. Searches for direct business-profile UPDATE statements found the profile write in this route; the other observed business-row writes are provisioning, migration, or status lifecycle operations, not an alternate owner profile editor.
- `BusinessPatch` currently accepts name, phone, WhatsApp number, email, about text, and config. The owner UI's supported profile/config sections (including branding, social links, address visibility, announcement, reviews, contact options and order flow) are carried through `config`; the merge preserves config sections not included in a request.
- Functional routing conclusion: the profile update path is target-aware for Shared and Dedicated tenants because the tenant-side read, lock, and update are all executed inside `withTenant`. The Registry mirror is intentionally central and keyed by tenant ID.

Limitations / follow-up:
- This was source inspection, not an executed owner-profile integration test against physically separate Shared and Dedicated PostgreSQL targets.
- Still to verify: tenant transaction commit failure after the Registry operation is created, Registry outage/retry, simultaneous profile and status changes, duplicate submissions while an operation is pending, and process interruption between tenant commit and Registry mirror. Existing recovery code provides a durable retry path, but these failure/concurrency cases are not yet proven end-to-end.
- The route's generic pending-recovery message says the profile was saved to the tenant database. A failure at the tenant transaction commit boundary could mean that statement is not necessarily true; confirm actual error paths and consider making the response wording neutral before declaring this flow fully verified.
- No Production data, configuration, database, migration, or tenant assignment was changed. `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` remains untouched pending the previously agreed post-Production authorization.

### Recovery inventory compatibility with Shared / multi-server storage — confirmed gap (2026-12-29)

A focused comparison of Registry migration `043_business_sync_recovery.sql`, storage migration `044_storage_target_registry.sql`, and the Super Admin recovery route/UI found a remaining incompatibility:

- Migration 043 defines `app.v_tenant_storage_recovery` by joining businesses to legacy `app.tenant_databases` and checking `pg_database` on the Registry connection's own PostgreSQL server.
- Migration 044 creates the normalized `app.storage_servers`, `app.storage_targets`, and `app.tenant_storage_assignments` catalog, but does not replace `app.v_tenant_storage_recovery`.
- The Super Admin `GET /business-sync-recovery` endpoint still reads that view and returns its rows as `storage_mappings`; the platform-admin UI displays every non-`mapped` row as an exceptional storage assignment.
- Therefore a Shared tenant represented only by `tenant_storage_assignments` can be reported as `missing_mapping`. A Dedicated target on a different PostgreSQL server can be reported as `database_missing`, because the view checks the Registry server's `pg_database` catalog rather than the assigned target server. These are false positives, not proof that the actual tenant database is missing.
- The actual business-sync retry path is separately target-aware: it resolves the tenant admin connection through `getTenantAdminConnectionString(registry, tenantId)`, which uses the persisted normalized assignment. This does not repair the inaccurate recovery inventory.

Required follow-up before calling recovery fully compatible:
1. Replace the legacy-only recovery view with a Registry-catalog-based view over normalized assignments, targets and servers. It must report logical assignment/readiness state without pretending that a remote server's physical database can be inspected from the Registry connection.
2. Preserve a clearly labeled legacy-fallback state only where the runtime resolver still permits it; include Shared/Dedicated mode and server/target identity in the returned recovery data where useful.
3. Update the Super Admin recovery UI/types to show those states without presenting a Registry-local `pg_database` result as physical proof.
4. Rewrite `docs/BUSINESS_SYNC_RECOVERY_RUNBOOK.md` for normalized Shared/Dedicated/multi-server assignments after the implementation is fixed. Its current instructions explicitly describe Dedicated-only recovery, one `DATABASE_ADMIN_URL`, and the legacy `app.tenant_databases` mapping; those instructions are obsolete for the current branch.
5. Add disposable integration assertions for Shared, Dedicated on primary, Dedicated on a second server, missing assignment, disabled server, and target not ready. No remote physical database inspection should be claimed unless a connection to that target server was actually made.

The status/profile/domain retry handler itself resolves the persisted target and applies the immutable desired state through that target connection. Source inspection only; no retry was executed, no live database was queried, and no Production change was made. This recovery-inventory gap remains open and must be resolved before Stage 6 is marked complete.

### Business-sync recovery test coverage — source review (2026-12-29)

- The disposable SQL fixture `backend/tests/fixtures/business-sync-recovery-assertions.sql` checks Registry ledger privileges, one open operation per tenant/resource, recovery-view visibility, expired lease visibility, immutable operation identity/desired state, and removal from the recovery view after completion.
- The inspected `.github/workflows/business-lifecycle-integration.yml` applies migration 043 and migration 044, but does not execute `business-sync-recovery-assertions.sql`.
- Correction after inspecting the actual `backend/integration-tests/platformAuth.integration.ts`: the existing `npm run test:platform-integration` does exercise the HTTP lifecycle. It covers an owner profile update and Registry/tenant parity, Super Admin status suspend/reactivate and parity, domain create/delete parity, a successful profile recovery retry, and a missing-mapping retry that remains in needs-attention and appears in the recovery view. It also exercises the Dedicated deletion flow, including unresolved communication blockers, backup attestation, Google OAuth revocation, deletion completion, and recovery when the Dedicated database was already dropped.
- The business-sync lifecycle cases in this integration suite are Dedicated/primary-target based. It does not inject failures between the two database writes, test retry of status/domain operations, test lease expiry/contention or process interruption, or exercise business-sync recovery on Shared/secondary-server targets. Separately, `npm run test:shared-storage-integration` covers Shared deletion of one tenant while preserving another business in the same Shared database and keeping the Shared target ready; it also covers Dedicated deletion on a secondary logical server ID. The primary/secondary URLs in that integration fixture are aliases to the same physical PostgreSQL endpoint, so it does not prove a physically separate second server.
- The fixture's legacy storage-view expectation must be revised alongside the normalized Shared/multi-server recovery view described above. Do not add the old fixture unchanged as proof of Shared compatibility.
- CI has not executed these tests yet: the latest inspected PR runs were queued, not completed. The test coverage exists in source but is not a passed result.

### Business deletion saga — focused source review (2026-12-29)

Reviewed the Super Admin deletion approval/execution path in `backend/src/routes/admin.ts` and the deletion/operation contract in `backend/migrations/044_storage_target_registry.sql`.

Confirmed in source:
- Approval changes the Registry business status to `suspended` in the same Registry transaction as the approval/audit record.
- Execution obtains the persisted tenant placement, validates the requested database name against the resolved Shared/Dedicated target, and connects through that target's configured server admin URL. Shared and Dedicated deletion branches are distinct.
- Before external deletion it checks central communication queue reservations/outcomes and tenant Outbox reservations when the target database exists. A Shared target that is missing stops before media/data deletion.
- It reads tenant media keys, expands variant keys, validates the tenant-scoped manifest, and attempts Google Calendar token revocation before deleting the tenant database. It persists a target snapshot and manifest reference before deleting external media.
- Shared deletion removes tenant-scoped rows and retains the physical Shared database. Dedicated deletion drops only the assigned database. Final Registry work marks the storage operation succeeded, releases the assignment through `app.complete_tenant_storage_deletion`, retires an unassigned Dedicated target, removes the legacy mapping/business row, completes the deletion request and writes an audit entry in one Registry transaction.
- A per-request advisory lock prevents concurrent execution of the same deletion request. A failed attempt leaves the request approved and records the storage operation as failed where possible; a retry reuses the idempotency key and checks the stored target snapshot before continuing.
- A Dedicated database that disappeared after a prior interrupted deletion can be handled only when the same request already has an immutable operation snapshot and media manifest. If the database is missing without that snapshot, the route now fails closed and leaves the request approved/suspended for manual reconciliation. No move or reassignment of an existing business is performed by this deletion path.

Resolved in the branch after this source review:
1. The complete media manifest is now stored inside immutable `app.storage_operations.target_snapshot`; migration 046 requires a JSON-array manifest for new delete operations, and integration assertions verify the manifest is frozen.
2. Registry suspension is the central access gate: `app.is_tenant_subscription_accessible` gates public slug/domain resolution and owner management-token resolution. Background runners that enumerate active Registry businesses also stop selecting the tenant. The remaining check is to verify every entry point in isolated Staging.
3. Retry compares environment, target ID, server ID, database name, storage mode and schema version with the immutable snapshot. Any mismatch stops the retry.
4. External Google OAuth revocation now occurs only after the immutable target snapshot and media manifest are persisted. The integration test asserts this ordering.

Still open before Stage 7 can be closed:
1. Validate partial external-media removal and retry, successful Google revocation followed by a later failure, Shared row deletion followed by Registry finalization failure, and concurrent owner edits during deletion in isolated Staging.
2. Confirm the Super Admin UI/runbook exposes the retained operation ID, immutable media manifest and recovery state after the business row is removed.
3. Run the authored tests for prior-snapshot recovery after Dedicated DB removal and fail-closed behavior when the DB is missing without a snapshot; CI is currently queued.

Source review only. No deletion, backup, database connection, external object removal, OAuth revocation, or Production change was executed.

### Recovery inventory correction — implementation added, verification pending (2026-12-29)

The confirmed migration-043 / migration-044 mismatch has now been corrected in the branch:

- Added Registry migration `045_storage_target_recovery_inventory.sql`. It replaces the legacy-only view with a normalized catalog view over `tenant_storage_assignments`, `storage_targets`, and `storage_servers`. It reports assignment/readiness states and does not claim to inspect a remote server's physical `pg_database` catalog.
- Updated `GET /business-sync-recovery` to return server ID, target ID, mode, target lifecycle state, server enabled state and mapping source.
- Updated the Super Admin recovery UI to display the normalized placement and human-readable status.
- Added `backend/tests/fixtures/storage-recovery-view-assertions.sql`, covering two tenants on one Shared target, Dedicated on primary, Dedicated on a secondary server, disabled server, unready target, legacy-only mapping and missing mapping.
- Registered migration 045 in `backend/scripts/migrate-platform-registry.ts`, the manual Registry migration workflow and its idempotence/test steps. The business lifecycle disposable workflow also applies migration 045 after its second run of migration 043 and invokes the new fixture.
- Rewrote `docs/BUSINESS_SYNC_RECOVERY_RUNBOOK.md` for normalized Shared/Dedicated/multi-server placement. It explicitly distinguishes Registry readiness from physical database existence and prohibits retry during a storage move.

This is implementation and source review only. The SQL migration and fixture have not been executed because the relevant GitHub Actions runs remain queued; no live database or Production migration was run. Stage 6 remains open until the migration, fixture, route/UI behavior and retry flows pass in CI and isolated Staging. Even after the view is validated, a `mapped` status means Registry assignment/readiness is consistent; it is not proof that the physical database is reachable.

### Deletion media manifest correction — implementation added, verification pending (2026-12-29)

The deletion-saga gap identified above has now been addressed in the branch:

- The deletion route now stores the complete tenant-scoped media key list (including variants) as `media_manifest` inside `app.storage_operations.target_snapshot` before removing external objects or tenant data. The existing target-snapshot immutability trigger therefore also freezes the manifest.
- On retry, the route reads the manifest from the existing immutable snapshot and uses that exact list. It permits the currently discovered inventory to be a subset after partial deletion, but refuses to add keys that were not in the frozen manifest; that case requires manual reconciliation rather than silently expanding deletion scope.
- Added migration `046_storage_deletion_immutable_media_manifest.sql`. Its NOT VALID check constraint preserves legacy delete-operation rows for explicit reconciliation while requiring every new delete operation to include a JSON-array media manifest.
- Registered migration 046 in the central Registry migration runner and disposable Registry/lifecycle workflows. The Dedicated deletion integration test now asserts the retained operation has an array manifest and that attempts to alter the snapshot are rejected.
- `business_deletion_requests.storage_keys` remains a compatibility/recovery copy; the immutable operation snapshot is now the authoritative manifest.

This change has not been executed against PostgreSQL or CI because the relevant Actions runs remain queued. The existing Shared deletion path and partial-failure retry cases still require isolated Staging tests. Stage 7 remains open until those tests pass; no Production database, object store, OAuth connection, or tenant was touched.

### Consolidated status after recovery/deletion corrections (2026-12-29)

- **Stage 5 — owner business profile:** source path and UI-to-API routing reviewed; Dedicated/primary HTTP integration coverage exists. Failure injection, concurrent profile/status updates and recovery after commit interruption remain to be tested.
- **Stage 6 — business sync recovery:** retry handler uses the persisted target resolver. The false-positive Shared/secondary-server recovery inventory was corrected with migration 045, route/UI updates, a disposable fixture and a rewritten runbook. Migration/fixture execution and target-specific retry tests remain pending.
- **Stage 7 — deletion/recreation:** the deletion path uses the persisted server/target and distinguishes Shared row deletion from Dedicated database deletion. Shared neighbor preservation and target readiness are covered by `test:shared-storage-integration`; Dedicated primary deletion, secondary logical-server deletion, partial initialization, immutable media manifest, OAuth-before/after-snapshot ordering, prior-snapshot recovery after DB removal, and fail-closed missing-DB-without-snapshot assertions are authored in the integration suites. Partial external-media failure, failure after successful OAuth revocation, concurrent owner changes, Registry-finalization failure after Shared row deletion, and true physical second-server validation remain pending.
- **Current PR CI:** the last code/test-triggering head inspected was `e43b15e67f48f0259bab839e7e71399cc1e12ca4`; GitHub reported 12 workflow runs in `queued` state and no commit statuses, with no completed conclusions. The current PR head `c480822336f1fd826a796d7dffef27e5c14356fe` is a documentation-only follow-up and has no new workflow runs or statuses. The reason for queueing is not established; do not treat this as a passed or failed test. Per the agreed approach, leave the queued runs alone and batch the required tests later rather than repeatedly triggering them.
- PR #168 remains Draft/open/unmerged. No Production database, migration, tenant assignment, media object, OAuth grant, or customer communication was touched.

### Deletion side-effect ordering correction — implementation added (2026-12-29)

A second deletion-order issue was corrected after reviewing the complete route sequence:

- The route now reads and retains the encrypted Google refresh token without revoking it, closes the tenant connection, persists the immutable storage-operation snapshot and media manifest, and only then calls Google's revoke endpoint.
- External media removal and Shared-row/Dedicated-database deletion follow the durable snapshot and OAuth revocation.
- If OAuth revocation is unavailable or fails, the operation and manifest already exist and the request remains recoverable. A retry reuses the frozen manifest; it does not reconstruct or expand the deletion scope.
- The Dedicated deletion integration test now inspects the Registry during the mocked Google revoke call and asserts that the operation ID and media manifest were already persisted. It also asserts the manifest remains immutable after completion.

The test is authored but not executed; CI remains queued. No external OAuth call or deletion was performed during this source change.

### Missing Dedicated target handling — fail-closed correction and tests added (2026-12-29)

- The deletion route previously treated any missing Dedicated database as an empty tenant. That could create a new empty manifest after the source database was already gone, even when no immutable snapshot existed.
- The route now continues through a missing-Dedicated-database path only when the same deletion request already has a prior storage operation. The later snapshot checks must still match the exact environment, target ID, server ID, database name, mode and schema version, and the immutable media manifest must exist. Without that prior snapshot it returns `tenant_database_missing_without_snapshot` and leaves the request approved/suspended for manual reconciliation.
- Added integration coverage for both sides: an interrupted deletion with a previously frozen manifest can complete after the Dedicated database has disappeared; a missing Dedicated database with no prior snapshot is blocked and no new empty deletion operation is created. The existing partially initialized Dedicated database test remains separate.
- These integration assertions are authored but not executed; the CI runs remain queued. No database was dropped by this source change.

## Work checkpoint — 2026-12-29 11:45 Israel time (resume from this section)

This is the current continuation point. Use this checkpoint and the source sections above as the working record; do not repeat closed reviews unless a new code change or test result gives a reason.

### What was re-checked in this continuation

**Communication engine and storage routing — source review only**
- Reviewed `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` without editing it. Its logical separation remains correct: Tenant Outbox and customer/message content live with the tenant; dispatch queue, provider inventory ledger/routes and monthly summaries live in the central Registry.
- The plan does not yet describe the physical storage resolver (Shared/Dedicated, `server_id`, target assignment, runtime pool identity) in detail. This is a documentation gap to close only after the approved Production rollout, as previously agreed. Do not edit this plan now.
- Re-read `communicationQueue.ts`: tenant Outbox reads/writes and reconciliation paths use `withTenant(tenantId)`; Registry queue, provider inventory, wakeups, and monthly summaries remain central. Safety Sweep enumerates logical active businesses that have either a normalized `tenant_storage_assignments` row or a legacy `tenant_databases` row, then performs reconciliation/relay/summary work per tenant via the common resolver. It batches 50 tenants, concurrency 10, and relays up to 100 rows per tenant before enqueueing a targeted wakeup.
- Re-read `communicationRunner.ts`: `APP_DATABASE_URL` is the Registry preflight connection, not a direct Tenant DB connection. Worker defaults to 10 minutes, targeted Relay Wakeups to 30 minutes, Safety Sweep defaults disabled and has a 20-hour default interval. Manual Safety Sweep trigger is skipped while disabled. No schedule or setting was changed.
- Re-read `crmCommunicationRunner.ts`: the existing CRM cleanup child process is launched with inherited environment at its existing UTC schedule. Its tenant-aware cleanup script remains a separate validation item for isolated Staging; no environment was inspected or changed.
- Reviewed `communicationRunner.test.ts`, `communicationRecovery.test.ts`, and `communicationQueue.integration.ts`. Existing tests cover central queue leases/fairness, inventory, wakeup generation, runner scheduling, disabled Safety Sweep, and historical inventory after business deletion. They do **not** prove a full Worker/Relay/Safety Sweep run across multiple physically distinct tenant storage targets. This remains an explicit integration/Staging gap.
- The communication plan contains a few generic singular phrases such as “Tenant DB” and “before dropping the tenant database”; these are conceptual ownership descriptions, not explicit single-server routing code. Clarify the physical resolver in that plan only after Production rollout.

**Business update endpoint inventory**
- Owner-facing business profile endpoints in `routes/manage.ts`: `GET /business` and `PATCH /business`. The PATCH starts a durable `business_profile` sync operation, updates the tenant business row through `withTenant`, then mirrors the intended profile into Registry and completes the operation.
- Super Admin route inventory in `routes/admin.ts`: business profile is not separately edited by a Super Admin endpoint. The platform-side mutations are distinct: status (durable sync operation to Tenant + Registry), owner email verification (Registry identity), subscription (Registry entitlement), domains (durable Tenant + Registry sync), and deletion. New-business creation remains its own provisioning workflow.
- Therefore do not invent a second Super Admin profile-update flow or combine the owner and Super Admin creation flows. Continue checking the remaining profile-related entrypoints only where a separate route or service actually writes tenant-owned business fields.

### Current known open work — do not mark these as complete

1. Finish the Super Admin deletion recovery visibility review: confirm the deletion request list/detail can still expose the retained `storage_operation_id`, immutable `target_snapshot`, media manifest and failed/retry state after the business Registry row is removed.
2. Add/verify failure-injection coverage for partial media removal, successful Google revocation followed by later failure, Shared tenant-row deletion followed by Registry finalization failure, and concurrent owner changes during deletion.
3. Finish business-sync recovery tests: retry of status/domain operations, interrupted writes between Tenant and Registry, lease expiry/contention, and Shared/secondary-server recovery.
4. Add a true multi-target communication integration scenario: Worker/Relay/Safety Sweep must process multiple logical tenants across Shared and Dedicated assignments, including a distinct physical secondary PostgreSQL endpoint. Current central queue integration is not that test.
5. Complete Staging isolation and target-aware migration execution/postflight on disposable infrastructure. No Staging resources have been provisioned as part of this checkpoint.
6. Leave all 12 queued GitHub Actions runs alone for now. Batch them with the remaining test suite later; do not infer why they are queued.
7. Re-check current PR head and workflow states before reporting test status. PR #168 remains Draft/open/unmerged at the last verified checkpoint; no Production changes or migrations.

### Immediate next action

Inspect the Super Admin deletion request API and frontend together, especially the persisted operation ID and post-deletion visibility. Then document exact findings and move to the remaining failure-injection matrix. Do not edit `COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md`, enable Safety Sweep, change its schedule, merge PR #168, or touch Production.

### Super Admin deletion visibility — confirmed UI/API gap (2026-12-29)

Source review of `backend/src/routes/admin.ts` and `web/app/platform-admin/page.tsx` found that deletion recovery evidence is not yet visible to Super Admin after execution:

- `GET /deletion-requests` selects only requests in `pending` or `approved`; it does not return completed/rejected/cancelled history. It also omits `storage_operation_id`, the operation status, `target_snapshot`, and the frozen `media_manifest`. A failed saga attempt leaves the request `approved` while `app.storage_operations.status` becomes `failed`, but the current UI labels it simply as awaiting full deletion and offers the execute button without indicating that this is a retry or showing the prior operation state.
- The frontend `DeletionRequest` type contains only request identity/status/business/contact/database fields. The UI renders only the pending/approved request section and has no historical deletion/recovery section.
- Therefore, after successful deletion (where `tenant_id` is nulled and status becomes `completed`), the Super Admin UI cannot inspect the retained storage operation ID, original target snapshot, media manifest or final operation state, even though the Registry retains the deletion request and storage operation records.
- The execution prompt/confirmation in `executeDeletion()` still specifically says to create a Railway backup for a Dedicated database. That wording is not correct for a Shared target or a non-Railway/secondary storage server. The actual operator procedure must be target-aware and must not imply that a Shared database can be backed up as though it belonged only to one business.
- No code was changed in this review step. This is a confirmed functional/documentation gap, not a claim that the underlying immutable operation data is missing.

Required follow-up before Stage 7 sign-off:
1. Extend the Registry API to expose deletion operation metadata for pending, approved, failed/retryable and completed requests, including operation ID/status and the immutable target snapshot. Expose the manifest in a controlled Super Admin view (at minimum count and inspectable details).
2. Add a historical deletion/recovery section in Super Admin that remains visible after the business row is removed and identifies the original business, target server, Shared/Dedicated mode, database/target, operation status and recovery state.
3. Replace the Railway/Dedicated-only prompt with instructions derived from the stored target placement and the approved backup/restore procedure for that provider and storage mode. Do not perform or attest a backup automatically.
4. Add integration/UI coverage proving completed requests remain inspectable after `tenant_id` becomes NULL and that Shared/secondary-server target metadata comes from the immutable operation snapshot rather than a now-deleted assignment.

Next review action: trace the deletion request creation/list/execution schema and frontend behavior together, then implement this observability correction without changing deletion semantics or touching Production.

### Deletion request retention and operator prompt — deeper schema/UI trace (2026-12-29)

- `business_deletion_requests` already preserves `business_name`, `business_slug`, `database_name`, `storage_keys`, request/review/completion timestamps, backup attestation and status. Its `tenant_id` is `ON DELETE SET NULL`, intentionally allowing the request to survive business deletion.
- Migration 044 adds `storage_operation_id` with an `ON DELETE RESTRICT` foreign key to `app.storage_operations`; the operation's `target_snapshot` is retained separately and its identity is protected by the immutability trigger. Migration 046 adds the immutable media-manifest requirement for new deletion operations.
- Thus, the evidence needed for historical inspection is already persisted. The current limitation is the read/API/UI projection: the list endpoint filters out completed/rejected/cancelled requests and does not join the retained operation. No new persistence table is currently indicated by this finding.
- The current UI confirmation text still explicitly asks for a Railway backup of a Dedicated database. This conflicts with the new supported Shared mode and multiple storage-server/provider model. The API itself accepts an operator attestation string; it does not validate that the referenced backup matches the selected target. The workflow must therefore make the target and backup procedure explicit to the operator before attestation, without pretending that a UI prompt creates or verifies a backup.
- The current `business_deletion_requests` completed-state constraint requires a backup attestation for all modes. This is a deliberate existing gate and must not be weakened as part of the UI correction. The wording and target context should be corrected while preserving the explicit operator attestation requirement.

The implementation scope for the observability correction should remain additive: project retained request + operation data from Registry, preserve completed history after `tenant_id = NULL`, and render the immutable target snapshot in Super Admin. Do not modify the saga order, deletion semantics, backup gate, or existing business provisioning flows as part of that UI/API change.

### Business-sync recovery integration test coverage — detailed follow-up (2026-12-29)

- Re-read the business lifecycle block in `backend/integration-tests/platformAuth.integration.ts`. It provisions one real disposable Dedicated/primary tenant, exercises owner profile PATCH and confirms both Tenant and Registry copies, changes status in both directions, creates/deletes a domain in both stores, then seeds a synthetic `needs_attention` profile operation and verifies the recovery endpoint applies its desired state to both copies.
- The synthetic recovery test proves the retry handler's successful profile replay, but it does not inject a real failure between Tenant and Registry writes, crash a process, or exercise status/domain retry. It does not test lease expiry/contention. The manual missing-mapping case verifies a failed retry stays visible as `needs_attention`.
- The current integration lifecycle fixture is Dedicated/primary. It does not run the business-sync operations against Shared or a physically separate secondary PostgreSQL endpoint.
- `business_sync_operations` records tenant ID, operation type/resource, desired state, status, lease and errors, but not an immutable physical target snapshot. Recovery resolves the tenant's current persisted assignment at retry time. Because existing tenants must not be moved automatically and no storage move is part of this MVP, keep the operational rule explicit: do not retry a business-sync operation while a separately approved storage move/reassignment is in progress. If a future move feature is introduced, revisit operation target pinning before enabling concurrent move/retry.

Current Stage 6 remains **partially implemented and source-reviewed, not integration-verified**. Required next tests remain: inject failure after the Tenant write and before Registry mirror/commit; verify status and domain retry; expire/contend leases; retry on Shared and secondary physical target; and prove the operation remains inspectable after every failure point.

### Deletion manifest integration test — fixture limitation (2026-12-29)

Review of the full deletion section in `backend/integration-tests/platformAuth.integration.ts` confirms that the current Dedicated deletion scenario does not insert any `public.media_assets` rows, any `storage_key`, or any object-store fixture. The test asserts that `target_snapshot.media_manifest` is an array of strings and that the snapshot cannot be changed, but an empty array satisfies those assertions. It also mocks Google OAuth revocation only; it does not exercise `storage.remove()` or inject partial object-removal failure.

Therefore, the authored test currently proves ordering and snapshot immutability for an empty manifest, not completeness of a non-empty media manifest or retry after partial object deletion. Before Stage 7 sign-off, add a tenant-owned media asset with a real-format tenant storage key and its generated variants, assert the complete expected manifest is frozen, use a controlled storage adapter/mock to record removal calls, inject failure after one batch/object, then retry and assert it reuses the exact frozen list without expanding it. Also inject a later failure after successful OAuth revocation and verify the retry safely tolerates the already-revoked token. Do not call a real object store or Google endpoint in CI.

### Owner-initiated deletion request — lifecycle trace (2026-12-29)

- Owner self-service `POST /deletion-request` is implemented in `backend/src/routes/auth.ts`. It writes only a Registry `business_deletion_requests` row with the business name/slug and requester identity; it does not open a tenant connection, select a storage target, suspend the business, or delete data. Duplicate pending requests return the existing pending request.
- Super Admin separately approves/rejects via `PATCH /deletion-requests/:id/review`. Approval changes the Registry business status to `suspended`; physical deletion remains a separate explicit action. The existing central subscription/access gate blocks public lookup and owner management resolution after suspension; Staging must still exercise all relevant customer/owner entrypoints.
- The owner account summary currently derives `deletion_request_status` by joining requests through the still-linked business ID. After successful deletion, `tenant_id` is set to NULL and the business-owner link/business row is removed, so the owner-facing account view does not retain a historical deletion status. The Super Admin history gap remains the primary required operational visibility item; decide separately whether owner-facing post-deletion history is a product requirement.
- This confirms owner request creation is storage-mode agnostic and correctly leaves target selection to the later Super Admin execution stage. No additional tenant provisioning/deletion path was found in `routes/manage.ts`.

## Latest resume checkpoint — 2026-12-29 (after deletion UI and test-fixture review)

**Most recent source-review result:** the immutable deletion evidence is already persisted, but Super Admin cannot inspect it after deletion. `business_deletion_requests` retains business name/slug and `storage_operation_id`; the operation retains the immutable target snapshot and media manifest. The list API currently returns only `pending`/`approved` and omits operation metadata; the frontend only renders those active requests. The backup confirmation text is still hard-coded to a Railway Dedicated database and must become target-aware without weakening the manual backup-attestation gate.

**Deletion test limitation:** neither `platformAuth.integration.ts` nor `sharedStorageProvisioning.integration.ts` inserts tenant `media_assets`/storage keys or mocks the object-store removal adapter. The new manifest assertion currently accepts an empty array. Existing tests prove Shared neighbor preservation and Dedicated deletion, but not a non-empty complete media manifest, object deletion, partial deletion/retry, or post-OAuth failure recovery. This is now explicitly recorded above.

**Owner request path:** `POST /deletion-request` in `routes/auth.ts` creates a Registry-only pending request and does not choose a storage target or suspend/delete the tenant. Super Admin approval separately suspends the Registry business; physical deletion is a later explicit action. No additional owner-side deletion path was found in `routes/manage.ts`.

**Business-sync test limitation:** the existing lifecycle integration covers Dedicated/primary success for owner profile, status, domain add/delete and a synthetic profile recovery replay. It does not inject a real cross-database failure, exercise status/domain retry, lease contention/expiry, or Shared/physical-secondary recovery. `business_sync_operations` has no immutable physical-target snapshot; retry resolves the current assignment. Do not retry during any separately approved storage move/reassignment.

### Next actions, in order
1. Finish the deletion observability design and implement the additive Super Admin API/UI projection: recent completed/rejected/cancelled history plus pending/approved items; show operation ID/status, immutable target details, manifest count/details, backup attestation and timestamps even when `tenant_id` is NULL. Keep the existing saga and backup gate unchanged.
2. Replace the Railway/Dedicated-only confirmation wording with target-aware context derived from the assignment/snapshot. Make clear which target the operator must back up; do not claim the app creates or verifies the backup.
3. Add a non-empty media fixture and a controlled storage adapter for object removal. Test complete manifest including variants, partial removal failure/retry, and failure after successful Google revocation. No real provider/object-store calls in CI.
4. Continue the business-sync failure matrix: real injected failure between Tenant and Registry writes, status/domain recovery, lease expiry/contention, Shared and physically separate secondary target.
5. Then finish multi-target Communication Worker/Relay/Safety Sweep integration and isolated Staging.

**Do not** edit `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` before the authorized post-Production documentation stage; enable/change Safety Sweep; merge PR #168; run Production migrations or touch Production data; or create Staging infrastructure without explicit workspace selection and approval. Leave the 12 queued Actions runs alone until the agreed batched test run.

### Owner business profile — frontend-to-API closure (2026-12-29)

Completed the frontend side of the profile update inventory: `web/components/manage/Dashboard.tsx` loads the business via `mcallWithTimeout(token, 'business')`; the editable panels `BusinessPanel.tsx`, `DesignPanel.tsx`, `GalleryPanel.tsx`, `LegalPanel.tsx`, and `HoursPanel.tsx` read the latest profile/config as needed and submit changes through the same `PATCH /business` endpoint. `manageApi.ts` routes these calls through `/api/manage/{token}/...`.
`backend/src/routes/manage.ts` has one business-profile write route (`PATCH /business`); it starts the `business_profile` sync operation, updates the resolved tenant row with `withTenant`, then mirrors the desired profile into Registry and completes the operation. No separate Super Admin profile-edit route or alternate frontend business-profile write endpoint was found. SMS/communication/Push settings use their own routes and are not additional `public.businesses` profile writes.
This closes the source inventory for seller-editable business profile/config entrypoints. It does not close failure/retry validation for the cross-database sync operation.

### Safety Sweep disable flag — internal-route semantics to resolve (2026-12-29)

Further review of `communicationRunner.ts`, `communicationRecovery.ts` and `routes/communicationRecovery.ts` found a distinction that should be made explicit:
- `COMMUNICATION_RELAY_SWEEP_ENABLED=false` prevents the Runner from scheduling the Safety Sweep and makes `runner.trigger('relay-sweep')` return skipped. The existing unit test covers those Runner behaviors.
- The internal API route `POST /internal/communication/relay-sweep` is registered independently and `createCommunicationRecoveryRoutes` invokes its `runRelaySweep` dependency whenever a valid recovery token is supplied. The route itself does not receive/check the enable flag. Therefore the flag disables the Runner path, but does not technically disable a direct authenticated internal API invocation.
- No one invoked this endpoint during the review, and the setting was not changed. This is a functional control-semantics question, not a reason to enable the sweep: before Staging/Production sign-off, decide whether the flag is intended to be a hard global disable (then the API route should also return skipped while disabled) or only a scheduler switch (then document that an explicit internal invocation remains possible and add a route-level test).
Do not change the flag, schedule, or route behavior without the agreed review/approval; preserve compatibility with Shared, Dedicated and multiple servers whichever semantics are selected.

## Resume checkpoint — 2026-12-29 (latest branch/CI verification)

- Latest inspected PR #168 head: `c5e0276da5c5552785ac41dd8c5ba91ca13f5ac2` (documentation checkpoint commit). The preceding code-affecting head was `0c89c00db0435069dd003eab9d91122c272ba4ec`. PR remains open, Draft, unmerged.
- GitHub reports 12 PR workflows at this head and all 12 are `queued`; there are no completed conclusions and no commit statuses. Do not diagnose the queue cause or treat this as pass/fail. Leave these runs alone and batch the required test suite later as agreed.
- Latest documentation updates in this review: main implementation record now includes the explicit resume checkpoint, communication routing source review, deletion history/API/UI gap, non-empty media test-fixture gap, owner deletion request path, full frontend-to-API business profile inventory, business-sync retry coverage limitations, and Safety Sweep internal-route disable semantics. `BTIME_SHARED_STORAGE_REVIEW_PACKAGE.md` also records the new deletion/profile findings. `COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` remains unchanged.
- Newly recorded Safety Sweep nuance: the Runner flag disables its scheduled and manual Runner trigger, but the authenticated internal `/relay-sweep` route itself does not check that flag. Decide later whether this is intended as a hard disable or only a scheduler switch; no route/config/schedule change was made.
- Next work: (1) implement the additive Super Admin deletion history/operation projection and target-aware backup prompt without changing saga semantics; (2) add non-empty media and object-store failure-injection tests; (3) finish business-sync failure matrix; (4) add multi-target communication integration; (5) complete isolated Staging. Keep Production untouched, keep Safety Sweep disabled, and do not edit the communication implementation plan until the authorized post-Production stage.


## Implementation checkpoint — 2026-12-29 (Super Admin deletion visibility + media retry coverage)

The first deletion follow-up tranche is now implemented on the branch. This supersedes the earlier checkpoint's first three next actions; the remaining business-sync, communication and Staging gates remain open.

### Additive Super Admin deletion API/UI
- `GET /deletion-requests` now returns the latest 100 requests across statuses instead of filtering to only `pending`/`approved`. It joins the retained `app.storage_operations` snapshot and, while the business still exists, its current normalized assignment/target/server.
- The API projection includes review/completion timestamps and note, backup attestation timestamp/reference/operator, operation ID/status/error, storage mode, server ID/display name, database/target identity and media-manifest item count. The operation snapshot remains the authoritative target source after `tenant_id` is NULL.
- The Super Admin page separates actionable pending/approved requests from completed/rejected/cancelled history. Completed history remains visible after tenant removal; failed storage operations remain attached to their approved request and display the failure and retry affordance rather than looking like a first-time waiting request.
- The listing is intentionally bounded to the most recent 100 requests. If operational requirements later demand full archival pagination/export, add that as a separate UI/API enhancement; do not silently claim this page is an unlimited archive.

### Target-aware manual backup attestation
- The deletion prompt now identifies Shared vs Dedicated, registered server display name/ID and exact database from the API's current assignment or immutable operation snapshot.
- Confirmation wording explicitly states that the operator must create/read/restore-check the backup and that BTime records the operator's attestation/reference but does not itself create or technically verify the backup.
- The API's required `backupVerified: true` + reference gate and the persisted backup-attestation fields are unchanged. The deletion saga order and destructive semantics were not changed.

### Deletion integration coverage added (not yet CI-verified)
- `platformAuth.integration.ts` now seeds a non-empty tenant `media_assets` row with its tenant-scoped original key. The expected frozen manifest includes both the original object and generated OG variant.
- The test replaces the storage adapter's `remove` method with a controlled mock: the first attempt simulates one object already removed and then a batch failure; the retry receives the exact same frozen key list and completes idempotently.
- The same test checks that a failure after Google OAuth revocation leaves the approved request and operation recoverable, and that retry tolerates Google's already-revoked response (HTTP 400) before finishing.
- API assertions verify the approved request exposes its Dedicated primary target before deletion, and that completed history still exposes target/operation/backup evidence after `tenant_id` is cleared.
- These tests have been added to source but have not been executed in this work session. Do not report them as passing until the appropriate CI batch finishes.

### Scope and next steps
- No migration, Production database/data, existing tenant assignment, storage service, environment secret, Safety Sweep flag/schedule or communication implementation plan was changed.
- PR #168 remains Draft/open/unmerged. CI state must be re-read against the new HEAD; previous queued-run observations are not evidence for this updated code.
- Next: complete the business-sync failure matrix (real Tenant/Registry failure, status/domain retry, lease expiry/contention, Shared + physically separate secondary); then multi-target communication integration; then isolated Staging and its full acceptance matrix.
- Do not enable Safety Sweep, merge, run Production actions or create Staging infrastructure without the previously agreed explicit authorization.


## Implementation checkpoint — 2026-12-29 (Business Sync failure-injection matrix added)

The Business Sync integration test now exercises real PostgreSQL failures at the Tenant/Registry boundary, in addition to the existing happy paths and manually seeded recovery case.

### Added failure/recovery scenarios
- **Owner profile update:** a Registry-side PostgreSQL trigger rejects the mirror update after the Tenant profile write commits. The test asserts HTTP 503, Registry rollback, durable Tenant desired state, and a `needs_attention` operation with PostgreSQL error code `P0001`; after removing the trigger, the Super Admin retry reconciles both copies.
- **Super Admin status change:** a Tenant-side PostgreSQL trigger rejects suspension after Registry routing is disabled. The test asserts Registry remains suspended while Tenant remains active, then removes the trigger and retries; both copies must converge to suspended before the normal reactivation test proceeds.
- **Domain registration:** a Tenant-side PostgreSQL trigger rejects the mirror insert after the Registry domain record is written. The test asserts the central domain remains while the Tenant mirror is absent, then removes the trigger and uses the recovery endpoint to converge both records. The normal delete path then removes both.
- **Lease contention/expiry:** the recovery test creates a live `running` lease and asserts a concurrent retry is rejected with HTTP 409. It then expires the lease and asserts the operation can be reclaimed and completed.
- Injected trigger/function objects are removed both after each successful scenario and from the enclosing `finally` cleanup, so failed assertions do not intentionally leave test hooks behind.

### Validation status and boundaries
- These are integration-test source additions only. They have **not yet run** in CI or against a live PostgreSQL test environment in this session; no pass claim is made.
- The current test fixture uses the existing Dedicated primary integration database path. It does not prove a physically separate secondary PostgreSQL server or Shared DB routing for these Business Sync failures.
- Business Sync still resolves the tenant connection from the persisted current assignment on retry. No reassignment/move behavior was added; do not run a retry concurrently with any separately approved storage reassignment.
- No application runtime logic, migration, Production data, tenant assignment, Safety Sweep setting, communication implementation plan, or Staging infrastructure was changed in this tranche.

### Remaining work
1. Validate this expanded test file through CI and fix any failures before marking Business Sync failure/retry verified.
2. Add equivalent Business Sync failure/retry coverage on Shared and a physically distinct secondary storage server in isolated Staging.
3. Continue with physically multi-target Communication Worker/Relay/Safety Sweep verification, keeping Safety Sweep disabled.

### Business Sync matrix extension — domain deletion (2026-12-29)
- Extended the domain failure matrix to cover deletion as well as registration: a Tenant-side DELETE trigger fails after central Registry routing is removed; the test asserts Registry has no domain row while Tenant still has it, then removes the trigger and retries the durable operation to remove the Tenant mirror.
- This addition is source-only and remains unexecuted pending CI. It uses the same Dedicated primary integration fixture; Shared and physical secondary verification remain outstanding.


## Implementation checkpoint — 2026-12-29 (Communication routing source review)

This pass traced the communication pipeline from Registry enumeration through tenant Outbox relay, central dispatch, Worker preparation, targeted Wakeup and provider dispatch. Findings below are **source-inspected only**; no multi-target communication integration test was run or added in this pass.

### Routing behavior found in branch code

- **Tenant Outbox → Registry Relay:** `relayTenantCommunicationOutbox(tenantId)` opens tenant data through `withTenant(tenantId)`. It reads only that tenant's pending Outbox rows, inserts an idempotent central reference keyed by `(tenant_id, communication_id)`, and only then marks the tenant row as queued. Message content and recipient data are not copied into the central queue.
- **Full Safety Sweep:** `runCommunicationRelay()` enumerates active Registry businesses that have either a normalized `app.tenant_storage_assignments` row or a legacy `app.tenant_databases` row. It scans a bounded batch of 50 businesses, processes up to 10 businesses concurrently, reconciles queue↔Outbox state, relays each tenant through the same `withTenant` path, and schedules a targeted wakeup when a tenant has another bounded batch. The cursor advances only after each chunk has been attempted; failures are retained for a later full cycle.
- **Targeted Relay Wakeups:** wakeup claims and leases are Registry-owned and tenant-keyed. Processing a wakeup uses the same tenant-scoped reconciliation and Relay functions, then invokes the Worker when messages were relayed. Generation checks preserve a newer wakeup arriving while an older generation is being processed; failures are rescheduled with bounded backoff.
- **Central Worker:** the Worker claims central queue jobs, then resolves each job's `tenant_id` and reads/updates the authoritative Tenant Outbox through `withTenant`. Preparation, appointment eligibility checks, Outbox status reconciliation, failure marking and provider-ready preparation are therefore routed by the persisted tenant assignment rather than by the Registry connection. The central queue remains the dispatch coordination/lease ledger.
- **Provider dispatch and reconciliation:** provider-ready message lookup and authoritative message state are tenant-scoped; central provider status/inventory mirrors are keyed by tenant and communication ID. This source trace does not prove a real provider request or delivery, and no real SMS was sent.
- **Storage resolver:** `withTenant` looks up the normalized assignment and joins its storage target/server in Registry, resolves the server-specific runtime connection, and caches pools by resolved target identity plus database. It establishes `app.current_tenant` transaction-locally. Explicit assignments that are missing readiness, disabled, malformed or lack a configured connection fail closed; legacy fallback is limited to the approved legacy Dedicated path.

### What current integration sources do and do not prove

- `communicationQueue.integration.ts` exercises central queue leasing/fairness, provider inventory and related Registry behavior. It requires `APP_DATABASE_URL`; it does not provision multiple Shared tenants, invoke tenant Relay/Worker across multiple storage targets, or prove cross-server routing.
- `sharedStorageProvisioning.integration.ts` sets both primary and secondary storage URL variables to the same `STORAGE_INTEGRATION_DATABASE_URL`. It verifies logical secondary-server assignment/provisioning behavior, but both logical server IDs resolve to the same physical PostgreSQL endpoint in that fixture. It is not physical multi-server proof.
- No test in this pass demonstrates two businesses sharing one physical Shared DB while both have independent Outbox/queue lifecycles, nor one additional business on a physically distinct PostgreSQL server. No test currently proves Relay, Wakeup, Worker or Safety Sweep recovery across those placements.
- Accordingly, target-aware routing is implemented and source-inspected, but communication multi-target functional acceptance remains **open**. A real secondary endpoint must be supplied by an explicitly isolated test/Staging environment; do not simulate physical separation by aliasing two server IDs to one URL.

### Safety Sweep and scope

- Safety Sweep remains disabled by default. No environment flag, schedule, route behavior or trigger was changed.
- The previously documented distinction remains: the Runner flag disables scheduled/manual Runner triggers, while the authenticated internal route itself does not independently check the flag. This remains an unresolved control-semantics decision; do not change it without approval.
- No Production database/data, migration, tenant assignment, storage service, environment secret, Staging infrastructure, or `docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md` was changed.

### Next acceptance work

1. Add and run a Shared communication integration case with two tenants assigned to the same Shared target, verifying Outbox isolation, idempotent Relay, queue state, Worker preparation and failure/retry isolation.
2. Run the same lifecycle for a tenant assigned to a physically distinct secondary PostgreSQL endpoint; assert that the resolved server/database is the expected target and that another tenant's Outbox rows are never visible or mutated.
3. Cover targeted Wakeup generation/lease recovery and Safety Sweep tenant enumeration/recovery across the same placements while keeping the configured Safety Sweep disabled in the normal deployment. Any direct route-level test must preserve the existing flag-semantics question rather than silently changing it.
4. Execute these only in an approved isolated integration/Staging environment. Do not create that infrastructure or enable the sweep without the user's explicit authorization.


### Super Admin communication queue — tenant detail routing source trace

A follow-up trace of `backend/src/routes/admin.ts` closed part of the Super Admin communication-queue source inventory:

- The queue list is read from Registry. When a Super Admin explicitly filters to a business, the route resolves that business's tenant connection through `getTenantAdminConnectionString(registry, tenantId)`, which validates the normalized assignment and uses `adminConnectionStringForTarget(serverId, databaseName, process.env)`. Tenant Outbox-only rows are filtered by both `tenant_id` and the central communication IDs already visible for that tenant.
- The detail endpoint uses the same target-aware admin connection helper for the tenant's Outbox row and filters by both `tenant_id` and communication ID. Recipient/message PII is decrypted with the tenant ID as the crypto context; encrypted fields are omitted from the returned Outbox projection.
- The source therefore no longer assumes that Super Admin queue diagnostics live on the primary database. This is a source finding, not an executed Shared/secondary-server integration test. Continue to test queue list/detail and retry/reconcile behavior with two Shared tenants and a physically separate secondary target before calling the admin diagnostics path verified.


## Implementation checkpoint — 2026-12-29 (Manual communication retry saga)

A deeper end-to-end review found that both Super Admin retry paths previously crossed the Registry and Tenant databases without a durable recovery boundary: they reopened the Tenant Outbox first and only then changed the central queue row. A process/Registry failure between those commits could leave a `pending_dispatch` Tenant row paired with a terminal `failed` Registry row; ordinary Relay rejects terminal central rows, so the intent could remain stranded.

### Changes made

- Single-message Super Admin retry (`POST /communication-queue/:tenantId/:communicationId/retry`) now claims the central row as `processing` with a unique `manual-retry:<uuid>` owner and five-minute lease, commits that recovery marker, then reopens the Tenant Outbox. It only returns the central row to `pending` after the Tenant step succeeds.
- Batch transient retry (`POST /businesses/:id/communication-queue/retry`) now claims each eligible failed row with its own five-minute lease before opening the Tenant Outbox. Each row is finalized independently; one tenant/database failure does not roll back already completed retries for other messages.
- If the Tenant step returns a definite non-reopenable result, the central row is restored to `failed` and audited. If the Tenant step or central finalization has an ambiguous failure, the lease is intentionally retained. After expiry the normal Worker claims the row and consults the authoritative Tenant Outbox: it prepares a reopened `pending_dispatch` intent, or closes the still-failed intent without sending.
- Batch response now distinguishes `requeued_count`, `not_reopened_count`, and `deferred_count`; successful batch retry also clears the stale `completed_at` value.
- Audit events distinguish claimed, completed and not-reopened single-message retries; batch retry records claim and final counts.

### Failure-injection coverage added

- `platformAuth.integration.ts` now creates a real Tenant Outbox intent and central queue row, seeds both as a safe internal failure, and injects a PostgreSQL trigger that rejects the Registry transition from the manual-retry lease to `pending` after the Tenant Outbox has reopened.
- The test asserts the API does not report success, the Tenant row is `pending_dispatch`, the central row remains `processing` under a `manual-retry:` lease, and after expiring that lease the ordinary Worker recovers the intent to `ready_for_provider` while `provider_status` remains null. Provider dispatch is explicitly skipped; no external SMS is sent.
- This test source was added but has **not** been executed in CI or against PostgreSQL in this session. It is not a pass claim. The same fixture now also injects the batch transient-retry route: it verifies a second independent lease, `deferred_count`, attempt-budget reset, and Worker recovery for both messages. Both route cases remain unexecuted pending CI/runtime results.

### Remaining communication acceptance gates

- Shared two-tenant Outbox/Relay/Worker/Wakeup end-to-end test.
- A third tenant on a physically distinct secondary PostgreSQL endpoint, with assertions for target identity and tenant isolation.
- Batch transient retry failure injection and route-level queue diagnostics/reconcile coverage across Shared and secondary targets.
- Targeted Wakeup lease/generation recovery and Safety Sweep full-cycle retry on those placements, in an approved isolated environment.
- Safety Sweep remains disabled by default; the Runner scheduling flag versus direct authenticated `/internal/communication/relay-sweep` route semantics remain unchanged and unresolved. No Production, tenant assignment, migration, Staging infrastructure, provider credential, or external delivery action was changed.


### Retry-lease edge-case hardening (2026-12-29)

A follow-up review of the newly added recovery lease found an important attempt-budget edge case: the Worker increments `attempt_count` when it reclaims an expired `processing` row and has a terminalization guard for exhausted attempts. If the previous failed attempt count were retained in the manual lease, a crash after Tenant reopen could immediately exhaust that guard instead of preparing the reopened intent. Both single and batch retry now reset the dispatch attempt budget when reserving the manual lease; a definite non-reopenable result restores the prior attempt count (and the single-message capacity counter). Batch successful finalization continues to increment the capacity-retry counter and clears `completed_at`.

The injected single-message recovery fixture now seeds a prior `attempt_count=4` and asserts the manual lease resets it to zero before the Worker reclaims it. This test source remains unexecuted pending CI/runtime results. Batch failure injection is still open.


### Batch retry failure injection added (2026-12-29)

The `platformAuth.integration.ts` scenario now exercises both manual retry endpoints under the same controlled Registry trigger failure. In addition to the single-message route, it seeds a second safe failure using `tenant_database_unavailable`, invokes the per-business batch retry endpoint, verifies that the endpoint reports the message as deferred while preserving a separate `manual-retry:` lease and a reset attempt budget, then expires both leases and verifies ordinary Worker recovery for both Outbox intents. Provider dispatch is skipped and both provider statuses must remain null. This is test source only; it has not been executed in CI or against PostgreSQL in this session.


### Provider callback / settlement source trace (2026-12-29)

- Vibrate webhook validates the signed raw request and resolves `runId` against the central Registry queue. Ambiguous/non-unique matches are rejected for retry rather than guessed.
- The callback then calls `recordCommunicationProviderResponse`, which updates the authoritative provider event ledger and Tenant Outbox through `withTenant(tenantId)`. Provider event IDs are deduplicated within tenant scope; status progression and billing evidence are applied transactionally with Tenant quota counters.
- The central provider-status mirror and provider inventory settlement are separate Registry operations. If either fails after the Tenant commit, the code logs the reconciliation need and attempts to enqueue a tenant-keyed Relay Wakeup; the Tenant Outbox remains authoritative. Summary events are also keyed by tenant/communication/event.
- Source inspection shows no primary-database assumption in this callback path; physical Shared/secondary callback execution and settlement remain untested. The existing integration path uses a primary Dedicated fixture and does not exercise a real external webhook or provider request.


### Communication Outbox RLS provenance — source confirmation (2026-12-29)

Verified the actual migration chain rather than relying only on the isolated fixture: `tenant-025-sms-dry-run-and-customer-appointment-access.sql` enables and forces RLS on `public.sms_outbox`, creates `tenant_isolation` for `app_runtime` using `tenant_id = app.current_tenant_id()` in both `USING` and `WITH CHECK`, and grants the runtime CRUD operations. `tenant-026-communication-outbox-and-customer-cancelled-crm.sql` renames that ledger to `communication_outbox`, preserving its table-level RLS and policy. The later channel-neutral/provider migrations do not replace that policy. `tenantRlsPostflight.ts` explicitly expects `communication_outbox` with the `tenant_isolation` policy, and the Shared RLS fixture exercises own-tenant access, cross-tenant read/write/delete denial and missing-tenant fail-closed behavior under `app_runtime`. This is source/test-contract confirmation; CI execution for the current branch is still pending.


### Communication producer entrypoints — source inventory (2026-12-29)

The current application producer call sites were traced: public booking in `routes/public.ts`, seller appointment create/update flows in `routes/appointments.ts`, waitlist rejection in `routes/waitlist.ts`, and reminder scheduling in `appointmentReminderScheduling.ts`. They write through the tenant transaction/client and invoke `dispatchCommunicationOutboxAfterCommit(tenantId)` only after the business transaction has committed (waitlist rejection does so when a message was actually queued). That shared post-commit helper relays through `withTenant`, writes only a central queue reference, and on failure attempts a tenant-keyed Wakeup. Cancellation/supersession uses `cancelCommunicationDispatchJobsBestEffort`, which also resolves the tenant through `withTenant` before updating central references. This is a source inventory, not a complete HTTP acceptance run across all four entrypoints or physical targets.


## Implementation checkpoint — 2026-12-29 (Shared communication multi-target integration source)

Expanded `sharedStorageProvisioning.integration.ts` so the communication path is no longer limited to a primary Dedicated fixture:

- The integration test creates two Shared businesses on the same primary `btime_shared` target, each with its own appointment and encrypted Tenant Outbox intent. It asserts both assignments resolve to the same Shared target, each Tenant context sees only its own Outbox row, and Relay creates the corresponding central queue references.
- The central Worker then prepares both messages to `ready_for_provider`, reserves the test provider inventory and business quota, and completes the central queue rows. Provider dispatch is explicitly skipped; `provider_status` must remain null. No real SMS/provider request occurs.
- The test accepts optional `STORAGE_INTEGRATION_SECONDARY_DATABASE_URL`. When supplied, it compares PostgreSQL `system_identifier` values and fails if the endpoint is an alias of the primary cluster; it then initializes a Shared target on that second cluster, creates a third Shared business there, and runs the same Outbox → Relay → Worker preparation lifecycle.
- `STORAGE_INTEGRATION_RUNTIME_DATABASE_URL` and `STORAGE_INTEGRATION_SECONDARY_RUNTIME_DATABASE_URL` are supplied explicitly by CI. In addition, test-mode storage resolution forces the tenant pool to `app_runtime` with a test-only password even if a runtime URL is omitted. The test now asserts `current_user = app_runtime` unconditionally for every Shared tenant transaction, so its Outbox isolation and Worker path execute under RLS.
- No Staging/secondary infrastructure is created by the code. The secondary-cluster branch runs only when an independently provisioned endpoint is supplied by the test environment.

This is new integration-test source only. It has not been executed in CI or against two real PostgreSQL clusters in this session. The latest CI run set is still queued; do not mark this acceptance gate passed until the test runs with the optional secondary endpoint and (ideally) both runtime-role URLs.


### CI execution wiring for physical secondary Shared communication (2026-12-29)

The `business-lifecycle-integration.yml` workflow now starts a second disposable PostgreSQL 16 service on a separate port/cluster and passes its admin URL to `sharedStorageProvisioning.integration.ts` as `STORAGE_INTEGRATION_SECONDARY_DATABASE_URL`. It also passes explicit `app_runtime` URLs for primary and secondary clusters using the test-only `CHANGE_ME_RUNTIME` role password established by the disposable tenant schema. The test compares cluster system identifiers and asserts `current_user = app_runtime` on each configured target. The workflow path filters now include `sharedStorageProvisioning.integration.ts`, so edits to this test trigger the lifecycle workflow. This is ephemeral CI infrastructure only—not a Staging environment and not a Production change.

This makes the multi-target Shared Outbox → Relay → Worker preparation scenario runnable automatically in CI against two independent PostgreSQL clusters, with provider dispatch skipped. It is still **not verified** until the queued workflow run completes successfully; no pass is claimed at source-edit time.


### Multi-target test reservation cleanup (2026-12-29)

The Shared communication integration fixture now explicitly calls `expireStaleProviderReadyMessages` for all test communications after asserting `ready_for_provider`. It verifies each message is expired and the Worker/provider inventory reservations are released before the fixture proceeds to the Shared-business deletion saga. This prevents the test itself from leaving unsettled reservations that would correctly block deletion. Provider dispatch remains skipped; no real SMS is sent.


### Multi-target Relay/Worker idempotency assertions (2026-12-29)

The Shared integration fixture now repeats Relay for every participating tenant after the first successful relay and asserts zero additional rows are relayed. It then repeats the Worker pass and asserts zero additional `readyForProvider` transitions. These assertions cover duplicate suppression for the same communication IDs across two tenants sharing one target and, when configured, a third tenant on a distinct PostgreSQL cluster.


### Manual retry provider-route reset (2026-12-29)

Manual retry lease acquisition now clears any stale `provider_account_id`, `provider_inventory_reserved_units` and `provider_inventory_reservation_key` before the Worker can reclaim the row. The single and batch paths therefore select a fresh current channel route after recovery rather than accidentally reusing a previous unconsumed account assignment. The failure-injection fixture seeds a stale provider account/key on both retry cases and asserts they are cleared while the lease is held. The inventory-reserved guard remains unchanged, so no live reservation can be discarded by this reset.


### Background maintenance and recovery routing — source trace (2026-12-29)

A final pass over recurring maintenance entrypoints found:

- `backend/scripts/cleanup-expired-crm.ts` enumerates active and inactive business storage assignments from Registry, validates every resolved target before destructive work, uses `resolveReadyStorageAssignment` for normalized placements and permits legacy fallback only for primary Dedicated mappings. It connects with the target runtime credentials, sets the tenant context, and processes each Shared tenant independently even when multiple tenants share one database. Central queue/summary retention remains Registry-scoped.
- `backend/scripts/sync-google-calendar.ts` enumerates active Registry tenants and calls `processGoogleCalendarJobs(tenantId, 20)`; the service uses `withTenant` for tenant-owned calendar tokens/jobs and closes tenant pools on exit.
- `pushRecovery.ts` uses a Registry advisory lock and tenant enumeration; `processPushOutboxForTenant` reads/updates each tenant's Push Outbox through `withTenant`.
- The Communication Runner itself remains Registry/API-only; tenant access occurs in Relay/Worker via `withTenant`. The combined CRM/Communication Runner also launches CRM cleanup, which requires runtime credentials for every assigned storage server.

These paths are source-inspected and target-aware, but the current CI additions focus on Shared communication Relay/Worker and do not yet execute CRM cleanup, Google Calendar sync or Push Recovery against the distinct secondary cluster. Add those to the isolated multi-target acceptance matrix before Production activation. No schedule, Production process or external integration was changed.


### Targeted Wakeup recovery on Shared and secondary targets — source checkpoint (2026-12-29)

- The multi-target Shared integration fixture now creates one additional pending Outbox intent for every participating tenant (two on the primary Shared DB and, when configured, one on the distinct secondary cluster), deliberately skips immediate Relay, inserts tenant-keyed Registry Wakeups, and runs the actual targeted Wakeup processor.
- The fixture asserts each Wakeup is claimed and relays its tenant's message, central dispatch references complete, and each authoritative Tenant Outbox reaches `ready_for_provider` with `provider_status=NULL`. It runs a final provider-free Worker pass because Wakeups are processed concurrently while Worker execution is single-flight; this makes the final assertions deterministic without changing the normal provider path.
- `runCommunicationRelayWakeups` now accepts an optional `skipProviderDispatch` test control and forwards it to Worker. The default remains unchanged for production callers. No provider request is sent by this fixture.
- Cleanup now includes both immediate-Relay and Wakeup-recovered messages, resolves central dispatch queue row IDs (the expiry API's expected identifiers), and asserts all provider-free reservations are released before the deletion saga.
- This is integration-test source and a testability option only; CI has not completed. Wakeup generation-fencing under a concurrent enqueue, failure/backoff retry, and bounded-batch continuation still need dedicated failure-injection tests.


### Latest code and CI checkpoint — 2026-12-29

- Latest code/test commit: `d0d28caaaba72f021922a83fa95526cfe9ecdf0e`. The 12 associated `pull_request` workflows were observed in `queued` status; none has a conclusion yet. Do not mark any build, migration smoke test, RLS test, lifecycle test, or integration test as passed.
- This head includes the corrected queue-row identifiers for reservation cleanup, multi-target Shared Outbox→Relay→Worker preparation, and successful targeted Wakeup recovery across the primary Shared target and the optional distinct secondary PostgreSQL cluster. Provider dispatch remains skipped.
- PR #168 remains Draft/open/unmerged. No Production migrations, data changes, tenant moves, Staging creation, provider calls, or Safety Sweep configuration changes were performed.

### Wakeup failure and backoff test — 2026-12-29

- Added an integration fixture that injects a Registry dispatch-queue insert failure for one test tenant. It checks that Wakeup retains the pending Outbox intent, releases its lease and schedules a deferred retry with an error code.
- After removing the test trigger, the fixture makes the Wakeup due, retries, and checks provider-free recovery to `ready_for_provider`. The recovered message is included in reservation cleanup.
- Source only; CI has not completed. Concurrent generation fencing and bounded-batch continuation still need dedicated tests. No real provider dispatch is performed.

### Wakeup generation fencing — integration source checkpoint

- Added a deterministic test-only Registry trigger that simulates a newer Wakeup generation arriving after claim, during central queue insertion. It checks that completion of the older generation preserves the newer row, releases the lease, and leaves it due.
- A second Wakeup pass must clear the newer generation without relaying a duplicate; the Outbox must reach provider-free `ready_for_provider`, and its reservation is included in cleanup.
- This simulates the generation change at the relevant boundary; it is not a real concurrent-load test. The bounded-batch continuation test remains open.
- Source only, pending CI. No provider dispatch or Production changes.


## 2026-12-31 — Branch reconciliation and CI correction checkpoint

### Reconciliation with main
- Compared `implementation/shared-storage-mvp` with the current `main`. Main is four commits ahead of the branch; most changes are legal-document release, accessibility and language-preference work and do not belong to the Shared-storage implementation.
- Three files overlap and require deliberate preservation rather than a blind merge: `backend/package.json`, `docs/BTIME_CURRENT_BEHAVIOR_AND_DECISIONS.md`, and `web/app/platform-admin/page.tsx`. The branch has not been merged/rebased onto main yet. Reconcile these files after the current CI corrections, preserving both the new legal/accessibility work and the storage controls.
- PR #168 remains Draft/open/unmerged. No Production action, tenant move, migration, assignment change or Staging setup was performed.

### Corrections made on the branch
- `backend/tests/fixtures/registry-storage-contract-assertions.sql`: the legacy deletion fixture now includes an empty `media_manifest` JSON array, satisfying Migration 046's immutable-manifest check without weakening the constraint.
- `backend/tests/storageTargetResolver.test.ts`: the legacy Dedicated resolver test now explicitly runs with `NODE_ENV=test`, so it uses the test-only `app_runtime` credential path. No Production credential or environment variable was added.
- `backend/integration-tests/platformAuth.integration.ts`: removed an accidentally concatenated, truncated duplicate copy of the integration source; repaired the business-sync/manual-deletion try/finally boundaries and a stray closing token; moved the business-sync recovery scenario into a separate helper to reduce the size of the single integration-test closure.
- `backend/tsconfig.json`: the production TypeScript build now includes `src` and `scripts`, not `integration-tests`. The oversized integration harness caused TypeScript 5.5 flow analysis to overflow the compiler stack. Integration tests remain executed by their dedicated `tsx --test` GitHub Actions workflows; this means the production build no longer statically type-checks integration-test files. Follow-up: split the large lifecycle harness into smaller test modules and restore explicit static type-checking for integration tests where practical.
- `backend/src/provisioning.ts`: Dedicated provisioning now explicitly rejects a missing database name before CREATE DATABASE / GRANT operations, satisfying strict TypeScript narrowing and making the runtime invariant explicit.

### Verification at this checkpoint
- Commit `d00c01e571bc59046243c640ad122f4bcc26b69a`: Backend build workflow completed successfully, including `npm run build` and `npm test`.
- Business provisioning/deletion lifecycle integration workflow for the same commit was still running at the time this checkpoint was written; no pass claim is made until its final result is inspected.
- The full PR workflow matrix (Registry migration, CRM PostgreSQL, Tenant Push, Appointment Buffer, Shared RLS, communication migration, Web build/lint, accessibility and Validate) still needs a fresh run after the remaining fixes and main reconciliation. The Registry fixture correction has not yet been accepted as passed by its dedicated workflow.
- Earlier failing checks must be re-evaluated against the new source: the malformed integration file and its duplicated content are corrected; the Dedicated resolver fixture has a test-only runtime environment; the deletion fixture now satisfies the manifest constraint. Do not assume these are closed until the relevant workflows pass.

### Remaining verification and release gates
- Full PR workflow matrix passed 12/12 on branch head `3f85e284ced43841684d8d3fbd0dd05901884e20` after main reconciliation and the follow-up fixes; see the dated verification section below.
- Add/verify bounded-batch continuation for Relay/Wakeup; the passing generation-fencing and failure/backoff tests do not prove draining more than one batch.
- Add physical-secondary coverage for CRM cleanup, Google Calendar sync, Push Recovery and other tenant-aware maintenance jobs. A logical server ID is not evidence of a second PostgreSQL cluster.
- Complete Super Admin list/detail/reconcile and multi-target recovery coverage.
- Implement and review existing-business Move only as a separate copy/verify/cutover/rollback workflow; never by changing an assignment directly.
- Build isolated Staging with independent secrets, Registry, Shared and Dedicated PostgreSQL targets, media bucket and disabled external integrations; run the documented acceptance matrix before any Production plan.
- Deletion code-level verification is complete. Real S3 partial-delete/object-state acceptance and real backup/restore verification remain external Staging/Production gates, not failed code tests.
- Production gates remain separately authorized: DB-role audit, read-only preflight on each existing tenant DB, backup/recovery plan and explicit approval for a controlled pilot. No such action is authorized by this checkpoint.

## 2026-12-31 — Deletion lifecycle CI verification completed

### Verified CI evidence
- Code checkpoint: `6b89203e13d0adcd9dc4d78c4e5b8f1efc07563f`.
- **Backend Build** — run `53038188350`: passed. Completed dependency installation, `npm audit --audit-level=moderate`, `npm run build` and `npm test`.
- **Business provisioning and deletion integration** — run `53038188354`: passed end-to-end. The workflow completed Registry/migration setup, communication queue recovery, platform account lifecycle, Shared target provisioning/storage overrides and the lifecycle scenarios.
- Dedicated coverage includes primary and secondary storage placement, missing-database-without-snapshot rejection, partial media failure/retry, immutable snapshot use after target disablement/unreadiness, and Registry-finalization failure/retry.
- Shared coverage includes tenant-scoped transactional cleanup, rollback after injected mid-cleanup failure, target/schema drift rejection, retry against the original immutable snapshot, preservation of neighboring businesses in the same Shared DB, and Registry-finalization failure/retry after tenant rows have been removed.
- Shared communication coverage passed for per-tenant Outbox isolation, Relay/Worker, a physically distinct secondary PostgreSQL cluster, targeted Wakeup recovery, failure/backoff, generation fencing and duplicate suppression. Provider dispatch was skipped; no real SMS was sent.
- Fixture defects encountered during this run were corrected before the successful run. They should not be reported as unresolved product failures.
- `docs/BUSINESS_DELETION_LIFECYCLE.md` contains the detailed deletion matrix and exact evidence. Code-level deletion verification is complete.

### Scope that remains open
- The full post-sync matrix is now green on PR head `3f85e284ced43841684d8d3fbd0dd05901884e20`; any later code changes require another full run.
- Bounded-batch Relay/Wakeup continuation, physical-secondary maintenance acceptance for CRM cleanup/Calendar/Push Recovery, complete Super Admin reconciliation coverage, existing-business Move, and isolated Staging acceptance remain open.
- Real S3 partial-delete/object-state reconciliation and real backup/restore verification have not been performed. The API backup attestation records an operator declaration; it does not create or validate a backup.
- Production activation still requires DB-role audit, read-only preflight for existing tenant DBs, verified backup/restore, target availability/secrets and explicit user approval.

No Production or Staging changes, live migrations, tenant moves, credential changes, provider dispatch, or Safety Sweep activation occurred. PR #168 remains Draft/open/unmerged.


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


## Isolated test environment and identical storefront slugs (2027-01-01)

- The user's accepted test scope is limited to a disposable isolated environment. Existing Production businesses, assignments, data, queues, domains and storage services must remain untouched. No business-to-business migration or Production tenant migration is part of this test.
- Read-only Railway inventory: project `btime-preview-isolated` has a separate `preview` environment and currently contains only one live PostgreSQL 18 service (`Postgres`) with an attached volume. No backend/API service, media bucket or other application service is present yet. The database was previously confirmed empty. This PostgreSQL service is the candidate isolated Registry + tenant-storage host; the existing Production project's `btime-temp-backup-postgres` service is not to be repurposed or overwritten.
- Read-only Vercel inventory: there is currently one linked Vercel project for this repository (`biz-storefront-saas`). Its domains include `yonibiztest.runs-at.dev`; that domain is attached to this same project without a Git-branch pin. It must not be reassigned as part of this work without an explicit decision.
- Existing branch-scoped Vercel Preview variables on other branches explicitly point to the Production API for visual/read-only QA. PR #168 has no branch-scoped Preview `API_URL` or `NEXT_PUBLIC_API_URL` variables and no Preview deployment was found for its branch at the time of inspection. Do not use a generic/other-branch Preview configuration for destructive or write testing.
- A host/domain is resolved by the API against the Registry connected to that API deployment (`app.resolve_tenant_by_domain`); slug resolution similarly uses that Registry (`app.resolve_tenant_by_slug`). Thus the same business slug and path may exist independently in Production and Staging when the two frontends call different APIs, each API uses its own Registry, and each Registry routes to its own tenant storage.
- The exact same custom hostname cannot simultaneously select two independent Vercel deployments/environments. For safe testing, use the Preview deployment URL (or a separately assigned Staging hostname) while retaining the same business slug/path. Do not move the existing Production custom domain to Staging.
- Before creating test businesses, the Staging API must be deployed in `btime-preview-isolated` and configured only with that environment's Registry/admin/runtime DB credentials, isolated media storage, and disabled or sandboxed external integrations. Both Vercel Preview API variables must then be branch-scoped specifically to `implementation/shared-storage-mvp` and point to that isolated API. Confirm the deployed frontend's effective API origin and the API's Registry/database identity before any write action.
- The isolated PostgreSQL service may host the Staging Registry plus separate `btime_shared` and per-business Dedicated databases on the same physical server, provided each database is initialized and routed through the correct role/target. The Shared target must be initialized once; new Shared test businesses attach to it, while Dedicated test businesses receive their own database.
- No Railway service, database, variable, Vercel environment variable, project setting, domain, deployment or Production resource was changed during this inspection. No businesses were created or deleted.


## Permanent isolated QA environment – final readiness check (2027-01-01)

- The intent is now a reusable, long-lived QA/Staging environment for future PRs, not a one-off test or any Production tenant migration.
- PR #168 branch checks at commit `e8d79b06e04521d68d48e1e8277d31427c3d1d5b`: all 13 check runs completed successfully (backend build/tests, provisioning/deletion lifecycle, role boundaries, shared-tenant RLS, migrations, frontend build/lint, accessibility, appointment buffer, CRM integration and other suites). This verifies CI only; it does not verify the Railway Staging runtime.
- Railway Production backend service configuration uses repository `yonisadon/-biz-storefront-saas`, branch `main`, root directory `/backend`, start command `node dist/src/server.js`, port 3000. The isolated Railway project currently has only its PostgreSQL service and no API service.
- Staging API must be a separate service in the isolated project, connected to the PR branch/repository with root directory `/backend`. Its required `APP_DATABASE_URL` must point to the isolated Registry DB; `SUPERADMIN_DATABASE_URL` and `DATABASE_ADMIN_URL` / `STORAGE_SERVER_<ID>_ADMIN_DATABASE_URL` must use isolated DB credentials only. Tenant runtime credentials must use a dedicated least-privilege `app_runtime` role. Never copy Production database URLs, admin credentials, encryption keys, OAuth secrets, email/SMS provider secrets or webhook tokens into Staging.
- The app requires `APP_DATABASE_URL` and `MEDIA_BASE_URL` at startup. Owner provisioning also requires `SUPERADMIN_DATABASE_URL` and `PUBLIC_BASE_URL`. To safely exercise provisioning, a Staging-only admin DB credential and runtime role must be created and verified; do not reuse the PostgreSQL superuser as the runtime role.
- Staging Registry schema/migrations and a distinct Shared target plus a Dedicated test target must be initialized on the isolated PostgreSQL service. This is a clean Staging bootstrap, not migration of existing Production businesses. Use the branch's Registry migration workflow and tenant schema/migration tooling against Staging only, after credentials and connection identity are verified.
- Vercel Preview has many existing branch-scoped `API_URL` / `NEXT_PUBLIC_API_URL` variables intentionally pointing at Production for read-only QA. No such variables exist yet for `implementation/shared-storage-mvp`. Add branch-scoped overrides for this branch only after the isolated API has a verified URL. Keep the Production Vercel project/domain and Production branch configuration unchanged. Use the unique Preview deployment URL for QA; same slug/path can be reused, but the exact same custom hostname cannot serve two deployments at once.
- No Staging API service, environment variables, DB roles, Registry migrations, Shared/Dedicated targets, Vercel variables or deployments were created/changed in this readiness check. The only change was this documentation update. No Production resources or business data were touched.
- Completion gate before any business create/delete test: verify the Vercel Preview effective API origin, call Staging `/health`, verify API Registry identity and Staging DB host/database identity, verify tenant runtime role is not superuser/CREATEDB/BYPASSRLS, verify Production URLs are absent from Staging variables, and verify outbound SMS/email/WhatsApp/calendar integrations are disabled or sandboxed.
