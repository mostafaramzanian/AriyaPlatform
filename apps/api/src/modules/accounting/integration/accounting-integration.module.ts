/**
 * PHASE 8A — THE INVENTORY→ACCOUNTING INTEGRATION COMPOSITION.
 *
 * THE MODULE THAT MAY NAME BOTH SIDES, AND THE ONLY ONE. `AccountingModule`
 * stays a clean bounded context — it knows nothing about inventory or
 * commerce. THIS module imports the three owners and binds the two ports
 * the consumer needs:
 *
 *   INVENTORY_FINANCIAL_FEED → `InventoryFinancialFeedFacade` (the source's
 *     own claim surface over `inventory_outbox`; the table never leaves
 *     InventoryModule),
 *   COMMERCE_PURCHASE_READ   → `CommercePurchaseReadFacade` (AC-INT-10, the
 *     source's own read contract; `commerce_db` never leaves CommerceModule).
 *
 * The direction is one-way and import-the-module-only: no sibling Prisma
 * client, repository or table is ever injected here — exactly the boundary
 * rule `INVENTORY_POSTING_PORT` established in the opposite direction.
 */
import { Module } from '@nestjs/common';

import { RbacModule } from '../../../auth/rbac/rbac.module';
import { AccountingModule } from '../accounting.module';
import { InventoryModule } from '../../inventory/inventory.module';
import { CommerceModule } from '../../commerce/commerce.module';
import { InventoryFinancialFeedFacade } from '../../inventory/integration/inventory-financial-feed.facade';
import { CommercePurchaseReadFacade } from '../../commerce/integration/purchase-read.facade';
import { AccountingRequestActorResolver } from '../http/accounting-request-actor';
import {
  AccountingIntegrationInboxService,
  COMMERCE_PURCHASE_READ,
  INVENTORY_FINANCIAL_FEED,
} from './accounting-integration-inbox.service';
import { AccountingIntegrationInboxRepository } from './accounting-integration-inbox.repository';
import { AccountingIntegrationConsumerService } from './accounting-integration.consumer';
import { AccountingIntegrationController } from '../http/accounting-integration.controller';

@Module({
  imports: [AccountingModule, InventoryModule, CommerceModule, RbacModule],
  controllers: [AccountingIntegrationController],
  providers: [
    { provide: INVENTORY_FINANCIAL_FEED, useExisting: InventoryFinancialFeedFacade },
    { provide: COMMERCE_PURCHASE_READ, useExisting: CommercePurchaseReadFacade },
    AccountingIntegrationInboxRepository,
    AccountingIntegrationInboxService,
    AccountingIntegrationConsumerService,
    AccountingRequestActorResolver,
  ],
})
export class AccountingIntegrationModule {}
