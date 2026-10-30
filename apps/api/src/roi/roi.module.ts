import { Module } from '@nestjs/common';
import { PricingModule } from '../pricing/pricing.module';
import { PublicRoiController } from './roi.controller';
import { RoiEstimateService } from './roi-estimate.service';
import { RoiPricingAdapter } from './roi-pricing.adapter';
import { ROI_IMPLEMENTATION_COST_PORT } from './roi-pricing.port';

/**
 * PHASE 8.3: the ROI capability, wired to PHASE 8.2's pricing capability through ONE port.
 *
 * WHY IT IMPORTS `PricingModule` AND NOTHING ELSE. The only thing ROI needs from the platform is
 * "what would Aria charge for this configuration", and PHASE 8.2 exports exactly that
 * (`PricingEstimateService`). Importing the module rather than reaching into its files is what keeps
 * the two phases separate at the level that matters: `roi-calculator.ts` and `roi-validation.ts`
 * import NO pricing file at all, and only `roi-pricing.adapter.ts` — the integration boundary §3
 * asks for — knows both vocabularies.
 *
 * WHY IT OWNS NO DATA. There is no ROI table, no migration and no Prisma client here: a public
 * calculation is pure arithmetic over its own request (§8/§9). The only table this capability can
 * cause a write to is `core_db.PricingEstimate`, and only when a caller asks for a verified price —
 * PHASE 8.2's own append-only snapshot, written by PHASE 8.2's own service, exactly as it is for
 * every other public estimate.
 *
 * IT IS REGISTERED IN BOTH COMPOSITION ROOTS, like `LeadModule` and `PricingModule` before it: the
 * route is public and its only dependency is Core's, so a guarantee that exists in one deployable and
 * not the other would not be a guarantee.
 *
 * `RoiEstimateService` IS EXPORTED so PHASE 8.4's commercial documents can reuse the calculation —
 * and `RoiPricingAdapter` is NOT: nothing outside this module may decide how a price list is read.
 */
@Module({
  imports: [PricingModule],
  controllers: [PublicRoiController],
  providers: [RoiEstimateService, { provide: ROI_IMPLEMENTATION_COST_PORT, useClass: RoiPricingAdapter }],
  exports: [RoiEstimateService],
})
export class RoiModule {}
