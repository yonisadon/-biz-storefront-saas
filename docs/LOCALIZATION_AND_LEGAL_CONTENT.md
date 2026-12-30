# BTime localization and legal content

**Status:** implementation notes for PR #121  
**Last reviewed:** 2026-12-30  
**Supported interface languages:** Hebrew (`he`), English (`en`), Russian (`ru`)

## Scope of this release

This work completes the current three-language scope without expanding the Super Admin product scope.

Included:
- BTime-owned public website UI and its administrator-published marketing content.
- Account registration, login, verification, password reset, and account-facing messages.
- Seller management UI and its BTime-owned interface text.
- Customer storefront UI text, booking/waitlist flows, accessibility controls, and localized customer-facing errors.
- The three BTime legal documents: Terms of Use, Privacy Policy, and Accessibility Statement.

The Super Admin interface itself remains Hebrew-only. In the Super Admin content area, the supported language-managed content is limited to:
1. The three BTime legal documents.
2. The text published on the central BTime customer-facing marketing website.

Other Super Admin content and message workflows are outside this release and must not be changed as part of this localization work.

## Language ownership and selection

### BTime public website, account and seller management

- `PlatformLanguageProvider` owns the BTime platform language.
- The supported values are `he`, `en`, and `ru`.
- The Super Admin-selected `marketing_page.defaultLanguage` is the initial platform language for a visitor who has no explicit browser-language choice or saved account preference.
- A visitor's explicit language choice takes precedence over the platform default and is stored separately from the default. Legacy English/Russian browser choices are retained; legacy Hebrew values written automatically by the previous provider are not treated as explicit choices.
- In authenticated account areas, the account's `preferred_language` is loaded and saved separately through the existing account API and takes precedence over the platform default.
- The Super Admin routes intentionally display Hebrew.

### Customer business storefront

- `StorefrontLanguageProvider` and `storefrontI18n` own the customer-facing storefront language.
- The business default language is used unless the visitor chooses another supported language.
- A visitor's choice is stored per business slug, separately from the BTime platform language.
- BTime-owned storefront UI strings are translated. Business-authored names, descriptions, product/service content, and other business data are not automatically translated or rewritten.

## Central BTime marketing content

The Super Admin can author the central marketing page content in the existing `marketing_page` record.

- The administrator-selected `defaultLanguage` is the platform's initial language when a visitor has no explicit language preference; it is also the fallback source for individual content fields.
- English and Russian translations are manually authored in the existing `translations` object.
- A visitor's explicit language choice takes precedence. When the requested language has no text for a field, that field falls back to the administrator-selected default language.
- No automatic translation service or translation API is used.
- The marketing page loads marketing content and contact details independently. A failure in one request must not discard a successful result from the other.
- If the marketing content API is unavailable, the built-in hero copy uses the current UI language rather than leaking Hebrew fallback text into an English or Russian page.

The Super Admin UI displays a note explaining that missing marketing fields use the configured default language. Translation completeness remains an administrator content responsibility.

## Customer reviews and legal wording

The customer-review feature adds user-submitted ratings, optional display names, review text, and review reports. Reviews are public unless hidden by the business owner; they are not verified against appointments or purchases. Review and report records are stored separately from CRM inquiries and appointments and are not included in CRM/appointment retention cleanup. The tenant migration and the public/business review routes are maintained separately from the platform legal-content Registry.

Before enabling customer reviews in production, update the Privacy Policy and Terms of Use in Hebrew, English, and Russian. A proposed translated addition is maintained in `docs/LEGAL_POLICY_REVIEW_UPDATES_HE_EN_RU.md`. It is a draft for legal review and must be copied into the existing platform legal editor, reviewed, versioned, and published by the Super Admin. This code change does not write to or publish the live Registry legal documents.

## BTime legal documents

The canonical, reviewable source for the three platform-owned documents is now the version-controlled Markdown set under `docs/legal/2026-12-29/{he,en,ru}/`. The runtime API still reads the existing central Registry `platform_content` JSON record with content key `legal_documents`; the checked-in documents are synchronized to that record using `cd backend && npm run sync:legal-documents`. This keeps the current runtime and consent flow intact while making Git the source of truth for legal wording. The sync command requires `SUPERADMIN_DATABASE_URL` and updates only the `legal_documents` content key; it does not run a schema migration or touch tenant databases. It preserves the Registry's current `defaultLanguage`, updates the shared release version for he/en/ru, and publishes all three languages together only after all nine document title/body pairs validate. The English and Russian translations for the 2026-12-30 release have been approved by the user. `BTIME_LEGAL_VERSION` can override the default date-based release version.

