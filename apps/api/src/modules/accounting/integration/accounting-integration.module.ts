/**
 * PHASE 8A — THE INVENTORY→ACCOUNTING INTEGRATION COMPOSITION.
 *
 * THE MODULE THAT MAY NAME BOTH SIDES, AND THE ONLY ONE — but NOT both BOUNDED CONTEXTS since
 * OD-03. `AccountingModule` stays a clean bounded context — it knows nothing about inventory or
 * commerce. THIS module imports the ledger, the inventory owner, and binds the feed the consumer
 * needs:
 *
 *   INVENTORY_FINANCIAL_FEED → `InventoryFinancialFeedFacade` (the source's
 *     own claim surface over `inventory_outbox`; the table never leaves
 *     InventoryModule),
 *   COMMERCE_PURCHASE_READ   → bound by the NEUTRAL BRIDGE, not here.
 *
 * OD-03 — WHY COMMERCE IS NO LONGER NAMED. This file used to import `CommerceModule` and
 * `CommercePurchaseReadFacade` directly, which the Phase B3 architecture suite measured as two
 * real violations: a file under `modules/accounting/**` reaching into `modules/commerce/**`. The
 * binding now lives in `src/bridges/accounting-commerce-read/` — a directory that is neither
 * context — and this module imports THAT. The consumer's port
 * (`./accounting-commerce-read.port`) is still declared by Accounting, so the ledger depends on
 * an interface it owns and on nothing belonging to Commerce.
 *
 * The direction is one-way and import-the-module-only: no sibling Prisma client, repository or
 * table is ever injected here — exactly the boundary rule `INVENTORY_POSTING_PORT` established in
 * the opposite direction.
 */
import { Module } from '@nestjs/common';

import { RbacModule } from '../../../auth/rbac/rbac.module';
import { AccountingCommerceReadModule } from '../../../bridges/accounting-commerce-read/accounting-commerce-read.module';
import { AccountingModule } from '../accounting.module';
import { InventoryModule } from '../../inventory/inventory.module';
import { InventoryFinancialFeedFacade } from '../../inventory/integration/inventory-financial-feed.facade';
import { AccountingRequestActorResolver } from '../http/accounting-request-actor';
import {
  AccountingIntegrationInboxService,
  INVENTORY_FINANCIAL_FEED,
} from './accounting-integration-inbox.service';
import { AccountingIntegrationInboxRepository } from './accounting-integration-inbox.repository';
import { AccountingIntegrationConsumerService } from './accounting-integration.consumer';
import { AccountingIntegrationController } from '../http/accounting-integration.controller';

@Module({
  imports: [AccountingModule, InventoryModule, AccountingCommerceReadModule, RbacModule],
  controllers: [AccountingIntegrationController],
  providers: [
    { provide: INVENTORY_FINANCIAL_FEED, useExisting: InventoryFinancialFeedFacade },
    AccountingIntegrationInboxRepository,
    AccountingIntegrationInboxService,
    AccountingIntegrationConsumerService,
    AccountingRequestActorResolver,
  ],
})
export class AccountingIntegrationModule {}
