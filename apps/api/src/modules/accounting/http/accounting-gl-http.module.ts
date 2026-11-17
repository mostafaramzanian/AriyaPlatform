import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting.module';
import { RbacModule } from '../../../auth/rbac/rbac.module';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingGlJournalController } from './accounting-gl.controller';
import {
  AccountingGlBooksController,
  AccountingGlPeriodsController,
  AccountingGlOpeningController,
  AccountingGlReportsController,
  AccountingAdvanceController,
} from './accounting-gl-admin.controller';
import {
  AccountingApPartyController,
  AccountingApInvoiceController,
  AccountingApPaymentController,
  AccountingApReportController,
} from './accounting-ap.controller';
import { AccountingTreasuryController } from './accounting-treasury.controller';
import { AccountingTaxController } from './accounting-tax.controller';
import { AccountingFixedAssetsController } from './accounting-fixed-assets.controller';
import { AccountingInventoryController } from './accounting-inventory.controller';
import { AccountingLandedCostController } from './accounting-landed-cost.controller';
import { AccountingCostAllocationController } from './accounting-cost-allocation.controller';
import { AccountingManagementReportController } from './accounting-management-report.controller';
import { AccountingBudgetController } from './accounting-budget.controller';
import { AccountingServiceController } from './accounting-service.controller';
import { ModulePlatformModule } from '../../../module-platform/module-platform.module';
import {
  AccountingArInvoiceController,
  AccountingArReceiptController,
  AccountingArReportController,
} from './accounting-ar.controller';

/**
 * WP-05 / `FL-022` — the composition root of the GL HTTP surface.
 *
 * WHY A SEPARATE MODULE. `AccountingModule` stays free of every Core dependency — its services can
 * never resolve `accounting_db` AND `core_db` in one provider graph. The HTTP surface, by contrast,
 * MUST consult `PermissionSource` (Core's binding of the permission port) to derive an actor's
 * effective permissions; this module is therefore the one place where `RbacModule` meets the
 * ledger, declared as an explicit import rather than a global reach. A runtime that must not open
 * `core_db` composes `AccountingModule` without this module and simply serves no GL routes.
 *
 * Registered in the combined `AppModule` only — the same rule `AccountingModule` already follows.
 */
@Module({
  imports: [AccountingModule, RbacModule, ModulePlatformModule],
  controllers: [
    AccountingGlJournalController,
    AccountingGlBooksController,
    AccountingGlPeriodsController,
    AccountingGlOpeningController,
    AccountingGlReportsController,
    AccountingAdvanceController,
    AccountingApPartyController,
    AccountingApInvoiceController,
    AccountingApPaymentController,
    AccountingApReportController,
    AccountingArInvoiceController,
    AccountingArReceiptController,
    AccountingArReportController,
    AccountingTreasuryController,
    AccountingTaxController,
    AccountingFixedAssetsController,
    AccountingInventoryController,
    AccountingLandedCostController,
    AccountingCostAllocationController,
    AccountingManagementReportController,
    AccountingBudgetController,
    AccountingServiceController,
  ],
  providers: [AccountingRequestActorResolver],
})
export class AccountingGlHttpModule {}
