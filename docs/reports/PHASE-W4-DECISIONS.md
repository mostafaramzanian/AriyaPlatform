# PHASE W4 — Domain Decision Record: Post-CLOSED Operations & Refund Valuation

Date: 2026-10-19. Scope: bounded contract review — no business rules invented.

## 1. Financial and return operations after CLOSED — CONTRACT DECIDED (§29), RISK DOCUMENTED

**Finding.** The pinned contract (C4-G in `commerce-lifecycle.e2e-spec.ts`,
contract §29) explicitly states that after `CLOSED`, payments, receiving and
return lifecycles keep their own independent behavior — completion is a
snapshot verdict, not a freeze. Quotation creation alone is gated
(`purchase_document_closed`).

**What was hardened (not invented):** lock ordering was unified so a post-close
operation can never deadlock or tear against the close transaction:
`PurchaseDocument FOR UPDATE → PaymentRecord FOR UPDATE → aggregates → insert`.
A close raced against a refund now lands on exactly one consistent state
(proven by test W3-S).

**Residual product risk (recorded, not resolved):** §29 means the financial
facts a close verdict was computed against CAN still change afterwards (a new
compensation, a new return). There is no `reopen`/`adjustment` lifecycle today.
If the product owner wants CLOSED to be an immutable financial cut-off, the
contract must say so and name which operations (payment append? compensation?
return create? refund transition?) become 409 after CLOSED. Until then the
safe contract-pinned behavior stands: operations proceed, are audited
individually, and the closure verdict remains the persisted facts of its
instant — visible in `PurchaseStatusEvent` and the audit trail.

**Decision required from:** product owner. Options: (a) freeze financial
surfaces at CLOSED (409 for payment/return writes), (b) keep §29 + add an
explicit `reopen` lifecycle, (c) keep §29 as the documented answer.
Blocking: production-review sign-off only; the current behavior is the
established contract, tested and non-corrupting.

## 2. Refund valuation — BLOCKED BY A MISSING PRICING CONTRACT

**Finding.** `RefundReturnDto.amount` is caller-supplied and validated only
against the payment's cumulative refundable capacity (`Σ|compensations| +
new <= payment.amount`, exact decimal, row-locked). Whether a stated amount
matches the VALUE of the returned goods is not currently provable.

**What the persisted data supports:** `PurchaseLine.unitPrice`,
`PurchaseLine.lineTotal`, `PurchaseLine.tax` (an AMOUNT, not a rate),
`ReturnLine.quantity`. A `unitPrice × quantity` basis exists for priced
STANDARD lines, but the contract defines NO proration rule for the stored
`tax` amount, no discount field exists at all, no restocking-fee/adjustment
contract exists, and unpriced lines have no basis at all.

**Decision kept honest:** no proration or tax/discount allocation formula
was invented. The caller-stated amount remains a controlled, permission-gated
input bounded by the cumulative cap — labeled as such, never claimed to be
proven correct against the returned goods.

**Minimum contract required to compute refund value server-side:**

1. The valuation basis: per-line `unitPrice`? `lineTotal` share? Landed cost?
2. Tax treatment on return: proportional reversal of the stored `tax`
   amount, per-unit, or exempt?
3. Discount allocation: none exists in the schema — if discounts are added,
   must say how they attribute to returned units.
4. Non-refundable components: shipping, fees, installment-linked portions.
5. Rounding rule for partial-quantity proration at Decimal(18,4).
6. Policy for unpriced lines (`unitPrice NULL`) — refuse, zero, or manual.

**Owner:** product owner / finance. Blocking: claiming refund amounts as
business-verified; NOT blocking the capped, auditable refund path itself.

## 3. Project Cost — NO PROJECT DOMAIN EXISTS (BACKLOG)

**Finding.** No `Project` model, bounded context, or ownership exists anywhere
in the repo (checked all `prisma/*/schema.prisma` and `src/modules/**`).
`PurchaseDocument.costCenter` is a plain text field on the document — a
reporting label, not a project relation. The reporting surface that could be
mistaken for "Project Cost" is cost-center aggregation; it must NOT be
renamed "Project Cost".

**Backlog item (not implemented — no FK across independent datasources will
be created without an approved contract):**
- Decision needed: which bounded context owns `Project` (candidates: a new
  commerce/project module, or an existing PM context if one is added).
- Purchase/payment link: a validated `projectId` reference on
  `PurchaseDocument`, validated at write time against the owning context's
  read API (cross-database relations are validated in application code,
  never by cross-DB foreign keys).
- Reporting: committed (approved lines), paid (net of compensations),
  returned, compensated and cancelled amounts per project.
- Lifecycle: whether a CLOSED/ARCHIVED project accepts new allocations and
  how historical reallocations are recorded.
- Owner: product owner. Acceptance: named owning context, reference
  contract, lifecycle rules, reporting spec — then implementation.

## 4. Supplier Reconciliation — NO FEATURE EXISTS (BACKLOG)

**Finding.** No reconciliation read model or report exists in the repo; the
`RESOLVED / SUGGESTED / AMBIGUOUS / UNRESOLVED` vocabulary from the review
snapshot has no implementation. Nothing to keep read-only — there is no
surface at all.

**Policy required before any implementation:**
- Which role may resolve a suggested match (`commerce.manage`?
  a finance-side grant?).
- Whether resolution rewrites historical rows or only affects future
  matching.
- Audit: reason text + actor + timestamp on every resolution, append-only.
- Whether ambiguous resolutions need a second approver.
- Owner: product owner / finance. Status: BLOCKED pending this policy;
  implementation plan ready once the contract exists.

## 5. Closure verdict semantics — VERIFIED TIME-STAMPED, NOT A FREEZE

Phase A re-verified the contract in code (2026-10-19):

- `PurchaseDocument.status = CLOSED` plus a `PurchaseStatusEvent` row record
  a verdict computed at close time under the document row lock
  (`purchase-completion.service.ts` — the eligibility read happens inside the
  close transaction).
- Paid / received / return projections are READ-TIME computations — they are
  never stored next to the verdict, so a post-close payment, compensation or
  refund is always reflected honestly on the live surfaces (C4-G pins the
  OVERPAID-honesty behavior).
- The unified history endpoint lists post-close events in chronology; the
  close event appears in the audit timeline (C7-C) with actor and clock.
- Nothing presents the close verdict as the CURRENT financial state: the API
  exposes `status` (lifecycle) and computed money cells separately.

Conclusion: the closure verdict is explicitly a time-stamped fact ("the
document met the policy at T under actor U"), and every later change is
audited and visible. A separate "close-time snapshot vs. now" comparison
endpoint is NOT needed for honesty — the persisted snapshot is the status
event itself and the live state is already read-computed. If the product
owner wants a diff-style "what changed since close" report, that is a
reporting feature, not an integrity fix.
