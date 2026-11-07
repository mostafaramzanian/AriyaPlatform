# PHASE 8.3 — ENTERPRISE ROI CALCULATOR

**Status:** implemented, tested, and documented. **Public numerical pricing remains OFF
(`PUBLIC_PRICING_ENABLED=false`).**
**Phase:** 8.3 — follows the verified PHASE 8.1 (honest public surface + lead intake) and PHASE 8.2
(server-side pricing engine).
**Repository:** `E:\Ariya-Dev` (branch `ui-redesign`), API `apps/api`, website `apps/web`.

This report records what was **executed**, what was **measured**, and what was **not done**. Every
number in §14 and §15 is a command that ran in this working tree; a claim not backed by one is marked
as a limitation or as future work.

---

## 0. The three acceptance checks this phase was audited against

The requester named three failure modes a plausible-looking ROI calculator usually exhibits. They are
answered first, because they shaped the design rather than being patched in afterwards.

| # | The failure mode | What this implementation does | Where it is proved |
|---|---|---|---|
| 1 | **An unknown implementation price is treated as zero**, so a full ROI appears anyway | The cost basis is a three-way decision (`NONE` / `CUSTOMER_ESTIMATE` / `VERIFIED_PRICE`). If a verified price is asked for and the price list cannot supply one, the cost basis is `UNAVAILABLE` with a reason, and **`roi.percent`, `payback.months`, `firstYear.totalCosts` and `annual.netOperatingBenefit` are all `null`** — never `0`. The status becomes `OPERATIONAL_SAVINGS_ONLY` and the page prints "این خروجی فقط برآورد صرفه‌جویی عملیاتی است". The operational savings are still reported, because they do not depend on a price. | `roi-calculator.spec.ts` → "refuses to publish a cost figure for an unavailable quote, and keeps the savings"; `roi-estimate.service.spec.ts` → "returns operational savings only when the price list says the switch is off"; `roi-calculator.spec.ts` → "publishes null — not zero — for every figure that needs an UNDECLARED cost stream" |
| 2 | **One-time and recurring costs are confused**, so the first-year figure and the payback lie | Separate fields, separate buckets, separate published figures. `firstYear.totalCosts = oneTime + twelve months of recurring` from the *same* period, and both halves must be known for the sum to exist. The multi-year table puts the one-time cost in **year one only** and the recurring charge in every year. Payback is a cumulative cash flow, not `initialCost / monthlyBenefit`. | `roi-calculator.spec.ts` → "counts one-time costs in YEAR ONE only"; "sums the first year from the SAME period"; "accumulates the net cash flow year by year"; "interpolates inside the crossing year" |
| 3 | **The optimistic scenario is presented as a proven Aria result** | Every scenario is the **customer's own** realisable-savings rate multiplied by a declared, published, overridable factor (`0.5 / 1 / 1.25`). There is no benchmark in the module: no default savings rate, no default implementation duration, no `ROI_BENCHMARK` variable (the absence is documented in `.env.example`). Each scenario publishes the factor it used **and its provenance**, and the result carries `NO_ARIA_MEASURED_SAVINGS_RATE_IS_APPLIED` plus four limitations including `ARIA_HAS_NOT_MEASURED_THESE_RESULTS_FOR_THIS_ORGANISATION`. | `roi-scenarios.spec.ts` (7 tests); `roi-validation.spec.ts` → "states that no Aria benchmark is applied"; `roi-calculator.spec.ts` → "reports a NEGATIVE return rather than hiding it" |

---

## 1. Baseline findings (§2 of the phase instruction)

Recorded **before** any file was created, so a later reader can separate what this phase changed from
what was already there.

### 1.1 What already existed, and was reused rather than duplicated

| Capability | Where it lived | How 8.3 uses it |
|---|---|---|
| Public, unauthenticated route pattern | `apps/api/src/lead/public-lead.controller.ts`, `src/pricing/public-pricing.controller.ts` | The ROI controller copies it: `@Public()`, an allow-list DTO, the distributed limiter in front, structured refusals |
| Decimal arithmetic | `apps/api/src/pricing/pricing-money.ts` (`Prisma.Decimal`, no JS numbers for money, `Decimal(18,4)`) | `roi-money.ts` implements the **same rules** under its own `ROI_*` vocabulary; `roi-money.spec.ts` asserts the parity by running the same values through both |
| Domain errors as data | `apps/api/src/pricing/pricing.errors.ts` | `roi.errors.ts` mirrors the shape (stable codes, one mapping point) |
| Pricing + snapshots | PHASE 8.2 `PricingEstimateService.estimatePublic()` | The **only** thing ROI asks for a price, through one port (`roi-pricing.port.ts`) and one adapter |
| Rate limiting | `apps/api/src/common/rate-limit.middleware.ts` (Redis, per route) | A new `public-roi` budget (20/hour/IP default); no new mechanism |
| Composition roots | `app.module.ts` + `core-app.module.ts` | `RoiModule` registered in **both**, as `LeadModule` and `PricingModule` are |
| Website → API leg | `apps/web/src/lib/lead-intake.ts` + `src/app/api/book-demo/route.ts` | `roi-api.ts` + `src/app/api/roi/route.ts` use the same shape (`INTERNAL_API_URL`, five explicit outcomes, no payload logging) |
| Design system | `components/ui/{input,select,button,alert}.tsx`, `components/sections/PageSections.tsx` | The calculator is built only from these |
| Form validation | `apps/web/src/lib/validation.ts` (zod, one schema per form) | `roiCalculatorSchema` added next to `bookDemoFormSchema` |
| Honesty gate for public copy | `components/marketing/__tests__/PublicPricingHonesty.spec.ts` | The ROI page and component were **added to its scan list** |

### 1.2 What did not exist

- No ROI domain, no savings model, no scenario concept, no `roi` directory, no `POST /public/roi`
  route (zero `ROI` matches under `apps/api/src` before this phase).
