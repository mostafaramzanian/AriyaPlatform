import { Module } from '@nestjs/common';
import { PrismaModule } from '../database/prisma.module';
import { PricingAdminService } from './pricing-admin.service';
import { PricingEstimateService } from './pricing-estimate.service';
import { PublicPricingController } from './public-pricing.controller';
import { AdminPricingController } from './admin-pricing.controller';
import { AdminPricingRulesController } from './admin-pricing-rules.controller';

/**
 * PHASE 8.2: the pricing capability.
 *
 * WHY IT OWNS NO DATA OF ITS OWN. The price list, the versions and the snapshots all live in
 * `core_db` — the same database as `Lead`, whose public intake PHASE 8.1 added — because the
 * vendor's SELLING catalogue is platform commercial configuration and not a tenant's business
 * data. `commerce_db`'s `PriceQuotation` and `PaymentPlan` are the other side of that line: a
 * tenant's own PURCHASE documents inside the ERP Aria ships. §2 of
 * docs/reports/PHASE-8.2-SERVER-SIDE-PRICING-ENGINE.md is the comparison, with the rows that make
 * it a fact rather than an assertion.
 *
 * IT IS REGISTERED IN BOTH COMPOSITION ROOTS, exactly as `LeadModule` is and for the same reason:
 * the tables are Core's, so a runtime that owns Core must be able to answer — a guarantee that
 * exists in one deployable and not the other is not a guarantee.
 *
 * `PricingEstimateService` IS EXPORTED because Phase 8.3's ROI model and Phase 8.4's commercial
 * documents will price through it rather than re-implement a calculation. `PricingAdminService` is
 * not: nothing outside this module may change a price.
 */
@Module({
  imports: [PrismaModule],
  controllers: [PublicPricingController, AdminPricingController, AdminPricingRulesController],
  providers: [PricingEstimateService, PricingAdminService],
  exports: [PricingEstimateService],
})
export class PricingModule {}
