# BTime Communication Runner

## Purpose

The communication wake-up scheduler runs inside the **existing Railway service `crm-retention-cleanup`**. No additional Railway service is created.

That existing service becomes a continuously running process with two responsibilities:
- its communication scheduler sends authenticated HTTPS requests to wake the API and ask it to execute the existing communication recovery functions;
- it launches the existing `cleanup-expired-crm` script at the same two UTC schedule points used by the current Railway Cron job. The cleanup script retains its existing local-hour guard, Registry/Tenant DB connection retries, preflight, advisory lock, and deletion logic.

The communication scheduler itself does **not** connect to PostgreSQL, Registry, or tenant databases. It does not read or modify Outbox rows, claim jobs, send SMS, or implement Relay/Worker logic. Communication processing remains in the API and the shared modules under `src/communicationQueue.ts`. CRM cleanup continues to use its existing database access in its child process.

## Runtime flow

1. A Runner timer becomes due.
2. The Runner sends an authenticated HTTPS `POST` request to the API.
3. Railway can wake the sleeping API to handle the incoming request.
4. The API authenticates the shared secret and awaits the existing function:
   - `POST /internal/communication/worker` calls `runCommunicationWorker()`.
   - `POST /internal/communication/relay-wakeups` calls `runCommunicationRelayWakeups()`.
5. If Relay moved messages into the central queue, it awaits the shared Worker promise before returning. Concurrent calls to the same in-process task share the active promise rather than returning early while work is still running.
6. The API returns the actual function result and start/finish timestamps.
7. The Runner logs the response. It retries transient network/gateway/server failures and never treats a failed request as successful.

The HTTP response is sent only after the function has returned or thrown. A health-check request alone is not used as a substitute for task execution.

## Schedules

| Task | Default interval | API function |
|---|---:|---|
| Communication Worker | 120,000 ms (2 minutes) | `runCommunicationWorker()` |
| Targeted Relay Wakeups | 1,800,000 ms (30 minutes) | `runCommunicationRelayWakeups()` |

The first execution is delayed until the first configured interval; startup does not immediately wake the API. Worker and Relay have independent timers and independent overlap guards.

The intervals can be overridden for controlled testing. Use a longer interval than the observed Railway idle/sleep window when the test must prove that the API was asleep before the request arrived. A 5-minute Relay test interval is useful for faster repetition only if the API has had enough time to sleep first.

**Cost/availability trade-off:** a 2-minute Worker interval will send frequent requests to the API and may keep it awake between runs, depending on Railway's sleep behavior. Increasing the interval reduces wakeups but also increases the maximum wait for scheduled recovery. The agreed production default remains 2 minutes / 30 minutes until explicitly changed.

## Environment variables

### Existing `crm-retention-cleanup` service

| Variable | Required | Default | Description |
|---|---|---:|---|
| `COMMUNICATION_API_URL` | Yes | — | Public HTTPS base URL of the BTime API service, without an endpoint path. HTTPS is enforced. |
| `COMMUNICATION_RECOVERY_TOKEN` | Yes | — | Random secret of at least 32 characters. Must match the API service value exactly. |
| `COMMUNICATION_WORKER_INTERVAL_MS` | No | `120000` | Worker interval in milliseconds. Minimum 60,000; maximum 86,400,000. |
| `COMMUNICATION_RELAY_WAKEUP_INTERVAL_MS` | No | `1800000` | Targeted Relay Wakeup interval in milliseconds. Minimum 60,000; maximum 86,400,000. |
| `COMMUNICATION_RUNNER_REQUEST_TIMEOUT_MS` | No | `60000` | Per-request timeout in milliseconds. Allowed range: 5,000–120,000. |

### API service

| Variable | Required | Description |
|---|---|---|
| `COMMUNICATION_RECOVERY_TOKEN` | For Runner activation | The same random secret configured on the Runner. If absent, the internal routes return 404 and cannot be triggered. |

