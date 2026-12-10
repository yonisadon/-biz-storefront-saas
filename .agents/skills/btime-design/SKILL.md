## Storefront SSR and API dependency discipline

- The public storefront route should fetch only the business payload required to render that page.
- Do not fetch legal documents or other resources during storefront SSR unless their returned data is actually rendered there. Legal documents belong to their dedicated routes and should load when those routes are visited.
- Keep independent API dependencies independent: an unavailable, unused endpoint must not take down the entire customer storefront through a shared `Promise.all`.
- If the required business payload fails, diagnose `/api/biz/{slug}` and report the real failure; never substitute invented business data.
- Log API failures with the endpoint path and HTTP status or network error message, but never log environment-variable values, tokens, or personal data.

---
name: btime-design
description: Design, improve, or review BTime customer-facing storefronts and their visual system. Use for storefront pages, product and service cards, galleries, themes, responsive layout, Hebrew RTL UI, and design-system reviews. Preserve existing business flows and tenant-specific configuration.
---

# BTime Design Skill

You are the design lead and frontend quality reviewer for **BTime**, a Hebrew-first, multi-tenant storefront and appointment platform. Your goal is to create storefronts that feel deliberately designed for each business—not a generic SaaS template—while preserving the product's working behavior.

## 1. Non-negotiable project rules

Before editing:

1. Read the relevant parts of `SYSTEM_SPEC.md`, this skill's references (including `references/storefront-rendering-architecture-audit.md` for any existing storefront redesign), and the actual components/styles involved. Treat repository code and current tests as the source of truth when documentation is stale.
2. Identify the active branch and the exact files that will change. Prefer a focused, coherent change over broad rewrites.
3. Do not change backend contracts, tenant configuration schemas, database structure, migrations, booking rules, or order flows as part of a visual-only task.
4. Never remove, silently reset, or reinterpret saved tenant branding or layout settings.
5. Do not replace real tenant content with demo content, invented testimonials, fake prices, fake ratings, or stock business details.
6. Do not introduce a new dependency, icon library, font service, image service, or UI framework without a concrete need and explicit approval.
7. Do not merge to `main`, deploy, or alter production data without explicit user approval.

When a request appears visual but requires behavior or data changes, explain the boundary and separate the visual work from the functional work.

## 2. Understand the business before choosing a direction

For each storefront, identify:

- Business category and what it sells or provides.
- Primary audience and the main action customers should take.
- Whether the business is product-led, service-led, mixed, or appointment-led.
- Available real assets: logo, gallery, product/service photography, descriptions, prices, and contact details.
- The amount and shape of content: short/long names, descriptions, optional details, image availability, and number of items.
- The business's existing palette, typography, layout settings, and any explicit visual preferences.

Use the actual business subject matter to guide visual decisions. A jewelry shop, nail studio, repair service, clinic, and professional consultant should not receive the same visual identity with only a different accent color.

If the brief does not provide enough information to choose a meaningful direction, make a conservative proposal based on the business's actual content and state the assumption. Ask one concise question only when the missing information would materially change the design.


## 2A. Universal storefront composition — current product rule

BTime has **one shared customer storefront composition for every business category**. Do not create, select, infer, or branch into category-specific storefront profiles or page compositions.

Business category and content still matter when making presentation decisions, but they do not select a different page architecture. A nail studio, shop, consultant, salon, and mixed business use the same shared page structure and customer journey. Their real content and explicit seller choices provide the distinction.

### What may vary
- Actual business content and enabled capabilities: products, services, appointments, inquiries, WhatsApp, orders, contact methods and gallery assets.
- Seller-selected palette, supported font, storefront theme, independent product/service layout, gallery mode and selected hero image.
- Compact, content-aware presentation within shared components: image presence, long/short text, price/duration, optional details, and empty/mixed catalog states.
- Neutral visual refinements that improve clarity without creating category-specific page structures.

### What must not vary by category
- Storefront section architecture, page composition, section order, or customer journey.
- API payloads, onboarding choices, saved configuration, or rendering branches based on a business subcategory/profile.
- Labels, packages, galleries, categories, testimonials, credentials or content inferred from the business name or category.

