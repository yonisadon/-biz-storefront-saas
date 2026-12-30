# BTime — Legal documents release 2026-12-29

Source: user-approved Hebrew text dated 29.12.2026. Preserve exact wording; English and Russian translations must be reviewed against this source before publication.

Status: implementation changes committed to the feature branch; automated validation is running. No production deployment or merge authorized.

## Scope
- Platform-owned terms of use, privacy policy and accessibility statement.
- Language selection must follow the existing platform or storefront language context, including consent version and actual displayed language.
- Retain the existing Super Admin editor for now; document the new source of truth and avoid silently presenting edits as published if Git is authoritative.
- Do not change business-authored content.

## Mandatory cross-site rule — 2026-12-30

The accessibility toolbar is mandatory on every page, including legal-document pages and all entry points to them. Legal documents must be accessible from every existing link/entry point, not only the platform homepage. Preserve the existing toolbar and its settings; do not introduce a separate legal-page toolbar or duplicate it.

- Cover platform, account, registration, management, storefront and business legal pages, including direct links and document anchors.
- Preserve the correct platform/storefront language context, including Hebrew, English and Russian, and the existing return navigation.
- Platform legal documents must be available from all existing legal links; preserve business-specific additions separately.
- Verify the toolbar is present and usable on every page, including legal pages, on mobile and desktop; check keyboard navigation, language switching and direct links.
- Do not merge or deploy to production before review. Record test results and any outstanding gaps here.

## Completed implementation work — 2026-12-30

- Added the English and Russian translations for the Terms of Use and Privacy Policy. The Accessibility Statement already exists in Hebrew, English and Russian.
- Preserved the explicit operational appointment-SMS disclosures previously added by migration 015 in the version-controlled Privacy Policy and Terms of Use for all three languages, so the Git-to-Registry sync does not drop those notices.
- Added `backend/scripts/sync-legal-documents.ts` and the `npm run sync:legal-documents` command. It reads the version-controlled Markdown documents and updates only the central Registry `legal_documents` record. It does not run migrations or touch tenant databases.
- The sync command publishes the Hebrew baseline and leaves English and Russian as drafts. Translations must be reviewed before they are published. The existing Super Admin editor is retained for publication/review; wording changed there must also be committed back to the Markdown source before the next sync.
- Added the existing storefront accessibility toolbar to the storefront legal page, retaining the same toolbar implementation and settings.
- Prevented duplicate toolbars on custom business domains by using the middleware-provided host marker to suppress the platform toolbar when a storefront toolbar is rendered.
- Expanded the platform accessibility smoke test to assert that the toolbar is present on all tested platform routes, including direct legal-document links, at mobile and desktop widths.
- Updated `docs/LOCALIZATION_AND_LEGAL_CONTENT.md` with the Git source-of-truth and synchronization workflow.

## Validation and remaining release gates

- Backend build, audit, TypeScript build and unit tests: **passed** on the latest PR head (run #52723034162).
- Platform accessibility browser workflow: **passed** on the latest PR head (run #52723034165); axe scan and mandatory toolbar-presence assertion passed on all 13 platform routes at mobile and desktop viewport sizes.
- Web lint/build, full validation, CRM PostgreSQL integration, platform Registry migration smoke test, and tenant Push migration smoke test: **all passed** on the latest PR head (runs #52723034172, #52723034164, #52723034184, #52723034170 and #52723034225).
- The storefront legal-page toolbar still requires a runtime check against a reachable business API/business slug; the platform-only smoke test does not cover that route.
- Run `cd backend && npm run sync:legal-documents:check` to validate all nine source files without connecting to a database. The backend build workflow now runs this check.
- The write command `cd backend && npm run sync:legal-documents` preserves the existing `defaultLanguage`, updates all document fields, the shared version, publication flags and `updated_at` in one Registry transaction. It refuses to create a missing legal record or reuse an unchanged release version when document text changed. This write command has **not** been run against production.
- Review the English and Russian legal translations against the Hebrew source and applicable law before enabling their publication flags.
- Confirm the deployed Registry document set and actual consent version/language returned by the API before release.
- No merge, production deployment, Registry write, or tenant-data change has been performed in this work.


## Registry sync behavior reviewed — 2026-12-30

- The Git source remains Markdown in `docs/legal/2026-12-29/{he,en,ru}/`; it is intentionally not stored as a prebuilt JSON copy of the Registry record.
- The sync parser converts the nine files into the existing `documents[documentKey][language] = { title, body }` structure.
- The sync preserves the Registry's current `defaultLanguage`; it does not force Hebrew and does not change platform/business/customer language selection logic.
- The sync writes the shared `version` for he/en/ru, all three `published` flags, all nine title/body pairs, and Registry `updated_at`. It does not alter business-specific legal additions.
- The approved English/Russian translations are published in the same release as Hebrew. All three languages must have all three document titles and bodies.
- The sync is transactional and locks the existing Registry row. It refuses to create a missing row. A content change requires a new shared release version.
- `npm run sync:legal-documents:check` is a database-free dry run and is part of Backend build CI. It validates that all nine source files exist and contain a title and body.
- No production Registry write has been performed. The Super Admin screen can still be used for a manual save if the user prefers not to run the script; the shared release version should be `2026-12-30` for this content set, unless a later legal edit requires a new release.
