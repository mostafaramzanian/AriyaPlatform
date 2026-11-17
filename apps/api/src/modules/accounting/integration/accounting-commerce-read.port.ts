/**
 * AC-INT-10 / OD-03 — THE ACCOUNTING-OWNED READ PORT OVER COMMERCE.
 *
 * THE CONSUMER DECLARES WHAT IT NEEDS, AND ONLY THAT. `AccountingIntegrationInboxService`
 * values a receipt line to accrue GRNI, so it needs four facts: the quantity, the purchase
 * line, the document, and the unit price as stated. Commerce's own facade answers with more
 * (`CommerceReceiptLineFact`), and that is the source's business — if this file echoed the
 * source's whole shape, every field Commerce added would silently become part of the
 * ledger's vocabulary and of the ledger's tests.
 *
 * WHY THE INTERFACE LIVES IN THE CONSUMER RATHER THAN IN THE BRIDGE. A port belongs to the
 * side that depends on it; `modules/financial/purchase-order-reference.port.ts` is the same
 * pattern in the other direction. The BINDING lives in the neutral seam
 * `src/bridges/accounting-commerce-read/`, which is the only file that may name both sides,
 * because the Phase B3 boundary rule forbids `modules/accounting/**` from importing
 * `modules/commerce/**` (and the reverse). OD-03 replaced the direct coupling with exactly
 * this port plus that bridge — no ledger logic, schema or migration changed.
 *
 * `null` IS A VALUE, NOT A MISS. It means "Commerce does not know this reference"; the
 * consumer turns that into `UNRESOLVED_SOURCE` and fails closed, never an invented price.
 */
export const COMMERCE_PURCHASE_READ = 'COMMERCE_PURCHASE_READ';

export interface CommercePurchaseRead {
  /** One receipt line's cost fact, scoped to the tenant FIRST — never an ambient tenant. */
  receiptLineFact(
    tenantId: string,
    receiptLineId: string
  ): Promise<{
    quantity: string;
    purchaseLineId: string;
    purchaseDocumentId: string;
    unitPrice: string | null;
  } | null>;
}
