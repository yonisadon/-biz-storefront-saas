# BTime Communication Runner

## Purpose

The communication wake-up scheduler runs inside the **existing Railway service `crm-retention-cleanup`**. No additional Railway service is created.

That existing service becomes a continuously running process with two responsibilities:
- its communication scheduler sends authenticated HTTPS requests to wake the API and ask it to execute the existing communication recovery functions;
- it launches the existing `cleanup-expired-crm` script at the same two UTC schedule points used by the current Railway Cron job. The script retains its CRM/Push/media cleanup and also performs bounded communication retention: terminal central queue rows, old summary-event idempotency entries, and expired Tenant Outbox rows. It does not delete either monthly summary table.

The communication scheduler itself is an imported module, not a standalone service entry point. The deployed process is `start:crm-communication-runner`, which combines it with the existing CRM cleanup schedule. Before each of the 10-minute Worker, 30-minute targeted Relay Wakeup, and 20-hour Safety Sweep requests, the Runner performs read-only preflight checks against the central Registry using its existing `APP_DATABASE_URL`. It does not connect to tenant databases, read message content or recipient data, claim jobs, send SMS, or implement Relay/Worker logic. If the Registry preflight fails, it fails open and wakes the API so work is not stranded. Communication processing remains in the API and the shared modules under `src/communicationQueue.ts`. CRM cleanup continues to use its existing database access in its child process.

## Runtime flow

1. A Runner timer becomes due.
2. The imported communication scheduler sends an authenticated HTTPS `POST` request to the API.
3. Railway can wake the sleeping API to handle the incoming request.
4. The API authenticates the shared secret and awaits the requested function:
   - `POST /internal/communication/worker` calls `runCommunicationWorker()`.
   - `POST /internal/communication/relay-wakeups` calls `runCommunicationRelayWakeups()`.
   - `POST /internal/communication/relay-sweep` calls `runCommunicationRelay()` for one bounded tenant batch.
5. If Relay moved messages into the central queue, it nudges the shared Worker. The Runner continues the full sweep while the API reports `hasMore=true`, up to 100 batches per scheduled run.
6. The API returns the actual function result and start/finish timestamps.
7. The Runner logs the response. It retries transient network/gateway/server failures and never treats a failed request as successful.

The HTTP response is sent only after the function has returned or thrown. A health-check request alone is not used as a substitute for task execution.

## Schedules

| Task | Default interval | API function |
|---|---:|---|
| Communication Worker | 600,000 ms (10 minutes) | `runCommunicationWorker()` |
| Targeted Relay Wakeups | 1,800,000 ms (30 minutes) | `runCommunicationRelayWakeups()` |
| Full Relay Safety Sweep | 72,000,000 ms (20 hours) | `runCommunicationRelay()`, bounded batches continued by Runner |

The first execution is delayed until the first configured interval; startup does not immediately wake the API. Worker and Relay have independent timers and independent overlap guards.

The intervals can be overridden for controlled testing. Use a longer interval than the observed Railway idle/sleep window when the test must prove that the API was asleep before the request arrived. A 5-minute Relay test interval is useful for faster repetition only if the API has had enough time to sleep first.

**Cost/availability trade-off:** a 10-minute Worker interval will send fewer scheduled requests to the API and may keep it awake between runs, depending on Railway's sleep behavior. Increasing the interval reduces wakeups but also increases the maximum wait for scheduled recovery. The agreed initial defaults are 10 minutes / 30 minutes / 20 hours. The Worker interval is configurable and can be shortened later if delivery latency requires it.

**Registry and service cost:** the Runner currently performs two small Registry queries per preflight (schema readiness, then due-work check). At the defaults this is about 8 preflight cycles and roughly 16 lightweight Registry queries per hour when no work is due. The Runner pool is limited to one connection and has a 10-second idle timeout, so it may reconnect on the next timer; if Railway sleeps the Registry database, these checks can wake the Registry even though they skip the API. The API is not woken when no work is due.

The existing `crm-retention-cleanup` service must run continuously (`ALWAYS`) for these timers to fire. This avoids creating a new Railway service, but it does keep that existing small instance running 24/7. The Runner itself does no tenant scans during preflight. When work is due, targeted Wakeups process at most 10 tenant databases concurrently, the Worker claims at most 10 jobs, and the full Safety Sweep selects batches of up to 50 tenants but opens at most 10 Tenant DB connections concurrently. These are bounded code limits, not a measured Railway cost estimate. Measure CPU/RAM, Registry wakeups, Tenant DB connections, and runtime before treating the cost as known.

