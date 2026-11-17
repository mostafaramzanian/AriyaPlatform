/**
 * OD-03 — THE NEUTRAL SEAM BETWEEN ACCOUNTING AND COMMERCE, AND WHY IT IS HERE.
 *
 * THE VIOLATION THIS REPLACES. `AccountingIntegrationModule` used to import `CommerceModule` and
 * `CommercePurchaseReadFacade` directly, from inside `modules/accounting/**`. The Phase B3 boundary
 * rule (`architecture-boundaries.spec.ts`) forbids a business context from importing another's
 * directory, and it was right to: a ledger file naming `commerce_db` is one refactor away from a
 * second writer of money. Both imports were measured violations, and the architecture suite was
 * red because of them.
 *
 * WHY THE BINDING LIVES OUTSIDE BOTH CONTEXTS. Neither `AccountingModule` nor `CommerceModule` may
 * carry this wiring — the same reason `modules/purchase-order-reference/` exists for Financial.
 * This directory is not a bounded context: it owns no database, no routes and no domain. It is a
 * composition detail one level below the root's `imports` list. It binds Accounting's own port
 * (`accounting-commerce-read.port.ts`, declared by the CONSUMER) to the read contract Commerce
 * already exports.
 *
 * WHAT CROSSES THE SEAM, AND WHAT DOES NOT. Only a tenant-scoped read returning opaque identifiers
 * and decimal strings: no Commerce repository, service, Prisma client or generated type is named
 * here, and none is reachable from Accounting. `accounting-commerce-read.bridge.ts` does the
 * narrowing, and its suite measures it.
 *
 * NOTHING ELSE CHANGED. The posting path, the single writer, the schema and every migration are
 * untouched; the consumer's behaviour is identical because the factory is a pass-through to the
 * same facade instance `CommerceModule` provides.
 */
import { Module } from '@nestjs/common';

import { COMMERCE_PURCHASE_READ } from '../../modules/accounting/integration/accounting-commerce-read.port';
import { CommerceModule } from '../../modules/commerce/commerce.module';
import { CommercePurchaseReadFacade } from '../../modules/commerce/integration/purchase-read.facade';
import { toCommercePurchaseRead } from './accounting-commerce-read.bridge';

@Module({
  imports: [CommerceModule],
  providers: [
    {
      provide: COMMERCE_PURCHASE_READ,
      useFactory: toCommercePurchaseRead,
      inject: [CommercePurchaseReadFacade],
    },
  ],
  exports: [COMMERCE_PURCHASE_READ],
})
export class AccountingCommerceReadModule {}
