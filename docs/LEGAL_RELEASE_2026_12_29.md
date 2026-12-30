# BTime — Legal documents and platform localization release 2026-12-30

**Branch:** `legal-documents-git-source`  
**Pull request:** [#170](https://github.com/yonisadon/-biz-storefront-saas/pull/170)  
**Status:** Open draft; not merged. No deployment or automated production Registry write has been performed by this work.

## Scope

- Platform-owned Terms of Use, Privacy Policy and Accessibility Statement.
- Hebrew, English and Russian content.
- Preserve the existing legal API, registration consent capture, and business-specific legal additions.
- Keep the same accessibility toolbar across platform and storefront pages; do not introduce a second implementation.
- Respect platform default language, account/browser language choice, and each business's independent storefront default.

## Source files and publication intent

The canonical, reviewed source files are:

`docs/legal/2026-12-29/{he,en,ru}/{terms,privacy,accessibility}.md`

They contain all nine document/language combinations. The English and Russian translations were approved by the user for this release. All three languages are intended to be published together under release version `2026-12-30`.

## Implementation

- Added `backend/scripts/sync-legal-documents.ts` and `npm run sync:legal-documents`.
- The sync reads the nine Markdown files and transforms them into the existing Registry JSON shape. It updates only the existing central `legal_documents` record; it does not run migrations or touch tenant databases.
- The write is transactional, locks the existing Registry row, preserves the Registry's current `defaultLanguage`, writes all nine title/body pairs, sets the three publication flags, and updates the shared release version and `updated_at`.
- The script refuses to create a missing Registry record, publish incomplete language sets, or reuse a release version when document text changed.
- `npm run sync:legal-documents:check` validates all nine source files without connecting to a database and is included in Backend build CI.
- The existing Super Admin editor remains available. Registry-only wording changes must be reconciled into Git before any later sync; otherwise the next sync will replace them.
- Registration continues to record the actual legal language and version returned by the legal resolver, rather than assuming the requested interface language was served.
- Business-authored legal additions remain separate and are not represented as automatically translated.

## Platform default-language correction

A production read-only check found `marketing_page.defaultLanguage = "en"`, but the existing `PlatformLanguageProvider` initialized every new visitor in Hebrew and automatically persisted that Hebrew value as though the visitor had selected it. That prevented the admin-selected platform default from taking effect.

PR #170 now:
- Uses the admin-selected platform default for a visitor with no explicit browser choice.
- Keeps an explicit browser choice above the platform default.
- Retains legacy English/Russian choices; does not treat legacy Hebrew values written automatically by the old provider as explicit choices.
- Keeps an authenticated account's `preferred_language` above the platform default.
- Keeps Super Admin UI in Hebrew and leaves the separate business storefront language provider and business defaults untouched.
- Updates the Super Admin explanatory text to describe this precedence.

## Production read-only verification — 2026-12-30

The following checks were performed against the currently deployed production backend. They were read-only; no Registry data was changed.

- `marketing_page` reports `defaultLanguage = "en"` and `updated_at = 2026-12-30T11:24:23.738Z`.
- The public legal API returns complete documents in Hebrew, English and Russian. All three resolve to their requested languages and report the same live version: `2026-12-29-sms-v1`.
- A field-by-field comparison of all nine live Registry documents against the reviewed Git release at commit `ee594c5c04b14c773b72785f65b5e0e9316978cb` found title and body differences in **all 9 of 9** combinations.
- Therefore, the live legal documents are available and published, but they are **not yet verified as matching the Git source**. The live version is also not the intended release version `2026-12-30`. This must be reconciled before the legal release can be considered complete.
- No automated sync, direct database write, migration, merge, or production deployment was performed by this work.

## Accessibility and route coverage

- The existing global platform accessibility toolbar remains in the platform root layout.
- The existing storefront accessibility toolbar is used on the storefront legal page.
- The middleware host marker prevents duplicate toolbars on custom business domains.
- Platform accessibility smoke tests cover the existing platform routes and direct legal anchors at mobile and desktop sizes.
- A live storefront legal-page runtime check still requires a reachable business API and a real business slug; the platform-only smoke test does not prove that route.

## Validation and release gates

All CI jobs passed on the latest code commit `a92d42be34d7ab1cf8b952148d27aa15bae4e24f`; subsequent commits updated documentation only.

- Backend build, audit, legal-source dry run and unit tests: **passed** (run `52746928809`; Backend job in Validate run `52746928852`).
- Web lint/build: **passed** (run `52746928892`; Web job in Validate run `52746928852`).
- Platform account accessibility axe scan and mandatory toolbar checks: **passed** (run `52746928804`).
- Platform Registry migration smoke test: **passed** (run `52746928816`).
- Tenant Web Push migration smoke test: **passed** (run `52746928864`).
- CRM PostgreSQL integration: **passed** (run `52746928945`).
- Confirm the storefront legal-page toolbar in a reachable Preview/business environment; the platform-only smoke test does not prove that route.
- Reconcile the nine live Registry documents with the Git source and confirm release version `2026-12-30` before calling the legal release complete.
- Review the combined state of PR #169 and PR #170 before any merge decision.

**Release safety:** PR #170 remains open and draft. No merge, production deployment, automated Registry write, or tenant-data change has been performed.