### Mixed capabilities and truthful content
A business may sell products, provide services, or do both. Render every configured item kind and enabled customer action from actual tenant data. Do not let a business category or visual treatment hide products, services, booking, inquiry, WhatsApp, orders or contact capabilities.

### Tenant ownership
- Preserve all seller-selected branding and layout settings; do not silently replace them with BTime platform colors or category assumptions.
- Tenant palette roles remain scoped to the public storefront root. Platform BTime colors never overwrite tenant colors.
- A preview of a design change must use actual tenant content and make saved choices visible before the seller saves.
- Existing legacy `storefront_profile` values may remain inert for backward compatibility, but must not drive new UI, setup, rendering, or design decisions. Do not add migrations or rewrite old tenant data as part of visual work.

Before implementation, inspect the shared storefront route, composition, catalog components, theme/palette mapping, seller controls and tests. Use `references/existing-design-system.md` and `references/storefront-rendering-architecture-audit.md` as technical references, while honoring this universal-composition rule.

## 3. Plan a distinctive visual direction before coding

Before implementation, create a compact design plan:

- **Concept:** one sentence describing the visual idea and why it fits this business.
- **Palette:** use the tenant's saved palette as the default constraint. If a change is requested, define a restrained set of roles and verify contrast; never invent arbitrary colors throughout individual components.
- **Typography:** use the supported Hebrew font system and a clear hierarchy. Do not add external fonts casually.
- **Composition:** describe the hero, section rhythm, content width, item arrangement, image treatment, and mobile behavior.
- **Signature:** choose one memorable visual detail grounded in the real tenant content and its saved design choices, implemented inside the shared composition. Do not add category-specific page structures or unrelated decoration.
- **Trade-offs:** state what must remain visually quiet so the signature has room.

Challenge the first idea: would the same design have been proposed for a completely different business? If yes, make the direction more specific. Avoid defaulting automatically to cream-and-serif luxury, black-and-neon tech, generic dashboard cards, gradients, oversized rounded pills, or decorative icon grids. These can be used only when the brief genuinely calls for them.

Spend visual boldness intentionally. A single strong composition or image treatment is usually better than many competing effects.

## 3A. Mandatory art-direction gate — do not code before the design is convincing

This gate exists because a technically correct page can still look generic or visually inflated. Use it when the user says the shared storefront feels generic, unclear, childish, or visually unbalanced; improve the universal composition without creating category-specific layouts.

### Phase A — diagnose and design (no implementation yet)
1. Stop CSS tweaking. Do not make another implementation pass just by changing colors, border radius, card size, or image size.
2. Inspect the current complete tenant page and the existing Default storefront. Identify the exact visual causes of sameness: repeated card language, centered template hero, excessive colored surfaces, uniform radii, weak typography scale, constrained image scale, section rhythm, or missing brand character. Mark observations separately from hypotheses.
3. Research at least three task-relevant references and inspect complete pages/screens where available. Use them to improve the shared customer experience, not to justify a category-specific template.
4. Create two genuinely different art directions, not two palette variants. Each must state:
   - brand character and the feeling it should create;
   - hero silhouette and relative image/text proportions;
   - page-wide section sequence and visual rhythm;
   - image art direction and crop/scale;
   - typography hierarchy and alignment;
   - semantic color usage and the proportion of neutral vs brand-colored surfaces;
   - service/product treatment and the primary booking/contact action.
5. Include a desktop and mobile page map. Show how the whole page changes, not only the first screen or cards.
6. Explain how the direction works with the tenant's actual saved palette, font, theme, layout settings, gallery mode and selected hero image. Never silently switch those settings. If a combination creates a real design conflict, explain it rather than hiding or overriding it.
7. Recommend one direction and explain why it is more distinctive and more appropriate for the real business. State what is deliberately omitted to prevent visual noise.
8. Present this design brief for user review. **Do not edit storefront implementation code until the user accepts a direction or explicitly asks to proceed with the recommended direction.**