## Environment variables

### Existing `crm-retention-cleanup` service

| Variable | Required | Default | Description |
|---|---|---:|---|
| `COMMUNICATION_API_URL` | Yes | — | Public HTTPS base URL of the BTime API service, without an endpoint path. HTTPS is enforced. |
| `COMMUNICATION_RECOVERY_TOKEN` | Yes | — | Random secret of at least 32 characters. Must match the API service value exactly. |
| `APP_DATABASE_URL` | Yes | — | Existing central Registry connection URL, used only for read-only due-work preflight checks. This is already required by the CRM cleanup process. |
| `DATABASE_SSL` | No | `false` | Whether the Runner's Registry preflight connection uses SSL; keep consistent with the existing CRM cleanup configuration. |
| `COMMUNICATION_WORKER_INTERVAL_MS` | No | `600000` | Worker interval in milliseconds. Minimum 60,000; maximum 86,400,000. |
| `COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS` | No | `1800000` | Targeted Relay Wakeup interval in milliseconds. Minimum 60,000; maximum 86,400,000. |
| `COMMUNICATION_RELAY_SWEEP_INTERVAL_MS` | No | `72000000` | Full Relay Safety Sweep interval in milliseconds. Default 20 hours; minimum 60,000; maximum 172,800,000. |
| `COMMUNICATION_RUNNER_REQUEST_TIMEOUT_MS` | No | `60000` | Per-request timeout in milliseconds. Allowed range: 5,000–120,000. |

### API service

| Variable | Required | Description |
|---|---|---|
| `COMMUNICATION_RECOVERY_TOKEN` | For Runner activation | The same random secret configured on the Runner. If absent, the internal routes return 404 and cannot be triggered. |

Do not put tenant database URLs or provider SMS credentials in the Runner. In addition to the API URL and shared recovery token, it uses the existing central `APP_DATABASE_URL` strictly for read-only preflight checks.

## Registry preflight behavior

- Before Worker, the Runner checks for due `pending` jobs and `processing` jobs with expired/missing leases in `platform_communication_dispatch_queue`.
- The Worker preflight also applies the same per-tenant active-Lease exclusion as the claim query. A due pending row for a tenant that already has another unexpired `processing` job does not wake the API, because the Worker cannot claim it yet.
- Before targeted Relay Wakeups, it checks for due rows with an expired/missing lease in `platform_communication_relay_wakeups`.
- When a targeted Wakeup is executed, the API first reconciles recent terminal mismatches in both directions between the central queue and Tenant Outbox, then relays. This prevents a stale failed queue row from being silently reset by ordinary Relay.
- When a targeted Wakeup is executed, the API first reconciles recent terminal mismatches in both directions between central queue and Tenant Outbox, then relays. This avoids resetting a terminal failed queue row through an ordinary Relay attempt.
- Before the full sweep, it checks whether `last_full_sweep_at` is missing or older than the configured sweep interval in `platform_communication_relay_state`. The Runner does not inspect tenant Outboxes during preflight.
- These are read-only Registry checks; they do not claim, update, or delete records and do not inspect message content or recipient data.
- If no due work exists, the Runner skips the API request and does not wake the API.
- If the Registry query fails, the Runner fails open and makes the API request as a safety fallback.
- Once triggered, the API sweep scans registered tenants with an existing business row (regardless of business status (active, suspended, or archived)) in batches of at most 50. Each tenant scan relays at most 100 pending Outbox rows, and the Runner requests subsequent batches while `hasMore=true`, with a hard limit of 100 batches (up to 5,000 tenants) per scheduled run.
- The sweep processes at most 10 tenant databases concurrently. It checkpoints the tenant UUID cursor after each completed chunk of up to 10 tenants; if the process stops mid-chunk, that chunk is safely re-scanned on the next run. A tenant failure is logged and does not block the rest of its chunk. The durable `sweep_has_failures` flag survives across 100-batch run boundaries; once the cursor reaches the end, a failed cycle resets the cursor to the beginning without advancing `last_full_sweep_at`, so the next scheduled run retries the entire tenant list. The completion marker advances only after a full rotation with no failures.

## Retry and overlap behavior

