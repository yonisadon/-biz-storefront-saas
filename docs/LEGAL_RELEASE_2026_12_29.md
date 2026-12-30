# BTime — Legal documents release 2026-12-29

Source: user-approved Hebrew text dated 29.12.2026. Preserve exact wording; English and Russian translations must be reviewed against this source before publication.

Status: implementation in progress; no production deployment or merge authorized.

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
