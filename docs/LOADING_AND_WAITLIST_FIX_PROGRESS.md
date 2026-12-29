# BTime loading experience and waitlist scheduling fix

**Branch:** `fix/ui-display-waitlist-validation`  
**Status:** implementation committed; automated validation has started but GitHub Actions runners are still queued (latest observed jobs: Web build and lint runs #4930 and #4933). No test result is available yet.  
**Scope:** login loading feedback, application entry/loading feedback, and seller waitlist scheduling error accuracy.

## Implemented

### Branded loading experience
- Added `web/components/BTimeLoading.tsx`.
- Reuses the existing `/btime-icon.svg` brand mark and overlays an animated clock hand; this is a lightweight CSS/SVG-style animation, not a video asset.
- The full-screen overlay appears only when a loading state lasts more than 220 ms. It disappears immediately when loading ends; no artificial delay is added to navigation or content rendering.
- Respects `prefers-reduced-motion`.
- Integrated into:
  - `web/components/AccountAuthForm.tsx`: login submission only (registration behavior unchanged).
  - `web/components/AccountDashboard.tsx`: initial account-home loading.
  - `web/components/manage/Dashboard.tsx`: initial business dashboard data loading.
  - `web/app/platform-admin/page.tsx`: platform-admin access verification.
- Added the branded loading styles to `web/app/globals.css`.
- Added `web/app/manage/[token]/loading.tsx` as a route-level fallback for slower transitions into the seller management area.

### Waitlist scheduling errors
- Root cause: `web/components/manage/WaitlistPanel.tsx` treated every HTTP 409 response as `slot_taken`, even though the backend uses 409 for multiple distinct business conditions.
- Updated the client to map explicit backend error codes:
  - `slot_taken` → the selected time conflicts with an existing appointment.
  - `waitlist_already_scheduled` → the request already has an appointment; manage it through the calendar.
  - `waitlist_not_active` → the request is no longer waiting and cannot be scheduled again.
  - `waitlist_services_unavailable` → one or more requested services are no longer available.
  - `invalid_appointment_time` and HTTP 400 retain their date/time validation messages.
  - Abort/timeout and unknown errors retain safe, non-misleading fallback messages.
- Added matching Hebrew, English and Russian translations in `web/lib/platformI18n.ts`.
- The backend scheduling behavior and customer-side waitlist submission flow were not changed.

## Explicitly out of scope
- No changes to PR #168 or its branch.
- No changes to production data, database schema, migrations, or deployments.
- No storefront card/content layout changes.
- No changes to customer waitlist submission or customer data requirements.
- No merge to `main`.

## Validation still required
- Run the web lint/type-check/build and relevant waitlist tests.
- Confirm all three locale dictionaries type-check and the loader renders correctly with reduced-motion enabled.
- Confirm the loading overlay appears only after the 220 ms threshold and clears on completion.
- Confirm each waitlist error code renders the correct localized message, including unknown 409 responses.
- Review the resulting branch diff before opening or merging a PR.

This file records the implementation state; it is not a claim that automated tests have passed.