- Each task request allows up to 5 HTTP attempts.
- Retry delays between HTTP attempts are 1, 3, 7, and 15 seconds. These are Runner-to-API request retries and are separate from the central dispatch Job retry, which currently starts at 5 minutes.
- Relay never resets a terminal failed central queue row. Only the explicit admin retry path can reopen it, after rechecking entitlement/quota and resetting the central queue first. A provider `unknown` outcome is not retryable; its Outbox reservation remains held until a later provider response resolves it.
- Relay never resets a terminal failed central queue row. Only the explicit admin retry path can reopen it, after rechecking entitlement and quota and resetting the central queue first. A provider `unknown` outcome is not retryable; its Outbox reservation remains held until a later provider response resolves it.
- Network errors, timeouts, and HTTP 408/425/429/500/502/503/504 are retried.
- Other non-success HTTP responses (for example 401/404) are not retried; they indicate configuration or authorization problems.
- The request timeout defaults to 60 seconds.
- The Runner prevents overlapping requests for the same task within its process. Worker, targeted Relay, and Safety Sweep have independent timers and overlap guards.
- Targeted Relay Wakeups claim up to 50 due tenant wakeups but process at most 10 tenants concurrently to bound the peak number of tenant DB connections. The Worker processes up to 10 dispatch jobs concurrently; the full Safety Sweep processes up to 10 tenant databases concurrently within each selected batch of 50.
- API-side in-flight promise coalescing makes concurrent calls to the same task await the same execution. Existing database claims, `FOR UPDATE SKIP LOCKED`, leases, generation checks, and idempotent inserts provide the cross-process protections.
- A task response with `ok: true` means the API function completed. Its returned counters must still be inspected: a completed run can report blocked/failed work or tenant-level failures.

## Logging and verification

Runner logs include:
- service startup and all three configured intervals;
- task name and each HTTP attempt;
- response status or network failure;
- final API result, including Worker/Relay counters and sweep batch counts;
- skipped overlapping triggers and final failures.
- The API logs each sweep batch start and its checked-tenant, relayed-message, Outbox-state reconciliation, failure, and `hasMore` results.

API logs include an internal-task start and finish record, timestamps, task name, and result counters. The shared token is never logged.

Controlled wake-up verification should be performed in a non-production or explicitly approved environment:

1. Configure a temporary interval long enough for the API to become asleep.
2. Confirm the API deployment is sleeping in Railway.
3. Wait for the Runner timer to fire.
4. Confirm the API wakes and receives the authenticated internal POST.
5. Confirm the API log records task start and finish, and the Runner log records the returned result.
6. Repeat independently for Worker and Relay Wakeups.
7. Test immediate post-commit execution at the same time as a scheduled trigger, and verify multiple-tenant queue fairness and lease behavior.
8. Restore the agreed 10-minute / 30-minute intervals after testing.

The current Worker is still in simulation mode. These checks do not send real SMS and do not replace provider integration tests.

## Railway service configuration — reuse the existing CRM service

Do **not** create `btime-communication-runner` or any other additional service.

Update the existing Railway service `crm-retention-cleanup`:
- Keep repository `yonisadon/-biz-storefront-saas` and root directory `/backend`.
- Build command remains `npm run build`.
- Start command becomes `npm run start:crm-communication-runner`.
- Change restart policy to `ALWAYS`.
- Disable Railway sleep for this service.
- Remove its Railway Cron schedule because the combined process now owns the same cleanup schedule internally.
- Keep its existing `APP_DATABASE_URL` and other CRM cleanup configuration unchanged.
- Add the communication Runner environment variables above to this same service.
- Set the matching `COMMUNICATION_RECOVERY_TOKEN` on the API service.

The combined process schedules CRM cleanup at 22:00 and 23:00 UTC, matching the existing Railway Cron expression `0 22,23 * * *`. The cleanup script's existing local-hour guard remains authoritative across Israel daylight-saving changes.

The service must remain running for its communication timers and CRM cleanup schedule to fire. Railway configuration, secrets, and deployments are separate operational steps and are not changed by this code alone.

## Communication retention performed by the existing cleanup process

