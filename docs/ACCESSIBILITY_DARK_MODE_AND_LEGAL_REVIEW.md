# Accessibility dark-mode and legal Registry follow-up

**Status:** In progress — scope and static audit reconciled; implementation and visual/legal validation remain open  
**Branch:** `fix/accessibility-dark-mode-and-legal-review`  
**Base:** `main` at `cf6bad1d210dccaffdb286306e15529c26b1abba`  
**Started:** 2026-12-30

## Scope

1. Ensure the global accessibility toolbar and every preference work consistently on every existing BTime page: storefront, seller dashboard, account, auth, platform admin, marketing, and legal pages.
2. Establish one platform-wide semantic color system for dark appearance and high contrast, while tenant branding remains active only on customer-facing business pages when accessibility modes are off.
3. Review all UI areas for weak or missing text, surfaces, borders, focus states, keyboard behavior, and screen-reader support.
3. Compare the three BTime platform legal documents (Terms of Use, Privacy Policy, Accessibility Statement) in Hebrew, English, and Russian between canonical Git Markdown and the live Registry record.
4. Separate title-only differences from body-content differences. A title-only difference may be accepted if the displayed meaning remains correct; body differences require reconciliation before publication.

## Initial code findings

- `GlobalAccessibilityToolbar` is mounted once from `web/app/layout.tsx`; `isStorefrontHost` is used to choose the accessibility-statement link, not to gate toolbar visibility.
- Preferences are persisted under `a11y-prefs` and applied to the root `html` element. Persistence is intentional and must remain; do not reset preferences on navigation or reload.
- Text-size classes are global. Current contrast, line-spacing, readable-font, and link-highlighting selectors are mostly scoped to `.brand-root`, so those options do not yet consistently affect all BTime pages. This is an implementation gap.
- Dark mode has global `html.a11y-dark body` rules, but multiple overlapping rule groups and separate `.brand-root`, marketing, language-selector, and seller-dashboard overrides remain. The global scope is required; consolidation must not narrow it.
- `web/app/globals.css` contains multiple overlapping dark-mode rule groups. Earlier global rules apply dark slate/navy colors (notably `#111827` and `#1f2937`) across shared surfaces, followed by more specific storefront and text-contrast rules.
- Service duration is rendered in `web/components/StorefrontCatalogItem.tsx` as `.storefront-card-service-duration`. It previously relied on the tenant's `bg-secondary/30` tint and inherited text color, without a dedicated dark-mode contrast treatment.
- The booking flow also displays duration in cart/appointment summaries in `web/components/OrderSection.tsx`; those locations remain part of the manual visual review.

## Changes made on this branch

- Added an explicit, bordered service-duration treatment for light appearance.
- Added a neutral charcoal treatment for storefront surfaces and explicit contrast for service-duration badges and secondary card copy. This is an existing PR code change, not a complete platform-wide dark-mode token system.
- The current dark rules still contain hard-coded tenant-root primary/accent overrides (including a gold-toned primary). These must be replaced with consistent BTime semantic roles during the implementation phase; normal-mode tenant branding must remain unchanged.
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

- [x] Confirm CI for branch commit `731298dc17f19371a34767511396d50661f67ff9`: Web build and lint, Validate, and BTime frontend accessibility smoke test all passed.
- [x] Add global behavior for contrast, line spacing, readable font, and link highlighting.
- [x] Add a final shared semantic token layer for dark mode, high contrast, and the combined dark+contrast state without removing global dark-mode scope.
- [ ] Consolidate/remove legacy overlapping dark rule groups after browser validation confirms the new layer covers every route and component.
- [ ] Complete mobile/desktop visual review in light, dark, and high-contrast modes.
- [ ] Check all shared platform, auth, account, marketing, seller-management, and platform-admin screens for regressions.
- [ ] Read the current Registry legal record without writing to it.
- [ ] Compare all nine title/body pairs against canonical Git Markdown.
- [ ] Resolve all body-content differences; document any accepted title-only differences.
- [ ] Run `npm run sync:legal-documents:check`.
- [ ] Obtain explicit approval before any Registry write or Production publication.
- [ ] Keep PR #173 in draft until the visual, CI, and legal comparison gates are complete; only then mark it ready for review.


## 2026-12-30 — global scope correction and static audit closure

