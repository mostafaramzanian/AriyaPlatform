import type { FinancialConfigurationScope } from '../settings/settings';
import { FINANCIAL_POLICY_ERROR, type FinancialPolicyErrorCode } from './financial-policy';

/**
 * THE DETERMINISTIC RESOLVER (`§4.1`, `§7.2`).
 *
 * ONE QUESTION, ANSWERED EXACTLY ONCE: given a tenant, a scope and a business date, WHICH
 * published configuration version governs? The answer is a version id or a typed refusal —
 * never "the newest row", never "the first match", never a fallback to a global default.
 *
 * WHY THIS IS A PURE FUNCTION AND NOT A QUERY
 * ------------------------------------------
 * The decision is the contract; the SQL is an implementation detail two callers (a settings
 * screen and a runtime poster) must not be able to make differently. So the caller reads
 * candidate rows — however it already can — and this function decides. That also makes every
 * refusal provable without a database, which is the only way "more than one match is an error"
 * can be tested at all: a real database normally cannot produce an open/open overlap, because
 * the partial unique index `FinancialConfigurationVersion_in_force_key` forbids two OPEN
 * published versions per scope. The overlap that CAN happen is between a CLOSED interval and a
 * successor's start, and that is exactly what this function refuses rather than resolving by
 * row order.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: no database, no cache, no "repair" of an invalid interval
 * by preferring one side, no acceptance of a DRAFT. §4.1's sentence — "A newer Draft must never
 * override an existing Published version" — is the first filter below.
 */

/** One candidate version, as a resolver sees it. Dates are `YYYY-MM-DD` (the column is `DATE`). */
/**
 * The version's status, as the resolver sees it — the FIVE states the database can hold since
 * `20261116120000_add_approved_version_status`.
 *
 * `APPROVED` IS LISTED AND DOES NOT GOVERN. The resolver selects on `PUBLISHED` (see `selectVersion`
 * below, which filters rather than excludes), so an approved-but-unpublished version is invisible to
 * it exactly as a draft is. It is listed here rather than omitted because this type describes what a
 * caller may hand in, and a type that could not name a state the database can store would force every
 * caller to narrow it — which is how a state ends up governing by accident.
 */
export interface PolicyVersionDescriptor {
  readonly id: string;
  readonly scope: FinancialConfigurationScope;
  readonly versionNumber: number;
  readonly status: 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED';

  /** EXCLUSIVE-END semantics: `effectiveTo` is the first day a successor governs. */
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  /**
   * The Chart version this version's account references were read from, when the scope pins one
   * (`ACCOUNTING_RULES`). Required for INHERITABLE resolution: a Tenant mapping may govern a Book only
   * when this pin equals the Book's own Chart (FL-015).
   */
  readonly chartVersionId?: string | null;
}

/** The complete applicable scope of one lookup (`§4.1`). */
export interface PolicyResolutionRequest {
  readonly tenantId: string;
  readonly scope: FinancialConfigurationScope;
  /** The day the posting is prepared FOR — never "today" implicitly. */
  readonly businessDate: string;
}

/** What one resolution produced, with the facts a caller must carry into the posting. */
export interface ResolvedPolicyVersion {
  readonly versionId: string;
  readonly scope: FinancialConfigurationScope;
  readonly versionNumber: number;
  /** The day the version took effect — copied so a caller never re-derives it. */
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly resolvedForBusinessDate: string;
}

/** A typed resolution refusal. Never a plain `Error`, so a caller can switch on the code. */
export class FinancialPolicyResolutionError extends Error {
  constructor(
    readonly code: FinancialPolicyErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'FinancialPolicyResolutionError';
  }
}

/** `YYYY-MM-DD` → a comparable day number, or `null` when the value is not a REAL calendar day. */
export function dayOf(value: string | null): number | null {
  if (value === null) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const millis = Date.UTC(year, month - 1, day);
  const asDate = new Date(millis);
  // A day that does not exist must not silently roll over: `2025-02-30` is not a date a
  // configuration may be effective from, and treating it as 2 March would date a policy on a
  // day nobody wrote down.
  if (
    asDate.getUTCFullYear() !== year ||
    asDate.getUTCMonth() !== month - 1 ||
    asDate.getUTCDate() !== day
  ) {
    return null;
  }
  return millis / 86_400_000;
}