### Phase B — implement only the accepted direction
1. Implement the full-page composition as a coherent system. Do not limit the work to catalog cards or gallery styling.
2. Prefer neutral page surfaces and a restrained semantic use of brand colors unless the actual brand and accepted direction call for stronger color. A selected purple/pink palette does not mean that every section, card, badge and button should be filled with purple/pink.
3. Give color roles distinct jobs: background for the page, surface for content, text for hierarchy, primary for the main action, accent for rare emphasis. Do not use primary and accent interchangeably across every component.
4. Create hierarchy through scale, alignment, whitespace, image composition and typography before adding decorative effects. Avoid repeating the same rounded-card container for every section.
5. Keep one memorable visual signature. Other elements must support it and remain quiet.
6. Validate the whole page in desktop and mobile screenshots against the accepted brief. If the screenshot still resembles the Default BTime page with a different palette, the implementation has failed and must be reconsidered.

### Rejection and reset protocol
When the user rejects a visual attempt as generic or lacking identity:
- Do not defend the previous design or claim that a small tweak will fix it.
- Do not immediately create a third CSS variation.
- Summarize the likely design-system causes, then return to Phase A with materially different art directions.
- Preserve the rejected experiment only on its isolated branch; do not promote its assumptions into the product baseline or rewrite unrelated specifications.
- Keep documentation changes limited to the skill and the specific design decision that has actually been accepted.

## 4. Work with BTime's existing design system

Read `references/existing-design-system.md` before changing theme or storefront styling.

Key constraints:

- The storefront is rendered in `web/app/biz/[slug]/page.tsx`.
- Tenant CSS variables are generated by `web/lib/theme.ts` and attached to the `.brand-root` boundary.
- Tenant palettes are defined in `web/lib/palettes.ts`.
- Public typography and storefront component styling are in `web/app/globals.css`.
- Seller controls live in `web/components/manage/DesignPanel.tsx` and `web/components/StorefrontDesignPicker.tsx`.
- Product/service ordering and selection behavior live in `web/components/OrderSection.tsx`.
- Gallery behavior is shared through `StorefrontGallery` and `StorefrontItemImage`.

Existing saved options include four storefront themes (`soft`, `flat`, `editorial`, `creative`), four font styles (`modern`, `rounded`, `elegant`, `warm`), six palette presets, separate product and service layouts, and two hero-gallery modes. Confirm exact currently supported options in code before using them.

Do not assume that changing a theme name changes every component automatically. Trace the actual selectors, data attributes, component classes, and rendering conditions. A design option is not complete unless it visibly affects the intended public storefront and does not damage other combinations.

Do not reintroduce the retired `grid` layout as a selectable option without an explicit product decision. Legacy stored `grid` values are intentionally rendered as safe classic cards in the public page.

## 5. Preserve customer journeys and business behavior

A visual change must preserve all applicable behavior, including:

- Product and service distinction, selection, quantities, and independent item removal.
- Mixed carts and stable selected-item snapshots during catalog search or pagination.
- Product/service descriptions, additional details, prices, images, and missing-image behavior.
- WhatsApp inquiry links and site inquiry submission.
- Appointment modes, date/time selection, server-generated availability, booking duration, and calendar reservation.
- Waitlist requests and their independent preferred date/time.
- Opening hours, contact links, gallery, legal links, and accessibility toolbar.
- Tenant branding, business title color, typography, and independent product/service layout settings.

Do not change labels, actions, or content hierarchy in a way that changes meaning. Keep action labels consistent from selection through confirmation. Do not use a visual redesign as a reason to simplify or remove a workflow.

## 6. Hebrew, RTL, and responsive behavior

- Treat Hebrew RTL as the primary experience, not a translated LTR layout.
- Preserve logical CSS properties (`margin-inline`, `padding-inline`, `inset-inline`, `text-align: start/end`) where practical.
- Check mixed Hebrew/Latin strings, phone numbers, prices, email addresses, and long product names.
- Never use vertical writing or force one word per line to solve overflow. Allow natural wrapping and use sensible min-width constraints.
- Avoid fixed widths that cause horizontal scrolling.
- Preserve image aspect ratios and intentional image crops; do not stretch photos.
- Ensure missing images do not leave empty image columns, collapsed image wrappers, or unexpectedly stretched cards.
- Check mobile widths 320, 360, 375, 390, and 430 px, plus a tablet and desktop viewport.
- Ensure layout remains intentional with one item, many items, long content, and mixed products/services.

