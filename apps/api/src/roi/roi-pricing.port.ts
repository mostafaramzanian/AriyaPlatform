import type { RoiCostQuote } from './roi-calculator';
import type { RoiPricingSelection } from './roi-input';

/**
 * PHASE 8.3 §3 — THE INTEGRATION BOUNDARY BETWEEN ROI AND PRICING, AND WHY IT IS A PORT.
 *
 * The ROI domain must be able to say "I need to know what Aria would charge for this
 * configuration" without knowing what a price list is. So the domain declares this ONE method, and
 * the application layer (`roi-pricing.adapter.ts`) implements it by calling PHASE 8.2's
 * `PricingEstimateService`. Three consequences, all of them the point of the phase:
 *
 *   1. `roi-calculator.ts` imports no pricing file at all, so a change to how prices are computed
 *      cannot change how a saving is computed — the calculator only ever sees an already-resolved
 *      `RoiCostQuote`;
 *   2. the adapter is the ONLY place that translates a `PricingError` into an unavailable cost
 *      basis, so "pricing is switched off" becomes "we do not know the cost" in one reviewable
 *      place rather than in every branch of the calculation;
 *   3. a unit test can hand the domain a quote directly — including the quote a disabled
 *      deployment produces — without a database, a price list or an HTTP request.
 *
 * THE PORT TAKES A SELECTION AND A CURRENCY, NEVER AN AMOUNT. There is nothing to pass through and
 * nothing to trust: the amount can only come back from the price list.
 */
export const ROI_IMPLEMENTATION_COST_PORT = Symbol('ROI_IMPLEMENTATION_COST_PORT');

export interface RoiImplementationCostRequest {
  /** What the caller asked to be priced. It carries no catalogue and no tenant (§8). */
  selection: RoiPricingSelection;
  /** The currency the estimate is reported in. A price list that quotes another one is refused. */
  currencyCode: string;
}

export interface RoiImplementationCostPort {
  /**
   * Resolve the commercial cost, or say why it cannot be resolved.
   *
   * IT MUST NOT THROW FOR A PRICING REFUSAL. A disabled switch, an unconfigured deployment, an
   * unpublished version and a currency mismatch are all ANSWERS — the caller still gets its
   * operational savings, and the ROI is withheld with the reason attached. Throwing would turn a
   * business situation into an error page.
   */
  quote(request: RoiImplementationCostRequest): Promise<RoiCostQuote>;
}