The existing Super Admin legal editor is retained for review and publication controls. Any wording changed in that editor must also be committed to the canonical Markdown files; otherwise the next Git-to-Registry sync will overwrite the Registry edit. Do not treat Registry-only edits as the source of truth.

The three platform-owned documents are stored in the existing central `platform_content` JSON record with content key `legal_documents` after synchronization.

Document keys:
- `terms_of_use`
- `privacy_policy`
- `accessibility_statement`

Each language stores a title and body for every document. One shared release version is used across the three languages; publication flags are independent per language.

### Publication rules

- The existing Registry `defaultLanguage` is preserved by Git sync and must remain published.
- The existing Super Admin editor continues to support independent language publication when editing manually.
- The Git sync publishes all three languages as one approved release; it requires all three document titles and bodies in every language to be non-empty.
- Editing an English or Russian document through the existing editor returns that language to draft without unpublishing the other translated language.
- Changing the shared release version through the existing editor returns English and Russian to draft so the translations can be reviewed against the new release; the Git sync instead publishes all three languages together because the translations are approved for this release.
- The backend rejects a changed document when its shared version has not changed.
- The backend never returns a partial set of legal documents.

### Language resolution

The backend resolver uses this order:
1. The visitor's requested language, if that language has a complete published set.
2. The configured default language, if complete and published.
3. Hebrew, if complete and published.
4. Another complete published language.
5. If no complete language is published, return an unavailable result.

The actual language returned by the resolver is used when recording the legal language/version accepted during account registration. The selected account interface language remains a separate preference.

### Where the documents appear

- `/platform-legal` displays the published BTime legal documents and their stored titles.
- Registration loads the currently published document set before enabling the legal acceptance checkbox.
- Business storefront legal pages display the published BTime base documents and their stored titles.
- The seller's Website Documents panel displays the current published BTime base as read-only.
- Business-specific additions remain separate in `config.legal[doc].custom_text`. They are displayed as submitted and are not automatically translated.
- The storefront language notice explains that a published translation is used when available and that a fallback language may be shown otherwise.

No database migration is required for independent publication: the existing JSON schema already contains per-language document content and publication flags.

## Error handling and loading states

### Platform/account flows

- Account registration distinguishes a legal-document request failure from a successful response in which no complete published legal language is available.
- The legal-document request has a 15-second timeout and is cancelled when the component is unmounted or the selected language changes.
- The registration checkbox remains disabled until a complete published legal document set and version are loaded.
- The public legal page distinguishes a backend/load failure from the case where no complete legal language is published. Both messages are localized.
- The public legal page exposes the language switcher, so the visitor can change language without returning to the marketing page.
- When a fallback language is served, the public legal page and seller legal panel identify the actual language shown.

### Shared legal-document client

- `fetchPlatformLegalDocuments` caches the in-flight/result promise per language for the current page session.
- Failed requests are removed from the cache so a later retry can succeed.
- Requests are bounded by a 15-second timeout.

### Seller management and customer storefront

- Seller API errors are normalized through `manageApi` and the platform translation dictionary; UI-specific flows provide localized messages for their known validation and conflict cases.
- Customer order, appointment and waiting-list errors are mapped to storefront translation keys instead of exposing backend technical messages.
- Push permission, capability, provider, and timeout states use the storefront's localized message keys.
- Seller PWA installation feedback uses platform-language messages; customer PWA installation feedback uses storefront-language messages.
- The platform and storefront translation dictionaries are separate so customer language choices do not overwrite seller/account language preferences.

## Code and documentation cleanup in this release

- Removed the old shared three-language legal publication control from the Super Admin legal editor and replaced it with independent English and Russian publication controls.
- Removed the obsolete Hebrew-only explanation from the seller legal panel and updated it to describe multilingual publication and fallback behavior.
- Updated the storefront legal language notice; it no longer claims that the BTime legal base is always Hebrew.
- Business storefront legal headings now use the title stored with the published BTime document, with the existing localized heading as a safe fallback.
- Central marketing API failure no longer causes a Hebrew-only hero fallback on an English or Russian page.
- Legal-document backend failures now have explicit localized loading/error states and bounded requests.
- Removed two unused legacy gallery components that contained Hebrew-only accessibility labels; the active storefront gallery remains the localized `StorefrontGallery`.
- Updated `database-migrations/README.md` so its publication description matches the current independent-language behavior.

