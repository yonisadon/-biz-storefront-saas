# -biz-storefront-saas
A Hebrew-first SaaS platform for small business storefronts. One shared application serves all businesses; each business has its own PostgreSQL database within one Railway PostgreSQL service. A central registry resolves public slugs and secure seller-management tokens. Row-level security remains defense in depth.

See [`SYSTEM_SPEC.md`](./SYSTEM_SPEC.md) for the product and architecture specification, provisioning flow, environment variables, and migration procedure.

See [`docs/LOCALIZATION_AND_LEGAL_CONTENT.md`](./docs/LOCALIZATION_AND_LEGAL_CONTENT.md) for the Hebrew/English/Russian localization scope, legal-document publishing rules, language fallbacks, and verification checklist.


## Operations

See [`docs/PRODUCTION_MAINTENANCE_STATUS.md`](./docs/PRODUCTION_MAINTENANCE_STATUS.md) for the current Production maintenance status, verified infrastructure, and remaining operational gaps.\n\nSee [`docs/CRM_PAGINATION_AND_SEARCH.md`](./docs/CRM_PAGINATION_AND_SEARCH.md) for CRM page size enforcement, pagination, encrypted-PII search behavior, and result counting.

See [`docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md`](./docs/COMMUNICATION_ENGINE_IMPLEMENTATION_PLAN.md) for the shared SMS/WhatsApp lifecycle, Outbox and quota rules, central queue, tenant isolation, CRM cancellation behavior, and verification checklist.
