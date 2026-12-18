# BTime business activity analytics — proposed event and summary model

**Status:** Initial implementation is included in the combined release branch. Tenant migration `tenant-060-business-activity-analytics.sql`, new-tenant schema parity, and the shared atomic writer are present. No production migration or analytics UI/read API has been run or released.  
**Purpose:** Preserve meaningful business history after operational CRM, appointment, and waitlist rows are removed by retention cleanup.

## Product principle

BTime should report what happened in the business, not merely the current state of records. Each meaningful transition is counted once as an event. A later transition does not overwrite the earlier one.

Example: a customer books an appointment and the business later cancels it. The reports count one booking and one business cancellation. They must not rewrite the booking as if it never happened.

## Events supported by the current product

| Event | Meaning | Actor/source |
|---|---|---|
| `appointment_booked` | A new reserved appointment was created | customer / website |
| `appointment_created_manually` | Seller created a reserved appointment in the calendar | business / manual |
| `appointment_booked_from_waitlist` | A waiting request was scheduled into the calendar | business / waitlist |
| `appointment_cancelled_by_customer` | Customer cancelled through their appointment link | customer |
| `appointment_cancelled_by_business` | Seller cancelled an active appointment or deleted it while still reserved | business |
| `appointment_rescheduled` | Seller or customer changed the appointment time | actor and source |
| `waitlist_requested` | A new waitlist request was received | customer |
| `waitlist_rejected` | Seller rejected a waiting request | business |
| `waitlist_converted` | A waitlist request was converted into a calendar appointment | business |
| `waitlist_closed_without_booking` | Seller closed the request without creating an appointment | business |

A waitlist conversion is a separate event from a booking. If that appointment is later cancelled, the conversion remains counted and the cancellation is counted separately.

## Events not yet supported

- Appointment completion and no-show are not currently reliable appointment statuses in the calendar model. The appointment table currently uses `reserved` and `cancelled`; the CRM lead's `completed` status is not proof that the appointment itself was completed.
- Do not report attendance, no-show rate, actual revenue, collected payments, refunds, or customer lifetime value until the product captures those facts explicitly.
- Do not infer an event from a current status when its actor or origin is unknown.

If completion/no-show reporting is needed, add an explicit seller action and event for `completed` / `no_show` in a later scoped feature.

## Storage model

### 1. Append-only activity events

A tenant-scoped `business_activity_events` table stores one row for each meaningful transition:

- tenant id
- event type
- actor (customer, business, system)
- origin (website, manual, waitlist)
- occurred-at timestamp in UTC
- business-local date and timezone snapshot
- appointment or waitlist UUID as a non-FK historical reference
- service name snapshot (no foreign key, no customer name/phone/email)
- idempotency key
- minimal non-personal metadata where required

Do not store message bodies, phone numbers, customer names, emails, payment credentials, or other customer PII in analytics events.

### 2. Durable aggregate summaries

A tenant-scoped `business_activity_monthly_summaries` table stores counters by local business month and a small set of dimensions such as metric, source, and service snapshot.

The summary is the long-term reporting layer. It is not deleted by CRM, appointment, waitlist, or communication cleanup. It contains aggregate counts, not customer-level records.

### 3. Atomic, idempotent update

Write the event and increment the matching monthly summary in the same database transaction as the business action.

- Insert the event using a unique per-tenant idempotency key.
- Only when the event insert succeeds, increment the summary counter.
- If the request or worker retries, the same event key cannot increment the summary twice.
- If the event or summary write fails, roll back the business transaction rather than silently losing the report.

Use a shared event-writing helper so all appointment and waitlist routes use the same semantics. Do not rely on a collection of unrelated UI counters.

## Retention

- Existing CRM/appointment/waitlist cleanup continues to remove operational rows according to its current policy.
- Monthly aggregate summaries survive that cleanup indefinitely, subject to applicable legal/account deletion requirements.
- The append-only event ledger can have a separate, longer retention policy. Its retention must be chosen deliberately; it must not be tied to CRM cleanup.
- Tenant deletion may remove the tenant database and its summaries. This proposal protects history from operational record cleanup, not from an explicit business/account deletion.

