# Accessibility dark-mode and legal Registry follow-up

**Status:** Current CI and automated accessibility checks passed; live legal Registry comparison is complete (read-only); user visual review is complete for phone and desktop-view emulation; physical keyboard review and full dead-selector audit remain open  
**Branch:** `fix/accessibility-dark-mode-and-legal-review`  
**Base:** `main` at `cf6bad1d210dccaffdb286306e15529c26b1abba`  
**Started:** 2026-12-30

## Current verified checkpoint — 2026-12-31

- The user manually checked the Preview on a phone and also used the browser's desktop-view mode; the visual layout was reported as acceptable. A physical desktop keyboard-only review is intentionally deferred until the user is at a computer.
- Accessibility CI is available for manual dispatch in `.github/workflows/platform-accessibility.yml`. The first fresh scan exposed serious contrast failures on the marketing homepage and platform-admin Channels page. Two focused correction passes aligned marketing actions with the shared accessibility action tokens and corrected high-contrast-only link colors. No booking/calendar behavior or normal/light-mode styles were changed.
- Current application code commit `f82cc1ba8f1bcdb7ad3f077b606ce57063923789` was followed by CI-only commit `de15477e72d2ba223110582c275b51d49a36a875` and documentation-only commits. All four workflows passed on `de15477`; the axe scan passed on 21 BTime frontend routes at mobile and desktop widths. The scan runs against an isolated fixture API, not Production customer data. The current PR head is documentation-only after those validated commits.
- Added `npm run sync:legal-documents:check` to the Validate workflow. It ran successfully and validates all nine canonical Git source documents using `--dry-run`; it does not connect to or write to Registry.
- Current read-only Production Registry comparison completed on 2026-12-31 through the public legal read endpoint. All three languages report Registry version `2026-12-29-sms-v1`. All nine Registry titles differ from the canonical Git titles; the Registry titles are more descriptive. After normalizing only the known representation differences (date line, list markers/numbering, and whitespace), all nine document bodies match the Git source wording. The Registry response includes a document-update date line that is not part of the normalized Git body. No Registry write, sync, version change, or publication was performed.
- The branch is larger in net line count, not smaller: current PR diff is 20 files, 3,438 additions and 774 deletions (net +2,664). Code/test files alone are 1,688 additions and 752 deletions (net +936); documentation contributes most of the remaining increase. The first CSS consolidation pass removed 315 legacy lines and introduced 161 replacements (net reduction 154 in that scoped cleanup), but later accessibility fixes and tests added further code.
- The duplicate-rule audit found no exact duplicate selector + declaration-body pairs across the six reviewed application stylesheets. This does **not** prove that every selector is used: the repository-wide, reference-aware dead-selector audit remains open. Do not delete selectors solely because they repeat or look old; responsive/theme/runtime-generated usage must be traced first.
- A Preview deployment for the corrected UI is READY at `https://biz-storefront-saas-gjvhkrgvy-yonis-projects-5cd49eab.vercel.app`. The latest branch commit after that deployment only adds the dry-run CI check; no UI code changed after the Preview commit.
- PR #173 remains Draft and unmerged. No Production deployment, Registry write, or customer-data change was performed.

## Scope

1. Ensure the global accessibility toolbar and every preference work consistently on every existing BTime page: storefront, seller dashboard, account, auth, platform admin, marketing, and legal pages.
2. Establish one platform-wide semantic color system for dark appearance and high contrast, while tenant branding remains active only on customer-facing business pages when accessibility modes are off.
3. Review all UI areas for weak or missing text, surfaces, borders, focus states, keyboard behavior, and screen-reader support.
3. Compare the three BTime platform legal documents (Terms of Use, Privacy Policy, Accessibility Statement) in Hebrew, English, and Russian between canonical Git Markdown and the live Registry record.
4. Separate title-only differences from body-content differences. A title-only difference may be accepted if the displayed meaning remains correct; body differences require reconciliation before publication.

## Initial code findings (historical snapshot; later checkpoints below supersede)

- `GlobalAccessibilityToolbar` is mounted once from `web/app/layout.tsx`; `isStorefrontHost` is used to choose the accessibility-statement link, not to gate toolbar visibility.
- Preferences are persisted under `a11y-prefs` and applied to the root `html` element. Persistence is intentional and must remain; do not reset preferences on navigation or reload.
- Text-size classes are global. Current contrast, line-spacing, readable-font, and link-highlighting selectors are mostly scoped to `.brand-root`, so those options do not yet consistently affect all BTime pages. This is an implementation gap.
- Dark mode is implemented through one canonical global semantic-token layer in `web/app/globals.css`. The previous duplicate global dark groups, old charcoal tenant override, and redundant marketing/storefront dark blocks were removed in the cleanup commit recorded below.
- `web/app/globals.css` contains multiple overlapping dark-mode rule groups. Earlier global rules apply dark slate/navy colors (notably `#111827` and `#1f2937`) across shared surfaces, followed by more specific storefront and text-contrast rules.
- Service duration is rendered in `web/components/StorefrontCatalogItem.tsx` as `.storefront-card-service-duration`. It previously relied on the tenant's `bg-secondary/30` tint and inherited text color, without a dedicated dark-mode contrast treatment.
- The booking flow also displays duration in cart/appointment summaries in `web/components/OrderSection.tsx`; those locations remain part of the manual visual review.

## Changes made on this branch

- Added an explicit, bordered service-duration treatment for light appearance.
- The initial storefront-specific charcoal treatment and gold-toned tenant dark override were subsequently removed in commit bc2a0cb. The current implementation uses the shared BTime navy/blue semantic roles; normal-mode tenant branding remains unchanged.
- Preserved the existing price accent color and all accessibility toolbar preferences.

## Validation status

