/**
 * WP-G/WP-H — THE INTENT LIFECYCLE'S COMPOSITION ROOT, and why it is a separate module.
 *
 * `FinancialModule` is the composition root of Financial's OWN surfaces (charts, dimensions, settings, check
 * requests). The posting intent is not one of those: it is the boundary toward Accounting, it is reached by a
 * scheduled sweeper rather than by an HTTP route, and it depends on a dispatch port that may be unbound. Keeping
 * it in its own module means a runtime can compose the sweeper without composing it into the request path, and
 * that `FinancialModule`'s provider list does not silently acquire a cross-context dependency.
 *
 * WP-04 — IT IS NOW IMPORTED BY `FinancialModule`, because `CheckIssuePostingService` is the producer
 * `G-3` said did not exist. This module imports the neutral bridge so `FINANCIAL_POSTING_DISPATCH_PORT`
 * resolves inside the service's own injector; the bridge module in turn binds `ACCOUNTING_POSTING_PORT`
 * against `AccountingModule`. A runtime that composes `FinancialModule` therefore now also composes the
 * ledger boundary — which is the honest wiring for a module whose `ISSUE` act posts.
 */
import { Module } from '@nestjs/common';
import { FinancialPrismaModule } from '../database/financial-prisma.module';
import { FinancialAccountingPostingBridgeModule } from '../../../bridges/financial-accounting-posting/financial-accounting-posting.module';
import { FinancialPostingIntentRepository } from './financial-posting-intent.repository';
import { FinancialPostingIntentService } from './financial-posting-intent.service';

@Module({
  imports: [FinancialPrismaModule, FinancialAccountingPostingBridgeModule],
  providers: [FinancialPostingIntentRepository, FinancialPostingIntentService],
  exports: [FinancialPostingIntentService],
})
export class FinancialPostingIntentModule {}