/** True when a shape is a real calendar day this resolver can compare. */
export function isPolicyDay(value: string | null): value is string {
  return dayOf(value) !== null;
}
/**
 * The governing version for one scope and day.
 *
 * THE ORDER OF THE CHECKS IS THE CONTRACT:
 *   1. nothing of this scope            → `NO_APPLICABLE_VERSION`
 *   2. nothing published                → `VERSION_NOT_PUBLISHED` (drafts exist and are ignored)
 *   3. a published row whose interval is unusable → `EFFECTIVE_INTERVAL_INVALID` (fail closed on
 *      the whole lookup: a configuration defect must not be papered over by another row)
 *   4. zero applicable                  → `NOT_YET_EFFECTIVE` when the earliest start is later,
 *      otherwise `NO_APPLICABLE_VERSION`
 *   5. more than one applicable         → `AMBIGUOUS_VERSION` (never "pick the first")
 *   6. exactly one                      → resolved
 */
export function resolveApplicablePolicyVersion(
  request: PolicyResolutionRequest,
  candidates: readonly PolicyVersionDescriptor[]
): ResolvedPolicyVersion {
  const businessDay = dayOf(request.businessDate);
  if (businessDay === null) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
      `The business date ${String(request.businessDate)} is not a calendar day (YYYY-MM-DD).`
    );
  }

  const ofScope = candidates.filter((version) => version.scope === request.scope);
  if (ofScope.length === 0) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.NO_APPLICABLE_VERSION,
      `This tenant holds no ${request.scope} configuration version, so no policy can govern ${request.businessDate}.`
    );
  }

  // A DRAFT, A VALIDATED OR AN APPROVED VERSION IS NEVER IN FORCE. Selected on `PUBLISHED` here,
  // once, rather than excluded state by state — so adding a state to the enum (as
  // `20261116120000_add_approved_version_status` did) can never make it govern by omission. Filtered
  // rather than trusted to be absent for the same reason.
  const published = ofScope.filter((version) => version.status === 'PUBLISHED');

  if (published.length === 0) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.VERSION_NOT_PUBLISHED,
      `${request.scope} holds ${ofScope.length} version(s) and none is PUBLISHED, so nothing governs ${request.businessDate}.`
    );
  }

  for (const version of published) {
    const from = dayOf(version.effectiveFrom);
    const to = dayOf(version.effectiveTo);
    const invalid =
      from === null || (version.effectiveTo !== null && to === null) || (to !== null && to <= from);
    if (invalid) {
      throw new FinancialPolicyResolutionError(
        FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
        `Published ${request.scope} version ${version.versionNumber} has an unusable effective interval (${String(
          version.effectiveFrom
        )} → ${String(version.effectiveTo)}); the lookup is refused rather than resolved around it.`
      );
    }
  }

  const applicable = published.filter((version) => {
    const from = dayOf(version.effectiveFrom)!;
    const to = dayOf(version.effectiveTo);
    return businessDay >= from && (to === null || businessDay < to);
  });

  if (applicable.length === 0) {
    const earliest = published
      .map((version) => dayOf(version.effectiveFrom)!)
      .reduce((left, right) => (left < right ? left : right));
    if (businessDay < earliest) {
      throw new FinancialPolicyResolutionError(
        FINANCIAL_POLICY_ERROR.NOT_YET_EFFECTIVE,
        `The earliest published ${request.scope} version takes effect after ${request.businessDate}, so nothing governs that day yet.`
      );
    }
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.NO_APPLICABLE_VERSION,
      `No published ${request.scope} version covers ${request.businessDate}; the interval was closed without a successor.`
    );
  }

  if (applicable.length > 1) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.AMBIGUOUS_VERSION,
      `${applicable.length} published ${request.scope} versions overlap ${request.businessDate} (revisions ${applicable
        .map((version) => version.versionNumber)
        .join(', ')}); the lookup is refused rather than resolved by row order.`
    );
  }

  const version = applicable[0];
  return {
    versionId: version.id,
    scope: version.scope,
    versionNumber: version.versionNumber,
    effectiveFrom: version.effectiveFrom!,
    effectiveTo: version.effectiveTo,
    resolvedForBusinessDate: request.businessDate,
  };
}
/**
 * ONE EVENT→ACCOUNT MAPPING ROW, as the resolver sees it.
 *
 * A mapping row is version-scoped: it belongs to a published configuration version
 * (`versionId`) and carries its own effective window inside that version, so a tenant can
 * supersede one event's rule without republishing every other rule.
 */
