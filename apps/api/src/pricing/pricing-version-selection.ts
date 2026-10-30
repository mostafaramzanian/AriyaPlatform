import { PricingError } from './pricing.errors';

/**
 * PHASE 8.2: WHICH price version prices a request — as a pure function.
 *
 * WHY THIS IS SEPARATE FROM THE ENGINE, AND PURE. The engine answers "what does
 * this selection cost in this version"; this file answers "which version applies".
 * Both questions have to be reproducible years later from a snapshot, and both are
 * therefore testable without a database: the caller passes the candidate rows it
 * read and the instant to evaluate at, and gets either ONE version or a structured
 * refusal. There is no "latest wins" fallback anywhere in here, because a silently
 * chosen price is the failure mode this whole phase exists to prevent.
 */

export type PricingVersionStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export interface VersionCandidate {
  id: string;
  version: number;
  status: PricingVersionStatus;
  currencyCode: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  roundingMode: string;
}

export interface VersionSelectionQuery {
  /** For error messages and the snapshot reference only; never for filtering here. */
  catalogCode: string;
  currencyCode: string;
  /** The instant to evaluate at. Injected so a test can stand at any date. */
  at: Date;
}

/** Half-open window: `[effectiveFrom, effectiveTo)`. */
export function isEffectiveAt(candidate: VersionCandidate, at: Date): boolean {
  if (!candidate.effectiveFrom) return false;
  if (candidate.effectiveFrom.getTime() > at.getTime()) return false;
  if (candidate.effectiveTo && candidate.effectiveTo.getTime() <= at.getTime()) return false;
  return true;
}

/**
 * The version that applies, or a refusal that says exactly why none does.
 *
 * THE ORDER OF THE CHECKS IS PART OF THE CONTRACT, because the codes are what the
 * API answers with: currency first (a catalogue priced only in another currency is
 * a mismatch, not an absence), then ambiguity among the effective ones, then the
 * four distinct reasons a catalogue can have nothing effective — not published,
 * expired, not yet effective, archived.
 */
export function selectEffectiveVersion(
  candidates: readonly VersionCandidate[],
  query: VersionSelectionQuery,
): VersionCandidate {
  if (candidates.length === 0) {
    throw new PricingError('PRICING_CATALOG_NOT_FOUND', 'No such price list.', {
      catalogCode: query.catalogCode,
    });
  }

  const sameCurrency = candidates.filter((candidate) => candidate.currencyCode === query.currencyCode);
  if (sameCurrency.length === 0) {
    // No conversion happens anywhere in this system, so a catalogue that exists in
    // other currencies does not answer this question — and saying which currencies
    // DO exist is not a leak: they are the operator's own published currencies, and
    // without them the caller cannot correct its request.
    throw new PricingError(
      'PRICING_CURRENCY_MISMATCH',
      `This price list is not published in ${query.currencyCode}.`,
      {
        catalogCode: query.catalogCode,
        requestedCurrency: query.currencyCode,
        availableCurrencies: [...new Set(candidates.map((candidate) => candidate.currencyCode))].sort(),
      },
    );
  }

  const published = sameCurrency.filter((candidate) => candidate.status === 'PUBLISHED');
  const effective = published.filter((candidate) => isEffectiveAt(candidate, query.at));

  if (effective.length > 1) {
    // Two effective published versions of one catalogue in one currency is an
    // operator error, and picking one would be a decision this function is not
    // allowed to make. The overlapping period is what publication should have
    // refused (see PricingAdminService.publish).
    throw new PricingError(
      'PRICING_VERSION_AMBIGUOUS',
      'More than one published version of this price list applies at this instant.',
      {
        catalogCode: query.catalogCode,
        currencyCode: query.currencyCode,
        versions: effective.map((candidate) => candidate.version).sort((a, b) => a - b),
      },
    );
  }

  if (effective.length === 1) {
    return effective[0];
  }

  const archived = sameCurrency.some((candidate) => candidate.status === 'ARCHIVED');
  if (published.length === 0) {
    throw new PricingError(
      archived ? 'PRICING_VERSION_ARCHIVED' : 'PRICING_VERSION_NOT_PUBLISHED',
      archived
        ? 'Every version of this price list has been archived; no price applies.'
        : 'This price list has no published version yet; a draft is not a price.',
      { catalogCode: query.catalogCode, currencyCode: query.currencyCode },
    );
  }

  const future = published
    .filter((candidate) => candidate.effectiveFrom && candidate.effectiveFrom.getTime() > query.at.getTime())
    .map((candidate) => candidate.effectiveFrom as Date)
    .sort((a, b) => a.getTime() - b.getTime());

  if (future.length > 0) {
    // A version that WILL apply is a different answer from one that has ended, and
    // it is the honest one to give: the caller may simply be early.
    throw new PricingError(
      'PRICING_VERSION_NOT_EFFECTIVE',
      'No published version of this price list is effective yet.',
      {
        catalogCode: query.catalogCode,
        currencyCode: query.currencyCode,
        nextEffectiveFrom: future[0].toISOString(),
      },
    );
  }

  throw new PricingError(
    'PRICING_VERSION_EXPIRED',
    'Every published version of this price list has ended.',
    { catalogCode: query.catalogCode, currencyCode: query.currencyCode },
  );
}
