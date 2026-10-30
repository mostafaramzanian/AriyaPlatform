# PHASE 8.2 — SERVER-SIDE PRICING ENGINE

**Status:** implemented and verified on 2026-10-30 against the running development stack
(`core_db` on `localhost:15433`, migration 74 of 74 applied).
**Scope:** the operator's SELLING price list for Aria — price lists, versions, items, discounts,
taxes, a pure calculation engine, and append-only estimate snapshots.
**Not in scope, deliberately:** ROI modelling (8.3), issued commercial documents and PDF (8.4), the
sales pipeline (8.5), and switching public numerical pricing on (a business decision that has not
been made — see §19).

---

## §1 Baseline findings

Recorded BEFORE any change of this phase, so a later reader can tell a pre-existing condition from
something this phase caused.

| # | Finding | Evidence |
|---|---|---|
| 1 | `core_db` was fully migrated: 73 migrations, none pending, none failed. | `prisma migrate status` → `73 migrations found … Database schema is up to date!` |
| 2 | The working tree already held other people's in-flight work: the 8.1 schema change and NINE untracked migration directories (HR self-service permissions, announcements, message pinning, `User.lastSeenAt`, and 8.1's own lead migration). | `git status --porcelain -- apps/api/prisma` |
| 3 | `prisma migrate diff --from-schema-datasource prisma/core/schema.prisma` reports differences that are NOT this phase's: a `LetterSignature` table and `Letter.signatureId` column the schema declares and no migration creates, `tsvector` defaults on `SearchDocument`, `TIMESTAMP(3)` precision conversions, and `@default(uuid())` vs database defaults on `AnnouncementAttachment.id`. | the diff output quoted in §5 |
| 4 | There was NO vendor-side pricing anywhere: no file named `*pricing*`/`*price*` under `apps/api/src`, and no model, service or route that prices Aria for a customer. | filename sweep over `apps/api/src` and `apps/web/src` |
| 5 | `decimal.js` was already resolvable from `apps/api` (10.6.0, hoisted as a Prisma dependency) and `Prisma.Decimal` from the generated Core client is a working Decimal constructor (`new Prisma.Decimal('0.1').plus('0.2')` → `0.3`). No dependency was added. | `node -e` probes against `apps/api/src/generated/core-client` |
| 6 | `tsc --noEmit -p tsconfig.json` and the four architecture gates were green before this phase (87 tests across `architecture-boundaries`, `runtime-policy`, `prisma-drift-guard`, `docker-artifact-guard`). | 8.1's report; re-verified here after the change |
| 7 | `npx` is unusable in this shell (`npx.ps1` blocked by execution policy), so every Prisma and TypeScript command ran as `node E:\Ariya-Dev\node_modules\…`. | the first failed `npx prisma validate` |
| 8 | PowerShell turned jest's stderr into a terminating error, so every test run redirected the whole stream to a file and read the tail. | the first `jest … \| Select-Object -Last 25` |

**Nothing was reset, discarded or overwritten.** The other in-flight work is untouched: this phase
added one migration, one module and four wiring lines.

---

## §2 Existing pricing implementation discovered (and why it is NOT this)

The repository DOES contain two models with "price" in their names. The honest thing is to say what
they are before saying they are not this:

| Existing | Where | What it actually is |
|---|---|---|
| `PriceQuotation`, `QuotationLine` | `prisma/commerce/schema.prisma` (2358, 2442) | A TENANT's PURCHASE-side quotation from a supplier, inside the ERP Aria ships: `supplierId`, `commercialConfigurationVersionId`, approval lifecycle. Money is `Decimal(18,4)`. |
| `PaymentPlan`, `PaymentInstallment` | `prisma/commerce/schema.prisma` (2614, 2661) | How a TENANT pays a purchase: instalments, due dates, `PaymentRecord`/`Receipt` against them. |
| `ModuleRegistration`, `ModuleFeature`, `ModuleFeatureGrant` | `prisma/core/schema.prisma` | The platform's technical MODULE registry and its entitlement decision (`(moduleId, featureId)` → granted?). It answers "may this tenant use HR?", never "what does HR cost?". |
| `modules/commerce/commercial/*` | commerce module | Configuration and approval of a PURCHASE: assignment, confirmation, correction. |
| `apps/web/src/lib/public-pricing.ts` | web | Non-numeric commercial-model copy on the marketing site (8.1). No amounts, by design. |

**The line this phase draws:** `commerce_db` holds what a TENANT buys FROM ITS SUPPLIERS. This phase
holds what the OPERATOR sells — the price list behind "what does Aria cost?" — in `core_db`, next to
`Lead`, because both are the vendor's own commercial record.

Consequence: no second pricing system was built. The engine, the version selector and the snapshot
reconstruction in `apps/api/src/pricing/**` are the only implementation of this domain.

---

## §3 Architecture decisions

1. **`core_db`, not a new datasource.** The catalogue is platform commercial configuration: global or
   tenant-scoped, read by a public route, and it must not be reachable from a business module's
   database. A new datasource would have meant a runtime-matrix entry, a Docker artifact and a
   readiness dependency for tables nobody writes on the request path.
2. **A pure engine, separated from I/O and from ROI.** `pricing-engine.ts` takes a version row and a
   selection and returns a document; it performs no query, reads no environment variable and knows
   nothing about savings. `pricing-version-selection.ts` is pure for the same reason. That separation
   is what lets 8.3 change its assumptions without touching a price or an issued document.
3. **Money never touches a JS number.** `pricing-money.ts` accepts exact decimal strings and
   `Prisma.Decimal`, and REFUSES a `number` with `PRICING_PRECISION_VIOLATION`. Every amount in a
   response, a stored document and a stored column is a decimal string at the currency's scale.
4. **The currency belongs to the VERSION, not to the item.** One version = one offer in one currency
   over one period, so "add these amounts" cannot cross a currency — and no conversion exists.
