# BTime Visual Refresh

Status: in progress on `feature/btime-full-site-redesign`.

## Design direction

- Platform surfaces (BTime marketing, authentication, seller workspace and platform admin): a restrained, Swiss-inspired SaaS system with clear typography, deliberate whitespace, compact navigation, consistent controls and a single focused accent color.
- Customer storefronts: use the one shared, universal storefront composition required by the BTime product. Preserve each business's saved palette, typography, selected storefront theme, gallery, catalog layout and real content; distinctiveness comes from those explicit tenant choices and content, not category-specific layouts or inferred business profiles. The business identity/description must remain separate from the gallery, with the gallery below the identity.
- Customer booking and appointment management: prioritize clarity, mobile usability and trust. Existing actions, validations, URLs and API contracts remain unchanged.
- UI/UX Pro Max search selected **Minimalism & Swiss Style** as the starting direction for platform surfaces. The BTime design skill remains the project-specific authority for tenant storefronts.

## Work phases

1. Customer storefront and BTime public landing page.
2. Seller workspace: navigation, dashboard, services/products, calendar, leads and settings.
3. Authentication, account and platform-admin surfaces.
4. Responsive, multilingual, accessibility and regression review across the complete product.

## Non-negotiable boundaries

- Visual-only changes: no backend contracts, API behavior, database schemas, migrations, booking rules, CRM lifecycle, SMS/Push processing or PWA behavior changes.
- Preserve Hebrew/RTL, English/LTR and Russian/LTR. Keep seller-selected branding and tenant-specific content intact.
- Do not add dependencies, remote font services, icon libraries or image services without explicit approval.
- Do not invent business names, testimonials, ratings, prices, services or photography.
- Keep the existing booking and appointment-management controls; styling must not change their behavior.
- Keep work isolated from the open communication/SMS branch. Avoid overlapping files in PR #138 (`web/app/platform-admin/page.tsx`, `web/components/manage/SmsSettingsPanel.tsx`) and PR #134 (`web/components/OrderSection.tsx`) until those changes are coordinated.
- No merge to `main`, production deployment, production data changes or production migrations without explicit approval.

## Acceptance checks

- `npm run lint` and `npm run build` pass for the web app.
- Test Hebrew, English and Russian; RTL and LTR; narrow mobile, tablet and desktop widths.
- No horizontal overflow, clipped controls, inaccessible focus states or hover-only actions.
- Respect `prefers-reduced-motion`; retain visible keyboard focus and semantic labels.
- Smoke-test existing customer journeys without changing their rules: reserved appointment, free date/time request, product inquiry/order, customer management link, reschedule and cancellation.
- Verify that a cancelled/invalid customer management link still hides appointment details and only offers the existing safe return path.
- Preview is for review only; do not perform write actions against Production through Preview.

## Initial implementation

- Refined the shared storefront hero composition so business identity is presented before the gallery in the document order, with responsive desktop/mobile presentation.
- Added scoped storefront styling that uses the active tenant palette and respects the four existing storefront themes.
- Refined the public BTime landing page's typography, spacing, CTA and content surfaces without changing copy, data loading or navigation behavior.
- Added scoped seller-workspace shell styling for the header, customer-site link card, onboarding guide and tab navigation; individual panel actions and API calls remain untouched.
- Refined the customer appointment-management presentation (appointment summary, date/time calendar, save/cancel actions and cancellation confirmation) without changing the appointment lifecycle or request endpoints.

## Preview environment note

The redesign branch has branch-scoped Preview variables (`API_URL` and `NEXT_PUBLIC_API_URL`) connected to the existing Production API for read-only visual QA of designated demo businesses only. Do not submit bookings, change business settings, send messages, create accounts or perform other writes. Recheck the deployment and environment before each review; a Preview URL does not imply isolated test data.

## Public homepage brand-color adjustment

- Replaced the overly bright royal-blue accent with a deeper navy-blue identity (`#17365d`) across the BTime marketing header, primary actions, links and hero accents.
- Added a more visible cool-blue hero background gradient so the refreshed color system is immediately apparent on desktop and mobile.
- This is a presentation-only adjustment; copy, navigation destinations and CTA behavior are unchanged.


## Customer-facing refinement — December 10, 2026

- Storefront introduction follows the agreed original hierarchy: business name/description appear first in their own area, and the gallery appears separately below. No side-by-side text/image hero or combined hero card.
- Catalog cards retain each business's chosen layout and visual theme. Mobile card content is more compact before selection; selected cards keep the same dimensions and use only a subtle tenant-colored border/background. The quantity control retains the same minimum height as the select action.
- Booking dialog now includes a translated two-step visual cue for booking method and date/details. The existing booking states, availability checks, customer fields, API calls and appointment rules are unchanged.
- Booking progress labels are available in Hebrew, English and Russian.
- Applied UI/UX Pro Max's Minimalism & Swiss Style guidance to hierarchy and spacing, while retaining tenant-owned storefront colors and content.
- Local lint/build and the branch build are the required gates before Preview review; no Production merge or deployment is part of this work.


## Customer storefront surface hierarchy — December 10, 2026

- Keep the agreed production opening composition and the tenant's saved palette, font, theme, gallery and catalog layout unchanged.
- Apply the documented Minimalism & Swiss Style principles as restraint, alignment, whitespace and clear hierarchy—not as a replacement tenant brand.
- Give the page canvas a very light tint derived from the tenant's own background and secondary colors.
- Distinguish the business-information/contact area with a slightly stronger secondary-color surface, a quiet divider and clearer subgroup hierarchy; remove the heavy shadow.
- Use a responsive two-column layout when two information groups exist and three columns on wide screens when hours, address and contact methods are all present.
- Keep service/product surfaces and selection behavior intact. Selection remains a subtle state only; it must never resize or move a card.
- No business data, settings, booking behavior, API contracts or production state are changed.
