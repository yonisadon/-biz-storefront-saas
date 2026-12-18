# BTime product updates — customer reviews, calendar attention, and marketing page

**Branch:** `feature/btime-combined-release`  
**Base:** `main` at `7e5d1d61464f2e3e721f541c6fb5b8329b3035f0`  
**Status:** Combined release candidate. Production deployment and tenant migration remain separate release steps.

## Customer reviews

- Public business pages show the average rating, number of public reviews, and the latest ten visible reviews.
- Any visitor can submit a 1–5 star rating, an optional display name, and optional text up to 500 characters. No account or appointment verification is required; the UI must not describe these as verified-customer reviews.
- Public submissions and reports use basic per-IP rate limits.
- Visitors can report a review. The business owner can hide and restore reviews; hiding is a soft-hide and does not physically delete the record.
- The business can turn public reviews on or off from Business details. The setting controls both storefront display and public API submission/reporting; server routes reject new public submissions and reports while disabled.
- Turning reviews off hides the section and write button but does not delete existing reviews. The owner can continue managing, hiding, and restoring existing reviews in the management panel; turning the feature back on makes eligible visible reviews public again.
- Existing businesses retain the previous enabled behavior when the new setting is absent, avoiding an unexpected storefront change.
- The public storefront payload is rendered without a 30-second ISR cache so business visibility changes are reflected on the next customer page request; the API independently enforces the setting even if a client has stale content.
- Reviews and reports live in dedicated tenant-scoped tables, separate from CRM leads and appointments, so CRM/appointment retention cleanup does not remove them.
- Tenant isolation is enforced through RLS. Business deletion cascades to the tenant's review data.
- New tenant migration: `tenant-059-customer-reviews.sql`. It has not been run.

## Business calendar free-time display

- The business day/week calendar displays contiguous free intervals as durations only (for example, “שעה פנויה”), not suggested start times or 15-minute start-time ranges.
- A free interval appears only when the selected service duration fits at least one valid start on the existing 15-minute booking grid. The label describes the full continuous free interval.
- The calculation respects business opening hours, the current local time, reserved appointments and blocked intervals. The customer's booking calendar is not changed by this business-side display.

## Calendar attention strip

- The calendar tab requests only two aggregate counts: inquiries awaiting approval and unassigned waitlist requests.
- A compact strip appears only when one or both counts are non-zero.
- Calendar attention shows only waiting waitlist requests and links to the waitlist tab. CRM inquiries are independent and are not presented as calendar tasks.
- If the count endpoint fails, the strip is omitted; the calendar itself continues to work.

## BTime public marketing page

- The Super Admin already manages the main hero image and up to four system screenshots in the marketing content editor.
- The screenshot limit is now seven in the editor and API validation.
- Screenshots are presented as a horizontally scrollable, swipe-friendly gallery rather than a static grid.
- No third-party video embed has been added. An embedded external video can introduce third-party tracking/cookies and should only be added with a deliberate provider and privacy review. The current work reuses the existing platform-hosted image upload flow and does not introduce a new media vendor.

## Legal and localization

- The supported platform languages remain Hebrew, English, and Russian.
- Proposed Privacy Policy and Terms of Use additions for customer reviews are drafted in all three languages in `docs/LEGAL_POLICY_REVIEW_UPDATES_HE_EN_RU.md`.
- The live legal content is stored in the central Registry and edited through the Super Admin legal editor. This branch does not overwrite or publish Registry content. The additions must be reviewed, copied into the legal editor, assigned a new shared version, and published per language before the review feature is enabled in production.

## Validation and release gates

- Run backend and web CI on the draft PR.
- Review the tenant migration and ensure migration smoke tests cover RLS isolation, public submission, reports, soft-hide/restore, and retention independence.
- Verify Hebrew, English, and Russian review UI in the storefront and moderation UI.
- Verify the business visibility toggle in all three languages, including that disabled reviews are omitted from the public payload and public submit/report endpoints reject requests, while owner management remains available.
- The provisioning integration test now exercises the real public HTTP routes: review creation/reporting return 201 while enabled, and both return 403 with `reviews_disabled` after the business turns reviews off.
- The combined release includes tenant migrations 059–062 and Registry migration 041. CI migration smoke tests run against disposable databases; they do not apply changes to production.
- Apply Registry and tenant migrations only through their dedicated manual migration workflows after the relevant release approval. Merging code does not itself authorize a manual production migration.