5. **An item IS the price.** There is no `ProductModule` + `ModulePrice` pair to keep in step:
   `refCode` is what a request selects and its `unitPrice` is what that selection costs. A code with
   no row cannot be selected, so nothing can be priced that nobody priced.
6. **Immutable snapshots, enforced by the database.** `PricingEstimate` has no `updatedAt`, the
   services have no update path, and a trigger refuses `UPDATE`/`DELETE` (§15 proves it).
7. **Two composition roots.** Registered in `AppModule` and `CoreAppModule`, exactly as `LeadModule`
   is: an API surface that exists in one deployable and not the other is not a guarantee.
8. **Fail-closed at three levels.** `PUBLIC_PRICING_ENABLED` (off unless it says `true`),
   `PUBLIC_PRICING_CATALOG_CODE` (unset ⇒ 503) and `PricingCurrency.enabled` (false for every seeded
   currency). A public figure requires all three, and the first two are configuration, not request data.

---

## §4 Domain entities added or reused

Seven tables and ten enums were added; no existing table was modified except one back-relation.

| Entity | Why it exists | Key invariant (enforced in the database) |
|---|---|---|
| `PricingCurrency` | The currencies this deployment COULD quote in, and each one's scale. | `scale` in `[0,4]`; `enabled` defaults to `false`. The code is the PK: a currency is a fact, not a row created twice. |
| `PricingCatalog` | The price list's identity (`code` unique, `scope` GLOBAL/TENANT). | `PricingCatalog_scope_tenant_consistent`: TENANT ⇒ a tenant, GLOBAL ⇒ no tenant. |
| `PricingCatalogVersion` | The publishable unit: `version`, status, ONE currency, effective window, rounding mode, approval. | `publish_requires_effective_from`; `published_has_approval` (both `publishedAt` AND `publishedBy`); `effective_window` (`effectiveTo > effectiveFrom`). |
| `PricingItem` | One priced row: `kind`, `chargeModel`, `recurrence`, `quantityBasis`, `unitPrice Decimal(18,4)`, `includedUsers`, user bounds, `requiresRefs`. | One row per `(versionId, refCode)`; price ≥ 0; recurrence matches the charge model; `refCode` matches `^[a-z0-9][a-z0-9._-]{1,63}$`. |
| `PricingDiscount` | A PERCENT (fraction) or FIXED (amount) rule, per bucket, optional `minUsers` / `appliesToRefs`. | value ≥ 0; a PERCENT value ≤ 1. |
| `PricingTax` | A statutory charge: a RATE in `[0,1)` per bucket. | `rate ≥ 0 AND rate < 1`. |
| `PricingEstimate` | The frozen snapshot: selection, lines, adjustments, assumptions, seven amount columns, and the version reference. | Amounts ≥ 0; `source_tenant_consistent` (PUBLIC ⇒ no tenant, INTERNAL ⇒ exactly one); append-only trigger; FK to the version is RESTRICT. |

**Reused, not duplicated:** the `Tenant` table (a tenant-scoped catalogue's owner), the existing
`Prisma.Decimal`/`decimal.js` runtime, `PrismaService` for `core_db`, `JwtAuthGuard`, `RolesGuard` +
`Permissions`, the global `ValidationPipe`, `StandardExceptionFilter`'s `{code, message, details}`
payload, and the distributed `RateLimitMiddleware`.

**Not added, on purpose:** `PricingPlan`, `PricingRule`, `PricingConfiguration`, `PricingApproval`.
Each would have been a second name for a table that already exists here (`PricingCatalog`,
`PricingItem` + `PricingDiscount`/`PricingTax`, `PricingCatalogVersion`'s columns, and
`publishedAt`/`publishedBy` respectively). The brief called these "design candidates, not a mandate".

---

## §5 Database changes

**One migration:** `apps/api/prisma/core/migrations/20261030090000_pricing_catalog_and_estimates/migration.sql`
(applied; 74 migrations in `prisma/core/migrations`, and `migrate status` reports the schema up to date
both before and after).

It is **ADDITIVE ONLY**: ten `CREATE TYPE`, seven `CREATE TABLE`, their indexes, seven foreign keys,
fourteen CHECK constraints, one trigger function + trigger, and a five-row currency seed. It alters no
existing table and drops nothing.

**Why it is hand-written rather than `prisma migrate dev` output**, in one paragraph:
`migrate diff --from-schema-datasource prisma/core/schema.prisma` against the development database
reports differences that predate this phase and belong to somebody else's in-flight work (a
`LetterSignature` table and `Letter.signatureId` column the schema declares and no migration creates,
`tsvector` defaults, `TIMESTAMP(3)` precision, `@default(uuid())` vs database defaults on
`AnnouncementAttachment.id`). A generated script would have carried that work into THIS phase's
migration, and `migrate dev` would have offered to reset a database holding it. The CHECK constraints
and the trigger cannot be expressed in a Prisma datamodel anyway, so the file would have been edited
after generation regardless. §1 records the baseline that makes this claim checkable.

**Enums:** `PricingCatalogScope`, `PricingVersionStatus`, `PricingItemKind`, `PricingChargeModel`,
`PricingRecurrence`, `PricingQuantityBasis`, `PricingDiscountKind`, `PricingDiscountBase`,
`PricingTaxBase`, `PricingEstimateSource`. Each has a matching `CREATE TYPE`, because
`prisma-drift-guard.spec.ts` compares schema enums against the effective migration history AND against
the generated client — and it passes (§15).

**The constraints that do real work:**