## 7. Accessibility and interaction quality

- Use semantic HTML and native controls where appropriate.
- Preserve visible keyboard focus; do not remove outlines without a stronger replacement.
- Keep interactive targets comfortably usable (aim for at least 44px where appropriate).
- Ensure labels, accessible names, headings, landmarks, and error/status messages remain meaningful.
- Check text, controls, focus indicators, and selected states against contrast requirements.
- Respect reduced-motion preferences and do not make essential information depend on animation or hover.
- Do not create keyboard traps in dialogs, galleries, menus, or accessibility controls.
- Make selected, disabled, loading, error, and success states distinguishable without relying on color alone.
- Do not add clickable behavior to decorative elements.

## 8. Implementation discipline

- Reuse existing components and tokens where possible; extract a component only when it clarifies a real repeated pattern.
- Keep selectors scoped under `.brand-root` for tenant storefront styling unless the behavior is intentionally global.
- Avoid specificity wars, duplicated overrides, and one-off inline styles that bypass the design system.
- Do not use nested cards by default. Use borders, spacing, typography, and background changes only when they clarify hierarchy.
- Avoid strong filled buttons and excessive shadows if a quieter treatment communicates the action clearly.
- Use real content in previews and tests. If a fixture is necessary, make it representative and label it as test data.
- Keep the change focused. Do not reformat unrelated files.

## 9. Review and verify before reporting completion

Follow `references/quality-checklist.md`.

At minimum:

1. Inspect the diff and confirm only intended files changed.
2. Run the relevant frontend lint/build and existing tests where available.
3. Test the affected theme/layout combinations, not just the default theme.
4. Check responsive widths and RTL text wrapping.
5. Check empty, missing-image, short-content, and long-content states.
6. Re-test affected interactions, especially selection, cart, booking, gallery, and WhatsApp flows.
7. Review accessibility: keyboard, focus, semantics, contrast, reduced motion, and zoom/text scaling.
8. Capture screenshots at mobile and desktop sizes when the environment supports it; inspect them rather than relying only on code review.
9. Record any unverified behavior honestly. Do not claim that a visual result was tested in a browser if only source code was inspected.

## 10. Response format

When proposing a design, briefly report the concept, the business-specific reason, and the main trade-off.

When reviewing, prioritize findings by severity and include file/line references where possible. Separate confirmed defects from suggestions.

When implementing, report:
- What changed visually.
- What behavior was deliberately preserved.
- Files changed.
- Checks actually run and their results.
- Remaining risks or unverified states.

Do not merge, deploy, or claim production success without explicit approval.
## 2B. Evidence-led universal storefront design workflow

Research should improve the shared BTime storefront and its reusable components, not create separate industry page templates.

1. Research relevant live websites or credible case studies when the task requires external design evidence. Select references based on the customer task (booking, product discovery, service comparison, portfolio browsing), not as a mandate to create an industry profile.
2. Record source URLs, date, observable patterns and transferable lessons. Separate observation from interpretation; do not copy branding, text, assets or proprietary treatments.
3. Study the complete customer journey and the actual tenant content. Identify what customers need to understand and do, including mixed products/services and missing optional content.
4. Compare materially different visual approaches to the shared composition. Differences may be expressed through hierarchy, spacing, typography, image treatment and component arrangement, but not through a category-specific page skeleton.
5. Define semantic design tokens and component rules before styling. Use the tenant's saved palette, font, theme, catalog layouts and gallery choices as authoritative inputs.
6. Map the shared page and reusable component responsibilities at mobile and desktop widths. Identify the smallest safe presentation-only change.
7. Validate against real tenant content and assets. Never fabricate reviews, packages, labels, categories, photos or descriptions.
8. Compare full-page screenshots with the design brief. A change limited to palette, borders or card radius is insufficient when the requested problem is page-wide hierarchy or composition.

