# BTime — Business Sync Recovery Runbook

Status: updated for the normalized Shared/Dedicated and multi-server implementation on PR #168. This is branch documentation, not authorization to run recovery or migrations against Production. Use only after the corresponding code and Registry migrations have been deployed and the target environment has been verified.

## 1. Purpose and scope

Migration 043 adds a durable Registry-side operation ledger for synchronizing business status, profile and domain changes between the central Registry and a tenant database. These are separate PostgreSQL transactions/connections; there is no distributed atomic transaction.

Migration 044 adds the normalized storage catalog. Migration 045 updates the Super Admin storage-recovery inventory to report normalized assignment/readiness state for Shared and Dedicated targets across multiple PostgreSQL servers.

This procedure covers only:
- `business_status`
- `business_profile`
- `business_domain`

It is not a general database repair, storage move, tenant deletion, or communication replay procedure.

## 2. Authoritative storage placement

For a normalized tenant assignment, the authoritative placement is:

`app.tenant_storage_assignments` → `app.storage_targets` → `app.storage_servers`

Use the same tenant ID across the Registry business row, assignment, and tenant database business row.

- **Shared:** multiple tenant IDs may point to the same physical target/database. A Shared database is not named after one tenant. Never drop or treat the whole Shared database as one business's data.
- **Dedicated:** one tenant assignment points to its own target/database. The target's persisted `server_id` and `database_name` are authoritative.
- **Legacy fallback:** `app.tenant_databases` may still be present for an eligible legacy mapping. The recovery inventory reports this as `legacy_mapping`; do not silently treat it as a fully normalized assignment.
- Never infer a target from the current signup default, the primary server, or a database name guessed from the tenant ID.

The Super Admin view `app.v_tenant_storage_recovery` reports Registry metadata only:
- `mapped` means the normalized assignment references an enabled server and a target marked ready with schema/readiness metadata.
- `server_disabled`, `target_not_ready`, `missing_mapping`, `legacy_mapping_mismatch`, `invalid_database_name`, `missing_target`, and `missing_server` describe Registry catalog states.
- `legacy_mapping` identifies a legacy-only mapping; `orphan_mapping` identifies a legacy mapping without a matching business row.

**The view does not verify physical database existence.** A Registry connection cannot inspect `pg_database` on a different PostgreSQL server. If physical existence must be confirmed, connect read-only to the exact server from `app.storage_servers.server_id` using that server's configured admin connection, then check the exact database name from `app.storage_targets.database_name`. For `primary`, the resolver may use `DATABASE_ADMIN_URL`; other servers use their configured `STORAGE_SERVER_<SERVER_ID>_ADMIN_DATABASE_URL` environment variable. Never copy connection URLs or secrets into tickets or chat.

The retry endpoint itself resolves the tenant admin connection from the persisted normalized assignment. Do not substitute a connection string manually.

## 3. Safety rules

1. Do not manually edit `app.business_sync_operations`, either copy of `public.businesses`, domain rows, `app.tenant_storage_assignments`, `app.storage_targets`, or `app.tenant_databases` as a first-line recovery action.
2. Do not retry while another worker/operator holds an unexpired lease.
3. Do not retry while a storage move or deletion operation for the same tenant is running, waiting, or failed. First establish its final state and the current authoritative assignment.
4. Verify that the tenant ID and the persisted target identify the same business. For Shared, confirm the business row exists inside the shared target without assuming that other tenants should be absent.
5. Never replay SMS, WhatsApp, Push or other customer communications as part of business-sync recovery.
6. If the server is disabled, target is not ready, physical database is missing, tenant row is missing, or Registry/tenant states conflict with a newer authorized change, stop and escalate. Do not change the signup default or move an existing business as a recovery shortcut.

## 4. Operation states and lease behavior

- `pending`: operation is waiting.
- `running`: a worker/operator owns a lease. Lease duration is 15 minutes.
- `needs_attention`: an attempt failed and requires inspection.
- `completed`: synchronization and Registry completion succeeded.
- `cancelled`: operation was explicitly cancelled, for example after a domain ownership conflict.

The recovery view exposes pending, needs-attention and expired-running operations. The retry endpoint atomically claims an eligible operation and assigns a new lease. If it cannot claim the operation, it returns a conflict; do not bypass that guard.

The operation's tenant ID, type, resource key and desired state are immutable. A retry reapplies that recorded desired state; it does not accept a new desired state from the operator.

Business-sync operations do not currently store an immutable physical-target snapshot. The retry route resolves the tenant's current persisted assignment. Therefore, if a storage move has occurred since the operation was created, do not retry until the move is fully completed and the new assignment/target has been independently verified.

## 5. Standard recovery sequence

### Step A — identify the operation

1. Open the Super Admin business-sync recovery view (`GET /business-sync-recovery`).
2. Record the operation ID, tenant ID, business name/slug, operation type, resource key, status, attempts, last error code and timestamps.
3. Confirm it is pending, needs_attention, or running with an expired lease.
4. If it has an unexpired running lease, wait. Do not start a competing retry.

### Step B — verify Registry state (read-only)