| Constraint | What it makes unrepresentable |
|---|---|
| `PricingCatalog_scope_tenant_consistent` | A tenant-scoped list with no tenant, or a global list that names one. |
| `PricingCatalogVersion_publish_requires_effective_from` | A published version with no start date. |
| `PricingCatalogVersion_published_has_approval` | A published version nobody approved (`publishedAt` AND `publishedBy` both required). |
| `PricingCatalogVersion_effective_window` | A window that ends before it starts. |
| `PricingItem_recurrence_matches_charge_model` | A subscription with no period, or a non-subscription that recurs. |
| `PricingItem_price_non_negative`, `_user_bounds_ordered`, `_ref_code_format` | A negative price, `maxUsers < minUsers`, a ref code a request could never select. |
| `PricingDiscount_percent_is_fraction` | `12.5` stored as a percentage — the row must say `0.1250`. |
| `PricingTax_rate_is_fraction` | A "tax" of 100% or more. |
| `PricingCurrency_scale_range` | A currency needing more decimals than the money columns hold. |
| `PricingEstimate_source_tenant_consistent` | A PUBLIC estimate that names a tenant, or an INTERNAL one that does not. |
| `PricingEstimate_append_only` (trigger) | **Any** `UPDATE` or `DELETE` of a stored estimate — `RAISE EXCEPTION`, SQLSTATE `23001`. |
| `PricingEstimate_catalogVersionId_fkey` (RESTRICT) | Deleting a version that priced a commercial record. |

**Deployment order** (no maintenance window, nothing destructive): `prisma:generate` →
`prisma:migrate:core` (`migrate deploy`) → start the API. The migration runs inside the transaction
`migrate deploy` opens and every statement is additive, so a failure rolls back completely and leaves
the previous state.

**Currency seed:** `IRR 0`, `IRT 0`, `USD 2`, `EUR 2`, `AED 2`, all `enabled = false`. The scales are
ISO-4217 exponents (facts about the currencies); which of them this business invoices in is a
commercial decision this phase deliberately does not make (§19).

---

## §6 Pricing formulas

One formula version is recorded per snapshot: `ONE_TIME_PLUS_12X_RECURRING`. In full:

```
quantity(line)   = PER_LICENSED_USER ? max(0, licensedUsers - includedUsers) : 1
unitPrice(line)  = round(configUnitPrice, currencyScale, roundingMode)        // rounded FIRST
lineTotal(line)  = round(unitPrice(line) x quantity(line), currencyScale, mode)

bucketSubtotal   = Σ lineTotal over the bucket                                  // exact sum
discount(rule)   = PERCENT ? round(base x value, scale) : round(value, scale)
                   base = (rule names refs) ? Σ lineTotal of those refs : bucketSubtotal
discountTotal    = min(Σ discounts, bucketSubtotal)                             // capped
taxableBase      = bucketSubtotal - discountTotal
tax(rule)        = round(taxableBase x rate, scale)
taxTotal         = Σ taxes                                                      // independent
bucketTotal      = bucketSubtotal - discountTotal + taxTotal

monthlyRecurringTotal = MONTHLY ? perPeriod : ANNUAL ? round(perPeriod / 12) : 0
annualRecurringTotal  = ANNUAL  ? perPeriod : MONTHLY ? round(perPeriod x 12) : 0
firstYearTotal        = oneTimeTotal + annualRecurringTotal                     // 12 months, named
contractTotal         = oneTimeTotal + round(perPeriod x periodsInContract)
periodsInContract     = MONTHLY ? contractMonths : ANNUAL ? ceil(contractMonths / 12) : 0
```

Three of those are decisions rather than arithmetic, and each has a test:

- **The unit price is rounded before it multiplies.** `100.0050` at scale 2 becomes `100.01`, and three
  of those is `300.03` — so a reader who multiplies the two numbers the estimate shows gets the third
  number it shows. Rounding only at the line TOTAL would make the published unit price and the
  published line total disagree (they would multiply to `300.02`), which is the kind of discrepancy a
  customer finds before the vendor does.
- **Discounts do not compound.** Each rule is computed against the ORIGINAL subtotal of the lines it
  names and the amounts are added, so two 10% rules give 20, not 19, and the order rows happen to be
  read in cannot change the price.
- **One recurring period per estimate.** A version may not mix monthly and annual subscriptions
  (`PRICING_MIXED_RECURRENCE`, checked at publication AND in the engine), because adding a monthly
  amount to an annual one is the single arithmetic mistake this phase must not make.

`firstYearTotal` is not "the price". It is one-time charges plus twelve months of recurring charges, it
says so in its name, and every estimate that produces it carries the assumption
`FIRST_YEAR_TOTAL_COVERS_12_MONTHS`.

---

## §7 Decimal and rounding rules

| Rule | Value | Where it is enforced |
|---|---|---|
| Representation | `Prisma.Decimal` (decimal.js 10.6.0) — already in the dependency tree, imported from the generated Core client | `pricing-money.ts` |
| Storage | `DECIMAL(18,4)` for every amount — the repository's single money convention | migration |
| Money input | an exact decimal STRING (`/^-?\d{1,14}(\.\d{1,4})?$/`) or a `Decimal`; a JS `number` is refused | `toMoney` |
| Rate input | an exact fraction with up to 6 decimals (`0.090000` = 9%) | `toRate` |
| Currency scale | 0–4 decimals; a currency declaring more is refused (`PRICING_CURRENCY_UNSUPPORTED`) | `assertCurrencyScale` |
| Rounding mode | `HALF_UP` by default; `HALF_EVEN`/`DOWN`/`UP` supported and recorded per version and per snapshot; an unknown mode is refused | `roundingConstant` |
| Where rounding happens | unit price → currency scale; line total → currency scale; each discount and tax amount → currency scale. Bucket and grand totals are EXACT SUMS of already-rounded amounts (no second rounding) | `pricing-engine.ts` |
| Serialization | every amount leaves as a string at the currency's scale (`"1200.00"`, `"1200000"` for a 0-decimal currency) | `amountString` |
| Integer quantities | users and months must be `Number.isSafeInteger`; `2.5` users is refused, not floored | `toIntegerQuantity` |

Proved twice: a unit test asserts the whole calculation without a float appearing anywhere, and the
database probe writes `1234.5678` and reads back `1234.5678` exactly (§15).

---

## §8 Currency handling

- **One currency per version, no conversion anywhere.** The version owns `currencyCode`; items inherit
  it; an estimate reports the currency it was priced in and nothing else, and
  `NO_CURRENCY_CONVERSION` is attached to every estimate.