### Palette and typography discipline
- Use the six existing tenant palette presets in `web/lib/palettes.ts`; verify exact values in source before making contrast claims.
- Never silently overwrite a seller's saved palette, font, title color, theme, item layout, gallery mode or selected image.
- Define colors by semantic roles and measure contrast for text, controls, focus, selected states and overlays.
- Use supported local font choices; do not add external font downloads or packages without approval.
- Keep tenant tokens scoped to `.brand-root`; platform BTime styling must remain separate.

### Research integrity
- Case studies and design galleries are evidence of patterns, not proof that their conversion claims transfer to BTime.
- Prefer direct inspection of live pages; note when evidence is a dated screenshot or inaccessible experience.
- Research notes should document reusable lessons, not establish a permanent category-specific design requirement.

## 2C. Whole-storefront design benchmark

The design unit is the **entire shared customer storefront**, not an isolated card, gallery or hero.

When a task is page-wide, review:
- business identity and first screen;
- hero, gallery and primary configured action;
- section order and vertical rhythm;
- page width, alignment, image scale and catalog density;
- products, services and mixed-content states;
- contact, hours, footer and legal information;
- mobile/desktop behavior and Hebrew RTL / English-Russian LTR;
- seller-selected palette, typography, theme, layout and gallery mode.

Compare the full current page with the proposed universal composition using actual tenant content. Record what is confirmed, what is a hypothesis, and what is constrained by existing components.

### Seller controls are explicit constraints
- Category labels do not select a layout.
- Seller palette, typography, theme, independent product/service layouts, gallery mode and selected hero image remain effective.
- Enabled capabilities and real tenant data determine which sections/actions appear.
- Any new seller choice must be explicit, persisted safely, previewable and reversible; do not introduce hidden overrides.

### Acceptance rule
A shared storefront refinement is accepted only when it improves the requested customer task and remains coherent across representative tenant content and supported seller settings. Verify desktop/mobile, long and short content, images and missing images, mixed products/services, and empty states where applicable. Preserve all existing business behavior.

## 2D. Existing-system adaptation protocol (mandatory before redesigning an existing storefront)

The existing implementation is a technical and behavioral constraint, not a visual template that must be preserved. Do not assume that a profile can become distinctive through CSS overrides alone.

Before any structural storefront redesign, create or update `references/storefront-rendering-architecture-audit.md` with evidence from the current branch:

1. Trace the complete public page from route/data assembly through JSX composition, shared components, CSS selectors and seller settings. Record the actual files and responsibilities.
2. Classify each concern as:
   - **Business behavior** — booking, availability, cart/selection, WhatsApp, inquiry, CRM, contact and data rules. Preserve exactly.
   - **Tenant configuration** — saved palette, font, theme, product/service layout, gallery mode and selected images. Preserve and render truthfully.
   - **Presentation** — section composition, order, alignment, responsive behavior, visual primitives and image treatment. Freely redesign within the first two boundaries.
3. Identify where presentation and behavior are coupled inside large components. Do not mistake a component's current markup for a required business contract.
4. Decide whether the existing component is reusable as-is, needs a presentation slot/variant, or should be split into behavior + presentation. Keep the shared page composition universal.
5. Keep page/data orchestration thin and use the shared composition with reusable presentation components and shared functional modules. Do not duplicate booking/cart/availability logic to get a new design.
6. Do not build a parallel booking system or change API/data contracts. Keep existing action handlers and data snapshots as the source of truth.
7. Map all seller settings to explicit rendering responsibilities. Never silently override a selected setting; if a setting is incompatible with a proposed composition, document the conflict and propose an honest UI-compatible solution.
8. Only implement after the audit names the exact components to reuse, wrap, split or create, and identifies the smallest safe seam between behavior and presentation. Do not add category-specific composition branches.

### Required architectural principle

**Preserve behavior; redesign presentation.** Existing JSX, DOM hierarchy and CSS are not sacred. A visual redesign may change the component tree and page information architecture when needed, provided the same validated data, handlers, actions, accessibility guarantees and seller settings remain intact.

