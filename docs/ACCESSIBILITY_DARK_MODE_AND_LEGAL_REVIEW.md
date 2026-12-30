# Accessibility dark-mode and legal Registry follow-up

**Status:** In progress  
**Branch:** `fix/accessibility-dark-mode-and-legal-review`  
**Base:** `main` at `cf6bad1d210dccaffdb286306e15529c26b1abba`  
**Started:** 2026-12-30

## Scope

1. Improve readability in the accessibility toolbar's dark appearance, with priority on customer storefront pages and service duration labels.
2. Review other UI areas for weak or missing text, surfaces, borders, and focus states in dark appearance.
3. Compare the three BTime platform legal documents (Terms of Use, Privacy Policy, Accessibility Statement) in Hebrew, English, and Russian between canonical Git Markdown and the live Registry record.
4. Separate title-only differences from body-content differences. A title-only difference may be accepted if the displayed meaning remains correct; body differences require reconciliation before publication.

## Initial code findings

- The accessibility preference is persisted as `a11y-prefs` and applied as `html.a11y-dark`. The dark preference must remain available; this work does not remove or disable it.
- `web/app/globals.css` contains multiple overlapping dark-mode rule groups. Earlier global rules apply dark slate/navy colors (notably `#111827` and `#1f2937`) across shared surfaces, followed by more specific storefront and text-contrast rules.
- Service duration is rendered in `web/components/StorefrontCatalogItem.tsx` as `.storefront-card-service-duration`. It previously relied on the tenant's `bg-secondary/30` tint and inherited text color, without a dedicated dark-mode contrast treatment.
- The booking flow also displays duration in cart/appointment summaries in `web/components/OrderSection.tsx`; those locations remain part of the manual visual review.

## Changes made on this branch

- Added an explicit, bordered service-duration treatment for light appearance.
- Added a neutral charcoal storefront dark palette, rather than the previous blue-slate surfaces, while keeping dark appearance enabled.
- Added explicit high-contrast colors for service-duration badges and storefront card secondary copy.
- Preserved the existing price accent color and all accessibility toolbar preferences.

## Validation status

- GitHub Actions **Web build and lint** passed for the initial CSS change at commit `7b86cc5d375a486f952161880877ce2ca77e16a5`.
- A subsequent small CSS-only adjustment preserved the existing price accent at commit `15ae54e6ab2b08116247f8dd9a730b20a81ccfca`; its CI result still needs confirmation.
- Draft PR [#173](https://github.com/yonisadon/-biz-storefront-saas/pull/173) is open as the review workspace. It is not ready for merge. No Vercel preview deployment or PR-triggered workflow run was visible at the time of this note.
- Manual browser review is still required at mobile and desktop widths, in both light and dark appearance. In particular, verify service cards, selected-service/cart summaries, appointment summaries, storefront legal pages, toolbar panel, disabled controls, and custom-domain storefront rendering.
- Do not merge or deploy to Production until the visual review and applicable CI checks pass.

## Legal source and Registry comparison

- Canonical Git sources are under `docs/legal/2026-12-29/{he,en,ru}/`:
  - `terms.md`
  - `privacy.md`
  - `accessibility.md`
- Runtime content is read from the existing Registry record `public.platform_content` where `content_key = 'legal_documents'`.
- Public read endpoint used by the application: `GET /api/auth/platform-legal?language={he|en|ru}`.
- The sync script is `backend/scripts/sync-legal-documents.ts`; `npm run sync:legal-documents:check` validates all nine Git source documents without connecting to the Registry. The non-dry-run sync writes all nine title/body pairs and publishes all three languages as one release, so it must not be run until the live comparison and content reconciliation are complete.
- Existing documentation records a prior read-only Production comparison against Git commit `ee594c5c04b14c773b72785f65b5e0e9316978cb`: Registry version `2026-12-29-sms-v1` was complete in all three languages, but title/body differences were found in all nine document-language combinations. This is a historical finding, not proof of the current Registry state.
- A fresh authenticated read of the current Registry is still required. Compare each of the nine title/body pairs separately, classify each difference as title-only or body-content, and preserve the current Registry `defaultLanguage`.
- Do not overwrite Registry content, run the sync script without `--dry-run`, change the release version, or publish content as part of this review until all body differences have been reconciled and explicitly approved.

## Completion gates

- [ ] Confirm CI for the latest branch commit.
- [ ] Complete mobile/desktop visual review in light and dark appearance.
- [ ] Check other shared platform and seller-management screens for regressions from global dark-mode rules.
- [ ] Read the current Registry legal record without writing to it.
- [ ] Compare all nine title/body pairs against canonical Git Markdown.
- [ ] Resolve all body-content differences; document any accepted title-only differences.
- [ ] Run `npm run sync:legal-documents:check`.
- [ ] Obtain explicit approval before any Registry write or Production publication.
- [ ] Keep PR #173 in draft until the visual, CI, and legal comparison gates are complete; only then mark it ready for review.