export interface PolicyMappingDescriptor {
  readonly id: string;
  readonly versionId: string;
  readonly sourceContext: string;
  readonly sourceType: string;
  readonly sourceState: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

/** What one mapping lookup produced. */
export interface ResolvedPolicyMapping {
  readonly mappingId: string;
  readonly versionId: string;
  readonly sourceContext: string;
  readonly sourceType: string;
  readonly sourceState: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly resolvedForBusinessDate: string;
}

/**
 * The ONE mapping that applies to an event on a day.
 *
 * THE SAME THREE REFUSALS AS A VERSION, for the same reason (`§A.2`: "the rule mapping is
 * ambiguous" is a publish-time refusal, and it is also a resolution-time refusal because a
 * second row can only appear through a defect this function is the last line of defence
 * against):
 *
 *   * no row for the event                → `NO_APPLICABLE_MAPPING`
 *   * rows exist, none covers the day     → `MAPPING_EXPIRED` (dated, not "missing")
 *   * two rows cover the day              → `AMBIGUOUS_MAPPING`
 */
export function resolveEventAccountMapping(
  request: { readonly sourceContext: string; readonly sourceType: string; readonly sourceState: string; readonly businessDate: string },
  mappings: readonly PolicyMappingDescriptor[]
): ResolvedPolicyMapping {
  const businessDay = dayOf(request.businessDate);
  if (businessDay === null) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
      `The business date ${String(request.businessDate)} is not a calendar day (YYYY-MM-DD).`
    );
  }

  const ofEvent = mappings.filter(
    (mapping) =>
      mapping.sourceContext === request.sourceContext &&
      mapping.sourceType === request.sourceType &&
      mapping.sourceState === request.sourceState
  );
  if (ofEvent.length === 0) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.NO_APPLICABLE_MAPPING,
      `No mapping is configured for ${request.sourceContext}/${request.sourceType}/${request.sourceState}.`
    );
  }

  for (const mapping of ofEvent) {
    const from = dayOf(mapping.effectiveFrom);
    const to = dayOf(mapping.effectiveTo);
    if (from === null || (mapping.effectiveTo !== null && to === null) || (to !== null && to <= from)) {
      throw new FinancialPolicyResolutionError(
        FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
        `Mapping ${mapping.id} has an unusable effective interval (${String(
          mapping.effectiveFrom
        )} → ${String(mapping.effectiveTo)}).`
      );
    }
  }

  const applicable = ofEvent.filter((mapping) => {
    const from = dayOf(mapping.effectiveFrom)!;
    const to = dayOf(mapping.effectiveTo);
    return businessDay >= from && (to === null || businessDay < to);
  });

  if (applicable.length === 0) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.MAPPING_EXPIRED,
      `${ofEvent.length} mapping(s) exist for that event and none covers ${request.businessDate}.`
    );
  }

  if (applicable.length > 1) {
    throw new FinancialPolicyResolutionError(
      FINANCIAL_POLICY_ERROR.AMBIGUOUS_MAPPING,
      `${applicable.length} mappings cover ${request.sourceType}/${request.sourceState} on ${request.businessDate}; the lookup is refused rather than resolved by row order.`
    );
  }

  const mapping = applicable[0];
  return {
    mappingId: mapping.id,
    versionId: mapping.versionId,
    sourceContext: mapping.sourceContext,
    sourceType: mapping.sourceType,
    sourceState: mapping.sourceState,
    effectiveFrom: mapping.effectiveFrom,
    effectiveTo: mapping.effectiveTo,
    resolvedForBusinessDate: request.businessDate,
  };
}