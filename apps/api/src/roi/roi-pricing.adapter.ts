import { Injectable, Logger } from '@nestjs/common';
import { PricingEstimateService } from '../pricing/pricing-estimate.service';
import { isPricingError, type PricingErrorCode } from '../pricing/pricing.errors';
import { ROI_COST_BASIS_REASONS, type RoiCostBasisReason } from './roi-constants';
import type { RoiCostQuote } from './roi-calculator';
import type { RoiImplementationCostPort, RoiImplementationCostRequest } from './roi-pricing.port';

/**
 * PHASE 8.3: the ONE file in this phase that knows both domains.
 *
 * WHAT IT DOES. It asks PHASE 8.2's public estimate for a price and maps the answer into the ROI
 * engine's `RoiCostQuote`. A price list's `oneTimeTotal` becomes the one-time implementation cost;
 * its `annualRecurringTotal` becomes the recurring one. Nothing is recalculated, reinterpreted or
 * apportioned: a second calculation of a price is the duplicate pricing engine §3 forbids.
 *
 * WHAT IT DOES WHEN PRICING SAYS NO. Every `PricingError` — the switch being off, no catalogue
 * configured, no version effective now, an expired version, a currency mismatch, a selection the
 * price list does not price — becomes an UNAVAILABLE quote carrying a reason. That is exactly what
 * makes the acceptance criterion work: with `PUBLIC_PRICING_ENABLED=false` (which this phase leaves
 * off), an ROI request that asks Aria to price its configuration receives its operational savings
 * and NO ROI percentage, NO payback and NO net-benefit figure, because the cost is unknown rather
 * than zero.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It does not log the request. A selection is a customer's
 * intended scope — how many users, which modules, which currency — and `§9` forbids putting a
 * customer's commercial detail into a log line. It records the price list's answer (a version
 * number, a code) and the refusal's CODE, both of which are platform facts.
 */
@Injectable()
export class RoiPricingAdapter implements RoiImplementationCostPort {
  private readonly logger = new Logger(RoiPricingAdapter.name);

  constructor(private readonly estimates: PricingEstimateService) {}

  async quote(request: RoiImplementationCostRequest): Promise<RoiCostQuote> {
    try {
      const estimate = await this.estimates.estimatePublic({
        packageCode: request.selection.packageCode,
        moduleCodes: [...request.selection.moduleCodes],
        serviceCodes: [...request.selection.serviceCodes],
        supportCode: request.selection.supportCode,
        licensedUsers: request.selection.licensedUsers,
        currencyCode: request.currencyCode,
        contractMonths: request.selection.contractMonths,
      });

      return {
        state: 'AVAILABLE',
        source: 'VERIFIED_COMMERCIAL_PRICE',
        currencyCode: estimate.currencyCode,
        currencyScale: estimate.currencyScale,
        oneTimeAmount: estimate.totals.oneTimeTotal,
        annualRecurringAmount: estimate.totals.annualRecurringTotal,
        pricingReference: {
          estimateId: estimate.estimateId,
          catalogCode: estimate.catalogCode,
          catalogVersion: estimate.catalogVersion,
          engineVersion: estimate.engineVersion,
          formulaVersion: estimate.formulaVersion,
        },
      };
    } catch (error) {
      if (!isPricingError(error)) {
        // A bug in the pricing module is not an answer about a price: it is rethrown, and the
        // platform's exception filter reports it. Swallowing it would hide a real defect behind a
        // plausible-looking "we could not read a price".
        throw error;
      }

      const reason = reasonForPricingRefusal(error.code);

      this.logger.warn(
        { pricingCode: error.code, reason },
        'ROI implementation cost is unavailable; the estimate continues without a cost basis',
      );

      return {
        state: 'UNAVAILABLE',
        source: 'UNAVAILABLE',
        reason,
        currencyCode: request.currencyCode,
      };
    }
  }
}

/**
 * A pricing refusal, said in the ROI vocabulary. The mapping is exhaustive over the codes that can
 * actually reach this method, and everything else falls back to "no approved price could be read" —
 * a statement that is true of every remaining case and claims nothing more.
 */
function reasonForPricingRefusal(code: PricingErrorCode): RoiCostBasisReason {
  switch (code) {
    case 'PRICING_DISABLED':
      return ROI_COST_BASIS_REASONS.pricingDisabled;
    case 'PRICING_NOT_CONFIGURED':
      return ROI_COST_BASIS_REASONS.pricingUnconfigured;
    case 'PRICING_CURRENCY_MISMATCH':
    case 'PRICING_CURRENCY_DISABLED':
    case 'PRICING_CURRENCY_UNSUPPORTED':
      return ROI_COST_BASIS_REASONS.currencyNotConverted;
    default:
      return ROI_COST_BASIS_REASONS.pricingUnavailable;
  }
}