Do not put database credentials, tenant database URLs, or provider SMS credentials in the Runner. It needs only the API URL and the shared recovery token.

## Retry and overlap behavior

- Each task request allows up to 5 HTTP attempts.
- Retry delays between attempts are 1, 3, 7, and 15 seconds.
- Network errors, timeouts, and HTTP 408/425/429/500/502/503/504 are retried.
- Other non-success HTTP responses (for example 401/404) are not retried; they indicate configuration or authorization problems.
- The request timeout defaults to 60 seconds.
- The Runner prevents overlapping requests for the same task within its process. Worker and Relay can run independently.
- API-side in-flight promise coalescing makes concurrent calls to the same task await the same execution. Existing database claims, `FOR UPDATE SKIP LOCKED`, leases, generation checks, and idempotent inserts provide the cross-process protections.
- A task response with `ok: true` means the API function completed. Its returned counters must still be inspected: a completed run can report blocked/failed work or tenant-level failures.

## Logging and verification

Runner logs include:
- service startup and both configured intervals;
- task name and each HTTP attempt;
- response status or network failure;
- final API result, including Worker/Relay counters;
- skipped overlapping triggers and final failures.

API logs include an internal-task start and finish record, timestamps, task name, and result counters. The shared token is never logged.

Controlled wake-up verification should be performed in a non-production or explicitly approved environment:

1. Configure a temporary interval long enough for the API to become asleep.
2. Confirm the API deployment is sleeping in Railway.
3. Wait for the Runner timer to fire.
4. Confirm the API wakes and receives the authenticated internal POST.
5. Confirm the API log records task start and finish, and the Runner log records the returned result.
6. Repeat independently for Worker and Relay Wakeups.
7. Test immediate post-commit execution at the same time as a scheduled trigger, and verify multiple-tenant queue fairness and lease behavior.
8. Restore the agreed 2-minute / 30-minute intervals after testing.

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

## Related behavior intentionally unchanged

- Immediate post-commit Relay and Worker nudges remain in the API business-action path.
- The manual full Relay safety-sweep script remains available for deliberate operations, but it is not scheduled by the Runner.
- The 24-hour Push Recovery scheduler is disabled. Event-triggered Push processing remains; CRM retention cleanup of Push history is a separate process.
- Media cleanup remains in the API process because it uses the API's mounted volume.
- No real SMS provider is configured in this phase.

## Current implementation status

- Merged through PR #136 into `main`; production commit: `b8f6d43f5fe5a119c2bf50b179794f6000a17cb2`.
- Deployed on Railway as part of the existing `crm-retention-cleanup` service. No additional Runner service was created.
- The combined process retains the existing CRM cleanup script and its 22:00/23:00 UTC schedule while running the communication wake-up timers.
- Production defaults: Worker every 120,000ms (2 minutes); targeted Relay Wakeups every 1,800,000ms (30 minutes). The first timer fires only after its configured interval.
- Live Railway wake-up verification completed on 2026-12-07:
  - Worker request woke an API deployment confirmed to be SLEEPING. The internal endpoint completed with HTTP 200. Registry/Tenant DB connection attempts initially returned ECONNREFUSED and recovered after 4 connection attempts. No dispatch rows were available, so the Worker counters were all zero.
  - Relay Wakeups request independently woke an API deployment confirmed to be SLEEPING. The endpoint completed with HTTP 200 and the Runner succeeded on its first HTTP attempt. Registry DB connectivity recovered after 3 connection attempts. No relay wakeups were pending, so tenant/message counters were zero.
  - These tests prove wake-up, endpoint execution and DB connection recovery only. They do not prove provider delivery or real SMS sending.
- During the controlled tests, temporary intervals were used and then restored to the 2-minute / 30-minute production defaults. Railway deployment `c96e6cb3-3a46-4981-b59a-aa15920397b8` was verified as `SUCCESS`.
- The Worker remains in simulation mode. No SMS provider credentials or provider integration are configured.