- **A currency must exist AND be enabled.** `PricingCurrency.enabled` defaults to `false`, so a fresh
  deployment prices nothing until an operator enables a currency — even with the public switch on.
- **Which currencies a price list exists in is data, not code:** a catalogue may have a USD version and
  an EUR version; a request stating EUR selects the EUR version, and a request for GBP answers
  `PRICING_CURRENCY_MISMATCH` with the currencies that DO exist (the operator's own published list, not
  a leak).
- **The scale comes from the currency**, so `IRT` amounts are whole numbers and `USD` amounts have two
  decimals, from the same code path.

---

## §9 Version selection

`selectEffectiveVersion(candidates, { catalogCode, currencyCode, at })` is pure and returns ONE version
or a structured refusal. Its decision order IS its contract, because the code is what the API answers:

1. no version rows at all → `PRICING_CATALOG_NOT_FOUND` (404);
2. none in the requested currency → `PRICING_CURRENCY_MISMATCH` (409) with `availableCurrencies`;
3. more than one PUBLISHED version effective at `at` → `PRICING_VERSION_AMBIGUOUS` (409) with the version
   numbers — **it does not pick the latest**;
4. exactly one → that version;
5. nothing published at all: an ARCHIVED one exists → `PRICING_VERSION_ARCHIVED` (409), otherwise
   `PRICING_VERSION_NOT_PUBLISHED` (409) — a draft is not a price;
6. published but every window is in the future → `PRICING_VERSION_NOT_EFFECTIVE` (409) with
   `nextEffectiveFrom`, which is the honest answer: the caller may simply be early;
7. published and every window has ended → `PRICING_VERSION_EXPIRED` (409).

Two details that are decisions:

- **The window is half-open**, `[effectiveFrom, effectiveTo)`: a version stops applying at the instant
  its end date names. Tested at both boundaries.
- **A draft is never a candidate**, even when it would otherwise be effective. "Approved" is what
  publication means, and the database enforces that publication carries an approver and a start date.

`publish()` refuses the states that would make selection ambiguous: a window overlapping an already
published version of the same catalogue in the same currency (`PRICING_VERSION_OVERLAP`), and a version
that is not a complete offer (no items, zero or two base packages, mixed recurrence, a disabled currency,
no start date).

---

## §10 Snapshot semantics

`PricingEstimate` is the commercial record. Its lifecycle:

- **Written once**, by `PricingEstimateService.estimate()`, in the same request that produced the numbers.
  It carries the selection, the lines, the adjustments, the assumptions, seven amount columns, the
  currency code AND scale, the rounding mode, the engine version, the formula version and the version
  reference (id + code + number).
- **Never updated, never deleted.** There is no `updatedAt` column, no service method that would write
  one, and a database trigger that raises `23001` for both statements. A probe proves it (§15).
- **Readable without the price list.** `pricing-snapshot.ts` reconstructs the whole result from the row
  alone, and a spec asserts the reconstruction equals the calculation EXACTLY — including for a row whose
  `catalogVersionId` is `null` (the price list is gone).
- **Retention.** Nothing in this phase deletes an estimate, and the FK from a version to its estimates is
  `RESTRICT`: archiving is how a price list is retired, and history cannot be pruned by deleting the list
  that produced it. How long snapshots are KEPT is an operational policy, not a schema question; the
  columns that policy needs (`createdAt`, `tenantId`, `source`, `catalogCode`/`catalogVersion`,
  `requestFingerprint`) are indexed.
- **A changed configuration produces a NEW row**, never an edit: `INTERNAL` estimates are never
  deduplicated (an operator re-running a calculation meant to re-run it), and a `PUBLIC` repeat inside a
  ten-minute window returns the EXISTING row (`reused: true`) rather than a second copy of the same
  numbers, because a public endpoint has no idempotency key.
- **It is not a quotation.** The table has no status column: the only commercial document this phase can
  produce is an estimate, and every response carries `ESTIMATE_ONLY_NOT_A_QUOTATION`. Phase 8.4 will
  reference this record instead of rewriting it.

---

## §11 API endpoints

