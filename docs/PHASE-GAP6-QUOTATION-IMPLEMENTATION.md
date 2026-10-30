# PHASE GAP-6 — PRICE QUOTATION (استعلام قیمت) + CONFIRMATION LOOP — IMPLEMENTATION

**Status:** implemented end to end on the Commerce slice (schema → migration → backend
routes → isolation gates → web client → detail-view UI → unit tests). The GAP-6 follow-up
then delivered the remaining §4 items: a live-DB E2E block (G6-A/B/C in
`commerce-lifecycle.e2e-spec.ts`, now 44/44 green), separation of duties (`SELF_DECISION` —
the recorder never decides their own quotation), notifications on recorded/confirmed/
returned, cash/non-cash routing projection from the confirmed total, REJECTED→DRAFT
reactivation (`POST …/purchase-documents/:id/reopen` + the detail-view button), the
quotation create e2e repairs, and — after explicit owner authorization of the I19
boundary revision — the REAL attachment upload (`POST/GET …/price-quotations/:id/attachment`
over `IStorageProvider`, web controls, the scan-only confirmation gate, and E2E G6-D).
All §4 items are now delivered.

**Authority that unblocked GAP-6:** C5 recorded quotation/confirmation/correction as
"BLOCKED BY CONTRACT". The procurement process specification supplied by the product owner
now answers C5's decision table: a quotation is price EVIDENCE against a purchase document;
the requester/group CONFIRMS it or RETURNS it with a reason; a correction is a NEW version;
the route permission is `commerce.commercial.manage` (C5's own candidate, already seeded).

## 1. What was delivered

| Layer | Artifact |
|---|---|
| Schema | `QuotationStatus` + `PriceQuotation` + `QuotationLine` + `PurchaseDocument.quotations` (`prisma/commerce/schema.prisma`) |
| Migration | `20261017000000_price_quotation` — 2 tables, 1 enum, 6 indexes, 2 composite FKs; applied to the dev DB, client regenerated |
| Domain | `quotation/quotation.ts` — pure vocabulary + transition table + decision map + in-circulation statuses, joined to schema/migration text by `quotation.spec.ts` |
| Constants | `quotation.constants.ts` — 7 named failure codes, audit actions, wire bounds; `COMMERCE_AUDIT_RESOURCE.PRICE_QUOTATION` |
| Wire | `quotation.dto.ts` + spec — itemised/stated-total create, decision, document-scoped list; mirrors the global pipe (`whitelist` + `forbidNonWhitelisted`) |
| Persistence | `quotation.repository.ts` — tenant-first reads, `max(version)+1` in the caller's transaction, P2002→domain error, one conditional `updateMany`, nested line create, outbox builder |
| Service | `quotation.service.ts` + spec — named refusals in fixed order, exact money via `purchase-money.ts`, server-derived actor/timestamp/version, outbox inside the unit of work, 403 for machine contexts |
| HTTP | `quotation.controller.ts` — `GET /commerce/price-quotations?documentId=`, `POST /commerce/price-quotations` (201), `POST …/:id/decision` (200), and the 3.3 attachment pair `POST …/:id/attachment` (200, multipart) + `GET …/:id/attachment` (signed URL); writes gated by `COMMERCE_COMMERCIAL_MANAGE`, the download read by `COMMERCE_READ` |
| Module | controller registered; repository provided (not exported); service provided |
| Gates | `commerce-isolation.spec.ts` + `workflow-configuration.repository.spec.ts` pins kept green through every follow-up (11 controllers, **72 routes** after the reopen + attachment acts, 6 permissions, 24 models/tables/columns, ownership matrix, migration list) |
| WIP repair | The working tree's uncommitted `summary` route and `cost_center` migration are now pinned (they were the 5 pre-existing isolation failures) |
| Web | `commerce-api.ts` (+3 client functions/types), `CommerceQuotationsSection.tsx`, detail view «استعلام‌ها» tab + loader + `commerce.commercial.manage` gate |
| Tests | API: `quotation.spec.ts`, `quotation.dto.spec.ts`, `quotation.service.spec.ts`. Web: `CommerceQuotationsSection.spec.tsx` (9), `commerce-api.spec.ts` (+5), fixtures, detail-view spec wired |

## 2. Business rules encoded (each testable, none invented)

1. **Versioned evidence:** decided rows are never edited; a correction is version N+1.
2. **One live price:** at most ONE `PENDING` quotation per document (409 `PENDING_EXISTS`).
3. **Decision loop:** `CONFIRM → CONFIRMED`; `RETURN → RETURNED` with a mandatory reason
   (400 `QUOTATION_RETURN_REASON_REQUIRED`); a racing second decision is 409 `WRITE_CONFLICT`.
4. **Totals are server-derived:** `multiplyMoney` per line, `sumMoney` for the itemised
   total; a stated total exists only in the scan-only mode; both at once is 400
   `QUOTATION_TOTAL_MODE_CONFLICT` (the UI makes the combination unreachable).
5. **In-circulation lock:** `CLOSED`/`CANCELLED` documents take no quotations and their
   pending quotations cannot be decided (409 `QUOTATION_DOCUMENT_NOT_OPEN`).
6. **A person is recorded:** a machine context (`userId: null`) is 403.
7. **Independent dimension:** quotations never write `PurchaseDocument.status` and never
   touch workflow/payment/receipt/return rows (isolation matrix pins this).
8. **Audit:** one outbox row per write on `commerce.price_quotation`, same transaction.

## 3. Deliberate decisions and their bounds

- **Permission:** `commerce.commercial.manage` on both writes — C5's documented candidate
  and Core's catalogue description. Reads answer `commerce.read` like every collection read.
- **No segregation-of-duties rule exists** for who may confirm (requester vs liaison vs
  manager): the deciding actor is RECORDED, not derived. An identity rule is a product
  decision, not code.
- **`supplierLabel` is free text** — Commerce owns no supplier directory (§13).
- **The scanned invoice is a REAL upload (3.3, owner-authorized I19 revision):**
  `POST/GET …/price-quotations/:id/attachment` over `IStorageProvider` (10 MiB +
  MIME allowlist, object-first with cleanup on a failed row, short-lived signed
  download URLs). `attachmentRef` holds the storage key server-side and NEVER
  reaches the wire — the view projects `hasAttachment` /
  `attachmentDownloadable`. A client-stated external reference (create DTO) stays
  representable but is not resolvable here (named 409 on download). The
  `CommerceModule` header records the boundary revision; a second storage
  consumer in Commerce requires the same deliberate gate update.
- **A scan-only confirmation requires the scan:** confirming a quotation that has
  a stated total and NO itemised lines without an attachment is 409
  `QUOTATION_SCAN_ATTACHMENT_REQUIRED` — the scan IS that mode's evidence.
  Itemised quotations confirm without one; RETURN is never blocked.
- **No notifications** at quotation events (GAP-9 wired only two transitions by design).

## 4. Remaining (explicitly not in this change)

1. ~~**E2E suite** for the quotation loop~~ — DELIVERED in the follow-up: G6-A/B/C in
   `commerce-lifecycle.e2e-spec.ts` (44/44 green), covering the version trail, the
   self-decision refusal, the one-live-price guard, RETURN-with-reason, the corrected
   version, the requester's CONFIRM, routing classification and the CLOSED refusal.
2. ~~**Real file upload** for the scanned invoice~~ — DELIVERED (owner-authorized I19
   revision): `POST/GET commerce/price-quotations/:id/attachment` over the platform's
   `IStorageProvider`, web upload/open controls in the quotations section, the
   scan-only confirm gate, isolation pins at 72 routes, and E2E G6-D covering upload,
   signed-url download, cross-tenant 404s, spoofed-type refusal, decided-row
   immutability and per-version attachment history.
3. ~~**Correction/reactivation of a REJECTED purchase document**~~ — DELIVERED:
   `REJECTED → DRAFT` in `purchase-status.ts`, `PurchaseService.reopen` (+audit
   `REOPEN`), `POST …/purchase-documents/:id/reopen` (200, `COMMERCE_MANAGE`), and the
   detail-view «بازگردانی به پیش‌نویس» button behind the shared confirm dialog.
4. ~~**Notifications** on quotation recorded/confirmed/returned~~ — DELIVERED:
   `CommerceNotificationGateway.notifyUsers` after commit (create → requester; confirm →
   recorder + requester; return → recorder with the reason); the actor is excluded.
5. ~~**Cash/non-cash routing from a confirmed total**~~ — DELIVERED:
   `classifyPurchaseRouting` + `DEFAULT_PURCHASE_CASH_MAX_AMOUNT` (env
   `PURCHASE_CASH_MAX_AMOUNT`), projected on the quotations list read and rendered as a
   badge in the web section.
6. **Separation of duties (§3.2 follow-up)** — DELIVERED as a SAFE NARROWING: the
   recorder may not decide their own quotation (409 `QUOTATION_SELF_DECISION`); any
   other holder of `commerce.commercial.manage` may decide. A richer role rule remains
   a product decision.
