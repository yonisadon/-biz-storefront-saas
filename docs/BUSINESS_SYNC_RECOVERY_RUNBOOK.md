# BTime — Business Sync Recovery Runbook

Status: operational procedure for the existing Dedicated / single-PostgreSQL-server implementation. This runbook does not make Shared or multi-server routing available.

## 1. Purpose and scope

Migration 043 adds a durable Registry-side operation ledger for synchronizing business status, profile and domain changes between the Registry copy and the tenant database. These are two separate PostgreSQL transactions/connections; there is no distributed atomic transaction across them.

Use this procedure only when a business-sync operation is pending, needs attention, or has a running lease that has expired. It is not a general database repair procedure and must not be used to repair tenant storage mappings or to replay communications.

## 2. Safety rules

1. Do not manually edit `app.business_sync_operations`, `public.businesses`, tenant `public.businesses`, `app.tenant_databases`, or domain rows as a first-line recovery action.
2. Do not retry an operation while another worker still holds an unexpired lease.
3. Before retry, verify that the Registry tenant ID and the tenant database mapping identify the same business and that the target database exists on the currently configured PostgreSQL server.
4. Do not use this procedure for a Shared target or a tenant on another PostgreSQL server. The current recovery view checks `pg_database` on the Registry server and the current retry route resolves the legacy `biz_<tenant-id>` mapping through one `DATABASE_ADMIN_URL`. That behavior is Dedicated-only.
5. Never infer a target from the current signup default. The current implementation has no storage assignment resolver; use the existing persisted `app.tenant_databases` mapping only for the current Dedicated environment.
6. Never replay SMS, WhatsApp, Push or other customer communications as part of business-sync recovery. The operation types covered here are status, profile and domain only.
7. If either database identity is uncertain, the target is missing, the tenant row is missing, or the observed states conflict with the operation's desired state in an unexpected way, stop and escalate. Keep the business suspended if activation safety is uncertain.

## 3. Operation states and lease behavior

- `pending`: operation is waiting to be processed.
- `running`: a worker owns a lease. The lease duration is 15 minutes.
- `needs_attention`: an attempt failed and an operator should inspect before retrying.
- `completed`: synchronization and Registry audit completion succeeded.
- `cancelled`: operation was explicitly cancelled.

The recovery view exposes pending, needs-attention and expired-running operations. The retry endpoint atomically claims an eligible operation and assigns a new lease. If it cannot claim the operation, it returns a conflict; do not bypass that guard.

The operation's tenant, type, resource key and desired state are immutable. A retry re-applies that recorded desired state; it does not accept a new desired state from the operator.

## 4. Standard recovery sequence

### Step A — identify the operation

1. Open the Super Admin business-sync recovery view (admin route `GET /business-sync-recovery`).
2. Record the operation ID, tenant ID, business name/slug, operation type, resource key, status, attempts, last error code and creation/update times.
3. Confirm the operation appears as pending, needs_attention, or running with an expired lease.
4. If it is running with an unexpired lease, wait for the worker/lease to finish. Do not start a competing retry.

### Step B — verify the Registry side (read-only)

Using the approved Super Admin Registry connection, inspect:
- `app.business_sync_operations` for the exact operation ID and immutable desired state;
- `public.businesses` for the tenant ID and current Registry state;
- `app.tenant_databases` for the persisted Dedicated database name;
- `public.business_domains` if the operation is a domain operation.

Do not copy connection URLs, credentials or personal data into tickets or chat. Record only the tenant ID, database name, relevant status/domain values and error codes in the restricted operational record.

### Step C — verify the tenant side (read-only)

1. Resolve the tenant database from the persisted mapping for this same tenant ID.
2. Confirm the connected database name is exactly the mapped `biz_<tenant-id>` database on the configured primary PostgreSQL server.
3. Inspect tenant `public.businesses` for the same tenant ID and compare the fields relevant to the operation.
4. For a domain operation, inspect the tenant-side domain mirror and compare it with Registry `public.business_domains`.
5. Do not change either copy manually during this step.

### Step D — decide whether a retry is safe

Retry only when all of the following are true:
- Registry and tenant rows belong to the same tenant ID.
- The persisted mapping resolves to the expected Dedicated database on the current server.
- The operation's immutable desired state is valid for its operation type.
- No newer conflicting business update has superseded the operation.
- The discrepancy is consistent with an interrupted/failed application of that operation, rather than unrelated manual edits or corruption.

If any condition is false or uncertain, stop and escalate; do not force the retry.

### Step E — retry once through the supported endpoint

Use the Super Admin action for that exact operation (admin route `POST /business-sync-recovery/:id/retry`). The route claims a lease, loads the immutable desired state, applies the tenant-side change, updates the Registry mirror/audit as appropriate, and marks the operation completed.

Do not call the endpoint repeatedly in a tight loop. After a failed retry, inspect the new error code and both database copies again before another attempt.

### Step F — verify completion

1. Confirm the operation is `completed` and its lease fields are cleared.
2. Re-read the relevant Registry and tenant fields and confirm they match the immutable desired state.
3. Confirm the business status is safe. Activation is considered successful only after the tenant copy has been updated and the Registry activation has completed.
4. Confirm the Registry audit entry exists for the recovered operation.
5. Record operation ID, retry time, final state and evidence in the restricted operational log.

## 5. Operation-specific notes

### Business status

- For suspension/archive, Registry is made non-active before the tenant copy is updated. If the tenant update fails, the Registry remains non-active, which is the safer partial state.
- For activation, the tenant copy is updated first; Registry activation occurs only after that succeeds. If tenant update fails, Registry should remain non-active.
- Never manually activate a Registry business while its tenant copy is suspended or unavailable.

### Business profile

- The tenant profile is updated before the Registry mirror. A failure between the two can leave the Registry copy stale.
- Compare name, phone, WhatsApp number, email, about text and config as applicable.
- Do not overwrite unrelated or newer fields with a stale desired state. If a newer profile edit exists, stop and reconcile through a new authorized business-profile operation.

### Business domain

- Domain synchronization can involve the tenant mirror and the central domain index. Verify ownership/verification state and uniqueness before retry.
- Do not remove a globally unique domain based only on a stale tenant mirror. If another business now owns the domain, stop and escalate.

## 6. Escalation conditions

Stop automated retry and escalate to the database/application owner if:
- the mapped database is missing or its identity does not match;
- Registry and tenant business rows are missing or refer to different tenants;
- the operation is repeatedly failing with the same error;
- the operation's desired state conflicts with a newer authorized update;
- the domain is now associated with another tenant;
- a manual DB edit or partial restore has occurred;
- the operation appears completed but the copies still differ;
- any step would require direct SQL mutation, dropping a database, changing a tenant mapping, or changing storage placement.

Any manual repair must have a separately reviewed, tenant-specific plan, a verified backup, before/after evidence and explicit approval. Do not convert an operational incident into an ad-hoc migration.

## 7. Limits and future Shared/multi-server work

This runbook describes the current Dedicated-only recovery implementation. Before Shared or multiple PostgreSQL servers are enabled, the operation ledger must capture immutable source/target server and database snapshots, recovery must resolve the persisted assignment on the recorded target, and the admin recovery inventory must stop checking only the Registry server's `pg_database` catalog. The retry path must also establish explicit tenant context when using privileged database credentials.

The current runbook does not authorize:
- a production migration;
- a database reset, restore or deletion;
- a storage assignment change;
- Shared provisioning;
- moving an existing business;
- a production deployment or PR merge.
