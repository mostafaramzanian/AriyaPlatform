/**
 * OD-03 — THE BRIDGE ITSELF: Commerce's receipt-line fact, narrowed onto Accounting's port.
 *
 * This file is the seam in the narrowest possible sense. It knows ONE method of the source's read
 * contract and ONE method of the consumer's port, and it maps between them field by field instead
 * of forwarding the source's object. That matters: `CommerceReceiptLineFact` carries document
 * number, supplier, unit, currency and timestamps — facts Commerce needs and the ledger's port does
 * not. Forwarding the object would make every field Commerce adds later part of what the ledger
 * receives, silently, without a line changing in `accounting-commerce-read.port.ts`.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It does not catch: an unreachable `commerce_db` must surface as
 * an infrastructure failure, not as the `null` the consumer reads as "Commerce does not know this
 * reference" (`UNRESOLVED_SOURCE`). Turning an outage into a value would park a receipt in the
 * configuration queue instead of retrying it. It also names nothing of the source's persistence —
 * no client, no repository, no table — so the boundary the Phase B3 rule measures stays true in the
 * CODE and not only in the composition.
 *
 * The import is TYPE-ONLY on purpose: the module graph gets the instance from Nest
 * (`CommerceModule` exports the facade), while this file needs nothing but its shape.
 */
import type { CommercePurchaseRead } from '../../modules/accounting/integration/accounting-commerce-read.port';
import type { CommercePurchaseReadFacade } from '../../modules/commerce/integration/purchase-read.facade';

/**
 * The seam's WHOLE dependency on the source: one method. Typing it this way is not a test
 * convenience — it is the claim. The bridge cannot reach a second Commerce capability by accident,
 * and the composition (Nest) still injects the real facade instance `CommerceModule` exports.
 */
export type CommercePurchaseReadSource = Pick<CommercePurchaseReadFacade, 'receiptLineFact'>;

/**
 * The port's implementation: a TOTAL narrowing onto the four facts the ledger values a receipt
 * with. `null` in — "unknown reference" — stays `null` out; it is the consumer's fail-closed signal.
 */
export function toCommercePurchaseRead(facade: CommercePurchaseReadSource): CommercePurchaseRead {
  return {
    receiptLineFact: async (tenantId, receiptLineId) => {
      const fact = await facade.receiptLineFact(tenantId, receiptLineId);
      if (!fact) return null;
      return {
        quantity: fact.quantity,
        purchaseLineId: fact.purchaseLineId,
        purchaseDocumentId: fact.purchaseDocumentId,
        unitPrice: fact.unitPrice,
      };
    },
  };
}
