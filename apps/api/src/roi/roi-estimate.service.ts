import { Inject, Injectable } from '@nestjs/common';
import { ROI_COST_BASIS_REASONS } from './roi-constants';
import { calculateRoi, type RoiCalculationResult, type RoiCostQuote } from './roi-calculator';
import { toHttpException } from './roi.errors';
import { normalizeRoiInput, type NormalizedRoiInput } from './roi-validation';
import { ROI_IMPLEMENTATION_COST_PORT, type RoiImplementationCostPort } from './roi-pricing.port';
import type { RoiInput } from './roi-input';

/**
 * PHASE 8.3 §3/§8 — THE APPLICATION SERVICE. It is thin ON PURPOSE: it validates, it asks for a
 * cost if the caller requested one, and it hands both to the pure calculator.
 *
 * WHAT IT DOES NOT DO, and each absence is a decision rather than an omission:
 *
 *   - it does NOT touch the database. A public ROI calculation is a pure computation over the
 *     request; the only data access in the whole path happens inside PHASE 8.2's
 *     `PricingEstimateService` when — and only when — the caller asks Aria to price its
 *     configuration. With public pricing switched off (which this phase keeps off), the ROI route
 *     reads nothing at all (§8: "Determine whether a public ROI calculation can run without
 *     database persistence" — it can, and it does);
 *   - it does NOT persist anything. §9 asks for a persistence decision before a persistence
 *     implementation: an ROI estimate is a visitor's what-if, it contains a prospect's cost
 *     structure in plain text, and no product requirement yet needs it stored. So nothing is
 *     stored, and the report records that as a decision with its consequence (§9/§10);
 *   - it does NOT log the request. Not the amounts, not the headcount, not the labels. The
 *     controller logs the OUTCOME (the status, the cost-basis state, the engine version) because
 *     those are platform facts; the input belongs to the visitor;
 *   - it does NOT stamp a timestamp. Two identical requests produce byte-identical responses,
 *     which is what makes "the same input gives the same answer" a test instead of a hope.
 */
@Injectable()
export class RoiEstimateService {
  constructor(
    @Inject(ROI_IMPLEMENTATION_COST_PORT)
    private readonly implementationCost: RoiImplementationCostPort,
  ) {}

  async calculate(request: RoiInput): Promise<RoiCalculationResult> {
    let normalized: NormalizedRoiInput;

    try {
      normalized = normalizeRoiInput(request);
    } catch (error) {
      // The domain refused the REQUEST, not the deployment: 422/400 with a stable code, never a 500.
      throw toHttpException(error);
    }

    const quote = await this.resolveQuote(normalized);

    return calculateRoi(normalized, quote);
  }

  /**
   * The cost basis, resolved at most once and only when it can exist.
   *
   * For `CUSTOMER_ESTIMATE` and `NONE` the pricing domain is NOT called: there is nothing to ask
   * it. The placeholder below is never read in those branches — `resolveCostBasis` takes the cost
   * from `input.customerEstimate` or publishes `NONE` — and it exists so this method has one return
   * type rather than three shapes a caller could confuse.
   */
  private async resolveQuote(input: NormalizedRoiInput): Promise<RoiCostQuote> {
    if (input.costBasisSource === 'VERIFIED_PRICE' && input.pricingSelection !== null) {
      return this.implementationCost.quote({
        selection: input.pricingSelection,
        currencyCode: input.currencyCode,
      });
    }

    return {
      state: 'UNAVAILABLE',
      source: 'UNAVAILABLE',
      reason: ROI_COST_BASIS_REASONS.none,
      currencyCode: input.currencyCode,
    };
  }
}