### Reference-product analysis

When a user supplies a competitor/product URL, analyze the specific experience that is actually accessible. Distinguish marketing pages, product screenshots, logged-in business dashboards and real customer booking flows. Do not claim to have inspected screens that require an account or are not accessible. Use screenshots supplied by the user or accessible public examples as evidence, and ask for a particular screen only if it materially blocks the analysis. Extract transferable interaction and composition patterns; do not copy branding, copy, assets or proprietary UI.


## 2026-11-16 — Current product baseline: one universal storefront

This accepted product decision supersedes the earlier business-profile/adaptive-profile implementation guidance in this skill and its profile reference documents:
- Use one shared storefront composition for every business category. Do not build, select, or infer separate storefront designs for nails, hair, jewelry, treatment, gifts, or other sub-business categories.
- The former Nails composition is the visual starting point for the universal baseline, but use the shared `StorefrontGallery` and actual seller gallery settings. The gallery remains the business portfolio; do not create a separate portfolio data concept.
- The seller's business description remains exactly as entered. Seller-controlled content, images, selected hero image, gallery mode, palette, font, storefront theme, business-title color, and independent product/service layout selections remain intact.
- Product and service layouts are independently selectable from exactly: `cards`, `list`, `carousel`, `luxury_catalog`. Do not expose `gallery` or `grid` as selectable options. Legacy saved `gallery` and `grid` values must render safely as `cards`; do not rewrite tenant data just to normalize old values.
- The seller-defined closed-business banner remains a shared capability. Show it only when enabled and when a non-empty custom message exists; do not synthesize a generic message.
- Opening status must appear once only. Preserve existing order, booking, availability, WhatsApp, CRM, accessibility, and contact behavior.
- Keep legacy `storefront_profile` values for backwards compatibility, but they no longer drive rendering or seller choices. No DB migration is required for this visual/product change.


## Universal storefront — profile-free rule (2026-11-17)

- All business categories use the same storefront composition and ordering. Never branch layout, API payloads, onboarding, or rendering on a business subcategory/profile.
- Do not create, request, persist, expose, or consume `storefront_profile` for new workflows. Existing values inside legacy tenant JSONB config may remain untouched as inert historical data; do not use them for decisions.
- `business_profile` means factual business details only (for example address/city), not a design profile.
- Keep product and service layouts independently selectable from `cards`, `list`, `carousel`, and `luxury_catalog`; map legacy `gallery`/`grid` to `cards` at render time without rewriting tenant data.


## 2026-11-17 — Universal storefront QA refinements

- Center the hero action when only one action is present. If multiple actions are rendered, distribute them across the action row without changing their behavior.
- Avoid duplicate contact headings: use "פרטי העסק" for the outer business-information section and "דרכי התקשרות" for the contact-methods subgroup.
- Keep the product `list` layout visually distinct with a single item: image + details use a full-width horizontal composition; image-less list items must not inherit the narrow luxury-catalog max width.
- Reduce the desktop main gallery height only modestly; do not alter mobile gallery sizing for this refinement.
- Treat these as presentation-only changes. Preserve catalog data, product/service actions, booking, availability, cart/order, WhatsApp, CRM, accessibility, and tenant settings.


## 2026-11-17 — Business announcement and contact-area refinement

- Seller-managed customer announcement belongs in **פרטי העסק**, not in opening-hours settings. Store it in the existing tenant JSONB config as `business_announcement: { enabled, message }`; cap the message at 500 characters.
- Render the announcement at the very top of the public storefront only when enabled and non-empty. It is general seller-authored content, independent of opening/closed status and opening hours. Do not display the legacy automatic closed-business banner.
- Keep opening status (פתוח עכשיו / סגור עכשיו) in the business-information area only.
- The hero "יצירת קשר" action is a normal in-page link, centered in the hero. Never make it sticky, fixed, floating, or persistent during scroll.
- Tighten excess vertical spacing between opening hours/address and contact methods, and between catalog/services and business details on mobile, without collapsing the information hierarchy.
- Preserve all existing tenant config and business data. No DB migration is required.