Using the approved Registry connection, inspect:
- `app.business_sync_operations` for the exact operation ID and immutable desired state;
- `public.businesses` for the tenant ID and current Registry state;
- `app.tenant_storage_assignments`, `app.storage_targets`, and `app.storage_servers` for normalized placement;
- `app.tenant_databases` only when the recovery inventory identifies a legacy mapping;
- `public.business_domains` for a domain operation.

Record only tenant ID, operation ID, server ID, target ID, database name, relevant status/domain values and error codes in the restricted operational record.

### Step C — verify the tenant target (read-only)

1. Resolve the exact `server_id` and `database_name` from the persisted assignment and target.
2. Confirm the server is enabled and the target lifecycle state is `ready`, with schema version and readiness verification recorded.
3. Connect to that exact server/database using the approved admin connection for that server. Do not use the Registry connection to query a remote server's catalog.
4. Confirm `public.businesses` contains the same tenant ID. For Shared, do not treat the presence of neighboring tenant rows as an error.
5. Compare only the fields relevant to the operation. For a domain operation, compare the tenant and Registry domain copies.
6. Do not change either copy manually during this step.

### Step D — decide whether a retry is safe

Retry only when all of the following are true:
- Registry and tenant rows belong to the same tenant ID.
- The current normalized assignment points to the expected enabled server and ready target.
- The exact target database exists and contains the tenant business row.
- No storage move or deletion is in progress for the tenant.
- The immutable desired state is valid for its operation type.
- No newer conflicting business update has superseded the operation.
- The discrepancy is consistent with an interrupted/failed application of this operation, rather than unrelated manual edits or corruption.

If any condition is false or uncertain, stop and escalate.

### Step E — retry once through the supported endpoint

Use the Super Admin action for that exact operation (`POST /business-sync-recovery/:id/retry`). The route claims a lease, loads the immutable desired state, resolves the tenant's current persisted storage assignment, applies the tenant-side change, updates the Registry mirror/audit as appropriate, and marks the operation completed.

Do not call the endpoint repeatedly in a tight loop. After a failed retry, inspect the new error code and both database copies again before another attempt.

### Step F — verify completion

1. Confirm the operation is `completed` and lease fields are cleared.
2. Re-read the relevant Registry and tenant fields and confirm they match the immutable desired state.
3. Confirm business status is safe. Activation succeeds only after the tenant copy has been updated and Registry activation has completed.
4. Confirm the Registry audit entry exists where the operation requires one.
5. Record operation ID, retry time, target server/database, final state and evidence in the restricted operational log.

## 6. Operation-specific behavior

### Business status

- For suspension/archive, Registry is made non-active before the tenant copy is updated. This prevents public slug/domain resolution and owner management-token resolution while the tenant update is pending.
- For activation, the tenant copy is updated first; Registry activation occurs only after that succeeds.
- Never manually activate a Registry business while its tenant copy is suspended or unavailable.

### Business profile

- The tenant profile is updated before the Registry mirror. A failure between the two can leave the Registry copy stale.
- The recorded desired state contains the full profile snapshot: name, phone, WhatsApp number, email, about text and config.
- Do not overwrite unrelated or newer fields with a stale desired state. If a newer profile edit exists, stop and reconcile through a new authorized business-profile operation.

### Business domain

- Upsert writes Registry first, then tenant; verify writes tenant first, then Registry; delete removes Registry first, then tenant.
- These are idempotent retry sequences, not a distributed transaction. Verify both copies after retry.
- If a domain is now associated with another tenant, stop. Do not remove or overwrite the other tenant's ownership.

## 7. Escalation conditions

Stop automated retry and escalate to the database/application owner if:
- the assignment is missing, mismatched, legacy-only, or points to a disabled/unready target;
- the physical target database is missing or its identity does not match;
- Registry and tenant business rows are missing or refer to different tenants;
- the operation repeatedly fails with the same error;
- the desired state conflicts with a newer authorized update;
- a domain is now associated with another tenant;
- a manual DB edit, partial restore, or storage move has occurred;
- the operation appears completed but the copies still differ;
- any step would require direct SQL mutation, dropping a database, changing a tenant mapping, or changing storage placement.

Any manual repair must have a separately reviewed tenant-specific plan, before/after evidence and explicit approval. Do not convert an operational incident into an ad-hoc migration.

## 8. Current implementation limits and verification still required

- The recovery inventory is a Registry-catalog/readiness view, not a live physical-database probe.
- Business-sync retry resolves the current assignment; it does not pin the original server/database in the business-sync operation record. Do not retry during a storage move.
- The branch's integration suite currently covers Dedicated/primary profile update, status sync, domain create/delete, a successful profile retry, and a missing-mapping recovery case. It does not yet prove recovery on Shared or secondary-server targets, injected failures between database writes, retry of status/domain operations, lease expiry/contention, or process interruption.
- The recovery inventory's Shared/secondary-server assertions have been added to the disposable Registry migration workflow but have not yet been executed because the current CI runs are queued.
- Do not use this branch runbook as a Production procedure until migration 045, the matching application/UI changes, CI and isolated Staging verification have all completed and been explicitly approved.