- No public endpoint anywhere accepted a customer-supplied **amount**: PHASE 8.2's contract
  deliberately cannot carry one. The ROI contract is therefore the first place an amount arrives from
  the public web, which is why the anti-forgery rule in §9.4 exists.
- No business input was available to build a default savings rate from, and none was invented (§18).

### 1.3 Baseline test state (measured before editing)

```
cd apps/api
node --no-warnings --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/pricing
  → Test Suites: 6 passed, 6 total
  → Tests:       79 passed, 79 total

node --no-warnings --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/architecture-boundaries.spec.ts
  → Test Suites: 1 passed, 1 total
  → Tests:       28 passed, 28 total
```

Pre-existing conditions carried into this phase, **not** caused by it and **not** claimed as green:

- a large, unrelated set of uncommitted modifications (HR, commerce, messaging, CMS, web pages)
  existed before 8.3 began;
- the full API suite still contains the HR failures attributed in the PHASE 8.2 report; they were not
  run or claimed here;
- two website tests fail on this tree in `apps/web/src/lib/__tests__/hr-api.spec.ts` ("exposes no punch
  write and no self-service read"; "exposes no approval WRITE, no balance and no delete on the leave
  client"). `hr-api.ts` and its spec were modified **before** this phase; no PHASE 8.3 file touches
  them. Recorded in §14.3 as pre-existing.

---

## 2. Architecture and integration decisions

### 2.1 Files created (API, `apps/api/src/roi/`)

| File | Role | Imports |
|---|---|---|
| `roi-constants.ts` | version, limits, vocabularies, **scenario spread factors**, assumption + limitation codes | nothing |
| `roi.errors.ts` | `RoiError`, 26 stable codes, the ONE HTTP mapping point | `@nestjs/common` |
| `roi-money.ts` | exact decimal I/O: `toMoney`/`toRate`/`toHours`/`toQuantity`, `roundAmount`, `amountString`, `rateString`, `percentString` | `Prisma.Decimal` only |
| `roi-input.ts` | the input model as types (§4A–§4F) | types only |
| `roi-scenarios.ts` | resolves the three scenario factors + provenance; caps a rate at the declared hours | `roi-constants`, `roi-money` |
| `roi-validation.ts` | every rule a schema cannot express (overlaps, ambiguous periods, one rework basis, the cost-basis contract) | `roi-constants`, `roi-money`, `roi-input`, `roi-scenarios` |
| `roi-calculator.ts` | **THE PURE ENGINE** — benefits, costs, periods, ROI, payback, comparison | `roi-constants`, `roi-money`, `roi-validation` (types), `roi-scenarios` |
| `roi-pricing.port.ts` | the port + DI token between ROI and pricing | types only |
| `roi-pricing.adapter.ts` | the ONE file that knows both domains; maps a published price or a `PricingError` | `../pricing/pricing-estimate.service`, `../pricing/pricing.errors` |
| `roi-estimate.service.ts` | application service: validate → ask for a cost → calculate | the port |
| `roi.controller.ts` | `POST /public/roi/estimate`, `@Public()`, field-by-field mapping | the service |
| `roi.module.ts` | wiring: `imports: [PricingModule]`, binds the port to the adapter | both |
| `dto/roi-estimate.dto.ts` | the public perimeter | `class-validator`, `roi-constants`, `roi-money` |

### 2.2 The separation, and how it is enforced rather than asserted

```
HTTP → roi.controller.ts → roi-estimate.service.ts → roi-validation.ts → roi-calculator.ts
                                  │
                                  └─ ROI_IMPLEMENTATION_COST_PORT ─► roi-pricing.adapter.ts ─► PricingEstimateService (8.2)
```

- **`roi-calculator.ts` imports no pricing file, no framework, no Prisma service, no `process.env`, no
  clock.** Seven source-scan tests assert it (`roi-security.spec.ts` → "the calculator is a pure
  function").
- **Exactly one file names `PricingEstimateService`** (`roi-pricing.adapter.ts`), asserted by a test.
  The service does not, the module does not, the controller does not.
- **ROI never recomputes a price.** The adapter maps `totals.oneTimeTotal` → `oneTimeAmount` and
  `totals.annualRecurringTotal` → `annualRecurringAmount` and changes nothing else.
- **ROI is not coupled to 8.2's formula.** `ROI_FORMULA_VERSION = 'BENEFITS_MINUS_COSTS_CUMULATIVE'`
  is recorded per result and is deliberately different from `PRICING_FORMULA_VERSION =
  'ONE_TIME_PLUS_12X_RECURRING'`. Changing one cannot silently change the other.

### 2.3 Why a port instead of a direct import

The domain must be able to say "I need to know what Aria would charge" without knowing what a price
list is. The port gives three things: (a) the pure engine has no pricing dependency at all; (b) the
translation of a refusal into "unavailable" lives in one reviewable file; (c) a unit test can hand the
domain the exact quote a disabled deployment produces, with no database, no price list and no request.
`roi-estimate.service.spec.ts` does precisely that.

---

## 3. The input model (§4A–§4F)

Every amount is an **exact decimal string**, every count is a **whole number**, and the **period is in
the field name**. `undefined` (absent) and `"0"` (a true zero) are different answers everywhere.

**§4A Organization profile** — `companySize`, `departments`, `systemsUnderEvaluation`, `modules[]`,
`annualTransactionVolume`. *Descriptive only*: no formula reads it, so a missing field cannot change a
result, and the engine states `EMPLOYEE_COUNT_IS_NOT_A_PRICE_DRIVER`. Employee count is never treated as
licensed users.

**§4B Labour and process efficiency** — per process: `code` (unique slug), `label` (display only),
`activityGroup` (closed list of 10), `peopleInvolved`, `hoursPerPersonPerMonth`, `realizableSavingsRate`
(fraction), `loadedHourlyCost`, `confidence`. **One model, per person per month**; a customer who knows
only a total enters `peopleInvolved: 1` (published as
`PER_PERSON_HOURS_MODEL_USE_ONE_PERSON_FOR_A_TOTAL`), which removes the double-multiplication §5A warns
about instead of guessing which number a caller meant.

**§4C Existing system costs** — per system: `code`, `category` (6), `annualAmount`, **`avoidableRate`**,
`confidence`. `1` = "we intend to stop paying this", `0` = "we will keep paying it", `0.4` = "we expect
to keep 60%". The retained share is **published** (`retainedSystemCosts`) and never spent as a benefit.

**§4D Rework and errors** — exactly ONE basis: `currentAnnualReworkCost`, **or**
`currentAnnualErrorCount` × `averageImpactPerError`. Both → refused; neither → refused (never a zero).
`avoidableReworkRate` is required. An optional `systemCode` ties the rework to a declared system and
enables the overlap rule.

**§4E Implementation cost** — `source` is the caller's decision: `NONE` (out of scope),
`CUSTOMER_ESTIMATE` (their own figures, labelled as such), `VERIFIED_PRICE` (ask the published price
list; the request then carries a pricing selection and **no amount at all**).

**§4F Recurring costs** — the platform's own recurring charge lives in `implementationCost`
(`annualRecurringAmount` **or** `monthlyRecurringAmount`, never both). `recurringCosts` holds the
customer's *other* operating costs (`hosting{Monthly,Annual}Amount`,
`operationalAdmin{Monthly,Annual}Amount`, `otherAnnualAmount`). **Subscription and support fields do not
exist in either contract**, so the double count cannot be written down at all (§8.3).

---

## 4. Financial formulas (§5A–§5I)

| Id | Formula | Implemented in | Notes |
|---|---|---|---|
| §5A | `monthlyHoursSaved = people × hoursPerPersonPerMonth × realizableSavingsRate`<br>`annualLaborSavings = monthlyHoursSaved × loadedHourlyCost × 12` | `roi-validation.ts` (per line) + `roi-calculator.ts` (per scenario rate) | Hours are multiplied first, the rate second, the money last, and the result is rounded once |
| §5B | `annualAvoidedSystemCosts = Σ (annualAmount × avoidableRate)` | `roi-calculator.ts` | The retained share is published separately |
| §5C | `annualReworkSavings = currentAnnualReworkCost × avoidableReworkRate` | `roi-validation.ts` | `currentAnnualReworkCost` may itself be `errorCount × averageImpact` |
| §5D | `grossBenefits = labor + avoidedSystems + rework + other` | `roi-calculator.ts` | Only separately declared, separately validated lines |
| §5E | `netOperatingBenefit = grossBenefits − recurringCosts` | `roi-calculator.ts` | `null` if **either** stream is unknown |
| §5F | `firstYearNet = grossBenefits − (oneTime + 12 × recurring)` | `roi-calculator.ts` | Both halves must be known, or the figure is `null` |
| §5G | `ROI% = (cumulativeBenefits − cumulativeCosts) / cumulativeCosts × 100` | `roi-calculator.ts` | Withheld (with a reason) if costs are unknown or zero |
| §5H | Payback by cumulative cash flow, interpolated monthly inside the crossing year | `roi-calculator.ts` → `computePayback` | Never `initialCost / monthlyNet`; a non-positive year cannot produce a payback |
| §5I | Year 1..N: one-time in year 1 only, recurring every year, cumulative column | `roi-calculator.ts` → `buildPeriods` | **No discount rate, no NPV** — published as `NO_DISCOUNT_RATE_AND_NO_NPV_APPLIED` |

Worked example used verbatim in the tests (`roi-calculator.spec.ts`): 10 people × 20 h × 0.30 × 100 =
**72 000**, a 120 000 licence fully retired, a 300 000 one-time cost and 60 000 a year recurring:
benefits `192 000`/yr, net operating `132 000`, year-1 net `−168 000`, cumulative `−36 000` → `+96 000`
in year three, **ROI 20.00 %** over three years, **payback 28 months** (three months plus part of the
third year, rounded up).

---

## 5. Period normalization (§4F)

There is exactly **one** conversion in the engine: `ANNUAL = MONTHLY × 12`, performed in
`normalizeRecurringCosts` and in the platform-recurring branch of `normalizeImplementationCost`.

- **Every field name carries its period** (`...MonthlyAmount`, `...AnnualAmount`, `...OneTimeAmount`),
  so monthly, annual and one-time figures cannot be mixed by accident — there is no field called
  `amount`.
- **Both forms of the same cost at once is refused** (`ROI_PERIOD_AMBIGUOUS`) rather than resolved by
  guessing: `hostingMonthlyAmount` + `hostingAnnualAmount`, `operationalAdminMonthlyAmount` +
  `operationalAdminAnnualAmount`, `monthlyRecurringAmount` + `annualRecurringAmount`.
- A conversion is **published** as `MONTHLY_RECURRING_AMOUNTS_NORMALISED_TO_ANNUAL_12X`, and each
  normalised line carries `normalisedFromMonthly: true`.
- One-time costs are never added to recurring ones to produce "the cost": the only place they meet is
  `firstYear.totalCosts`, whose name says which period it covers, and the multi-year table keeps them in
  separate columns.

---

## 6. Decimal precision and rounding (§5)

- **Arithmetic is `Prisma.Decimal` (decimal.js) throughout.** A monetary value is never a JavaScript
  number: `toMoney(12.5, …)` throws `ROI_PRECISION_VIOLATION`, and the wire contract accepts only
  decimal **strings** (`"1250"`, `"1250.5"`). `roi-money.spec.ts` proves `0.1 + 0.2 = 0.3` exactly.
- **One rounding event per line.** Each benefit or cost line is rounded once to the reporting scale
  (`roundAmount`), and every total is the **exact sum of already-rounded lines** — the same rule PHASE
  8.2 applies to a price, so the arithmetic a reader performs on screen matches the number printed.
  `roi-calculator.spec.ts` asserts it ("the gross total is the sum of the lines").
- **Scale.** A verified price's `PricingCurrency.scale` governs the whole response
  (`reportingScaleBasis: 'PRICE_LIST_SCALE'`) so a price and an estimate cannot sit in one table quoted
  to different precisions. Without a price list figure the declared display convention governs
  (`'DISPLAY_CONVENTION'`: 2 decimals, or 0 for the IRR/IRT the platform's own table declares as having
  no minor unit), because four decimals on an estimate would be the artificial precision §6 forbids.
  The basis is published in every response.
- **Rounding mode** is `HALF_UP`, declared as a constant (`ROI_ROUNDING_MODE`) and reported per result.
  An unsupported mode is refused, never defaulted.
- **Rates** are fractions with up to 6 decimals, published at 4 (`0.2500`); **percentages** at 2
  (`25.00`, `-55.00`); **payback** in whole months, rounded up.

## 7. Scenario assumptions and provenance (§6)

| Scenario | Factor applied to the customer's own rate | Provenance published |
|---|---|---|
| `CONSERVATIVE` | `0.5` | `CUSTOMER_RATE_SCALED_BY_CONFIGURED_SPREAD` |
| `EXPECTED` | `1` (their rate unchanged) | `CUSTOMER_RATE_APPLIED_UNCHANGED` |
| `OPTIMISTIC` | `1.25`, capped at 100 % of the declared hours | `CUSTOMER_RATE_SCALED_BY_CONFIGURED_SPREAD` |

- The factors are a **declared constant** (`ROI_SCENARIO_SPREAD`), not a benchmark: the point is to show
  how much a conclusion depends on an assumption, and the phase forbids presenting a saving percentage
  as a measured Aria outcome.
- **A caller may override any factor** (`scenarioOverrides`), within `[0, 4]`; the result then records
  `CALLER_SUPPLIED_SCENARIO_RATE`. An out-of-range factor is refused rather than silently capped
  (`ROI_SCENARIO_RATE_INVALID`).
- A scaled rate above 100 % is **capped at the declared hours** and the cap is reported on the line
  (`capped: true`, note `LABOUR_RATE_CAPPED_AT_THE_DECLARED_HOURS:<code>`) plus
  `SCENARIO_RATE_CAPPED_AT_ONE_HUNDRED_PERCENT_OF_DECLARED_HOURS`.
- The scenario multiplies **the rate**, then the whole calculation runs again. It never scales a total,
  which would scale the rework saving and the avoided licence too.
- Determinism: `resolveScenarioMultipliers` is a pure function; the three scenarios appear in a fixed
  order; the response carries **no timestamp**, so two identical requests produce byte-identical JSON
  (`roi-calculator.spec.ts` → "produces an identical result for identical input").

## 8. Missing-data behaviour (§7)

| Situation | What happens |
|---|---|
| `recurringCosts` **absent** | `missingInputs: ['recurringCosts']`; `annual.recurringCosts`, `netOperatingBenefit`, `firstYear.totalCosts`, `firstYear.netBenefit` are **`null`**; ROI and payback `NOT_APPLICABLE`; status `OPERATIONAL_SAVINGS_ONLY` |
| `recurringCosts: {}` | The customer **declared** there are none: total `0`, assumption `NO_OTHER_RECURRING_COSTS_DECLARED` |
| `rework` absent | No rework line at all (not a zero line); `missingInputs` includes `rework`; `NO_REWORK_SAVINGS_DECLARED` |
| `systemCosts` absent vs `[]` | Absent → reported missing; `[]` → "we have none" |
| A cost basis is `UNAVAILABLE` | Every cost-derived figure is `null`; the reason is published (`ROI_COST_BASIS_REASONS`) |
| Total cost is zero | ROI and payback withheld with `TOTAL_COSTS_ARE_ZERO_OR_UNAVAILABLE` — no division by zero |
| Any missing input | `MISSING_INPUTS_ARE_EXCLUDED_AND_REPORTED_NOT_TREATED_AS_ZERO` and a `dataQuality.statement` the page can print verbatim |

**Overlap and double-count rules (enforced, not documented-only):**

1. Two labour processes claiming savings in the **same `activityGroup`** → refused
   (`ROI_LABOR_OVERLAP_UNACKNOWLEDGED`) unless the caller sends `overlappingLaborAcknowledged: true`,
   which is then published.
2. A **rework line against a system declared 100 % avoidable** → refused (`ROI_BENEFIT_OVERLAP`):
   retiring a system and still paying its errors cannot both be true.
3. **Two bases for rework** → refused (`ROI_REWORK_BASIS_AMBIGUOUS`); **neither** →
   `ROI_REWORK_BASIS_REQUIRED`.
4. **The platform's subscription/support declared under other recurring costs** → refused
   (`ROI_COST_OVERLAP`); the fields do not exist in the contract anyway.
5. **Duplicated codes** inside any collection → `ROI_DUPLICATE_BENEFIT_CODE`.
6. A **monthly and an annual form of the same cost** → `ROI_PERIOD_AMBIGUOUS`.
7. **No benefit with a calculable value** → `ROI_NO_BENEFIT_INPUT` (never an answer full of zeroes).

---

## 9. API endpoints (§8)

### 9.1 The surface

| Method | Path | Auth | Writes |
|---|---|---|---|
| `POST` | `/api/v1/public/roi/estimate` | none (`@Public()`) | **nothing** |

One route. §8 asks for the smallest appropriate surface, and the smallest surface that answers the
product question is a calculation: no save-analysis endpoint, no scenario CRUD, no `savedId`, no tenant.

### 9.2 Request (abridged; the DTO is the authority)

```jsonc
{
  "currencyCode": "IRR",
  "evaluationPeriodYears": 3,
  "organization": { "companySize": "51-200", "departments": 4, "systemsUnderEvaluation": 1, "modules": ["hr"] },
  "laborProcesses": [
    { "code": "process-1", "activityGroup": "MANUAL_DATA_ENTRY", "peopleInvolved": 5,
      "hoursPerPersonPerMonth": "12.5", "realizableSavingsRate": "0.40",
      "loadedHourlyCost": "1000000", "confidence": "CUSTOMER_ESTIMATE" }
  ],
  "systemCosts": [ { "code": "existing-system", "category": "OVERLAPPING_SYSTEM",
      "annualAmount": "900000000", "avoidableRate": "1.00", "confidence": "CUSTOMER_ESTIMATE" } ],
  "rework": { "currentAnnualReworkCost": "120000000", "avoidableReworkRate": "0.50",
      "confidence": "CUSTOMER_ESTIMATE" },
  "implementationCost": { "source": "CUSTOMER_ESTIMATE", "oneTimeAmount": "5000000000",
      "monthlyRecurringAmount": "250000000" },
  "recurringCosts": { "hostingMonthlyAmount": "20000000" },
  "overlappingLaborAcknowledged": false
}
```

### 9.3 Response — the fields that carry the honesty

`status` (`FULL_ROI` | `OPERATIONAL_SAVINGS_ONLY`), `engineVersion`, `formulaVersion`, `currencyCode`,
`currencyScale`, `reportingScaleBasis`, `costBasis` (state, source, reason, three amounts, and the
pricing reference when a price list supplied them), `scenarios[]` (lines, `annual`, `firstYear`,
`evaluationPeriod`, `roi`, `payback`, `notes`), `comparison[]`, `dataQuality` (missing inputs, whether
unverified inputs are present, whether a verified price is present, printable statement),
`laborCapacity` (declared vs claimed monthly hours, and the share), `assumptions[]`, `limitations[]`.

### 9.4 Refusals and the anti-forgery rule

- **429** from the distributed limiter (`public-roi`, 20/hour/IP default) *before* the handler runs.
- **422/400** with `{ code, message, details }` for anything the domain refuses; **no 5xx** for a bad
  request. `toHttpException` is the single mapping point.
- **503** only when the pricing service cannot be reached *and* a verified price was requested.
- The request cannot name a catalogue, a tenant, a user or a price list (source-scan test). The pricing
  selection it may carry has `packageCode/moduleCodes/serviceCodes/supportCode/licensedUsers/
  contractMonths` and **no amount field**.
- `source: VERIFIED_PRICE` **refuses any amount in the same request** (`ROI_COST_BASIS_INVALID`), so a
  caller cannot overwrite an authoritative price with its own figure.

---

## 10. Persistence and privacy decisions (§9)

**Decision: the ROI calculator persists nothing.** No table, no migration, no lead, no analytics event,
no cache, no log line containing an amount.

- §9 asks for the persistence decision **before** the implementation. A what-if is useful the moment it
  is displayed; storing it would create a record of prospects' salary levels, headcount, error rates and
  licence spend with no product requirement to justify it.
- **The only write in the whole path is PHASE 8.2's own append-only `PricingEstimate` snapshot**, and
  only when a caller explicitly asks Aria to price a configuration (`source: VERIFIED_PRICE`). That is
  8.2's designed behaviour for a public estimate, written by 8.2's service, with its dedupe window.
- The response carries **no timestamp** — both a determinism property and a privacy one: it cannot be
  correlated with access logs to reconstruct a submission.
- The controller logs **the outcome** (`status`, `costBasis.state`, `costBasis.source`, `currencyCode`,
  engine version, scenario count) and nothing else; a test asserts the log call cannot contain `dto.`,
  `input.`, `amount` or `selection`.
- No link to `Lead` is created. Attaching an analysis to a lead is a product-and-consent decision with a
  retention policy; it is listed in §18 as open.

---

## 11. Website routes and UI components (§10/§11/§12)

| File | Role |
|---|---|
| `apps/web/src/app/(marketing)/roi/page.tsx` | The page: hero, the calculator, a plain-language explanation of the method, and a CTA to `/request-demo`. Uses `PublicLayout`, `HeroSection`, `CTASection` |
| `apps/web/src/components/marketing/RoiCalculator.tsx` | The client calculator: 3 input steps + results, built only from `Input`, `Select`, `Button`, `Alert` |
| `apps/web/src/lib/roi.ts` | Result types + `formatAmount`/`formatPercent`/`formatPayback` + the label and disclaimer vocabulary |
| `apps/web/src/lib/roi-request.ts` | Form → API translation: exact percentage→fraction conversion, Persian digits, omission of empty fields |
| `apps/web/src/lib/validation.ts` | `roiCalculatorSchema` (zod), shared by the component and the route handler |
| `apps/web/src/lib/roi-api.ts` | Server-side fetch to the API with five explicit outcomes |
| `apps/web/src/app/api/roi/route.ts` | The Next handler: validates with the same schema, forwards, returns the result or a message |
| `apps/web/src/components/common/Header.tsx` | Navigation entry ("محاسبه‌گر بازگشت سرمایه" → `/roi`) |

§10's behaviours, and where they live: clear labels and help text (every field), correct currency and
period labels (`واحد پول محاسبه`, `دورهٔ ارزیابی`, per-field period names), validated inputs (zod, shared
with the server), keyboard-accessible controls (native inputs/selects, `aria-current` on the step list,
`aria-busy` on submit, `aria-live` on the results region), loading and error states
(`در حال محاسبه...`, `Alert`), responsive layouts (`grid-cols-1 sm:grid-cols-2`), a visible split between
one-time and recurring costs (separate fields plus a first-year card labelled "یکباره + ۱۲ ماه"), a
scenario comparison table, visible assumptions and data-quality indicators, the explicit "estimate, not
a guarantee" text **above** the numbers, a restart button, and a path to `/request-demo` that says a
proposal has not been issued.

**Not offered on the site, on purpose:** asking Aria to price a configuration (`VERIFIED_PRICE`). The API
supports it and its tests cover it, but with public pricing switched off it can only answer
"unavailable", and a button that always produces "we cannot price this" would be theatre. The page
therefore offers the two options that work today — the visitor's own estimate, or no cost in scope — and
§17 records the step that turns the third one on.

**Localization:** the whole feature is Persian/RTL, consistent with the existing marketing surface, and
`dir`/logical CSS properties (`ps-`/`pe-`/`ms-`/`me-`) are used by the shared components it composes.
No English translation was produced and none is claimed (§12 forbids claiming one).

## 12. Security and abuse controls (§13)

| Control | Implementation | Test |
|---|---|---|
| Request volume | Redis limiter, `public-roi` budget, per IP | `roi-security.spec.ts` → "gives the public ROI route its own rate budget" |
| Payload size / complexity | `ArrayMaxSize` on every collection (40 processes, 40 systems, 50 modules), `@Max` on every count, hours ≤ 744 | DTO + `roi-validation.spec.ts` → "bounds the number of processes" |
| Extreme values / precision | Money: ≤ 14 integral digits, ≤ 4 decimals; rates ≤ 6 decimals | `roi-money.spec.ts` |
| Negative values | Refused at the shape layer (patterns) and again semantically (`ROI_AMOUNT_NEGATIVE`) | `roi-validation.spec.ts` |
| Invalid decimal strings | `ROI_AMOUNT_INVALID` / `ROI_RATE_INVALID` / `ROI_HOURS_INVALID` | `roi-money.spec.ts` |
| Unknown fields | Global `forbidNonWhitelisted` + an explicit refusal inside validation | `roi-security.spec.ts`; `roi-validation.spec.ts` → "refuses a field the contract does not declare" |
| Client-supplied prices | `VERIFIED_PRICE` refuses any amount in the same request | `roi-validation.spec.ts` → "refuses amounts alongside a request for a verified price" |
| Repeated expensive lookups | The pricing service is called **at most once per request**, and only for `VERIFIED_PRICE` | `roi-estimate.service.spec.ts` → "asks the price list EXACTLY once" / "does not call the pricing port at all" |
| Cross-tenant data | Not reachable: the route reads no tenant's data and holds no tenant context | `roi-security.spec.ts` → "the route persists nothing and owns no data" |
| Injection through labels | Labels are `@MaxLength(120)` display-only strings; nothing parses them | DTO |
| Logging of input | The handler logs an outcome only | `roi-security.spec.ts` → "logs the OUTCOME and never the request" |
| Caching | None on this path | `roi-api.ts` uses `cache: 'no-store'` |

**Public numerical pricing stays OFF.** `.env.example` still ships `PUBLIC_PRICING_ENABLED=false` and an
empty `PUBLIC_PRICING_CATALOG_CODE`, and a test asserts both lines are still there.

---

## 13. Database changes (§13 of the report brief)

**None.** No Prisma schema change, no migration, no seed, no new table or column. The ROI module reads
nothing and writes nothing itself; the only table it can cause a write to is 8.2's `PricingEstimate`
snapshot, through 8.2's service, and only for a `VERIFIED_PRICE` request. `roi-security.spec.ts` asserts
both halves of this: no file under `src/roi` (specs excluded) contains a `prisma.` call, and no directory
under `prisma/core/migrations` contains `roi` in its name.

For completeness (and because a deployer needs it): the tree does contain **one untracked migration
directory from PHASE 8.2**, `prisma/core/migrations/20261030090000_pricing_catalog_and_estimates/`. It
belongs to 8.2, not to this phase, but if that phase has not been deployed yet, `prisma migrate deploy`
must run before the verified-price path can return anything.

---

## 14. Tests executed, and their exact results

All commands were run in this working tree on the date of this report. `npm` is blocked in this
environment by the PowerShell execution policy, so Jest is invoked exactly as the package's own
`test` script invokes it: `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js`
(`--no-warnings` is added to keep Node's experimental-API notice out of the captured output).

### 14.1 API — the new ROI suites

```
cd apps/api
node --no-warnings --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/roi
```

| Suite | What it holds |
|---|---|
| `roi-money.spec.ts` | precision, patterns, hours/counts, rounding, publication, **parity with 8.2's money module** |
| `roi-validation.spec.ts` | currency/period, organization, the labour formula, duplicate codes, the overlap rule, system costs, rework bases, recurring periods, the cost-basis contract, "no benefit" refusal, qualifiers |
| `roi-scenarios.spec.ts` | determinism, spread + provenance, caller overrides, range refusal, the 100 %-of-declared-hours cap |
| `roi-calculator.spec.ts` | every formula, the cap, avoidable vs retained, rework, other benefits, recurring rules, first-year and multi-year, ROI, payback, cost basis, data quality, determinism, no mutation |
| `roi-estimate.service.spec.ts` | the service with a stub port, the adapter against a fake pricing service, DI wiring |
| `roi-security.spec.ts` | purity by source scan, no persistence, the DTO perimeter, the controller's mapping and logging, both composition roots, the rate budget, `.env.example`, error mapping, **money is never a JSON number** |

**Result: `Test Suites: 6 passed, 6 total` — `Tests: 151 passed, 151 total`.**

### 14.2 API — regression, run together with PHASE 8.2

```
node --no-warnings --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/roi src/pricing
  → Test Suites: 12 passed, 12 total
  → Tests:       230 passed, 230 total        (151 new + 79 from PHASE 8.2, all still green)
```

```
node --no-warnings --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand src/architecture-boundaries.spec.ts
  → Test Suites: 1 passed, 1 total
  → Tests:       28 passed, 28 total
```

And the final gate of the phase, all three paths in a single Jest invocation:

```
node --no-warnings --experimental-vm-modules ../../node_modules/jest/bin/jest.js --runInBand \
  src/roi src/pricing src/architecture-boundaries.spec.ts
  → PASS  src/architecture-boundaries.spec.ts (49.167 s)
  → PASS  src/roi/{roi-estimate.service,roi-security,roi-money,roi-scenarios,roi-validation,roi-calculator}.spec.ts
  → PASS  src/pricing/{pricing-security,pricing-estimate.service,pricing-engine,pricing-admin.service,
                       pricing-snapshot,pricing-version-selection}.spec.ts
  → Test Suites: 13 passed, 13 total
  → Tests:       258 passed, 258 total
  → Time:        56.63 s
```

The architecture gate matters here because it enforces the composition-root rules: `RoiModule` is now
part of the "combined runtime is a deterministic superset of Core" assertion, of the "business modules
stay out of `CoreAppModule`" rule, and of the datasource-ownership matrix — and all of it still passes.
No suite was skipped, and no ROI test is excluded from the run: `src/roi` was also run **alone** to
confirm the split (`6 suites / 151 tests`), so the 8.2 numbers above are a genuine subset of the 258.

### 14.3 Website

```
cd apps/web
node --no-warnings ../../node_modules/jest/bin/jest.js \
  src/lib/__tests__/roi-request.spec.ts src/lib/__tests__/roi-api.spec.ts \
  src/components/marketing/__tests__/RoiCalculatorHonesty.spec.ts
  → Test Suites: 3 passed, 3 total
  → Tests:       34 passed, 34 total
```

```
node --no-warnings ../../node_modules/jest/bin/jest.js src/lib/__tests__ src/components/marketing src/components/sections
  → Test Suites: 1 failed, 39 passed, 40 total
  → Tests:       2 failed, 656 passed, 658 total
```

**The two failures are pre-existing and unrelated**: `src/lib/__tests__/hr-api.spec.ts` →
"HR attendance contract › exposes no punch write and no self-service read" and
"HR leave contract › exposes no approval WRITE, no balance and no delete on the leave client".
`apps/web/src/lib/hr-api.ts` and its spec were already modified in this working tree before PHASE 8.3
began (verified with `git status`), no PHASE 8.3 file touches them, and the assertions are about the HR
client's surface — a different domain. They are recorded here rather than fixed, because fixing an
unrelated module's contract inside this phase would be a change nobody asked for.

### 14.4 What the tests deliberately do **not** do

- No test asserts a real HTTP round trip: there is no Nest e2e harness for this route. The controller is
  covered by DI wiring, a field-by-field mapping scan, and the service's own tests, but a live
  `POST /public/roi/estimate` against a booted application is **not** part of this phase's evidence.
- No test boots the module against a database. PHASE 8.2 verified its module boot with a probe; for
  ROI the wiring is verified with `Test.createTestingModule` and the port/adapter pair, and the claim is
  limited to that.
- No browser/component-rendering test (`@testing-library/react` is not configured for this app); the
  calculator is covered by source scans and by the pure functions it depends on.

---

## 15. Builds and type checks

```
cd apps/api
node ../../node_modules/typescript/bin/tsc --noEmit
  → EXIT=0

cd apps/web
node ../../node_modules/typescript/bin/tsc --noEmit
  → EXIT=0
```

Both were re-run **after** the final edits of the phase (the recurring-cost model change, the DTO and
controller updates, and the `validation.ts` preprocessors), and both are clean.

**Not run, and not claimed:** `npm run build` (the Nest/Next production build), the API e2e suites, the
Docker image rebuild, and `prisma migrate status`. `npm` is unavailable in this environment, and none
of those steps is required to validate a phase that adds no schema, no dependency and no new boot-time
provider to an existing module graph — but a deployment will need one of them (§17).

---

## 16. Known limitations (each one a decision, not an oversight)

1. **The website does not offer the verified-price path.** The API implements and tests it; the page
   offers a customer estimate or no cost. Consequence: on today's site a full ROI always rests on a
   **customer-entered** cost, and the response labels it `CUSTOMER_ESTIMATE`.
2. **One existing-system cost and one rework line in the UI**, while the API accepts up to 40 of each.
   The form is a deliberately small first version; the extra rows are a UI task, not an engine gap.
3. **No discount rate and no NPV.** Deliberate (§5I): both need an agreed rate convention, and inventing
   one would be the kind of financial assumption this phase was told not to make.
4. **Benefits are assumed to run for the whole evaluation period** at a constant annual rate
   (`BENEFITS_ASSUMED_TO_RUN_FOR_THE_WHOLE_EVALUATION_PERIOD`). Ramp-up curves are not modelled.
5. **Payback is reported in whole months, rounded up**, and only when the cumulative cash flow actually
   crosses zero inside the period. A crossing inside a year is interpolated at that year's average
   monthly rate, not month-by-month.
6. **No phased implementation costs**: the whole one-time cost lands in year 1.
7. **The engine is Persian-facing only.** No English strings were produced; §12 forbids claiming a
   translation that was not done.
8. **No live HTTP test of the route** and no browser test of the component (§14.4).
9. **A capped optimistic scenario can equal the expected one**: with a 90 % customer rate, ×1.25 is
   capped at 100 % of the declared hours and is reported as capped. Correct, but surprising to a reader.
10. **Currency support is the five codes the platform's own table declares** (IRR, IRT, USD, EUR, AED).
    A verified price in another currency is refused rather than converted, by design.

## 17. Deployment requirements

This phase adds **no schema, no dependency and no environment variable that must be set**. What it adds
is a route and a page:

1. **Rebuild the API image.** A running container serves the code baked into it; the ROI route will 404
   until the image is rebuilt — the same requirement PHASE 8.2 recorded.
2. **Rebuild the web image** (or redeploy the Next app) so `/roi`, the navigation entry and `/api/roi`
   exist.
3. **No migration to apply.** `prisma migrate deploy` is not required by this phase.
4. **Optional tuning**, both with safe defaults, documented in `apps/api/.env.example`:
   `PUBLIC_ROI_RATE_LIMIT_MAX` (default `20`) and `PUBLIC_ROI_RATE_LIMIT_WINDOW_SECONDS` (default
   `3600`).
5. **Leave `PUBLIC_PRICING_ENABLED=false`.** Nothing in the ROI page changes if it is switched on (the
   page does not call the verified-price path), but the API's `VERIFIED_PRICE` basis would begin
   returning real figures instead of `UNAVAILABLE`.
6. **`INTERNAL_API_URL`** (optional, server-only): in the containerised deployment the Next server must
   reach the API by service name (`http://api:3001/api/v1`). Unset falls back to the public base, which
   is correct for local development.

## 18. Outstanding business decisions (nothing here was guessed)

1. **The approved price list.** Until a real price list exists (an `enabled` currency, a published
   version), the calculator cannot show a full ROI based on Aria's own price — only one based on the
   customer's estimate. This is the single biggest input blocking the feature's full value.
2. **Which currencies the business invoices in.** `PricingCurrency` still seeds IRR/IRT/USD/EUR/AED with
   `enabled = false`.
3. **The tax regime**, for PHASE 8.4's commercial documents.
4. **Whether an ROI analysis should ever be stored — and for how long, under what consent.** Today it is
   not stored at all (§10); attaching one to a `Lead` would need a retention and access policy.
5. **Whether the spread factors (`0.5 / 1 / 1.25`) are the ones the business wants.** They are a
   declared, published, overridable sensitivity range, not measured data, and they live in one constant.
6. **Whether to publish an English version** of the page.
7. **Which existing-system categories a sales team wants pre-listed** (the engine accepts six; the UI
   sends `OVERLAPPING_SYSTEM` for its single row).

---

## 19. Implemented vs planned

**Implemented and verified in this phase**

- The pure engine: `roi-calculator.ts` (benefits, costs, first-year, evaluation period, ROI, payback,
  cost basis, data quality, scenarios) with no framework, pricing, clock or env dependency.
- The versioned contracts: `roi-input.ts` (base rates, cost basis, DTO shapes) and the result types in
  `roi-calculator.ts`, stamped with `engineVersion` / `formulaVersion`.
- Validation: `roi-validation.ts` (shape, semantics, the labour-hours rule, duplicate codes, the
  overlapping-labour acknowledgement, the recurring-period rule, "no benefit" refusal, the cost-basis
  contract) plus `roi-money.ts` (exact-decimal parsing, patterns, rounding, publication).
- The three scenarios with published provenance and caller overrides, including the
  "100 % of declared hours" cap.
- The three-way cost basis and the `UNAVAILABLE` / `OPERATIONAL_SAVINGS_ONLY` path.
- The pricing port/adapter, the service, the controller, the DTO, the error vocabulary and the module,
  registered in **both** composition roots.
- The public route's own rate-limit budget, and the two optional env tunables documented in
  `.env.example`.
- The website: page, hero, CTA link, navigation entry, the client calculator, display helpers, the
  form→API translation, the shared zod schema, and the Next route handler.
- The evidence: 6 API ROI suites (151 tests), 3 web suites (34 tests) plus source-scan honesty tests,
  the architecture-boundaries gate (28 tests), and the PHASE 8.2 regression (79 tests) all green.

**Planned, not implemented (and why)**

| Item | Blocker |
|---|---|
| The verified-price option in the UI | §18.1 — no approved price list exists |
| Multiple existing-system / rework rows in the UI | UI work only; the API already accepts 40 |
| Phased implementation costs | Not specified by the business |
| NPV / discount rate | §18.3-adjacent — needs an agreed rate convention |
| A saved-analysis endpoint | §18.4 — needs a retention and consent decision |
| English translation | §18.6 — not requested |
| A live HTTP / browser test of the route and page | No harness exists for it in either app |

---

## 20. File inventory

**API — new**

```
apps/api/src/roi/roi-constants.ts              roi.errors.ts
apps/api/src/roi/roi-money.ts                  roi-input.ts
apps/api/src/roi/roi-scenarios.ts              roi-validation.ts
apps/api/src/roi/roi-calculator.ts             roi-pricing.port.ts
apps/api/src/roi/roi-pricing.adapter.ts        roi-estimate.service.ts
apps/api/src/roi/roi.controller.ts             roi.module.ts
apps/api/src/roi/dto/roi-estimate.dto.ts
apps/api/src/roi/*.spec.ts   (money, scenarios, validation, calculator, estimate.service, security)
```

**API — modified**

```
apps/api/src/app.module.ts                 (RoiModule in the combined runtime)
apps/api/src/core-app.module.ts            (RoiModule in the core runtime)
apps/api/src/common/rate-limit.middleware.ts   (the public-roi clause)
apps/api/src/config/env.validation.ts      (two optional ROI variables)
apps/api/.env.example                      (the PHASE 8.3 block)
```

**Website — new**

```
apps/web/src/app/(marketing)/roi/page.tsx
apps/web/src/app/api/roi/route.ts
apps/web/src/components/marketing/RoiCalculator.tsx
apps/web/src/components/marketing/__tests__/RoiCalculatorHonesty.spec.ts
apps/web/src/lib/roi.ts
apps/web/src/lib/roi-api.ts
apps/web/src/lib/roi-request.ts
apps/web/src/lib/__tests__/roi-api.spec.ts
apps/web/src/lib/__tests__/roi-request.spec.ts
```

**Website — modified**

```
apps/web/src/lib/validation.ts             (roiCalculatorSchema + preprocessors)
apps/web/src/components/common/Header.tsx  (one navigation entry)
apps/web/src/components/marketing/__tests__/PublicPricingHonesty.spec.ts
                                           (roi.ts, roi-api.ts, roi-request.ts, RoiCalculator.tsx
                                            and the /roi page added to the scan)
```

**Docs** — `docs/reports/PHASE-8.3-ROI-CALCULATOR.md` (this file).

**Deliberately untouched** — every Prisma schema and migration, every PHASE 8.1 / 8.2 source file
(consumed, never edited), every HR / commerce / messaging / CMS file, `hr-api.ts` and its spec, and
`PUBLIC_PRICING_ENABLED` (still `false`).

**State of the working tree, for the reader's benefit.** PHASE 8.3 was developed in a tree that already
carried uncommitted work from earlier phases (the HR work, PHASE 8.1's lead intake and PHASE 8.2's pricing
engine — `git status` shows ~120 modified and ~60 untracked paths, `apps/api/prisma/hr/schema.prisma`,
`apps/web/src/lib/hr-api.ts` and its spec among them). A raw `git diff` therefore cannot separate this
phase's edits from theirs; the lists above are this phase's own additions and edits, identified by name
and verified by `Get-ChildItem` at the end of the phase. `apps/api/.env.example` is shared configuration:
the **PHASE 8.1 and 8.2 blocks in it are unchanged**, and this phase appended its own block below them.