The existing `cleanup-expired-crm` child process performs communication retention during its existing daily local-time cleanup; the Runner invokes it at two UTC guard points and the script's local-hour guard allows exactly one run to perform cleanup. No additional Railway service, timer, or API polling loop is added. It validates the Registry schema and the indexed Tenant Outbox/provider-event cascade before deletion. For active businesses it reuses the existing CRM cleanup Tenant DB connection/transaction (with a savepoint so communication-retention errors do not roll back CRM cleanup); suspended/blocked businesses receive an Outbox-only pass. Blocked Tenant Outbox rows are deleted after 24 hours; terminal message rows after 7 days. Central queue rows use the same windows and are deleted only after checking the matching Tenant Outbox no longer exists. This is a per-tenant reconciliation and does not wait for a full Safety Sweep; a failed post-commit queue cleanup is logged and retried by the next scheduled cleanup. Provider outcomes that remain `unknown` or `submitted` are preserved until resolved. Central summary-event idempotency rows are deleted after 90 days, in bounded batches of up to 5,000 rows per cleanup cycle. Per tenant, Outbox and central queue retention scan up to 2,000 rows in batches of 500. Tenant Outbox deletion is skipped while a matching central queue reference is not terminal/old enough. Central queue rows are removed only after the Tenant Outbox row is gone. Provider event rows cascade with their Outbox message. Monthly tenant and platform summary tables are never touched by this retention process.

## Related behavior intentionally unchanged

- Immediate post-commit Relay and Worker nudges remain in the API business-action path.
- The full Relay safety sweep is scheduled in code by the combined Runner at a default interval of 20 hours. It is a low-frequency fallback for Tenant Outbox rows that never reached the central queue or did not create a targeted wakeup. It does not replace immediate Relay, the 10-minute Worker, or 30-minute targeted Wakeups. The 20-hour interval is the agreed initial schedule.
- The 24-hour Push Recovery scheduler is disabled. Event-triggered Push processing remains; CRM retention cleanup of Push history is a separate process.
- Media cleanup remains in the API process because it uses the API's mounted volume.
- No real SMS provider is configured in this phase.

## Current implementation status

- Implemented on branch `feat/sms-provider-ready-simulation`.
- The latest implementation commit `06715a00386465619e8a70afe10c1824a4bc8f16` passed all eight PR CI workflows: Backend build, Web build/lint, Validate, Tenant communication migration smoke, Platform Registry migration smoke, Business provisioning/deletion integration, CRM PostgreSQL integration, and Platform account accessibility smoke.
- Added `src/crmCommunicationRunner.ts`, which combines the existing CRM cleanup schedule with the communication wake-up timers in the same process, plus tests for the preserved 22:00/23:00 UTC schedule.
- Documentation-only commits follow that implementation commit; no application code changed after the CI-verified commit.
- A live Railway wake-from-sleep test has not yet been performed.
- The staged extra `btime-communication-runner` service was removed. No additional Railway service is required. The existing CRM service configuration has not yet been changed or deployed; no production database migration or data change is part of this runner change.


## Full Relay Safety Sweep — implemented code behavior

- Default interval: 20 hours (`COMMUNICATION_RELAY_SWEEP_INTERVAL_MS=72000000`); configurable within the validated range documented above.
- The Runner performs a cheap Registry preflight against the singleton sweep marker. It does not query tenant databases or Outbox content.
- The API scans registered tenant databases with an existing business row (regardless of business status (active, suspended, or archived)) in bounded batches of 50 tenants. For each tenant, the sweep first reconciles terminal-state mismatches in both directions between the central queue and recent Tenant Outbox rows, releases stranded simulation/provider quota and supplier-unit reservations, then relays at most 100 pending Outbox rows and reconciles that tenant's monthly summary into the central admin read model. Monthly summary rows are upserted in one bulk query per tenant, regardless of the number of historical months.
- The Runner continues while `hasMore=true`, up to 100 batches per scheduled run. The cursor is durable in `platform_communication_relay_state.last_tenant_id`; it is checkpointed after each completed chunk of up to 10 concurrent tenants. If the process stops mid-chunk, that chunk is safely re-scanned on the next run.
- A tenant-level failure is logged and does not starve other tenants. The durable `sweep_has_failures` flag survives Runner batch boundaries; if any tenant fails, the cursor resets after the rotation and the next scheduled run retries the full tenant list. The full-sweep completion timestamp is updated only after a full rotation completes without failures.
- The schedule is implemented in code, but it is **not active in Production** until the branch is merged/deployed and the existing `crm-retention-cleanup` Railway service is configured to run the combined Runner. No Railway configuration or Production deployment is included in this PR.
