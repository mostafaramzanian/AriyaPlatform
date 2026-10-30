# PHASE W3 — Domain Decision Record: Project Cost & Supplier Reconciliation

Date: 2026-10-19 (migration `20261020120000` deploy date marks the status-history epoch).
Scope: bounded contract review only — no entities, workflows or semantics were invented.

## 1. Project-cost reporting — BLOCKED BY A MISSING DOMAIN/BUSINESS CONTRACT

**Finding.** No `Project` entity, module, owner or lifecycle exists in any schema
(`core`, `commerce`, `hr`, `production`, `financial`, `inventory`, `cms`,
`correspondence`, `observability`). Financial carries an opaque `projectReference`
string; it is a label, not a validated relationship — no tenancy check, no
existence check, no lifecycle.

**Decision kept honest.** The existing report remains named *Cost by Center*; it
was not relabelled. `projectReference` was not promoted to a validated link.

**Minimum contract required to deliver actual project-cost reporting:**

1. A Project owner module — who creates/activates/closes a project, its identity
   scheme and its tenant scoping.
2. The membership rule: how `PurchaseDocument`s / `PaymentRecord`s attach to a
   project (explicit field? via cost center? via requester?), and whether
   membership is validated at write time or reported loosely.
3. Contribution definitions: do committed-but-unpaid, paid, returned,
   compensated and cancelled amounts each contribute, and under which signs.
4. Cross-owner rule: Commerce writes must not FK into another owner, so the
   contract must say whether project references are validated through a
   port (like the inventory/identity seams) or remain opaque.

**Owner:** product owner / architecture. Nothing in the code blocks on this.

## 2. Supplier reconciliation — EXISTING CAPABILITY VERIFIED; NO CHANGE NEEDED

`GET /commerce/suppliers/reconciliation` already returns the controlled
read-only diagnostic: `RESOLVED` (reference matches supplier id),
`SUGGESTED` (exactly one name/national-code match), `AMBIGUOUS` (multiple
matches — human decision required), `UNRESOLVED` (none). It rewrites nothing
and silently merges nothing.

**The missing contract (recorded, not invented):** who may resolve an
`AMBIGUOUS` match, whether a resolution rewrites historical `supplierId`
references or only informs future matching, and the audit shape of that act.
Until that policy is confirmed, reconciliation correctly stays read-only:
inventing a write path would rewrite immutable financial references.

## 3. Status-history epoch (for completeness)

`PurchaseStatusEvent` begins recording genuine transitions from migration
`20261020120000_purchase_status_event`. Rows predating it have **no** fabricated
baseline — a document's earliest event is its next real transition, and the
creation event (`fromStatus = NULL → DRAFT`) is written only for documents
created after activation. `GET /commerce/purchase-documents/:id/status-events`
therefore returns an honest partial history for legacy documents.