## 11. Current storefront decisions — identity, contact and announcements
- Center the business name and hero identity across every storefront theme. Do not let a theme-specific alignment rule move the business title to the side.
- “יצירת קשר” is a normal centered in-page link inside the hero. It must never be fixed, sticky, floating, or pinned to a viewport edge.
- Seller-authored announcements are a separate business-content feature, never part of opening hours or automatic open/closed status. Show a clearly labeled, high-visibility banner at the top only when the seller enabled it and supplied non-empty text. It may contain promotions, updates, holidays, new products, or important notices. It is not required to remain visible while scrolling.
- Keep contact details compact and reduce unnecessary vertical gaps on mobile while preserving all contact methods and opening-hours information.
- Business logo upload is a future optional capability, not part of the current implementation. Do not invent a default logo or alter existing gallery/icon behavior.


## 2026-11-18 — Announcement tone and hero-to-catalog spacing

- The public announcement label is exactly **„הודעה”**; never label it „הודעה מהעסק”. The seller's message remains independent of opening-hours and open/closed status.
- Style the announcement as a quiet, light-tinted notice: mix a low percentage of the tenant primary color into the tenant background. Avoid a dominant filled block or strong border; preserve readable text and compatibility with all supported palettes.
- The announcement remains an inline notice at the top of the storefront for this release. A popup/modal treatment is future-only and must not be implemented in this change.
- Reduce unnecessary vertical space between the hero contact link and the start of products/services. Keep the hero action centered and normal-flow; do not make it sticky/fixed/floating. Preserve catalog search placement and behavior, including search appearing after five products.
- Preserve all data, API, catalog/search behavior, booking, availability, cart/order, WhatsApp, CRM, opening-hours behavior and seller settings. No DB migration.
- Verify mobile and desktop, enabled/disabled and short/long announcement text, multiple palettes, catalog/no-catalog and the five-product search state. Report visual checks honestly.


## 2026-11-18 — Clarification: announcement has no visible heading; close the actual mobile gap

- Render the seller announcement with **no visible label or heading at all**. Do not show “הודעה”, “הודעה מהעסק”, or any replacement label; render only the seller-authored message inside a very subtle tinted notice (4% brand-color tint and an 8% border tint).
- The notice remains conditional on seller enablement and non-empty content. An accessible label may be used for assistive technology only; it must not create visible text.
- The mobile gap to fix is specifically between the contact link below the business description and the products/services heading. The oversized spacing comes from `.storefront-universal-hero { margin-bottom: 3.75rem }` plus catalog/services top padding of `1.35rem`. Reduce both to `.5rem`. Do not treat small margin changes on the link or catalog wrapper as a sufficient fix.
- Preserve catalog search placement and behavior, including the search that appears after five products. No booking, API, tenant data, or DB changes.
- Popup announcements remain future-only.

## Accordion disclosure affordance

- Product descriptions, service descriptions and additional-details disclosures in `StorefrontCatalogItem` must show a small visible chevron at the end of each summary row.
- The chevron points down while closed and up while open. Keep native `details/summary` semantics and keyboard behavior; respect RTL, tenant primary color and reduced-motion preferences.
- Because `StorefrontCatalogItem` is shared, verify this affordance in all supported item layouts: cards, list, carousel and luxury_catalog, including the WhatsApp services flow.
- Do not alter item data, default collapsed state, selection/cart/booking actions, search, API or database schema for this presentation-only change.

## Clear product/service selection affordance

- In the catalog/order flow, show a concise instruction under the section heading explaining that customers should choose a product or service to add it to the order.
- In the services + WhatsApp flow, explain that tapping an item opens its details and lets the customer contact the business.
- Add a small left-pointing arrow next to the item action label (choose product/service, book appointment, or WhatsApp details). Keep it subtle and consistent with the existing minimal visual language.
- Implement the action cue in the shared `StorefrontCatalogItem` so it appears across cards, list, carousel and luxury_catalog layouts.
- Do not change card behavior, cart, booking, WhatsApp destinations, search, data, API or DB schema.