The global prefix is `api/v1` (the bootstrap's existing `setGlobalPrefix`).

### Public (no session)

| Route | Behaviour |
|---|---|
| `POST /public/pricing/estimate` | Prices a selection from the catalogue named by `PUBLIC_PRICING_CATALOG_CODE`. 503 `PRICING_DISABLED` unless `PUBLIC_PRICING_ENABLED` says true; 503 `PRICING_NOT_CONFIGURED` when no catalogue is named; 404/409/422 for a selection or a version the list cannot price. Rate-limited on its own budget (`public-pricing`, 30/hour/IP by default). |

The public body is `{ packageCode, moduleCodes[], serviceCodes[], supportCode?, licensedUsers,
currencyCode, contractMonths? }` — **no catalogue, no tenant, no price.** With
`forbidNonWhitelisted: true` on the global pipe, any extra field (a `unitPrice`, a `discount`, a `total`)
is a 422 rather than a value quietly ignored, and the controller maps the DTO field by field so a field
nobody declared cannot reach the engine.

### Administrative (session + permission)

| Route | Permission |
|---|---|
| `GET /admin/pricing/catalogs` | `admin.system.read` |
| `POST /admin/pricing/catalogs` | `admin.system.settings` |
| `POST /admin/pricing/catalogs/:code/versions` | `admin.system.settings` |
| `PUT`/`DELETE /admin/pricing/versions/:id/items/:refCode` | `admin.system.settings` |
| `PUT`/`DELETE /admin/pricing/versions/:id/discounts/:code` | `admin.system.settings` |
| `PUT`/`DELETE /admin/pricing/versions/:id/taxes/:code` | `admin.system.settings` |
| `POST /admin/pricing/versions/:id/publish`, `POST …/archive` | `admin.system.settings` |
| `POST /admin/pricing/estimates` (INTERNAL estimate) | `admin.system.read` |
| `GET /admin/pricing/estimates`, `GET /admin/pricing/estimates/:id` | `admin.system.read` |

The path is the identity of the row being edited (`:refCode`, `:code` override the body), so a mismatch
between URL and body cannot write a different row than the URL names. **There is no admin UI in this
phase** — these routes are the foundation §9 asked for; the console is 8.4/8.5 work.

### Response shapes

Success uses the platform's existing envelope (`{success, data, meta, timestamp, traceId}`); a refusal is
`StandardExceptionFilter`'s `{success: false, error: {code, message, details}, …}`. Every pricing refusal
has a stable code, a mapped HTTP status, and a message that names what to fix without naming a price, an
internal rule or another tenant's identity.

---

## §12 Public pricing enforcement

**A figure requires three independent yeses, and none of them is a request field:**

1. `PUBLIC_PRICING_ENABLED` reads `true` (case-insensitive; `1`, `yes`, `on`, `false`, empty are all
   OFF). Read in `PricingEstimateService.estimatePublic` **before the first database access** — a spec
   asserts the call order in the source and that no mock table was touched for nine spellings of "off".
2. `PUBLIC_PRICING_CATALOG_CODE` names a price list. Unset ⇒ 503 `PRICING_NOT_CONFIGURED`.
3. The version's currency is `enabled` in `PricingCurrency` — false for all five seeded currencies.

Only then does the engine run, and only against a catalogue resolved from **configuration**: the public
DTO has no `catalogCode`, so a caller cannot name a draft, a future list or another tenant's negotiated
terms.

**What the website does instead.** Nothing in `apps/web` was changed by this phase: 8.1 removed the
fabricated numbers and the site now presents commercial models, "pricing determined by solution scope",
and a request-for-quotation form that posts to the real lead endpoint. The estimate route exists and is
refused; no page calls it. That is deliberate: publishing a figure is a business decision (§19), and a
route that answers 503 is the server-side fact that a disabled button cannot provide — a button is
re-enabled by a browser.

**Errors are answers, not silence.** A refused public call says `PRICING_DISABLED` or
`PRICING_NOT_CONFIGURED` with a message pointing at a commercial proposal. It never returns `200` with a
zero, an empty list, or a "success" that priced nothing.

---

## §13 Administrative authorization

**Decision: reuse `admin.system.read` / `admin.system.settings`; do not invent a `pricing.*` domain.**

Why: a price list is platform commercial configuration, both codes already exist, are already granted to
SUPER_ADMIN and ADMIN, and are administered by the RBAC tooling this deployment runs. The repository's
own precedent says the same thing in `module-feature.controller.ts`: a NEW permission domain means a Core
enum value, a companion migration that cannot share a transaction with the seed using it (SQLSTATE
55P04), and a re-seed of the permission matrix. The alternative is recorded here so the decision is
reversible on purpose rather than by accident: **if the business wants sales operations separated from
platform administration, 8.4/8.5 can add `pricing.read` / `pricing.publish` as their own domain** without
touching the engine, the schema (which stores no permission) or a snapshot.

Enforcement: `@UseGuards(JwtAuthGuard)` on both admin controllers and `@Roles(Permissions.…)` on **every**
route — on `admin/pricing/**`, a route that forgot it would be a route anybody could call. The guard reads
the caller's permissions from the platform's existing `PermissionSource`; no new authentication, token or
guard was introduced.

**Who approved what is recorded:** `publish` writes `publishedAt` + `publishedBy` (the authenticated
actor's subject) — the database refuses a published version without both. `archive` logs the actor.
Writing the platform's `AuditLog` rows for these actions is deliberately NOT done here: the audit
dispatcher is an existing service with its own contract, and wiring it is a 2-line change that belongs
with the admin UI §17 lists as remaining work. Until then the actor is in the row (publish) and in the
structured log line (archive).

---

## §14 Tenant isolation

**Two ownership models, stated and enforced:**

- A **GLOBAL** catalogue is the operator's own list: valid for every tenant, `tenantId` is NULL (CHECK).
- A **TENANT** catalogue is terms negotiated with ONE tenant: `tenantId` NOT NULL (CHECK), and readable
  only by that tenant.

**How the boundary is enforced, not merely intended:**

| Surface | Query scope |
|---|---|
| Public estimate | `OR: [{ scope: 'GLOBAL' }, { scope: 'TENANT', tenantId: '__no_tenant__' }]` — a sentinel no tenant can equal, so a public call matches GLOBAL rows only. A public request cannot name a catalogue at all. |
| Internal estimate | The same `OR`, with `tenantId` = `RequestContextService.get().tenantId`, which the authentication stack populated. A body that names a tenant is not read: the DTO has no such field, and the service takes the tenancy from the ambient context. |
| Another tenant's catalogue code | `PRICING_CATALOG_NOT_FOUND` (404) — the SAME answer as a code that does not exist, so the route cannot be used to learn that another tenant has a price list. A spec asserts the response is identical. |
| A stored estimate | `PUBLIC` rows are tenant-less and readable by an administrator; `INTERNAL` rows are readable by their own tenant, and by anybody holding the administrative read permission. Another tenant gets 404 `PRICING_ESTIMATE_NOT_FOUND`. |
| Snapshots vs tenant deletion | `PricingEstimate.tenantId` is a plain string with NO foreign key: who an estimate was computed for is an audit fact that must outlive the tenant row. A tenant-scoped catalogue, by contrast, is a fact ABOUT its tenant and cascades with it. |

No route in this module takes a tenancy from the request, and no pricing row is written into a business
module's database, so `architecture-boundaries.spec.ts` and the runtime/datasource matrices are unchanged
and still green (§15).

---

## §15 Tests executed and exact results

Everything below was run in this session, on this machine. The numbers are the numbers the runners
printed.

### New suites (pricing)

```
node --experimental-vm-modules node_modules\jest\bin\jest.js --runInBand --json src/pricing
suites=6  passed=79  failed=0
```

| Suite | Tests | What it pins down |
|---|---|---|
| `pricing-engine.spec.ts` | 27 | Perpetual / monthly / annual / hybrid, modules + services + support, included-user deduction, a zero-quantity line, a 0-decimal currency, determinism under re-ordering, HALF_UP vs HALF_EVEN, round-then-multiply, discount non-compounding, the cap, refs-scoped discounts, `minUsers` not met, tax on the discounted base, and 9 refusal codes. |
| `pricing-version-selection.spec.ts` | 9 | The half-open window at both boundaries, drafts never selected, not-published vs archived, future (`nextEffectiveFrom`), expired, expired+future, ambiguous (never "latest wins"), no catalogue, currency mismatch with `availableCurrencies`. |
| `pricing-snapshot.spec.ts` | 8 | **Reconstruction equals calculation exactly** (monthly and annual), every amount a string at scale and unchanged by a JSON round-trip, buckets rebuilt from lines, contract total rebuilt from the term, an orphaned version id (`null`) still reconstructing, `recurrenceFromLines`, formatting. |
| `pricing-estimate.service.spec.ts` | 9 | The switch refusing nine spellings of "off" **without touching a table**, three spellings of "true" accepted, unconfigured catalogue, one snapshot stored per public request with `tenantId: null`, a public call scoped to GLOBAL only, dedupe returning the stored row, internal estimate as the actor's tenant (and 403 without one), a disabled currency refused before pricing, cross-tenant estimate read → 404. |
| `pricing-admin.service.spec.ts` | 13 | Editing a PUBLISHED/ARCHIVED version refused, subscription/period pairing, negative / float / unordered prices, exact-decimal write with documented defaults, out-of-range discounts and taxes, publication refused with no items / zero or two packages / mixed recurrence / disabled currency / no start date / overlap, publication recording approver + timestamp, archive idempotence, catalogue scope pairing, duplicate code, `version = max + 1`. |
| `pricing-security.spec.ts` | 13 | The public DTO declares no amount-bearing property and no catalogue/tenant field; the public controller does not spread the body and does not import the admin service; the switch is read before the first query; no service touches `pricingEstimate.update/delete`; the migration installs the trigger and the model has no `@updatedAt`; every error code has a 4xx/5xx status; 503/404 mappings; `toHttpException` keeps the payload and re-throws non-domain errors; both composition roots register the module; the route's own rate-limit key; `.env.example` ships the switch OFF. |

### Regression (PHASE 8.1 and the platform gates)

| Run | Result |
|---|---|
| `jest --runInBand src/lead src/common/rate-limit.middleware.spec.ts` | **3 suites, 22 tests, 22 passed** — lead intake, the public lead controller and the limiter are untouched and green. |
| `jest --runInBand src/architecture-boundaries.spec.ts src/runtime-policy.spec.ts src/prisma-drift-guard.spec.ts src/docker-artifact-guard.spec.ts` | **4 suites, 87 tests, 87 passed** — unchanged from the 8.1 baseline. This is the run that also proves the enum drift guard accepts the ten new enums (schema ⇄ migration history ⇄ generated client). |

**NOT run in this phase, and why:** the complete API suite (300+ tests) and the web suite. The web
suite is unaffected because this phase changed **no** file under `apps/web` (`git status` in §16); the
complete API suite contains the pre-existing HR failures that 8.1 attributed to uncommitted `hr.module.ts`
work in the tree, which this phase neither touches nor claims. The relevant subset above is what can
regress from a change to `core_db`'s schema, the rate limiter, the architecture gates and the lead path —
and it is green.

### Real-database probe (not a mock)

```
node .tmp-p82-db-probe.cjs
PHASE 8.2 DB PROBE: 15/15 checks passed
```

```
PASS  migration 20261030090000_pricing_catalog_and_estimates is applied
PASS  seven pricing tables exist -> PricingCatalog, PricingCatalogVersion, PricingCurrency,
                                   PricingDiscount, PricingEstimate, PricingItem, PricingTax
PASS  the append-only trigger exists on PricingEstimate -> PricingEstimate_append_only
PASS  seeded currencies exist and NONE is enabled -> AED:2:false EUR:2:false IRR:0:false
                                                    IRT:0:false USD:2:false
PASS  a GLOBAL catalogue inserts
PASS  a TENANT catalogue without a tenant is refused by the database -> 23514
PASS  a PUBLISHED version without a start date is refused by the database -> 23514
PASS  a decimal price survives the round trip EXACTLY -> 1234.5678
PASS  a non-subscription row carrying a period is refused by the database -> 23514
PASS  the stored amounts read back exactly and the JSON document is queryable
      -> {"subtotal":"1234.5678","first":"1234.5678","package":"core"}
PASS  the database REFUSES an UPDATE of a stored estimate -> 23001
      core_db."PricingEstimate" is append-only (PHASE 8.2): UPDATE was refused
PASS  the database REFUSES a DELETE of a stored estimate -> 23001
PASS  a PUBLIC estimate carrying a tenant is refused by the database -> 23514
PASS  a version that priced a snapshot cannot be deleted (RESTRICT) -> 23503
PASS  the probe left no rows behind -> 0
```

The probe runs entirely inside one transaction with per-failure savepoints and **rolls back**, so the
development database is byte-for-byte as it was found (the last check proves it).

---

## §16 Build and type-check results

| Check | Command (this shell has no usable `npx`) | Result |
|---|---|---|
| Type-check | `cmd /c "node E:\Ariya-Dev\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json & echo EXIT=%ERRORLEVEL%"` | **`EXIT=0`**, no diagnostics on stdout |
| New tests | `node --experimental-vm-modules …\jest.js --runInBand src/pricing` | **6 suites, 79 tests, 0 failed** |
| 8.1 regression | `… --runInBand src/lead src/common/rate-limit.middleware.spec.ts` | **22/22 passed** |
| Architecture gates | `… --runInBand src/architecture-boundaries.spec.ts src/runtime-policy.spec.ts src/prisma-drift-guard.spec.ts src/docker-artifact-guard.spec.ts` | **87/87 passed** |
| Prisma client | `node …\prisma\build\index.js generate --schema=prisma/core/schema.prisma` | `Generated Prisma Client (v5.22.0) to .\src\generated\core-client` |
| Migration | `node …\prisma\build\index.js migrate deploy --schema=prisma/core/schema.prisma` | `74 migrations found … All migrations have been successfully applied` |
| Migration state | `node …\prisma\build\index.js migrate status …` | `Database schema is up to date!` |
| Database probe | `node .tmp-p82-db-probe.cjs` | `15/15 checks passed` |
| Module bootstrap (DI) | `node -r ts-node/register/transpile-only src/pricing/.tmp-boot-probe.ts` (temporary probe, deleted afterwards) | `PASS PricingModule compiled and initialised (PrismaService connected)` — 3 controllers, 2 providers, `PricingEstimateService` exported, both services resolvable by type, clean close |

**The bootstrap probe is the one check that proves the DI graph, not just the types.** `tsc` cannot see a
provider that is declared but not registered, and a unit spec that constructs `new PricingEstimateService(mock)`
cannot either. The probe compiled the module with `@nestjs/testing`, called `init()` — which runs
`PrismaService.onModuleInit` and therefore really connected to `core_db` — resolved both services **by
class token**, and closed the module. It passed, and the probe file was removed so the tree carries no
temporary source.

**The web application was not rebuilt, and THIS PHASE changed no file under `apps/web`.** The working
tree does contain other in-flight web changes — `git status --porcelain -- apps/web` lists many,
8.1's marketing pages among them — and none of them belongs to this phase: the complete set of files
§20 lists is under `apps/api` and `docs/reports`. 8.1's `next build` evidence (`exit=0` in 121 s)
therefore remains the last statement about the site, and the pricing numbers appear there only when
`PUBLIC_PRICING_ENABLED` is on AND a price list is published — which §19 keeps out of scope.

**The running containers serve the OLD code.** `aria-erp-api` was not restarted and no image was built;
§18 lists the rebuild as a deployment step, not as something this phase performed.

---

## §17 Known limitations

1. **No admin UI.** The administrative routes exist and are permission-gated; nothing in `apps/web`
   calls them. Drafting a price list today is an API/curl operation. A console is 8.4/8.5 work.
2. **No `AuditLog` rows for publish/archive.** The actor is stored on the version (`publishedBy`) and
   logged, but the platform's audit table is not written. Wiring `AuditService` is a small change that
   belongs with the admin UI.
3. **No route enables a currency.** Enabling one is a deliberate SQL step today
   (`UPDATE "PricingCurrency" SET enabled = true WHERE code = 'IRT'`), because it is a commercial
   decision, not a technical toggle. A `PUT /admin/pricing/currencies/:code` is a 20-line addition when
   the business wants it in a console.
4. **Five currencies are seeded; adding another needs a row** (code + scale + label), and a scale above 4
   is refused by design.
5. **Discount rules are per bucket, not per line quantity:** `appliesToRefs` narrows by ref code and
   `minUsers` by count, but there is no tiered ("1–10 users = 0%, 11+ = 5%") table and no time-limited
   promotion. Adding tiers means a new table and a rule kind, not a rewrite: the engine already reads
   rules as data.
6. **Taxes are flat per bucket.** No inclusive-tax mode, no per-item tax class, no jurisdiction. What is
   taxable is a business decision (§19); the mechanism is `appliesTo` + `rate`.
7. **`employeeCount` is deliberately absent.** The brief warned that employee count and licensed users are
   not the same thing, and no approved rule makes an employee a priced user, so the request has no such
   field and every estimate declares `EMPLOYEE_COUNT_IS_NOT_A_PRICE_DRIVER`.
8. **Partial contract periods are charged in full** (an annual charge over 30 months is 3 periods). The
   assumption is recorded on the estimate (`PARTIAL_CONTRACT_PERIOD_CHARGED_IN_FULL`).
9. **Line items live in JSONB** (`lines`, `adjustments`). The seven scalar totals are SQL-queryable and
   indexed; per-line reporting would read the JSON.
10. **The dedupe window is time-based.** An identical public request after ten minutes stores a second
    snapshot with the same numbers. That is a deliberate record of a second question, not a bug, but it
    means "one row per configuration" is not a database guarantee.
11. **No caching.** Version resolution reads a catalogue's version rows per request. At this scale it is
    one indexed query; a cache would need an invalidation story tied to publication.
12. **No import/export or bulk item upload**, and no PDF/quotation rendering (8.4).
13. **`prettier --check` / `eslint` were not run** in this phase; the code follows the surrounding style
    and `tsc` is strict-clean, but formatting has not been machine-verified.

---

## §18 Deployment requirements

1. **Generate the client, then migrate, then start.** In `apps/api`:
   `npm run prisma:generate:core` → `npm run prisma:migrate:core` → (re)start the process. The migration
   is `20261030090000_pricing_catalog_and_estimates`; `migrate status` must read 74 migrations before the
   API is considered deployed.
2. **Rebuild the API image.** The containers currently running (`aria-erp-api`) carry the pre-8.2 code:
   the tables exist, but nothing calls them and the new routes 404. `docker compose build api` (or the
   deployment's equivalent) is required.
3. **Environment.** Nothing is required for the phase to be SAFE — the defaults are "off":
   `PUBLIC_PRICING_ENABLED` absent/`false`, `PUBLIC_PRICING_CATALOG_CODE` empty. Two optional knobs exist
   (`PUBLIC_PRICING_RATE_LIMIT_MAX`, `PUBLIC_PRICING_RATE_LIMIT_WINDOW_SECONDS`; defaults 30 / 3600).
4. **No new datasource, secret, port or service.** The module reads `core_db` through the existing
   `PrismaService`; the rate limiter uses the existing Redis client under a new key prefix
   (`rl:public-pricing:*`), which does not collide with `rl:login:*`, `rl:public-lead:*` or the auth
   actions.
5. **No web deployment is needed** for this phase (no web change).
6. **Rollback.** Reverting the API image is safe and sufficient: the migration is additive, nothing else
   reads the new tables, and Prisma has no `down` migration here. Dropping the seven tables would delete
   any snapshots already written — so a rollback that intends to KEEP history should revert the code only
   and leave the tables in place.

---

## §19 Configuration needed before public pricing can be enabled

In this order; the first four are business decisions, not engineering tasks.

1. **The approved price list itself.** Every package, module, service and support level, with a price and
   a charge model. Nothing in this repository invents one, and the schema cannot express a published price
   nobody configured.
2. **The currencies Aria invoices in**, and their scales (already seeded as ISO-4217 exponents):
   `UPDATE "PricingCurrency" SET enabled = true WHERE code = 'IRT'` — plus the decision on whether the
   default quoting currency is rial or toman.
3. **The tax regime**: what is taxable, at what rate, and on which bucket (`appliesTo`); and whether prices
   are quoted inclusive or exclusive (only exclusive is representable today — §17.6).
4. **The commercial model for user counts**: whether the base package includes users (`includedUsers`),
   whether licences are per named user (`quantityBasis`), and the minimum/maximum bounds per row.
5. **Then the mechanical steps**, via `admin/pricing` with an account holding `admin.system.settings`:
   create the catalogue → create version 1 → add items → optionally discounts and taxes → publish with an
   `effectiveFrom`. Publication requires an enabled currency and refuses an overlapping window, so these
   steps are self-checking.
6. **Then the two switches**, per environment: `PUBLIC_PRICING_CATALOG_CODE=<the catalogue code>` and
   `PUBLIC_PRICING_ENABLED=true`, followed by a restart.
7. **Only then may the website show a number.** Until step 6 the marketing site keeps 8.1's behaviour:
   commercial models described in words, and a request-for-quotation form that stores a real lead.

**Unresolved decisions, recorded rather than guessed:** the price values themselves; the invoicing
currencies; the tax rate and base (which 8.4's documents will need too); whether a dedicated `pricing.*`
permission domain should separate sales operations from platform administration (§13); whether employee
count should ever become a price driver (§17.7); and the rounding mode for currencies whose smallest unit
makes HALF_UP visible (the default is HALF_UP, recorded per version).

---

## §20 Files changed

**Added — API module** (`apps/api/src/pricing/`)

| File | Role |
|---|---|
| `pricing.constants.ts` | Engine/formula version, limits, the switch reader, the assumption vocabulary. |
| `pricing.errors.ts` | 36 stable refusal codes, their HTTP statuses, `PricingError`, `toHttpException`. |
| `pricing-money.ts` | The only door money uses: `toMoney`, `toRate`, `roundAmount`, `amountString`, `sumAmounts`, `assertCurrencyScale`. |
| `pricing-engine.ts` | The pure calculation (§6) and its refusal surface. |
| `pricing-version-selection.ts` | The pure effective-version decision (§9). |
| `pricing-snapshot.ts` | Reconstruction of a stored estimate from the row alone (§10). |
| `pricing-estimate.service.ts` | Public gate, catalogue resolution, calculation, snapshot persistence, dedupe, authorised reads. |
| `pricing-admin.service.ts` | Catalogue/version/item/discount/tax lifecycle, publication, archive. |
| `public-pricing.controller.ts` | `POST /public/pricing/estimate`. |
| `admin-pricing.controller.ts` | Catalogue, version, item, publish and archive routes. |
| `admin-pricing-rules.controller.ts` | Discount/tax routes, internal estimate, estimate reads. |
| `pricing.module.ts` | Wiring; `PricingEstimateService` exported for 8.3/8.4. |
| `dto/pricing-selection.dto.ts` | The public + internal selection contracts (no amounts). |
| `dto/pricing-admin.dto.ts` | Catalogue/version contracts, money and rate patterns. |
| `dto/pricing-item.dto.ts` | The item contract (money as a string). |
| `dto/pricing-rules.dto.ts` | Discount, tax, publication and listing contracts. |

**Added — tests** (`apps/api/src/pricing/`): `pricing-engine.spec.ts` (27),
`pricing-version-selection.spec.ts` (9), `pricing-snapshot.spec.ts` (8),
`pricing-estimate.service.spec.ts` (9), `pricing-admin.service.spec.ts` (13),
`pricing-security.spec.ts` (13).

**Added — database:**
`apps/api/prisma/core/migrations/20261030090000_pricing_catalog_and_estimates/migration.sql`.

**Added — evidence:** `apps/api/.tmp-p82-db-probe.cjs` (the real-database probe, re-runnable) and the
run logs `.tmp-p82-{specs,gates,tsc3,db-probe}.log` / `.tmp-p82-jest.json`. These are working artifacts,
not part of the build; they are listed so §15/§16 can be reproduced.

**Modified — schema:** `apps/api/prisma/core/schema.prisma` (ten enums, seven models, one `Tenant`
back-relation; every model carries the WHY comments this repository writes).

**Modified — wiring and configuration:**
`apps/api/src/app.module.ts`, `apps/api/src/core-app.module.ts` (register `PricingModule` in both),
`apps/api/src/common/rate-limit.middleware.ts` (the `public-pricing` budget),
`apps/api/.env.example` (the switch, the catalogue code, the rate budget).

**Modified — documentation:** this report.

**Generated, not hand-edited:** `apps/api/src/generated/core-client/**` (by `prisma generate`; the
directory is git-ignored, and `prisma-drift-guard.spec.ts` asserts it matches the schema).

**Not touched:** anything under `apps/web`, `apps/api/src/modules/**`, `apps/api/src/lead/**`, the
`commerce`, `hr`, `financial`, `production`, `inventory` and `correspondence` schemas and migrations, and
the runtime/datasource matrices.