## First report for the business

Keep the first release simple and readable:

1. Bookings: customer online, manually created by business, and from waitlist.
2. Cancellations: customer vs business.
3. Waitlist: requests received, converted to bookings, rejected, and closed without booking.
4. Reschedules.
5. Monthly trend and conversion rate (waitlist converted / waitlist requested).

Show both event counts and clear date ranges. A booking and its later cancellation are two different events, not a net-zero row.

Do not label estimated service value as revenue. Actual revenue reports require a payment/collection integration or an explicit recorded-payment flow.

## AI policy

Deterministic code should perform scheduling, slot validation, duplicate prevention, cancellation, waitlist matching, event counting, and all financial/quota calculations. These must be predictable and auditable.

AI is useful only where it adds language understanding or explanation:

- Explain the report in plain Hebrew and point to the exact metrics behind each observation.
- Draft a customer reactivation message or campaign for the owner to approve.
- Turn a natural-language question into a bounded report query.
- Help answer customer questions from the business's own services, hours, and policies.

AI must not invent availability, change a booking, send a campaign, charge money, or alter a business record without an explicit user action and a deterministic server-side validation.

## Suggested Plus value

The Plus tier should sell business outcomes, not an "AI" label:

- More useful reports and retained historical summaries.
- Smart but deterministic waitlist/cancellation fill suggestions.
- Customer reactivation lists and approved campaign drafts.
- AI explanations and message drafting based on the business's actual data.
- Later: packages, payment provider connection, and explicit completed/no-show tracking.

## Current implementation status

Implemented in the combined release branch:

- Tenant migration `tenant-060-business-activity-analytics.sql` creates the append-only event ledger and durable monthly summaries with tenant RLS, and extends the tenant Push outbox event constraint for seller notification when a customer cancels.
- `backend/migrations/tenant-schema.sql` includes the same tables for newly provisioned tenant databases.
- `recordBusinessActivity` writes the event and increments its local-month aggregate in one SQL statement. A duplicate tenant-scoped idempotency key inserts no event and therefore does not increment the summary.
- Events are wired to public customer bookings, seller-created appointments, appointments created from waitlist, customer and seller cancellations, customer and seller reschedules, waitlist requests, rejections, and closures without booking.
- CRM leads and calendar appointments now have independent lifecycles. Changing a CRM lead to `cancelled` or `rejected` changes only the lead; it does not cancel appointments, send appointment notifications, or sync Google Calendar.
- Appointment cancellation, deletion, or rescheduling changes only the calendar appointment and its own customer notification/Google Calendar paths. It never changes a CRM lead status.
- New service calendar bookings and waitlist requests do not create CRM leads, even when service CRM is enabled. Service CRM is used only for WhatsApp inquiries. Product CRM retains its separate product setting.
- Tenant migration `tenant-061-crm-calendar-independent.sql` preserves any legacy appointment service-item snapshots, then clears old appointment/waitlist CRM links without deleting either side's records.
- A customer cancellation creates a seller Push notification so the business is informed; this notification is independent of CRM.

Not yet implemented:

- Business-facing report API and UI.
- A PostgreSQL integration test is now included in the tenant Push migration smoke workflow. It applies migration 060, repeats it to verify idempotence, invokes the actual writer twice with one idempotency key, and verifies the event/aggregate survive deletion of the referenced appointment and waitlist rows. Its CI result is still pending.
- Explicit appointment completion/no-show tracking. CRM lead status `completed` remains separate and must not be used as appointment attendance evidence.

The migration is only part of the branch. It has not been applied to any production tenant database, and the branch has not been merged or deployed.

## Release gates

Before implementation, verify all appointment and waitlist mutation paths: public booking, manual booking, waitlist conversion, customer cancellation/update, seller cancellation/update, seller deletion, restore, and retention cleanup. Add one idempotency test per event family and a cleanup test proving monthly summaries remain after source rows are deleted.

No production migration should be run without the user's separate approval.