The active product decision is explicit: the accessibility toolbar is present on every existing BTime page, and every toolbar preference applies to the active page. Dark appearance and high contrast use one uniform BTime semantic color system across the platform. Tenant colors, fonts, themes, catalog layouts, and gallery settings apply only to that business's customer-facing pages; when accessibility modes are off, the original tenant presentation returns. Seller dashboard, account, auth, marketing, platform admin, and BTime legal pages retain BTime styling but still receive the global accessibility preferences.

### Verified implementation facts

- web/app/layout.tsx mounts one GlobalAccessibilityToolbar for all routes.
- GlobalAccessibilityToolbar.tsx uses the host/path only to choose the accessibility statement URL. It does not conditionally hide the toolbar.
- AccessibilityToolbar.tsx persists preferences in localStorage (a11y-prefs) and toggles classes on document.documentElement.
- Text-size classes apply to the root html element. Contrast, spacing, readable-font, and link-highlighting CSS are currently mostly scoped to .brand-root, which is narrower than the approved global behavior.
- Dark appearance is already global at the body level, but its CSS is duplicated across several blocks and includes additional .brand-root, marketing, language-switcher, and seller-dashboard exceptions. These are not reasons to remove global scope; they are candidates for controlled semantic-token consolidation.
- The dark .brand-root override currently changes its primary token to a gold tone. This conflicts with the approved uniform BTime semantic palette while dark mode is active. Tenant brand colors must return when dark mode is disabled.
- General accessibility remains required even when toolbar settings are all off: keyboard navigation, visible focus, semantic landmarks/headings, labels and accessible names, screen-reader announcements, errors/statuses, contrast, zoom/reflow, RTL/LTR, touch targets, reduced motion, and correct focus management in dialogs/portals.

### CSS cleanup rules

- Do not remove the global html.a11y-dark body rules or seller-dashboard dark styles; the user requires dark mode on all BTime pages.
- Do not delete repeated storefront selectors solely because they appear more than once. Several repetitions encode theme, layout, mobile, or interaction variants.
- Consolidate only after mapping selector ownership and confirming replacement coverage. Preserve status colors, social-brand artwork, photos, and distinct action semantics.
- Every future deletion must record the exact file and selector/declaration, why it is obsolete, its replacement, and the routes/tests that prove safety.

### Current validation

- CI for commit 731298dc17f19371a34767511396d50661f67ff9 passed all three named workflows: Web build and lint, Validate, and BTime frontend accessibility smoke test.
- No claim is made that visual accessibility or WCAG 2.2 AA has been verified. Browser review, keyboard/screen-reader testing, contrast measurement, zoom/reflow, RTL/LTR, and portal/dialog checks remain outstanding.
- The fresh read-only Production Registry comparison of all nine legal title/body pairs remains outstanding. No Registry write or publication is authorized by this review.
- PR #173 remains Draft and unmerged. No Production deployment is part of this work.


### 2026-12-30 — first global preference implementation

- Updated web/app/globals.css in commit cc2be349ea2b2ba5f9d9532ff5c147b82a1a7113.
- Global readable-font, spacing, and link-highlighting now target the entire page, not only .brand-root.
- High contrast now has platform-wide semantic color values and shared treatment for common text/surface/control classes.
- Dark mode now has a final platform-wide BTime blue/navy semantic token layer, including .brand-root, replacing the previous gold-toned primary override while active.
- When dark and high contrast are both enabled, a combined dark high-contrast palette is explicitly defined. Stored tenant branding is not changed; the original tenant palette returns when the mode classes are removed.
- This is a first additive implementation layer. Legacy dark rules remain underneath for now to avoid deleting selectors before visual regression review. Their consolidation/removal is still open.
- Automated CI for this commit was queued at the time of this note; no pass/fail result is claimed yet. Browser review and the general accessibility audit remain open.

### 2026-12-30 — semantic token binding follow-up

- Commit 42b35835740cfffa0f90283723ff0d84ed7b1ac4 binds legacy dark-mode surfaces, common text classes, borders, form controls, storefront/seller surfaces, and marketing surfaces to the shared BTime semantic roles.
- This keeps the required global dark-mode scope while reducing palette drift between platform, seller, marketing, and tenant-root components. It is an additive override layer; legacy rule deletion remains deferred until visual review.
- CI for this latest code commit is queued (Web build and lint, Validate, and BTime frontend accessibility smoke test). No pass result is claimed.
- Vercel has not yet created a preview deployment for this exact commit, so no browser visual review has been completed.
