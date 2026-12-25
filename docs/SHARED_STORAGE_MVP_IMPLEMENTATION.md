# Shared storage MVP — implementation workstream

Status: planning baseline; implementation and runtime validation pending. No production rollout authorized.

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
The secondary database previously used for backup is only a candidate. First establish its identity, current contents, backup status, capacity and isolation. Do not overwrite, reset, restore or connect it to production without explicit approval. A backup copy alone is not authorization to repurpose the database. Use test-only credentials and endpoints; do not send real customer notifications.

## Deployment boundary
No production database changes, migrations, merges or traffic switches from this branch without explicit approval. Document each change and test result. A future cutover requires a reviewed plan, verified backup, rollback procedure and explicit approval.

## Open decisions
- Exact shared database name and server mapping, provisioning configuration and migration compatibility.
- How to prepare the test database from the existing backup without affecting its recoverability.
- Capacity and cost based on observed usage, not storage size alone.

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
- This proposal is not an approved migration, has not been executed or tested against PostgreSQL, and is not wired into the runner. Its constraint addition is intended for a single application; repeatability and actual deployed schema must be verified before release.
- No production changes, runtime changes, or migration execution. Next: review migration runner and deployed-schema assumptions, then design compatibility tests and the later shared uniqueness transition.