No changes in this release are intended for:
- Business-authored product/service/about content or other tenant data translation.
- Admin-authored platform broadcast messages, email language policy, or unrelated Super Admin sections.
- Customer notification preferences or seller notification preferences.
- Appointment, CRM, waitlist, calendar, provisioning, tenant isolation, or deletion logic.
- Business-specific PWA icons/manifests; the root BTime icon work remains isolated from business storefront and seller-management icons.

## Verification checklist

Before merging PR #121, verify:

- [ ] TypeScript/build and lint pass.
- [ ] Platform legal localization tests pass, including requested-language resolution and complete-set fallback.
- [ ] Marketing localization tests pass, including requested translation and configured-default fallback.
- [ ] Platform account integration tests pass for Hebrew, English, Russian legal resolution and registration consent language/version.
- [ ] Hebrew, English and Russian are selectable on the central BTime website.
- [ ] The central marketing page displays manually authored content in the selected language; missing fields use the configured default language.
- [ ] The three BTime legal documents display their stored titles and bodies in the selected published language.
- [ ] If a translation is not published, the legal page identifies that a fallback version is being shown.
- [ ] A legal-document backend failure produces a localized error instead of an indefinite loading state.
- [ ] Registration cannot proceed until a complete published legal document set is loaded and accepted.
- [ ] Seller management uses the account/platform language; changing the customer storefront language does not change it.
- [ ] Customer storefront UI and booking/waitlist errors use the selected storefront language.
- [ ] Business-authored content and business-specific legal additions remain unchanged.
- [ ] Root BTime icon changes do not alter business or seller-management icons/manifests.

The automated checks cannot verify the actual translations currently saved in the production Registry database or replace a final browser review of the deployed Preview. Confirm the saved English/Russian document publication flags and central marketing translations in the Super Admin content screen before promoting the PR.

## Site-wide legal entry points and accessibility — 2026-12-30

- Platform legal documents are linked from the public platform footer, registration acceptance, and account navigation. Direct document anchors remain supported.
- Business storefront legal documents are available at `/biz/[slug]/legal`; legacy per-document URLs redirect to the corresponding section.
- The existing global accessibility toolbar remains mounted through the platform root layout on platform pages, including `/platform-legal`. Storefront routes intentionally suppress the platform toolbar and use the existing storefront toolbar. This also covers custom-domain rewrites: the root layout uses the middleware-provided `x-original-host` request header to avoid rendering a duplicate platform toolbar when the browser URL remains at the custom domain root. The storefront legal page now includes that same toolbar as well; no separate toolbar implementation is introduced.
- The platform accessibility smoke test checks toolbar presence on every platform route at mobile and desktop viewport sizes, including direct legal-document anchors.
- Storefront legal-page toolbar presence must also be checked in an environment with the business API available; the platform-only smoke test does not establish that runtime behavior.

### Git sync validation and release values — 2026-12-30

- Git source files are Markdown; they are transformed into the Registry's existing nested JSON structure at sync time. They are not expected to be byte-for-byte identical to the JSON column.
- The Registry sync preserves `defaultLanguage`, writes the same release version to `version.he/en/ru`, sets `published.he/en/ru` to true, writes all nine title/body pairs, and updates the row timestamp.
- The sync is transactional, requires the existing `legal_documents` row, and refuses to reuse the previous version when document text changed.
- `npm run sync:legal-documents:check` validates all nine Git files without connecting to Registry. It is included in Backend build CI.
- Current release version: `2026-12-30`. No production Registry write or merge has been performed.

### Production read-only verification — 2026-12-30

- The production `marketing_page` record currently reports `defaultLanguage: "en"`. The platform language provider previously initialized new visitors to Hebrew and persisted that fallback as if it were a visitor choice; PR #170 now applies the configured platform default only when no explicit browser/account preference exists.
- The production legal API currently serves complete Hebrew, English and Russian document sets, all at live version `2026-12-29-sms-v1`.
- A read-only comparison against the reviewed Git release at commit `ee594c5c04b14c773b72785f65b5e0e9316978cb` found title/body differences in all nine Registry document/language combinations. The live content is therefore published but not yet synchronized with the canonical Git source; the intended release version is `2026-12-30`.
- No production Registry write or automated sync was performed. Reconcile the nine records before considering the legal release complete.