- Current PR head `de15477e72d2ba223110582c275b51d49a36a875` passed all four PR workflows: Validate, Web build and lint, CRM PostgreSQL integration checks, and BTime frontend accessibility smoke test.
- The axe run passed on 21 frontend routes at mobile and desktop widths. It includes the customer storefront, customer appointment manager, seller workspace, platform-admin, account/auth, marketing, and legal routes represented by the test fixtures.
- The Validate workflow now includes `npm run sync:legal-documents:check`; the step passed and explicitly runs without Registry access.
- The user reports that mobile and desktop-browser-emulation visual review is acceptable. Physical desktop keyboard-only review remains intentionally deferred.
- The corrected UI Preview is READY: [Open Preview](https://biz-storefront-saas-gjvhkrgvy-yonis-projects-5cd49eab.vercel.app). Its API is connected to Production, so use it for visual/read-only review only; do not create or modify real customer data.
- PR [#173](https://github.com/yonisadon/-biz-storefront-saas/pull/173) remains Draft and unmerged. Do not merge or deploy to Production without the user's explicit approval.

## Legal source and Registry comparison

- Canonical Git sources are under `docs/legal/2026-12-29/{he,en,ru}/`:
  - `terms.md`
  - `privacy.md`
  - `accessibility.md`
- Runtime content is read from the existing Registry record `public.platform_content` where `content_key = 'legal_documents'`.
- Public read endpoint used by the application: `GET /api/auth/platform-legal?language={he|en|ru}`.
- The sync script is `backend/scripts/sync-legal-documents.ts`; `npm run sync:legal-documents:check` validates all nine Git source documents without connecting to the Registry. The non-dry-run sync writes all nine title/body pairs and publishes all three languages as one release, so it must not be run until the live comparison and content reconciliation are complete.
- The earlier comparison against Git commit `ee594c5c04b14c773b72785f65b5e0e9316978cb` is historical and is superseded by the fresh 2026-12-31 read-only comparison above.
- Current result: nine title differences; no wording differences in the nine bodies after normalizing the documented date/formatting representation. Preserve the Registry's existing `defaultLanguage`; no write or sync is authorized by this audit.
- No Registry content overwrite, release-version change, non-dry-run sync, or publication is part of this review. The only differences found are titles and the date/formatting representation; any title alignment is a separate decision requiring the user's approval.

## Completion gates

- [x] Global behavior for contrast, line spacing, readable font, and link highlighting.
- [x] Shared semantic token layer for dark appearance, high contrast, and combined dark+contrast without removing global scope.
- [x] Remove the identified duplicate legacy dark-mode groups and replace them with the canonical semantic-token layer.
- [x] User visual review on phone and desktop-browser emulation reported acceptable.
- [x] Automated axe scan passed on 21 frontend routes at mobile and desktop widths.
- [x] All four PR workflows passed on the current PR head.
- [x] Read the current Production legal Registry record without writing to it.
- [x] Compare all nine title/body pairs against canonical Git Markdown; no body wording discrepancies after normalizing date and formatting representation; document all nine title differences.
- [x] Run `npm run sync:legal-documents:check` in CI using `--dry-run`, without Registry access.
- [ ] Physical desktop keyboard-only review (deferred until the user is at a computer).
- [ ] Complete the reference-aware dead-selector audit; no claim is made that every unused legacy selector has been removed.
- [ ] Obtain explicit approval before any Registry write, Production publication, or merge.


## 2026-12-30 — global scope correction and static audit closure (historical snapshot; current status is above)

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
- At this stage the implementation was additive. The later cleanup commit bc2a0cb removed the overlapping legacy dark rules and replaced them with a consolidated semantic layer.
- Automated CI for this commit was queued at the time of this note; no pass/fail result is claimed yet. Browser review and the general accessibility audit remain open.

### 2026-12-30 — semantic token binding follow-up

- Commit 42b35835740cfffa0f90283723ff0d84ed7b1ac4 binds legacy dark-mode surfaces, common text classes, borders, form controls, storefront/seller surfaces, and marketing surfaces to the shared BTime semantic roles.
- This keeps the required global dark-mode scope while reducing palette drift between platform, seller, marketing, and tenant-root components. It is an additive override layer; legacy rule deletion remains deferred until visual review.
- CI for this latest code commit is queued (Web build and lint, Validate, and BTime frontend accessibility smoke test). No pass result is claimed.
- Vercel has not yet created a preview deployment for this exact commit, so no browser visual review has been completed.


## 2026-12-30 — verified CSS cleanup and deletion ledger

**Commit:** bc2a0cb55e4b83de5b4900b7e524c6d2a995819f  
**File:** web/app/globals.css  
**Measured before/after:** 3,927 lines → 3,773 lines (net reduction of 154 lines). GitHub's commit comparison reports 315 deleted lines and 161 added lines; this is a replacement/refactor, not just appended CSS.

### What was actually deleted

1. **102 lines — duplicate global dark-mode blocks** around the previous 3,390–3,485 region. Removed repeated html.a11y-dark body, common surface/text/border/control rules, duplicated marketing rules, and the old seller-card/dashboard hard-coded palette. Replaced by one shared global body/root/surface/text/border/form-control layer and explicit shared-component rules using --brand-* semantic tokens.
2. **54 lines — duplicate marketing/storefront dark contrast pass** around the previous 3,587–3,640 region. Removed repeated marketing headings/surfaces/buttons and hard-coded gold business-title/card-price overrides. Replaced by one marketing mapping and tenant storefront mapping using the same global BTime semantic roles.
3. **43 lines — duplicate dark readability pass** around the previous 3,644–3,686 region. Removed duplicate fixed Tailwind text/surface rules, duplicate disabled-control rules, and duplicate marketing hover/form rules. Replaced by the consolidated global selector groups and shared control rules.
4. **33 lines — obsolete charcoal tenant dark override** around the previous 3,712–3,739 region. Removed the #18181b / gold-primary .brand-root palette and repeated storefront-card/service-duration dark rules. Replaced by the single BTime navy/blue dark palette and service-duration mapping through --brand-secondary, --brand-text, and --brand-border.
5. **17 lines — old tenant-only accessibility preference rules** near the top of the stylesheet: .brand-root-scoped spacing, readable-font, link highlighting, and contrast variables/borders. Replaced by global rules in the canonical layer. Preserved global text-size, focus-highlight, and reduced-motion behavior.
6. **5 lines — duplicate platform-language dark override**, now handled by the explicit shared .platform-language-switcher semantic-token rule.

### What was preserved

- The global toolbar, root preference classes, text-size controls, keyboard-focus preference, reduced-motion preference, and normal-mode tenant styling.
- The light-mode secondary-text rule and the custom-domain language-switcher focus treatment.
- Status/feedback colors, social-brand icon rules, photography, and unrelated storefront theme/layout CSS.
- The distinct customer service-duration styling in normal mode; dark mode now maps it to the same shared semantic roles.

### Verification status and limitations

- GitHub compare from parent b0f45bc2154587ec428de43d302c23b487d456bc to cleanup commit bc2a0cb55e4b83de5b4900b7e524c6d2a995819f confirms one modified file: web/app/globals.css, 161 additions and 315 deletions.
- CI was queued for the cleanup commit at the time of this note (Web build and lint, Validate, and BTime frontend accessibility smoke test); no pass result is claimed yet.
- No browser visual validation has been completed. Therefore this deletion ledger proves the CSS was removed from the branch, but does not yet certify visual parity or WCAG conformance.
- PR #173 remains Draft and unmerged. No production deploy or Registry write was performed.


### 2026-12-30 — exact duplicate storefront rules removed

- Follow-up commit d8196a1175d72d3a97e7d8c1339a2cda852150fa removed three exact duplicate CSS rules: the duplicate jewelry product-card border rule, and redundant repeated display:contents declarations for the jewelry/treatment-professional and beauty-institute intro layouts.
- The rules were identical in selector and declarations; the retained declarations remain in the base profile rules. The removed copies did not represent a distinct breakpoint or theme variation.
- CSS now contains zero exact duplicate selector groups with identical declaration bodies according to a static selector scan. It still contains many repeated selectors with different declarations; these are retained pending variant-by-variant mapping because many implement responsive, profile, theme, and layout behavior.
- The stylesheet is now 3,763 lines. The previous cleanup reduced it from 3,927 to 3,773 lines; this follow-up removed another 10 net lines.
- CI was triggered again for the latest code commit; all three workflows were queued at the last check.


### Documentation reconciliation note

Earlier sections above preserve the historical sequence of findings and intermediate code states. Where an earlier finding says that global preferences were limited to .brand-root or that duplicate dark groups remained, the later cleanup entries supersede that finding. The active implementation is the canonical global layer in commit bc2a0cb, with exact duplicate storefront rules removed in commit d8196a1.


### 2026-12-30 — unused storefront toolbar wrapper deleted

- Deleted web/components/StorefrontAccessibilityToolbar.tsx (commit 9c5b36a92d27c2dfeff3e08f13aff62aaf4e4333).
- Before deletion, repository code search for StorefrontAccessibilityToolbar found only the component's own source file and historical documentation; searches for its import path returned no results. The customer storefront and business legal page do not import it. Both receive the root-mounted GlobalAccessibilityToolbar through web/app/layout.tsx.
- This file was a wrapper around the same AccessibilityToolbar component with storefront translations, but no route used it. Its deletion removes an unused implementation path and prevents future confusion about separate storefront toolbar instances.
- Updated docs/LOCALIZATION_AND_LEGAL_CONTENT.md and docs/BTIME_CURRENT_BEHAVIOR_AND_DECISIONS.md to supersede the older description of separate platform/storefront toolbars.
- This deletion is separate from the 315-line CSS cleanup and the three exact duplicate CSS rules removed earlier.

### 2026-12-30 — automated global preference assertions added

- Updated web/integration-tests/accessibility.cjs in commit 68f8ca98645ec011474d2546c0481ea792923936.
- For every existing route and both existing viewport sizes, the accessibility smoke test now checks computed body background for global dark mode, combined dark+high-contrast, and light high-contrast; it also verifies global readable font, line spacing, and reversible root text scaling.
- The test still verifies exactly one visible toolbar trigger per route and toggles dark mode off before continuing. Existing axe scans and route-specific checks remain in place.
- These are test assertions only; they do not constitute a passed run. CI for the latest code commit is still required.

### Follow-up review — combined high-contrast tenant token inheritance

- After the first green CI run, a deeper selector/token review found that `.brand-root` declares its own dark-mode variables. The combined `a11y-dark + a11y-contrast` rule previously updated the html variables and root background/color, but did not replace all tenant-local custom properties. This could leave the storefront using the ordinary dark palette while the page body used the combined high-contrast palette.
- Fixed in commit 47034dbcc21d2847cd8c41edb06b8bfc70d01ebf by explicitly assigning the combined BTime semantic tokens on `.brand-root` as well as on `html`.
- Extended `web/integration-tests/accessibility.cjs` in commit 6f8f010f1d331bb39e414ce97203d22521c5d8fb to assert body and `.brand-root` computed background, tenant-local background token, and primary token in both combined dark+high-contrast and light high-contrast modes.
- The previous CI success applies to the earlier commit, not these follow-up changes. Fresh CI must complete before these changes are considered validated.

### Additional verified redundancy removed — accessibility CSS

- Commit 00dce3081d5726b1c6649bcaf4d13f44713540e2 merged two consecutive `html.a11y-spacing` rules with the exact same selector list into one rule containing line-height, letter-spacing, and word-spacing declarations.
- The same commit removed the lower-specificity `html.a11y-contrast .brand-root :focus-visible` block. The global `html.a11y-contrast :focus-visible` rule has greater selector specificity than the base `.brand-root :focus-visible` rule and already applies the same high-contrast focus ring; the removed block did not add a distinct behavior.
- Net CSS reduction: two additional lines (3,773 → 3,771). No other focus styles or the user-selectable `a11y-focus` preference were changed.

### Smoke-test assertion correction

- The first run of the new tenant-root assertions failed only because the test compared the equivalent CSS hex notations `#fff` and `#ffffff` as unequal strings. The computed tenant background token was `#fff`; the body and tenant-root computed background checks passed.
- Commit c0861456acd1f7222dd7277d7ee84cffce153b83 updates the assertion to accept both valid equivalent white notations. This is a test-only correction; it does not change runtime CSS.

### Unused accessibility translation removed

- Commit 936972090d667aef044c4fdaebec28b7bba906c7 removes the unused `a11yCloseLabel` translation entry from the Hebrew, English, and Russian dictionaries in `GlobalAccessibilityToolbar.tsx`.
- Cross-check against every `t('...')` key consumed by `AccessibilityToolbar.tsx` showed that this key had no call site. The visible close button uses `a11yClose`, so its accessible name and behavior are unchanged.

### Follow-up selector audit — responsive storefront duplicates

- A stricter second-pass scan corrected a limitation in the earlier duplicate report: the first scan only counted a selector group as an exact duplicate when every occurrence had the same body, and therefore missed duplicate bodies inside groups that also had other legitimate variants.
- The second pass found three redundant copies and removed them in commit 2247232f4d4af38e11f2b6d1845e8164889b3a3b:
  1. The `grid` catalog's two-column rule repeated inside `@media (min-width: 640px)` even though the base rule already applied the same two-column layout at every width.
  2. The `luxury_catalog` two-column rule repeated inside `@media (min-width: 1024px)` even though the `min-width: 640px` rule already applied the same two-column layout at that and larger widths.
  3. The creative-theme grid's `transform: none` rule repeated inside `@media (max-width: 639px)` even though an identical later global rule already applied at all widths.
- CSS reduced from 3,771 to 3,768 lines. Re-running the stricter selector/body scan now finds zero repeated declaration bodies for an identical selector. It still finds repeated selectors with differing bodies; these remain under review because they encode distinct profiles, responsive behavior, or component variants.

### Corrected global accessibility smoke test — passed

- The corrected integration test completed successfully on commit `c0861456acd1f7222dd7277d7ee84cffce153b83`.
- The GitHub Actions log explicitly reports: `axe accessibility scan passed for 21 BTime frontend routes at mobile and desktop widths.`
- The run exercised the newly added tenant-root color-token assertions, along with the existing route-level keyboard/focus and axe checks. The later responsive CSS deduplication is separately being revalidated on the latest code commit.

### General accessibility — operating-system reduced-motion support made global

- Review found that the OS-level `prefers-reduced-motion` baseline was mostly scoped to `.brand-root`, with a separate html-only scroll rule. That left platform/auth/admin routes without the same baseline.
- Commit 27fd5a888308e3c127c4c4f88a597b56eedf000e applies the OS preference to `html` and every `body` descendant across all BTime routes, reducing animation and transition durations and disabling smooth scrolling. The toolbar's own reduce-motion preference now also sets `scroll-behavior:auto` on the `html` element itself.
- Removed the previous generic `.brand-root` reduced-motion block, duplicate html scroll rule, and storefront-gallery-specific transition override because the global rule now covers those elements. Kept specialized reduced-motion rules that remove particular transforms/hover movement; those have distinct behavior beyond duration reduction.
- Added route-by-route Playwright assertions in commit 75005e8b9f4a6910a6d4bf9e2a37565a283b7769. Every route at both mobile and desktop viewports now checks root scroll behavior and a representative interactive element's computed transition duration while emulating the OS reduced-motion preference.
- This is an accessibility behavior change, not only a cleanup. Its CI result is pending.

### General accessibility — 320px reflow coverage added

- Commit 80b184e998ae5a32730830b7e025e143f01a1590 adds a 320px-wide viewport to the route-by-route Playwright matrix, alongside the existing 390px mobile and 1280px desktop widths.
- At every tested route and viewport, the test now checks that the document itself does not overflow horizontally. Intentional horizontal scrolling inside contained widgets (such as carousels) remains allowed.
- This provides a direct 320 CSS-pixel reflow check relevant to WCAG reflow expectations. It is not a substitute for a full 200%/400% browser zoom review. CI is pending.

### Accessibility validation — axe scans added for each contrast mode

- Commit 7040018c1fe7cb9ac2b2433fd70a1e58b6379f40 adds axe-core scans for dark appearance, dark+high-contrast, and light high-contrast on every route at the 390px mobile viewport.
- The existing normal-mode axe scan remains on every route at all tested viewports (320px, 390px, 1280px). The additional mode scans are limited to 390px to keep CI duration reasonable while covering each route and each semantic palette.
- These scans will surface contrast/accessibility issues that a computed background-token assertion alone cannot detect. CI is pending.

### 320px reflow defect found and corrected — storefront language selector

- The new 320px viewport check exposed that the English storefront language pill could extend beyond the physical left half of the viewport. The existing test expected the complete pill to remain on the left side.
- Commit 67075753ea9ac5c80563012533248ffc72cda85a adds a narrow-phone rule at widths up to 360px: slightly reduces the control's internal horizontal padding, gap, and font size while retaining the same labels, native select target, focus treatment, and behavior.
- This is a targeted responsive correction; no change was made to the selector's language behavior or to wider viewport styling. The 320px route matrix must pass before this is considered closed.

### Contrast-mode axe findings and targeted semantic fixes

- The new axe scans exposed repeated contrast failures across auth, account, platform-admin, marketing, seller dashboard, and storefront routes. The main repeated causes were muted Tailwind gray/slate text classes not included in the global dark/high-contrast mapping, blue utility text retaining a dark blue on dark backgrounds, green status text retaining a dark green, and filled marketing/toolbar actions using an unsuitable foreground.
- Commit 59b1472d119644e9d4bc15d86d1ff8886609fa44 extends neutral text mappings to gray/slate/zinc/neutral/stone 500 and 600 classes, maps blue and green/emerald utility text to palette-appropriate accessible colors while preserving semantic hue, fixes active accessibility-toolbar button foregrounds, and explicitly styles marketing actions/links for light contrast and dark modes.
- Commit 1db1857662883264cb688363f01f85445879a1f1 adds the final combined dark+high-contrast marketing overrides so the combined state remains on the shared navy/light-blue palette rather than falling back to the light-only contrast palette.
- The axe run that found these issues is intentionally recorded as failed; it revealed genuine contrast problems rather than being waived. The latest fixes must pass the same route-by-route scans before closure. Further component-specific failures may remain.

### Follow-up axe pass — targeted platform, seller and storefront corrections

- The next axe run confirmed that some remaining failures were not neutral text utilities: marketing page component styles, platform-admin content editor fields, customer appointment cards, seller calendar controls, and tenant legal/footer links had their own colors/backgrounds.
- Commit a7083992138974c0b2f1ee00ce3caf05e5219637 adds explicit semantic mapping for admin content-editor surfaces, headings, blue info surfaces, form controls, seller calendar groups/active tabs, appointment manager cards, tenant links, and text-ink opacity utilities.
- Commit 93e2fd5f4bf8cb7149bdcb9f32e8cdd674ae955b adds matching marketing.css overrides at the component stylesheet level so page-specific styles cannot defeat the global accessibility palette. Filled actions and links now have explicit foreground/background combinations for light contrast, dark, and combined dark+high-contrast.
- The previous run on commit 1db1857 still failed, and these new fixes have not yet been validated by a fresh completed smoke test. Do not mark contrast closure until axe is green in all three modes.

### Combined palette precedence and toolbar assertions

- The latest axe report exposed a cascade-order issue: light-only high-contrast rules were still overriding headings, tenant links, group controls, and content-editor text when dark mode was also enabled. The combined mode now has explicit final overrides to restore the dark BTime surface/text palette while retaining accessible light-blue links and semantic success/warning/error hues.
- Commit 11a87b3d0da8e849e6408140a6f661cd827efad0 adds the combined-mode precedence layer and explicit marketing action/link foregrounds in the global stylesheet.
- Commit 4c181c7bdd624e0edf7c0000d26739ffb05187ff extends the route smoke test to assert computed foreground/background colors for active toolbar controls in dark and combined modes, plus a white accessibility-panel title in combined mode.
- The prior failed run is still a valid failure for the earlier commit. A fresh CI run is required to validate these corrections.

### Marketing action cascade diagnostic

- Added a targeted computed-style assertion for the marketing login action at 390px. It reports the actual foreground, background, opacity, filter, and parent opacity/filter when the action does not receive the expected dark semantic colors.
- Commit 4e2396d09887c5512a45b129575ce2e0350cff4c adds this diagnostic alongside the axe scan so the remaining marketing action issue can be traced to selector/cascade versus opacity/filter rather than patched blindly.


### Follow-up: remove competing marketing palette and correct remaining axe findings

- A fresh inspection of the failed axe report identified specific remaining contrast failures in the marketing login action (dark and high-contrast modes), pale amber notice surfaces in combined mode, and tenant legal/footer links.
- Added targeted corrections to the global semantic accessibility layer in `web/app/globals.css`: marketing filled actions now use explicit high-contrast foreground/background pairs with opacity/filter reset; pale amber notice surfaces switch to the combined dark surface with white text; tenant legal links use the shared accessible link color; muted tenant footer text is darkened to clear the measured contrast threshold.
- Removed the 37-line legacy accessibility palette block from `web/app/marketing.css`. Those route-local dark/high-contrast/combined overrides duplicated and competed with the global semantic palette. The global stylesheet is now the single owner of accessibility mode colors for the marketing page as well.
- This is a verified source deletion (not merely an override): the local block was removed from the file. The new corrections are not considered validated until the latest branch commit completes the full mobile/desktop CI matrix and axe scans. Do not mark the remaining contrast work closed based on the earlier failed run.


### Follow-up 2 — source-level fixes from the latest failing axe matrix

- Replaced the appointment-management card's fixed `bg-white` with the existing semantic `bg-surface` token and changed its fixed navy hex text class to `text-primary`. This removes hard-coded presentation colors from the customer appointment component while preserving its normal light appearance.
- Updated seller-dashboard navigation markup to use `bg-surface` instead of fixed white surfaces (15 occurrences) and removed reduced-opacity text classes from inactive navigation labels. The change is limited to presentation classes; navigation state and actions are unchanged.
- Removed three redundant marketing-login CSS declarations from `web/app/marketing.css` and removed `!important` from the remaining light-state login color declarations. The global accessibility palette now has a clear opportunity to control that component in preference modes.
- Added component-scoped dark, high-contrast, and combined-mode palettes to `web/app/platform-admin/content/content.css` for editor notes, empty states, language accordions, forms, buttons, and related surfaces. The ordinary light palette remains unchanged when accessibility modes are off.
- Added seller-navigation-specific contrast rules, storefront transition/link text handling, red status contrast handling, and a high-contrast exception for dark-filled platform-admin links to the global stylesheet.
- Removed 46 lines of obsolete global route-specific overrides that had become redundant or incorrect: the earlier marketing-login follow-up block, duplicate global `.bac-note` styling now owned by the content-editor stylesheet, and a dark footer rule that used a low-contrast muted color.
- No appointment, navigation, business, permission, or tenant-data behavior was changed.

Validation is pending on the latest branch commit. The previous axe run is still considered failed; these source changes are not marked complete until the new workflow run and its logs are reviewed.


### Latest validation — commit `baa084b4b6556efb100c68dc9de24d374d79873e`

- A Vercel Preview deployment was explicitly created for this exact branch commit (not Production): [Preview](https://biz-storefront-saas-4kw5tousu-yonis-projects-5cd49eab.vercel.app).
- Vercel reports the deployment as `READY`. Build logs confirm Next.js compilation succeeded, TypeScript validation completed, page data was collected, and the optimized build completed successfully.
- No GitHub Actions workflow run is associated with this latest commit SHA. Therefore the prior failing axe matrix has **not** been re-run against these fixes and remains unverified. Do not infer that the accessibility job passed from the Vercel build.
- Browser-level review of the new preview and the full axe route/mode matrix remain open. This is not ready for user acceptance testing yet.
- The preview is isolated from Production. No merge, promotion, production deployment, Registry write, or database operation was performed.


## 2026-12-30 — axe failure triage and targeted correction

- Reviewed the failed axe run `52830090007` (job `163537308181`) from PR head `9f7d13118ebe2e837b1e38f8c7602becbdb76ef5`. The build and app startup passed; the scan failed on real contrast findings and one homepage login palette assertion.
- Applied a targeted follow-up in `web/app/globals.css`: marketing primary actions now retain a dark navy/white contrast pair in dark mode; marketing links use a readable dark blue in light high-contrast and white in combined dark/high-contrast; amber utility surfaces are mapped in all accessibility modes; and text-primary utilities receive an explicit high-contrast foreground.
- Applied a targeted follow-up in `web/app/platform-admin/content/content.css` to keep the secondary content-editor action on a dark surface with white text in dark and combined modes.
- These are fixes to specific observed failure classes, not proof that all axe findings are resolved. Fresh CI for commit `10cd6f7e7fee583ce6c18941b9c57d9ff3e43994` was triggered and remains in progress at the time of this note.
- Remaining gates: inspect the new axe report and iterate until clean; run the final CSS duplicate/dead-selector audit against the final branch; finish the read-only current Production Registry comparison of all nine legal title/body pairs. No Registry write, publish, merge, or Production deploy was performed.


### Additional exact duplicate CSS declarations removed

- A context-aware static scan of `web/app/globals.css` (907 rule blocks; preserving enclosing at-rule context) found two exact duplicate selector/body pairs outside different responsive contexts:
  1. `html.a11y-dark.a11y-contrast body :is([class*="text-green-"], [class*="text-emerald-"])` — duplicate at the later combined-mode block removed; the earlier identical rule remains.
  2. `html.a11y-dark.a11y-contrast .storefront-accessibility-toolbar button[aria-pressed="true"]` — duplicate at the later combined-mode block removed; the earlier identical rule remains.
- The apparent duplicate for `.brand-root .storefront-universal-content` was retained: its second occurrence is inside a mobile media query, so it has a different responsive context and is not a safe duplicate deletion.
- The two verified duplicate blocks were removed in commit `9ae4abb049a716616c5334d1525b626b266c7a1e`. A fresh scan and CI run on the resulting head are still required before calling this audit complete.


### Second axe pass — findings and correction

- The follow-up scan for commit `10cd6f7e7fee583ce6c18941b9c57d9ff3e43994` completed with failure. It confirmed that the first targeted patch did not fully resolve the homepage marketing action styles and exposed a selector-scope mistake: matching `[class*="text-primary"]` also matched `text-primary-fg`, incorrectly overriding the intended foreground color on filled primary controls.
- Corrected the selector to the exact class token `[class~="text-primary"]`, preserving `text-primary-fg`; updated the existing dark marketing action rule to use a dark navy/white pair; and added higher-specificity final rules in `web/app/marketing.css` for the homepage login/button and legal links.
- The second scan also showed additional high-contrast failures in shared `.border-primary` controls, customer appointment summaries, seller navigation, and a small number of content-editor labels. These remain open until the next report is reviewed and fixed at their actual component/source boundaries.
- Fresh CI was triggered for commit `5d6ba00297ff99f65ba880534b2ecc9ea3f2e660`; all four PR workflows were running when this note was written. No pass is claimed.


### Context-aware CSS duplicate scan after final follow-up

- Re-ran the brace/at-rule-aware declaration-body scan against the branch after the additional customer/seller contrast rules were introduced. It identified a duplicated copy of the new scoped follow-up block; the redundant second copy was removed in commit `a2d982c51b269457d034e8112fb0627df82cb1d9`.
- The resulting `web/app/globals.css` contains 4,244 lines and 923 parsed rule blocks. The same context-aware scan now reports **zero exact duplicate selector + declaration-body pairs within the same at-rule context**.
- This is a precise duplicate-body result, not proof that every selector is unused. A complete dead-selector audit still requires reference tracing through dynamic Tailwind classes and runtime-generated markup; selectors without provable static ownership are not to be deleted speculatively.
- The current axe run must validate the final code state before these targeted contrast changes are considered complete.


### Third axe pass — remaining cascade owners corrected

- The scan for commit `3e29eb8c88389b228e42bc8a58a043b1228e5059` still failed. The report showed that later, more-specific legacy accessibility rules were overriding some of the earlier component-scoped fixes. In particular, the canonical marketing dark action rule still assigned a pale-blue fill; seller navigation, appointment-card surfaces, and the storefront legal footer also needed selectors that match their actual final DOM/cascade owners.
- Corrected the existing canonical marketing dark action declaration itself to a dark navy/white pair, rather than relying only on a later lower-specificity override. Added more specific rules for the marketing header/hero actions and legal links, storefront legal footer links, seller navigation buttons and selected states, and the appointment-management card and cancel notice.
- The next validation run is triggered for commit `b62c30e08aba15f091ad6d5f6d805967ef162461`. No axe pass is claimed until that run completes and its report is reviewed.


### Fourth axe pass — cascade layer correction

- The scan for code commit `b62c30e08aba15f091ad6d5f6d805967ef162461` confirmed that several of the remaining failures were still being overridden by the final Tailwind utility cascade. It also clarified the expected homepage dark-mode pair: foreground `#0b1730` on `#93c5fd` (the shared dark-mode primary palette), not white on a dark navy button.
- Corrected the canonical marketing action rule to that exact palette, and explicitly styled nested login/button text in dark, high-contrast, and combined modes. Moved the final, narrowly scoped overrides into Tailwind's `@layer base` so their important declarations take precedence over utility-layer colors.
- The same base-layer correction covers storefront legal footer links, legal links, customer appointment cards and cancel notices, seller navigation states, and platform content labels. This replaces the prior lower-specificity attempts as the final cascade owner.
- A new validation cycle was triggered for commit `c8c1892ea4d477150559a44e50874d0afe6e423d`. Build, lint, backend tests, and CRM PostgreSQL integration checks have passed; the axe scan is currently running. The Vercel Preview for this commit is READY: `https://biz-storefront-saas-gdosodo7j-yonis-projects-5cd49eab.vercel.app`.
- The compiled Preview stylesheet was fetched and verified to contain the base-layer marketing, appointment-manager, and seller-navigation rules. This verifies the stylesheet was built and deployed, but not the final computed contrast; the axe result remains the deciding check.


### Cascade consolidation and proven obsolete declaration removal

- The previous accessibility attempts had accumulated several overlapping, lower-specificity override blocks. Consolidated the final component-owned contrast rules into one unlayered final block at the end of `web/app/globals.css`; removed the superseded duplicate attempts from `globals.css`, `marketing.css`, and `platform-admin/content/content.css`. The final marketing dark-mode login pair is the intended palette: foreground `#0b1730` on `#93c5fd`.
- Ran a context-aware cascade audit on `globals.css`, grouping by the exact selector and its full enclosing at-rule/nesting context, and accounting for `!important` priority. Removed:
  - 31 fully shadowed rule blocks containing 50 declarations;
  - 89 additional shadowed single-declaration lines in partially active rules;
  - 12 shadowed declarations in multi-declaration rules.
- Total removed in this pass: **31 obsolete rule blocks and 151 declarations** that could never win the cascade for their matching selector/context. The 12 inline/multi-declaration cases were edited to preserve their still-active declarations.
- Final static scan of `web/app/globals.css` at commit `593e7ea342273d1804d939e741ccf5e506201ee9`: 4,074 lines, 897 parsed rule blocks, **zero exact duplicate selector/body pairs**, **zero remaining same-selector/same-context shadowed declarations**, and zero fully shadowed rule blocks.
- This proves declaration-level cleanup within the analyzed stylesheet; it does not prove every remaining selector has a static markup reference. No additional selector was deleted solely because a simple text search failed to find it. Dynamic Tailwind and runtime-generated markup still require reference-aware review.
- Revalidation is running for commit `593e7ea342273d1804d939e741ccf5e506201ee9`; no test result is assumed from earlier commits.


### Final stylesheet ownership and refreshed audit count

- Moved the final marketing login/button/legal-link contrast rules into `web/app/marketing.css`, after its component defaults. This keeps marketing-specific styling owned by the marketing stylesheet instead of the global platform stylesheet. The matching marketing rules were removed from the global tail block.
- Re-ran the context-aware static cascade audit on code commit `52a4103cae8a2beed047792d0472a5e62526b644`: `web/app/globals.css` now has 4,045 lines and 889 parsed rule blocks, with zero exact duplicate selector/body pairs and zero same-selector/same-context shadowed declarations. The prior 151 declaration removals remain in place.
- A diagnostic version of the accessibility smoke test is temporarily recording selector-match information for the homepage login action; remove that diagnostic once the next scan identifies the remaining cascade owner. No diagnostic code is intended to remain in the final PR.


### Fifth axe pass — actual cascade conflict isolated

- The scan for branch head `4daa8a2a120179e0939ebef5b24f2552b2dee4a4` failed. The diagnostic output in `web/integration-tests/accessibility.cjs` exposed a concrete cause that earlier visual/selector guesses had missed: obsolete global marketing declarations in `globals.css` were still winning over the newer marketing-owned rules in `marketing.css`. They forced white text on the pale-blue dark-mode button and reintroduced older legal-link colors.
- The same section contained a dangling comma after the dark/high-contrast amber selector, unintentionally grouping it with a broad tenant-link rule. Removed the superseded global marketing declarations (marketing accessibility colors are now owned only by `marketing.css`) and repaired the selector grouping so the amber selector no longer shares the legal-link declaration.
- These changes are in commit `72bb4c82fd0123e6ddf056bd16ae71ff614500e8`. Fresh CI is queued for that commit, including the accessibility scan. No pass is claimed until all jobs complete and the axe report is reviewed.
- The remaining axe findings on the previous commit include appointment-management text/card contrast and seller-dashboard navigation contrast in dark/high-contrast modes. Those are being traced to their actual computed styles before further changes; no blanket global color override is being added without that evidence.


### CSS audit across all six application stylesheets

- Expanded the exact-duplicate scan beyond `globals.css` to every stylesheet in `web/app`: `account/account.css`, `auth.css`, `globals.css`, `marketing.css`, `platform-admin/admin.css`, and `platform-admin/content/content.css`.
- The scan retains each rule's enclosing at-rule context and compares normalized selector + declaration bodies. It found one duplicate dark-mode `.bac-secondary` rule in `platform-admin/content/content.css`; removed only that redundant copy, preserving the separate combined dark+high-contrast rule.
- Re-scanned all six stylesheets at commit `f8f7bf1d5feace36b7b51e7d87856c8491d36d0c`: **zero exact duplicate selector/body pairs in all six files**. Current line/rule counts: account 53/18, auth 75/18, globals 4,020/883, marketing 737/240, platform-admin 17/17, content editor 256/121.
- This verifies duplicate-rule cleanup only. Dead-selector removal remains a separate reference-tracing task; no CSS selector is being deleted based only on a failed plain-text search.
- Fresh validation is running against the current branch head after the stylesheet cleanup; results will be reported separately from earlier commits.


### Marketing stylesheet: duplicate declaration cleanup

- A property-level scan of `marketing.css` found 144 same-selector/same-at-rule-context properties that were redeclared later in the same cascade. Of these, 41 earlier declarations had exactly the same property value and priority as the later declaration; one rule contained only those repeated declarations.
- Removed those **41 exact-value duplicate declarations** and the now-empty `.bm-hero-carousel-controls .bm-hero-dot` rule. This is a no-visual-change cleanup: every removed declaration was identical to a later declaration for the same selector and at-rule context. The other 103 changed-value overrides were retained because they may encode deliberate redesign choices or progressive fallbacks; they are not being treated as dead code automatically.
- Post-cleanup parse of `marketing.css` at commit `fc6813b343c92c16a716fbdece3545c5c85bd0b0`: 737 lines, 239 parsed rule blocks, balanced braces, zero exact duplicate selector/body pairs. The full six-stylesheet exact-duplicate scan remains clean from the preceding scan; this marketing-specific cleanup removes the only new duplicates discovered in this file.
- Build, lint, Validate, CRM PostgreSQL, and accessibility workflows have been triggered for this commit. No result is claimed until those runs complete.


### Latest verified state — 2026-12-30, commit `02458131f4c02de4ca6f434144cf314304565da0`

- The current branch head has completed all four PR workflows successfully: **Validate**, **CRM PostgreSQL integration checks**, **Web build and lint**, and **BTime frontend accessibility smoke test**.
- The accessibility job built the frontend, started the isolated fixture API and app, and completed axe scanning successfully: **21 BTime frontend routes at mobile and desktop widths**. This supersedes earlier entries above that describe the axe scan as pending or failed; those entries remain as historical progress notes for their respective older commits.
- A refreshed static duplicate-rule audit was run against all six application stylesheets at this commit. It retains enclosing at-rule context and compares normalized selector + declaration bodies. Results: account/account.css 53 lines / 18 rules; auth.css 75 / 18; globals.css 4,120 / 902; marketing.css 674 / 180; platform-admin/admin.css 17 / 17; platform-admin/content/content.css 256 / 121. **Zero exact duplicate selector + declaration-body pairs in the six stylesheets.**
- The audit does not prove that every remaining selector is used. A complete dead-selector audit is **not yet complete**; dynamic Tailwind class construction and runtime-generated markup still need reference-aware tracing. Do not describe the entire CSS codebase as fully cleaned until that separate audit is completed.
- The latest passing axe run is automated coverage, not a substitute for manual visual and assistive-technology acceptance. Browser review, keyboard/screen-reader review, measured contrast, zoom/reflow, RTL/LTR, and portal/dialog focus review remain open.
- The branch remains a Draft PR and is not merged. No production deployment, Registry write, legal-document publication, or production data change was performed.


### 2026-12-30 — remove temporary cascade instrumentation

- In `web/integration-tests/accessibility.cjs`, removed the temporary marketing-login cascade inspection from the test's browser-evaluation payload: stylesheet enumeration, recursive CSSOM rule collection, selector-match dump, and injected temporary `@layer theme` style.
- Kept the real regression assertions: the marketing login action's computed foreground and background must match the dark-mode palette. Kept concise computed opacity/filter context for failure reporting.
- This removes diagnostic-only test code and avoids mutating the page's stylesheet even momentarily during the test. No application component, route behavior, business logic, or data flow was changed by this cleanup.
- The six application stylesheets were re-parsed with enclosing at-rule context. No exact duplicate selector + declaration-body pairs were found in the same CSS context. Repeated selectors across different media/layer contexts or distinct state combinations are not treated as duplicates.
- **Still not claimed complete:** a repository-wide unused-selector audit requires searching every source/template and dynamic class producer on the PR branch. The available GitHub file access in this review can fetch known paths but does not provide a complete branch file-tree/code-search view. Therefore, no further selector was deleted based on guesswork. The full dead-selector audit remains an explicit open gate until that complete source-wide trace can be run.
- The latest code commit for this cleanup is `c3925c54aaa1d8165f02ae5dee993f3bd4059b3e`; its CI must pass before this cleanup is considered verified.


## 2026-12-31 — pre-manual-acceptance checkpoint

**Latest application/test commit:** `c3925c54aaa1d8165f02ae5dee993f3bd4059b3e`  
**Latest documentation commit:** `6f031ff3cd4f95f2d1602d24500069a035dcc8b2`

### Automated checks — all green on the latest code commit

- Validate — passed.
- Web build and lint — passed (including production dependency audit, unit tests, lint, and Next.js build).
- Backend build and tests — passed.
- CRM PostgreSQL integration checks — passed.
- BTime frontend accessibility smoke test — passed. The run log confirms: `axe accessibility scan passed for 21 BTime frontend routes at mobile and desktop widths.`
- The accessibility test's temporary marketing-login CSSOM dump and injected test-only style were removed in `c3925c5`. The real computed foreground/background regression assertions remain. The cleanup commit's complete CI run passed, including the 21-route axe scan.

### CSS and dead-code audit — precise boundary

- Rechecked all six application stylesheets at the current code state; the context-aware exact duplicate selector + declaration-body scan found no exact duplicate pairs.
- The earlier documented cleanup removals remain recorded in this file, including obsolete wrapper component and unused translation entries.
- **A complete repository-wide unused-selector audit is not certified.** This requires enumerating every source file on this exact PR branch and tracing static selectors, CSS modules, generated markup, conditional rendering, and dynamic Tailwind class construction. The available GitHub file interface here can fetch known paths but does not expose a complete branch tree/code-search result, so further deletion cannot be responsibly justified from the partial view. Do not represent the dead-selector gate as closed.
- No speculative CSS deletion was made in this checkpoint. The only latest code deletion was test-only diagnostic instrumentation, documented above.

### Ready for manual acceptance — but not ready to merge

The automated gate is now green and the PR can proceed to manual acceptance on a Preview deployment. The following still require human or live-environment verification:

1. Visual comparison of every major route at mobile and desktop in light, dark, high-contrast, and combined modes.
2. Keyboard-only navigation, focus visibility/order, screen-reader labels/announcements, and dialog/portal focus return.
3. Text zoom/reflow and RTL/LTR behavior, including overflow and sticky controls.
4. Tenant branding restoration when accessibility modes are disabled.
5. Legal Registry live read: compare the current nine title/body pairs (three documents × three languages) against canonical Git Markdown. The previous Preview API read returned 503 because the branch Preview did not have a branch-scoped API URL. No Registry write, sync, or publication is authorized by this review.
6. Confirm the Preview deployment is built from the latest branch head and that its required API configuration is available before using it for live legal comparison.

### Safety / deployment boundary

- PR #173 remains Draft and unmerged.
- No Production deployment, Registry mutation, legal publication, or production data change was performed.
- A green axe scan is an automated baseline, not a claim of full WCAG 2.2 AA certification or a substitute for manual assistive-technology testing.


### Preview deployment and smoke check — 2026-12-31

- Created an isolated Vercel Preview deployment for the exact latest code commit `c3925c54aaa1d8165f02ae5dee993f3bd4059b3e` (the branch's newer head commit only changes this documentation).
- Deployment: `dpl_4Gc5qC8jUfTMxXQLF4fZCRK63Spo`, state **READY**.
- Preview URL: https://biz-storefront-saas-huyqtq126-yonis-projects-5cd49eab.vercel.app
- Read-only HTTP smoke check returned 200 for `/`, `/login`, `/register`, `/account`, `/platform-legal`, `/platform-admin/content`, and `/biz/a11y-demo`. Each server-rendered page contained exactly one global accessibility-toolbar trigger and Hebrew RTL document direction.
- This is only a route/SSR smoke check, not a visual/browser acceptance test. Interactive toolbar states, actual colors, focus, keyboard and assistive-technology behavior still require manual testing.
- The Preview legal API returned HTTP 503 `upstream_unavailable` for each language (`he`, `en`, `ru`). The live Registry comparison remains blocked; no Registry write or Production environment change was made.
- The preview was built from the PR branch and is isolated from Production. Do not use it to create real customer appointments or change business data during acceptance.


### Manual acceptance checklist for the Preview

Use the Preview URL above. Test only presentation and navigation; do not create real appointments, send messages, publish legal content, or modify real business data.

- [ ] Open the global accessibility toolbar on every route group and confirm it is present once, opens/closes, and has a clear accessible name.
- [ ] Test each preference independently: text size up/down, readable font, line spacing, link highlighting, high contrast, dark appearance, focus highlighting, and reduced motion.
- [ ] Test dark + high contrast together; then turn modes off and verify the original BTime platform palette or tenant palette returns as appropriate.
- [ ] Check marketing/home, login/register/password flows, account, platform legal, platform-admin home/content, seller dashboard/calendar, and customer storefront/legal pages.
- [ ] At mobile width, check horizontal overflow, clipped controls, sticky save bars, toolbar placement, touch target size, cards, dialogs, and language selector.
- [ ] At desktop width, check spacing, alignment, contrast, focus indicators, hover states, menus, and dialogs.
- [ ] Navigate without a mouse using Tab, Shift+Tab, Enter, Space, and Escape. Confirm focus order, visible focus, no keyboard trap, and focus returns after dialogs close.
- [ ] With a screen reader, verify headings/landmarks, button and input names, validation errors, status announcements, and toolbar state announcements.
- [ ] Change language between Hebrew, English, and Russian; verify RTL/LTR direction and that layout and focus remain usable.
- [ ] Increase browser zoom to 200% and 400%; verify content reflows without losing actions or requiring two-dimensional scrolling, except where inherently required.
- [ ] Record each failure with route, viewport, selected accessibility modes, steps, and screenshot. Do not fix unrelated business logic during this acceptance pass.

**Known environment limitation:** Preview pages render, but the platform-legal API currently returns 503 for all three languages. Visual layout can be reviewed, but do not sign off legal data parity until the Preview API is configured and the live Registry comparison is completed.

### 2026-12-31 — storefront sticky action contrast regression

- Reproduced the customer screenshot against the branch source. The sticky order action is styled by `.brand-root .storefront-order-bar > button:last-child`, but a later broad rule `html.a11y-dark .brand-root .transition { color: #ffffff !important; }` overrides the action's semantic foreground. In dark appearance the action background is the shared pale blue (`#93c5fd`), so white text becomes effectively invisible/low contrast.
- Added a narrowly scoped dark-mode foreground correction for filled primary buttons and the sticky order-bar action: dark navy text (`#0b1730`) on the pale-blue primary surface. High-contrast mode retains white text on its dark primary surface. This changes presentation only; cart state, booking, inquiry, and business data flows are untouched.
- Extended `web/integration-tests/accessibility.cjs` on the mobile storefront fixture to select a product and a service separately, verify each sticky bar appears, assert that its action has a non-empty label and at least 4.5:1 computed text contrast in dark mode, then clear the selection.
- The existing automated axe pass covers the 21 platform routes at mobile and desktop widths, including seller/business-management routes. The new focused sticky-bar assertions are an additional regression guard; they still require a fresh CI run on the updated branch.
- Manual visual verification is still required on the Preview for product-only selection, service-only selection, both selections stacked, and seller dashboard primary actions. Do not merge or deploy Production until those checks and the remaining legal/dead-selector gates are complete.


### 2026-12-31 — verified empty CSS cleanup before manual acceptance

- Removed two empty `@media (max-width: 760px)` blocks from `web/app/marketing.css`. They contained only whitespace and no declarations, so removing them cannot alter layout or responsive behavior.
- Removed one empty media block from `web/app/globals.css`. It contained no selectors or declarations.
- Checked the other four application stylesheets (`auth.css`, `account.css`, `platform-admin/admin.css`, and `platform-admin/content/content.css`): no empty media blocks were present. No non-empty rule was removed in this pass.
- Confirmed representative styling selectors are still used by their owning components: `.theme-picker-preview` in `StorefrontDesignPicker.tsx`, `.seller-sticky-save` in seller settings panels, `.bm-hero-carousel-controls` in `PlatformMarketingPage.tsx`, and `.bac-recipient-details` in `PlatformAdminContent.tsx`. These were deliberately retained.
- The sticky customer order-bar foreground correction and its product/service regression assertions remain in the branch. The broad dark-mode `.transition` rule is scoped to `.brand-root`; the seller dashboard is outside that scope. Seller save buttons therefore remain a separate manual acceptance target and must be visually checked in the seller interface before sign-off.
- This pass did not run CI, did not change application behavior, and did not touch Production. No claim is made that the repository-wide unused-selector audit is complete; further selector deletion still requires exact-branch source tracing.


### 2026-12-31 — narrow dark-mode primary foreground matching

- Refined the global dark/high-contrast foreground correction in `web/app/globals.css` from a substring match (`[class*="bg-primary"]`) to an exact class-token match (`[class~="bg-primary"]`).
- Reason: the substring selector also matched translucent surfaces such as `bg-primary/10` and `bg-primary/5`. Those surfaces are intentionally subtle and must not receive the dark foreground intended for solid pale-blue primary buttons.
- The sticky order-bar action remains separately targeted with its explicit pale-blue background and dark foreground in dark appearance; light high-contrast retains its own dark-primary/white-text combination.
- This prevents the accessibility correction from unintentionally changing text color on translucent secondary controls used in storefront and seller-management flows. No business logic or data flow changed.
- No CI was run in this pass, as requested. The CSS change remains pending the user's later manual review of customer, business, and homepage screens.

### 2026-12-31 — additional confirmed dead-style removal

- Removed 11 `.nail-portfolio-*` rules from `web/app/globals.css` (view, main image, hover, thumbnails, thumbnail, controls, autoplay, and three theme variants). Exact-branch inspection of `StorefrontGallery.tsx` and `StorefrontPageComposition.tsx` found no such classes or data hooks; repository code search returned only the stylesheet. The current gallery uses the generic `StorefrontGallery` implementation, so these profile-specific rules were obsolete.
- Removed the unused `.bac-alert`, `.bac-error`, and `.bac-success` rules from `web/app/platform-admin/content/content.css`. Exact-branch inspection of `PlatformAdminContent.tsx` found no references, and repository code search returned no component usage.
- Removed the unused `.bac-image-preview` wrapper/image/mobile rules from `content.css`. `PlatformAdminContent.tsx` no longer renders this old image-preview structure. Preserved `.bac-screenshot-previews` and its button styling because those are still rendered.
- Removed three `.btime-admin-nav` rules from `web/app/platform-admin/admin.css`. The current platform-admin home page contains no element with that class, and repository code search returned no component usage.
- Combined with the prior empty-media cleanup, this pass removed 11 obsolete nail-portfolio rules, three unused alert rules, two image-preview rules, one obsolete image-preview selector from a shared rule, one obsolete mobile image-preview declaration, and three unused admin-navigation rules; it also removed three empty media blocks. No active component markup, route behavior, tenant settings, or business logic was changed.
- `marketing.css`, `auth.css`, `account.css`, and the remaining platform-admin/content styles were checked for empty media blocks. The active marketing/gallery, theme-picker, seller-save, and content-editor selectors inspected in this pass were retained because their current components still render them.
- The repository-wide unused-selector audit is narrower but not yet fully closed: the confirmed deletions above are evidence-backed; remaining selectors in the large shared `globals.css` still require exact source mapping before any broader removal.

### 2026-12-31 — six-stylesheet static cleanup audit completed

- Completed a source trace of the six application stylesheets against the current branch's UI components and route modules, including storefront composition/catalog/gallery, seller-management panels, accessibility controls, marketing, account/auth, platform admin, and legal pages.
- The current `globals.css` class selectors are accounted for by active component markup, root accessibility preference classes toggled by `AccessibilityToolbar`, Tailwind utility tokens, or the dynamic `theme-preview-${theme}` class construction in `StorefrontDesignPicker`. The old `nail-portfolio-*`, `.storefront-portfolio-heading`, `.storefront-card-heading`, and `.storefront-universal-gallery` selectors were the confirmed unreferenced legacy groups and have been removed.
- In the platform-admin stylesheets, removed the confirmed unused `.btime-admin-nav`, `.bac-alert`, `.bac-error`, `.bac-success`, and `.bac-image-preview` styling while retaining active screenshot-preview, recipient, form, and collapsible-section styles.
- The marketing stylesheet's component classes map to `PlatformMarketingPage`; the account stylesheet classes map to account components; the admin-content classes map to `PlatformAdminContent`; and the seller sticky-save styles map to active seller panels. No additional unreferenced custom class selector was identified in these six stylesheets.
- Re-ran the context-aware static CSS scan across all six files after cleanup: zero empty media blocks, zero empty rule blocks, and zero exact duplicate selector/declaration-body groups in each stylesheet.
- The repeated selector groups that remain in `globals.css` carry different declarations for profile/theme/layout variants; they were retained rather than flattened speculatively. Two declarations that were provably ineffective because earlier same-selector `!important` declarations already won the cascade were removed (`border` on `.storefront-hero-action`, and `transform` on selected `.storefront-card`).
- The static dead-selector/duplicate-rule cleanup gate for these six application stylesheets is now closed. This does not replace Preview visual acceptance, keyboard/screen-reader testing, or the live legal Registry comparison.
- The previously created Preview deployment predates these latest CSS changes and must not be used as the final acceptance build. Create a fresh Preview from the final branch head after the remaining documentation/legal checks are reconciled. No CI was run in this cleanup pass, per the user's requested sequence.

### 2026-12-31 — Preview build correction and ready checkpoint

- The first fresh Preview build failed at PostCSS parsing in `web/app/platform-admin/content/content.css` because descriptive placeholder text was accidentally left behind while removing the obsolete `.bac-image-preview` styles. The Vercel log identified the exact line (`Unknown word mobile`).
- Removed all four accidental text fragments, verified that no placeholder text remains, and rechecked the surrounding mobile media block. The corrected CSS was committed as `d3f7e84cbac17f1d1847ac1a654c744f5b04d07a`.
- Created a fresh Preview from that exact branch commit. Vercel deployment `dpl_CcEYksWkCSDKZkdU6Z91LkMsqLS9` reached **READY**. The Next.js build compiled successfully, type checking completed, and all 18 static pages generated. Vercel's build step skipped linting; no GitHub CI workflow was run in this cleanup pass.
- Preview URL: `https://biz-storefront-saas-o1m6rqsmd-yonis-projects-5cd49eab.vercel.app`.
- The deployment's runtime-log query returned no error/warning records, but that is not proof of route rendering because no requests were recorded. The external page retrieval check could not independently access this Vercel Preview host. The user must confirm the page opens in their browser and perform the requested manual visual review.
- Preview uses the branch-scoped Preview API configuration previously authorized by the user and therefore reaches the existing Production API. Manual acceptance should use fictional data only; do not send real customer messages or create real appointments.
- No Production deployment, merge, Registry write, or business-data mutation was performed.

### 2026-12-31 — sticky order action: dedicated color contract

- The user manual Preview retest confirmed that the sticky product/service action label was still not visible in dark appearance. The previous correction targeted the button through a broad positional selector but left the button dependent on generic Tailwind color/transition utilities (`bg-primary/10`, `text-primary`, `transition`).
- Replaced those generic color utilities on the sticky action in `OrderSection.tsx` with a dedicated `storefront-order-bar-action` class. The base storefront treatment remains a subtle tenant-primary surface with tenant-primary text.
- Added explicit component-scoped color rules: dark appearance uses the shared pale-blue fill with dark navy text and explicit text fill/opacity; high contrast uses the dark primary fill with white text. The dark + high-contrast combination retains the dark-mode pale-blue/dark-text treatment.
- This is limited to the customer sticky continuation action for both product and service selection. Calendar availability/date/time styling is intentionally unchanged per user request; the calendar color semantics remain a separate follow-up.
- No business logic, booking flow, appointment availability, seller/admin button styling, CI, merge, or Production deployment was changed or initiated in this patch. A fresh Preview and manual confirmation are still required.

### 2026-12-31 — simplified global dark appearance

- Replaced the previous large collection of dark-only component overrides with one compact global palette and shared surface, text, field, and button rules. The normal/light appearance is unchanged.
- Dark appearance now uses a consistent navy page background, dark content surfaces, light text, and white buttons with dark text. Disabled buttons retain the same white treatment; their native disabled state remains in effect.
- Calendar controls were deliberately excluded from the global button rule. Existing dark/high-contrast rules for the customer appointment calendar and seller calendar were retained unchanged, so their availability and selection colors are not part of this simplification.
- Preserved the separate high-contrast rules, including the combined dark + high-contrast behavior. Updated marketing CTA links that are visually buttons to use the same white/dark treatment in dark appearance; high-contrast-specific CTA styling remains separate.
- Removed 64 dark-only CSS rules from the previous 738-line accessibility section. The remaining rules in that section are high-contrast behavior and the explicitly retained calendar-specific rules; no calendar behavior or availability colors were changed.
- Removed the temporary `.storefront-order-bar-action` class and its dedicated CSS color overrides. Restored the sticky action's normal tenant-primary styling; the shared dark-mode button treatment now provides its dark appearance without a component-specific patch.
- No booking logic, appointment availability, business data, or tenant settings changed. No CI was run, no merge was performed, and Production was not deployed. A fresh Preview build and manual visual acceptance are still required.

### 2026-12-31 — fix for dark + high-contrast mode

- Root cause: the light high-contrast selectors used `html.a11y-contrast` and continued matching when `a11y-dark` was also active. Several of those rules used `!important` and forced light backgrounds/black text after combined-mode styles, producing white-on-white or otherwise conflicting text/surface combinations.
- Scoped light-only high-contrast selectors in `globals.css` and `marketing.css` to `html.a11y-contrast:not(.a11y-dark)`. They now apply only when high contrast is enabled without dark mode.
- Kept the explicit `html.a11y-dark.a11y-contrast` palette and component rules as the sole combined-mode contract, and explicitly retained high-contrast link underlines in that combined state.
- No calendar rules or booking behavior changed. Normal mode and each accessibility mode independently are intended to remain unchanged; combined mode requires a fresh Preview and visual acceptance across storefront, seller admin, and platform admin.

### 2026-12-31 — structural rewrite of dark + high-contrast appearance

- The previous fix that merely scoped light-only contrast selectors did not resolve the user's reported combined-mode failure. Source review found the deeper cause: a separate combined-mode section had grown to roughly 475 lines of component-by-component overrides, many using `!important`, layered over the dark-mode rules. This duplicated the palette and created conflicting foreground/background contracts.
- Replaced that combined-mode override collection with a small palette contract: dark page and surface colors, white text and borders, white links with visible underlines, and a darker action surface with white action text. Combined mode now inherits the existing dark appearance structure instead of maintaining a second parallel styling system.
- Introduced shared action color variables for dark appearance. Dark-only keeps its white action surface with dark text; dark + high contrast uses a dark navy action surface with white text. The global button rule and marketing CTA styling consume the same variables.
- Removed the dedicated sticky order-bar color override so the sticky product/service action follows the same action palette rather than a separate pale-blue exception.
- Reduced the combined-mode section from approximately 475 lines to 63 lines (including whitespace and its palette contract); removed the obsolete marketing-specific combined-mode override block. The customer and seller calendar-specific dark/high-contrast rules were preserved verbatim and remain outside this rewrite.
- The light-only high-contrast rules remain scoped to `html.a11y-contrast:not(.a11y-dark)`; the normal/light appearance and high-contrast-only appearance are not intentionally changed by this rewrite.
- Static source checks confirm no `!important` declarations remain in the new combined-mode contract, marketing no longer has a separate combined-mode block, and the calendar-specific section remains present. This is not yet visual acceptance: a fresh Preview build and user retest of dark-only, high-contrast-only, and combined mode are still required.
- No CI workflow was run, no merge or Production deployment was performed, and no business data or appointment behavior was changed.

### 2026-12-31 — align dark appearance with the agreed visual rule

- The user clarified the intended behavior: dark appearance means dark page and surface tones throughout, with white text everywhere; high contrast while dark is enabled must strengthen white text, borders, and focus affordances without turning buttons or surfaces light.
- Updated the dark palette accordingly: primary actions now use a dark surface and white foreground instead of white buttons with dark text. Dark-mode buttons consume shared action color tokens; marketing CTAs use the same tokens rather than their own palette.
- Dark-mode text treatment now consistently targets common text-bearing elements and links as white, and placeholders are white. The combined dark + high-contrast palette keeps all backgrounds and action surfaces dark, with white text and stronger white borders/focus outlines.
- The normal/light appearance and light-only high-contrast selectors were not intentionally modified. Calendar-specific sections remain outside the palette rewrite and were preserved.
- This is a source-level change only until a fresh Preview build and manual visual retest confirm the result. Retest dark only, high contrast only, and dark + high contrast on customer, seller-admin, platform-admin, and marketing pages. Do not merge or deploy to Production without approval.
- Follow-up source review also found tenant storefront roots declare their own brand tokens. Those roots now receive the same dark palette explicitly in dark-only mode, as well as in combined mode, so tenant-defined primary colors cannot leak back into dark buttons or surfaces.


### 2026-12-31 — root-cause correction after failed dark-mode visual review

The user's Preview review showed the dark appearance was visually inconsistent: white text was applied over surfaces that remained light. This is a real implementation failure; earlier static checks and axe checks did not validate the pairing of computed foreground and background colors on every custom component.

**Confirmed causes from the branch source:**

- globals.css applied the dark action background and foreground to nearly every button on body, except two calendar areas. That unintentionally recolored transparent icon buttons, carousel controls, disclosure controls, and other buttons whose component styles were not designed as filled actions.
- The same global dark text rule forced white text across text-bearing elements, including arbitrary [class*="text-"] utility matches. This exposed a second problem: several route-specific stylesheets still hard-code light gradients, white cards, pale form fields, and dark foreground colors.
- Concrete examples found in source: the marketing hero gradient and placeholder in marketing.css; the auth shell's !important light gradient and white card in auth.css; the account-home gradient and cards in account/account.css; and the platform-admin home gradient/cards in platform-admin/admin.css. These declarations were not covered by the generic bg-white utility remapping. The platform-admin content editor already had its own scoped dark surface rules.

**Corrections made:**

- Narrowed the global dark action palette to semantic filled controls (bg-primary) and the active accessibility-toolbar toggle. Component controls such as transparent icon buttons, tabs, carousel arrows, and disclosures keep their own presentation.
- Added a component-owned dark palette to the marketing stylesheet. The page, hero, announcement, feature cards, placeholder, carousel controls, and footer now receive dark surfaces paired with white text; uploaded hero/gallery images remain images and are not recolored.
- Added route-owned dark surfaces for auth, account home, and platform-admin home, including their custom cards and fields. High-contrast while dark is enabled strengthens borders without switching these surfaces to light.
- Left normal/light styles and the light-only high-contrast selectors unchanged. Calendar-specific styling remains outside this correction.

**Validation still required:**

- Run the branch CI workflows and build a fresh Preview from the latest branch head.
- Inspect computed foreground/background pairs on marketing, auth, account, platform-admin home/content, storefront, and seller-management routes in dark-only, high-contrast-only, and combined modes.
- Verify transparent/icon controls remain transparent and solid primary actions remain legible.
- The source correction is not visual acceptance. Do not merge or deploy Production until the user confirms the Preview looks correct.


### 2026-12-31 — shared language selector and accessibility toolbar

Follow-up visual review confirmed two remaining shared-control issues in dark appearance:

- Both platform and storefront language selectors used a hard-coded white wrapper with dark foreground classes. Added one shared dark rule for both wrapper variants, their visible labels, native select, and option list. The light appearance is unchanged.
- The global accessibility toolbar trigger used an inline brand-primary icon color, which resolved to dark blue in dark mode. The trigger now receives a dark surface and white icon/text. Its dialog, heading row, inactive controls, active controls, and legal link receive explicit paired foreground/background colors.
- In dark + high contrast, these controls retain dark surfaces and white text; borders are strengthened to white.

This is deliberately scoped to the two shared controls, so it applies across storefront, platform, account, and admin shells without broad recoloring of unrelated controls. Verify all route shells in Preview, including opening the native language menu and the accessibility dialog. No Production change or merge is authorized by this change.


### 2026-12-31 — enforce dark language-selector wrapper colors

User retest showed the language selector still rendered a white wrapper with white text. The earlier dark declarations did not reliably override the selector's hard-coded Tailwind utility classes (`bg-white` / `text-ink`). Updated only the shared storefront/platform selector wrapper and its visible nested labels to use explicit dark-mode foreground, background, and border declarations with priority over those utility classes. The native select remains transparent and keeps the existing accessible interaction/focus behavior. Accessibility toolbar styles were not changed. Re-test dark-only and dark + high-contrast on customer and platform shells; light mode remains untouched. No merge or Production deployment authorized.


### 2026-12-31 — customer storefront dark-mode audit

Reviewed the customer storefront entry page and its shared composition, catalog/order flow, catalog cards, gallery, reviews, opening-hours panel, and contact section. The page's main white surfaces are already covered by the dark palette; the language selector is separately fixed. Found a concrete contrast gap in the customer order/waitlist flow: semantic notice and error panels use pale `bg-green-50`, `bg-red-50`, and `bg-amber-50` surfaces, while the dark-mode global text rule forces their text white. Added dark counterparts for green/emerald, red, amber/yellow notice surfaces so status text remains legible. This is scoped to dark mode and does not change light-mode styling or booking/calendar behavior. The calendar's existing dedicated accessibility rules were left untouched. No production deployment or PR merge authorized. Further customer-page visual verification still requires review in the new Preview, including both dark modes and the light-mode regression check.

### 2026-12-31 — isolate customer storefront dark surfaces from theme presets

Correction to the previous customer-page audit: the earlier status-panel fix did not establish that the entire customer storefront was dark. A source review of `StorefrontCatalogItem.tsx`, `app/biz/[slug]/page.tsx`, and `globals.css` found the missing layer: customer storefront cards and service/catalog sections include fixed white backgrounds, while the `soft` theme paints a white gradient on the hero. The global dark-mode remapping changed some background colors but did not reliably remove those theme-owned background images and fixed surface paints. That left major parts of the customer page light even though the accessibility toolbar and selected text colors changed.

Implemented a customer-route-only correction in `globals.css`, scoped to `.brand-root[data-storefront-profile="default"]`:
- Dark-only mode now maps the customer hero, catalog cards, contact zone, service/catalog sections, and section surfaces to the dark surface palette and removes the theme's light background image.
- Service-duration labels receive a dark surface, white text, and a visible blue border.
- Dark + high contrast keeps the surfaces dark and strengthens borders to white.
- Light mode is untouched. The platform homepage, platform/admin shells, and seller-management page are not targeted because they do not carry the customer storefront profile marker. No calendar-specific selectors or booking behavior were changed.

This is a source-level correction only. A successful build and Preview visual verification are still required before claiming the customer page is fixed. Verify the exact customer route in all three states (normal, dark, dark + high contrast), including service selection and booking flow. Do not merge PR #173 or deploy Production without explicit approval.


### 2026-12-31 — root cause: inline tenant tokens outranked accessibility palette

- Confirmed the customer storefront root calls `themeVars(data.branding?.colors)` from `web/lib/theme.ts`. That helper writes tenant palette values as inline CSS custom properties on `.brand-root`.
- Normal stylesheet declarations in the earlier `html.a11y-dark .brand-root` and combined dark/high-contrast rules could not override those inline custom properties. This allowed tenant primary/secondary/accent/background/text colors to leak into accessibility mode and made the page appear to mix two palettes.
- Corrected the source of the conflict in `web/app/globals.css`: the dark and dark+high-contrast accessibility token declarations now use narrowly scoped `!important` only on the semantic custom properties at the `.brand-root` boundary. This is intentional: it overrides inline tenant token values without applying blanket `!important` to component backgrounds or text.
- Dark mode now uses a light blue semantic primary accent on dark surfaces; dark+high-contrast uses a brighter accent and white border/focus tokens. Both modes retain their own dark surface, text, and action roles.
- This applies to `.brand-root` customer and seller surfaces where tenant tokens are injected, consistent with the platform-wide accessibility requirement. It does not alter the marketing/platform homepage if it is not rendered inside `.brand-root`, and does not change tenant colors when accessibility mode is off.
- The previous customer-only surface overrides remain temporarily as a compatibility layer for theme presets with literal white gradients/surfaces; they are not the fix for inline token precedence. Reassess and remove them only after computed-style/browser tests prove they are redundant.
- Validation still required: CI/build, automated computed-style assertions for tenant inline token precedence in dark and dark+high-contrast, and manual Preview review. No visual pass is claimed yet. PR #173 remains Draft/unmerged; no Production deploy or homepage change was made.


### 2026-12-31 — follow-up from accessibility regression scan

- The first regression run correctly exposed two issues that were not visible from build success: the shared toolbar's later component-specific rules were still forcing selected accessibility options to white-on-navy, and the customer storefront root needed an explicit combined dark+high-contrast surface.
- Updated the selected options inside the toolbar dialog to use the intended light-blue action surface with dark text in dark mode, and a stronger light-blue/white-border treatment in dark+high-contrast. The generic toolbar trigger and unselected options retain their dark surfaces.
- Added an explicit dark+high-contrast background at the customer storefront root only; no marketing/platform homepage selector was broadened.
- Adjusted the tenant text-token regression assertion to accept both equivalent CSS color notations `#fff` and `#ffffff`; this was a test normalization issue, not a visual color failure.
- The failed run was not accepted as a pass. New CI is required after these follow-up changes; no Preview link is being represented as current until deployment is confirmed against the final branch head.


### 2026-12-31 — second regression finding: seller tenant canvas

- The follow-up CI run confirmed the selected accessibility toolbar states now use the intended colors, but found that the combined dark+high-contrast canvas was explicitly set only for the customer storefront profile. Seller/manage tenant roots also use `.brand-root`, and correctly need the same global accessibility canvas.
- Added a narrowly scoped `html.a11y-dark.a11y-contrast .brand-root` canvas rule (dark background, no tenant gradient, white text). The marketing homepage is not inside `.brand-root` and remains outside this rule.
- The new run is required before treating the combined-mode check as passed. The Preview already built from the previous code commit is not the final version and must not be used for acceptance.

### 2026-12-31 — customer storefront title and service-duration contrast

Following the user's visual retest, two narrowly scoped customer-storefront adjustments were made:

- **Business title:** a tenant may explicitly choose black for the business name in normal appearance. That branding choice remains unchanged in light/normal mode. While dark appearance is active, the customer storefront title is forced to white so the title remains readable without requiring high contrast to be enabled.
- **Service duration:** the service-duration chip inside service cards now explicitly uses the shared dark surface and white text in dark appearance, independent of the tenant's secondary brand color. Dark + high contrast keeps the same dark treatment and strengthens the border to white.

Both selectors are scoped to `.brand-root[data-storefront-profile="default"]`; they do not target the marketing/platform homepage or seller/admin shell. No tenant branding data is modified. No booking logic, service duration values, calendar styling, or layout changed.

Added computed-style regression assertions to the customer storefront accessibility integration test for dark-only and dark + high-contrast modes. The test explicitly sets the fixture's tenant title preference to black before checking that dark mode overrides it to white; it also checks the service-duration foreground/background when that chip exists in the fixture. The existing single dark-mode and combined-mode duration selectors were made more specific to win against the catalog's secondary-color utility without adding a second overlapping rule. Light-mode preservation remains covered by the existing accessibility mode reversibility checks; manual visual retest is still required before acceptance. No merge or Production deployment was performed.

### 2026-12-31 — service-duration chip dark shade correction (customer card)

- The first visual adjustment did not change the rendered service-duration chip. The selector depended on an intermediate `.storefront-items-list` ancestor, so the follow-up removes that unnecessary ancestor dependency and targets `.storefront-card-service-duration` directly within the customer storefront root.
- Dark-only now uses a deeper navy surface (`#050d1c`) with white text and the existing blue border. Dark + high contrast uses an even deeper navy (`#020814`), white text, and a white border.
- Scope remains limited to `html.a11y-dark` and `.brand-root[data-storefront-profile="default"]`; no seller/admin, calendar, platform homepage, light-mode branding, layout, or booking behavior is changed.
- Per the user's instruction, do not rerun the frontend accessibility smoke test for this follow-up. No accessibility test was manually triggered. The next review is a manual visual check of the customer service card.


### 2026-12-31 — enforce service-duration chip surface after failed visual retest

- The user confirmed the previous dark shade still rendered white. The previous selector was scoped through the storefront-profile attribute and used ordinary declarations; that was not sufficient in the rendered cascade.
- Tightened the rule at the actual component boundary: `.brand-root .storefront-card-service-duration`, without the extra profile-attribute dependency. In dark-only and dark + high-contrast modes, the chip now receives an explicit dark `background` and `background-color`, white text, and the mode-appropriate border, with narrowly scoped priority on this one chip only.
- The component markup confirms the chip itself carries `storefront-card-service-duration` and the conflicting utility is `bg-secondary/30`. No JSX, text, dimensions, layout, service data, booking behavior, calendar, light mode, or platform homepage changes are included.
- Do not rerun accessibility tests, per the user's explicit instruction. Build the Preview and request a visual retest of this exact chip; build success alone is not visual acceptance.


### 2026-12-31 — customer appointment management dark-mode fixes (reported issues 1–3)

- Scope: only elements inside `[data-customer-appointment-manager="true"]` on the customer appointment-management page; no seller dashboard/calendar, storefront homepage, booking flow, or light-mode changes.
- BTime wordmark: increase contrast using a light-blue label surface and bright text in dark mode; white text/outlined label in dark + high contrast.
- Rescheduling calendar: replace the fixed white canvas with a dark navy surface; explicitly distinguish month navigation, available dates, disabled dates, hover and selected date. Selected date uses a bright surface with dark text for legibility.
- Cancellation confirmation: use a dark red warning panel with white explanatory text; give the destructive confirm action a clear red surface and the “keep appointment” action a distinct dark-blue surface with a light border and white text. High-contrast mode strengthens panel and button borders.
- No JSX, copy, appointment state transitions, API calls, or cancellation/rescheduling behavior changed. No accessibility tests were run, as requested.

### 2026-12-31 — customer appointment page hierarchy and neutral cancel action

- Reworked the active customer appointment-management view so the booked appointment summary remains the primary content. The rescheduling calendar and available time slots are now collapsed by default and appear only after the customer explicitly selects “Change appointment time”; the control exposes its expanded state and is associated with the rescheduling panel.
- Placed the two customer actions together beneath the appointment details. The initial cancel action is neutral navy in dark appearance (and retains the existing light-mode treatment), rather than using a red warning treatment before the customer has chosen to cancel. The red warning remains reserved for the explicit cancellation-confirmation step.
- Kept appointment data, availability fetching, update/cancel API requests, and status transitions unchanged. The rescheduling panel is closed after a successful time change. No seller dashboard, business calendar, booking flow, or storefront homepage changes.
- Accessibility smoke tests were not run, per the user's earlier instruction. A fresh Preview visual review and a build/type check are still required; source changes alone do not establish visual acceptance.

### 2026-12-31 — feedback toast dark-mode contrast and cancel/reschedule mutual exclusion

- Corrected the shared `.btime-feedback-toast` component styling for dark appearance across the application. Error toasts now use a dark burgundy surface with light text and a red status symbol; success toasts use a dark green surface with light text and a green status symbol. Dark + high contrast uses a deep navy surface, white text, and a strong white border while preserving distinct error/success symbols. The existing light-mode and light-only high-contrast rules remain unchanged.
- On the customer appointment-management page, selecting “Cancel appointment” now closes the rescheduling calendar, clears any partially selected date/time, and then opens the cancellation confirmation. This prevents the calendar and cancellation flow from competing on screen. Choosing “Keep appointment” dismisses the confirmation without reopening the calendar.
- Appointment toast cases on this page: success after a successful reschedule; error if the appointment link/data is unavailable; error if the selected slot was taken; error if the service is no longer available; error if the appointment has no valid linked service; error if online rescheduling is disabled; and a general error for failed update/cancel requests or request failures. Month availability failures and empty-day availability are currently inline calendar messages, not toast popups. Cancellation success is reflected by the refreshed cancelled-appointment state rather than a success toast.
- No API contract, booking/cancellation rules, database behavior, seller dashboard, or production deployment was changed. Accessibility smoke tests were not run, per the user's earlier instruction. Build and Preview visual verification remain required.

### 2026-12-31 — customer storefront booking calendar contrast audit

- Added a dedicated marker to the booking calendar used inside the customer storefront's appointment dialog (separate from the customer appointment-management calendar and the seller dashboard calendar).
- In dark mode, available dates and time slots now use a distinct navy surface with light text and visible borders; selected dates/times use a light-blue surface with dark text; unavailable dates remain muted but readable instead of inheriting the component's 30% disabled opacity. Dark + high contrast strengthens borders and preserves the same clear selected/unavailable distinction.
- The change is scoped to the public customer storefront booking dialog. It does not alter availability, slot selection, booking behavior, or light-mode styles. The service-duration chip fix remains in place.
- Source audit found many repeated storefront selectors with differing declarations across responsive layouts, themes, legacy profiles, and later accessibility layers. No exact duplicate CSS rule blocks were found in the current stylesheet; those layered rules were not deleted merely because selectors recur. No broad CSS cleanup was performed without proof that a rule is redundant.


### 2026-12-31 — seller management dashboard contrast coverage

- Scope: the private seller management workspace at `/manage/[token]`, including the seller calendar and timeline, product/service list and editor dialog, opening-hours editor, business details/settings, design settings, and the public customer-link share card. This is separate from the customer-facing storefront and the customer appointment-management page.
- Added a dedicated `data-seller-public-link-card` marker to the expandable public-link/share card. The existing `.seller-dashboard-panel` boundary is used to scope the shared management-panel contrast rules.
- Dark appearance now removes the seller workspace's light gradient canvas and the light gradients on its header, public-link card, onboarding card, and tab navigation. These surfaces use the BTime dark palette. The public URL input is explicitly dark with light text and a visible border.
- Inside seller management panels, fixed white/gray cards, fields, text, borders, and timeline/status surfaces receive dark counterparts. Blue, green, and violet status surfaces retain distinguishable dark hues with readable text. Disabled controls receive a stronger opacity so their labels remain legible.
- Dark + high contrast strengthens panel and control borders and uses the deep navy/white palette. Light + high contrast forces seller panel surfaces to white, text to black, and borders to black, including colored status/card surfaces.
- The rules are scoped to `.brand-root[data-seller-dashboard="true"]`; they do not target the customer storefront, customer appointment manager, platform homepage, or business/admin pages outside the seller workspace. No product/service data, opening-hour values, calendar operations, share/copy behavior, or backend logic changed.
- Static source inspection identified fixed white/gray surfaces and gray text in ProductsPanel, HoursPanel, BusinessPanel, DesignPanel, CalendarPanel, and CalendarTimeline. This is source-level coverage, not a claim of browser visual acceptance. Build/type validation and a manual Preview review at mobile/desktop sizes in light, dark, and both high-contrast combinations remain required. Per the user's instruction, do not rerun the accessibility smoke test.
- PR #173 remains unmerged; no Production deployment was performed.

### 2026-12-31 — Align canonical Git legal titles with the reviewed Registry titles

- Following the user's confirmation of the exact Hebrew, English, and Russian displayed titles, updated only the H1 heading in all nine canonical Markdown documents under `docs/legal/2026-12-29/{he,en,ru}/`.
- The nine Git headings now match the Registry titles supplied by the user. Document bodies, update-date lines, numbering, and legal wording were not changed.
- This was a Git-branch-only change. No Registry write, sync, version change, publication, merge, or Production deployment was performed.
- The earlier comparison entries above are historical snapshots from before this title-only alignment.
