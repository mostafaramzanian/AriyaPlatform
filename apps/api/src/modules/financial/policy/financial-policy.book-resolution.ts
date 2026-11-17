import {
  FINANCIAL_POLICY_ERROR,
  findFinancialPolicyArea,
  type FinancialPolicyArea,
  type FinancialPolicyErrorCode,
  type FinancialPolicyOwnershipKind,
} from './financial-policy';
import {
  FinancialPolicyResolutionError,
  dayOf,
  resolveApplicablePolicyVersion,
  type PolicyVersionDescriptor,
} from './financial-policy.resolution';

/**
 * THE BOOK LAYER OF THE RESOLVER (ADR-0007 §3, §4).
 *
 * `financial-policy.resolution.ts` answers ONE question: given a tenant, a scope and a business
 * date, WHICH published version governs. That is the TENANT layer, and it is already in force.
 *
 * ADR-0007 adds a SECOND question in front of it: for a given Book and policy area, does the
 * Tenant's value govern, does the Book's own value govern, or does the lookup stop? This file is
 * that question, and nothing else. It composes the tenant layer rather than re-implementing it —
 * `resolveApplicablePolicyVersion` is called, never copied — so the two layers cannot disagree
 * about what "in force" means.
 *
 * THE ORDER OF THE CHECKS IS THE CONTRACT (§3.4):
 *   1. `MANDATORY`                    → the constraint governs; a Book value is a defect
 *   2. `BOOK_REQUIRED`                → only a published Book value can govern
 *   3. `INHERITABLE` + live override  → the Book governs, but only inside its declared window
 *   4. `INHERITABLE`                  → the Tenant's published value governs
 *   5. anything unresolved            → REFUSED (§3.4 fail closed), never a default
 *
 * WHY A UNION RESULT AND NOT A THROW. A refusal here is an expected, reportable outcome that an
 * operator must see with its code — "no journal register is configured for this Book" is not an
 * exceptional crash. The tenant layer's typed exception is caught and converted into the same
 * shape, so a caller handles exactly one result type and cannot accidentally treat a refusal as
 * a version.
 *
 * WHAT THIS FILE DOES NOT DO: no database, no cache, no publication, no approval. Candidates are
 * passed in, exactly as the tenant layer does, so every refusal below is provable without SQL —
 * and so a future Book-override editor and today's poster cannot reach different conclusions.
 */

/** Which level's value governed (§3 steps 1–3). `MANDATORY` carries no version. */
export const BOOK_POLICY_SOURCE = ['MANDATORY', 'BOOK', 'TENANT'] as const;
export type BookPolicySource = (typeof BOOK_POLICY_SOURCE)[number];

/**
 * ONE BOOK-SCOPED VALUE, as the resolver sees it.
 *
 * `effectiveTo` IS REQUIRED, AND THAT IS THE POINT. ADR-0007 §4 rule 5 permits a Book to supersede
 * a Tenant value; it does not permit an override to live forever with nobody having decided when it
 * stops. So every override must state its last day (exclusive) AND the day from which the Tenant's
 * value governs again — `returnToTenantFrom` — because "the override ended and nobody said what
 * happens next" is precisely the silent-default failure §3.4 forbids.
 *
 * `chartVersionId` is required for the same reason from the accounting side: a mapping override is
 * a promise about ACCOUNTS, and an account number means nothing without the chart version it was
 * read from. An override that cannot name its chart cannot be validated, so it cannot govern.
 */
export interface BookOverrideDescriptor {
  readonly bookId: string;
  /** The catalogue key this value is stated for (`FinancialPolicyArea.key`). */
  readonly areaKey: string;
  readonly versionId: string;
  /**
   * The five states since `20261116120000_add_approved_version_status`.
   *
   * `APPROVED` DOES NOT GOVERN, here or anywhere: every Book branch below filters
   * `row.status === 'PUBLISHED'`, so an approved-but-unpublished Book value is treated exactly like a
   * draft — the lookup refuses rather than falling back to it. Listing it keeps this descriptor able to
   * describe the row a caller actually read.
   */
  readonly status: 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED';
  /** `YYYY-MM-DD`, inclusive. */
  readonly effectiveFrom: string;
  /** `YYYY-MM-DD`, EXCLUSIVE — required, never `null` (§4 rule 5). */
  readonly effectiveTo: string | null;
  /** The chart version the override's accounts were read from. */
  readonly chartVersionId: string | null;
  /** The first day the Tenant's value governs again after `effectiveTo`. */
  readonly returnToTenantFrom: string | null;
}

/** Everything one Book-level lookup is allowed to know. */
export interface BookPolicyResolutionRequest {
  readonly tenantId: string;
  readonly bookId: string;
  /** `FinancialPolicyArea.key` — a stable machine key, never a Persian title. */
  readonly areaKey: string;
  /** The day the posting is prepared FOR — never "today" implicitly. */
  readonly businessDate: string;
  /** The chart version the Tenant's published configuration binds, or `null`. */
  readonly tenantChartVersionId: string | null;
  /** The chart version this Book is bound to, or `null` when it inherits the Tenant's. */
  readonly bookChartVersionId: string | null;
}

/** A resolved value: which level governed, and the facts a caller must carry into the posting. */
export interface ResolvedBookPolicy {
  readonly outcome: 'RESOLVED';
  readonly areaKey: string;
  readonly ownership: FinancialPolicyOwnershipKind;
  readonly source: BookPolicySource;
  readonly versionId: string | null;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly resolvedForBusinessDate: string;
}

/** A refused lookup: a code an operator can act on, and the reason in one sentence. */
export interface RefusedBookPolicy {
  readonly outcome: 'REFUSED';
  readonly areaKey: string;
  readonly ownership: FinancialPolicyOwnershipKind | null;
  readonly code: FinancialPolicyErrorCode;
  readonly reason: string;
  readonly resolvedForBusinessDate: string;
}

export type BookPolicyResolution = ResolvedBookPolicy | RefusedBookPolicy;

function refuse(
  request: BookPolicyResolutionRequest,
  code: FinancialPolicyErrorCode,
  reason: string,
  ownership: FinancialPolicyOwnershipKind | null = null
): RefusedBookPolicy {
  return {
    outcome: 'REFUSED',
    areaKey: request.areaKey,
    ownership,
    code,
    reason,
    resolvedForBusinessDate: request.businessDate,
  };
}

/** A day number from `dayOf`, carried so the branch logic never re-parses a date. */
type Day = number;

/**
 * Is this override's window usable? `null` means yes.
 *
 * `requireEnd` is the difference between the two ownership kinds that reach here: a `BOOK_REQUIRED`
 * value is that Book's ordinary configuration and may be open-ended, exactly like a Tenant version;
 * an `INHERITABLE` override is a temporary supersession and MUST end (§4 rule 5).
 */
function windowProblem(
  override: BookOverrideDescriptor,
  requireEnd: boolean
): FinancialPolicyErrorCode | null {
  const from = dayOf(override.effectiveFrom);
  if (from === null) return FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_WINDOW_INVALID;
  if (override.effectiveTo === null) {
    return requireEnd ? FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_WINDOW_INVALID : null;
  }
  const to = dayOf(override.effectiveTo);
  if (to === null || to <= from) return FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_WINDOW_INVALID;
  return null;
}

/** Does this override's (validated) window cover the day? `effectiveTo` is EXCLUSIVE. */
function covers(override: BookOverrideDescriptor, businessDay: Day): boolean {
  const from = dayOf(override.effectiveFrom);
  const to = dayOf(override.effectiveTo);
  if (from === null) return false;
  return businessDay >= from && (to === null || businessDay < to);
}

/** The Book's own rows for this area — the only rows a Book may be judged by. */
function overridesOf(
  request: BookPolicyResolutionRequest,
  bookOverrides: readonly BookOverrideDescriptor[]
): readonly BookOverrideDescriptor[] {
  return bookOverrides.filter(
    (override) => override.bookId === request.bookId && override.areaKey === request.areaKey
  );
}

/**
 * THE ANSWER FOR ONE AREA, ONE BOOK, ONE DAY.
 *
 * Every early return below is a refusal with a code an operator can act on. There is no branch
 * that produces a value the catalogue did not authorize.
 */
export function resolveBookPolicy(
  request: BookPolicyResolutionRequest,
  tenantVersions: readonly PolicyVersionDescriptor[],
  bookOverrides: readonly BookOverrideDescriptor[]
): BookPolicyResolution {
  if (dayOf(request.businessDate) === null) {
    return refuse(
      request,
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
      `The business date ${String(request.businessDate)} is not a calendar day (YYYY-MM-DD).`
    );
  }

  const area = findFinancialPolicyArea(request.areaKey);
  if (area === undefined) {
    return refuse(
      request,
      FINANCIAL_POLICY_ERROR.UNKNOWN_POLICY_AREA,
      `No policy area is registered under the key ${String(request.areaKey)}; an unknown area cannot be resolved.`
    );
  }

  if (area.ownership === null) {
    return refuse(
      request,
      FINANCIAL_POLICY_ERROR.OWNERSHIP_UNCLASSIFIED,
      `ADR-0007 has not classified ${area.key}, so no level may state its value (a null ownership is not a permission).`
    );
  }

  return resolveOwnershipLayer(area.ownership, area, request, tenantVersions, bookOverrides);
}

/**
 * The ownership-kind switch, exported so the spec can prove the `INHERITABLE` machinery that the
 * catalogue does not yet grant.
 *
 * THIS IS NOT A BACK DOOR. In production `resolveBookPolicy` is the only caller, and it passes the
 * catalogue's own `ownership` — which today is `BOOK_REQUIRED`, `TENANT_LOCKED` or `null` for every
 * area, so no Book override can govern anything (ADR-0007 §3.4, proved by
 * `financial-policy.spec.ts`). The parameter exists because otherwise the `INHERITABLE` branch
 * would be unreachable code that nobody could test, and an untested path is not a policy — it is a
 * hope. When an area is granted, the grant is one word in `FINANCIAL_POLICY_AREAS` and this
 * already-proven branch starts being used.
 */
export function resolveOwnershipLayer(
  ownership: FinancialPolicyOwnershipKind,
  area: FinancialPolicyArea,
  request: BookPolicyResolutionRequest,
  tenantVersions: readonly PolicyVersionDescriptor[],
  bookOverrides: readonly BookOverrideDescriptor[]
): BookPolicyResolution {
  // The day is DERIVED from the request here, never passed alongside it: two sources for the one
  // fact every branch depends on is how a resolver ends up answering for a different day than the
  // caller asked about.
  const businessDay = dayOf(request.businessDate);
  if (businessDay === null) {
    return refuse(
      request,
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
      `The business date ${String(request.businessDate)} is not a calendar day (YYYY-MM-DD).`,
      ownership
    );
  }

  const rows = overridesOf(request, bookOverrides);

  // STEP 1 — MANDATORY. No level may state it; a Book row here is a defect, not a preference.
  if (ownership === 'MANDATORY') {
    if (rows.length > 0) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.MANDATORY_OVERRIDE_REJECTED,
        `${area.key} is MANDATORY; ${rows.length} Book value(s) exist for it, which no level may state.`
      );
    }
    return {
      outcome: 'RESOLVED',
      areaKey: area.key,
      ownership,
      source: 'MANDATORY',
      versionId: null,
      effectiveFrom: null,
      effectiveTo: null,
      resolvedForBusinessDate: request.businessDate,
    };
  }

  // STEP 2 — TENANT_LOCKED. The Tenant's published version governs; a Book row is a defect that
  // must SURFACE rather than be silently ignored, because ignoring it would hide a control failure.
  if (ownership === 'TENANT_LOCKED') {
    if (rows.length > 0) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.TENANT_LOCKED_OVERRIDE_REJECTED,
        `${area.key} belongs to the Tenant; ${rows.length} Book value(s) exist for it and none may govern.`,
        ownership
      );
    }
    return resolveTenantLayer(area, ownership, request, tenantVersions);
  }

  // STEP 3 — BOOK_REQUIRED. Only a published Book value can govern; the Tenant's value is not a
  // fallback here, which is exactly what "required" means.
  if (ownership === 'BOOK_REQUIRED') {
    if (rows.length === 0) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.NO_BOOK_POLICY,
        `${area.key} must be stated by the Book and Book ${request.bookId} holds no value for it.`,
        ownership
      );
    }
    const published = rows.filter((row) => row.status === 'PUBLISHED');
    if (published.length === 0) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_POLICY_NOT_PUBLISHED,
        `${area.key} holds ${rows.length} Book value(s) for Book ${request.bookId} and none is PUBLISHED.`,
        ownership
      );
    }
    for (const row of published) {
      const problem = windowProblem(row, false);
      if (problem !== null) {
        return refuse(
          request,
          problem,
          `Published Book value ${row.versionId} of ${area.key} has an unusable window (${String(
            row.effectiveFrom
          )} → ${String(row.effectiveTo)}).`,
          ownership
        );
      }
    }
    const applicable = published.filter((row) => covers(row, businessDay));
    if (applicable.length === 0) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_POLICY_EXPIRED,
        `Every published Book value of ${area.key} is closed before ${request.businessDate}, and a Book-required area has no Tenant fallback.`,
        ownership
      );
    }
    if (applicable.length > 1) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.AMBIGUOUS_BOOK_POLICY,
        `${applicable.length} published Book values of ${area.key} cover ${request.businessDate}; the lookup is refused rather than resolved by row order.`,
        ownership
      );
    }
    return resolved(area, ownership, 'BOOK', applicable[0], request.businessDate);
  }

  // STEP 4 — INHERITABLE: the Tenant's value governs unless a live, chart-valid override says
  // otherwise. Granting this kind is what makes the two steps below reachable at all.
  const published = rows.filter((row) => row.status === 'PUBLISHED');
  for (const row of published) {
    const problem = windowProblem(row, true);
    if (problem !== null) {
      return refuse(
        request,
        problem,
        `Book value ${row.versionId} of ${area.key} has no usable window; an override must end on a stated day (${String(
          row.effectiveFrom
        )} → ${String(row.effectiveTo)}).`,
        ownership
      );
    }
  }

  const live = published.filter((row) => covers(row, businessDay));
  if (live.length > 1) {
    return refuse(
      request,
      FINANCIAL_POLICY_ERROR.AMBIGUOUS_BOOK_POLICY,
      `${live.length} Book overrides of ${area.key} cover ${request.businessDate}; the lookup is refused rather than resolved by row order.`,
      ownership
    );
  }

  if (live.length === 1) {
    const override = live[0];
    const chart = request.bookChartVersionId ?? request.tenantChartVersionId;
    if (chart === null) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_CHART_UNKNOWN,
        `Book ${request.bookId} has no chart version, so override ${override.versionId} cannot be validated against a chart.`,
        ownership
      );
    }
    if (override.chartVersionId === null) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_CHART_UNSTATED,
        `Override ${override.versionId} of ${area.key} does not state the chart version its accounts belong to.`,
        ownership
      );
    }
    if (override.chartVersionId !== chart) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_CHART_MISMATCH,
        `Override ${override.versionId} names chart ${override.chartVersionId}, but the chart in force for Book ${request.bookId} is ${chart}.`,
        ownership
      );
    }
    return resolved(area, ownership, 'BOOK', override, request.businessDate);
  }

  // No live override. An override that ENDED needs a declared return-to-Tenant day before the
  // Tenant's value may govern again — otherwise the system would silently resurrect a value the
  // Book deliberately left (§4 rule 5, conservative reading, `D-14`).
  const ended = published.filter((row) => {
    const to = dayOf(row.effectiveTo);
    return to !== null && businessDay >= to;
  });
  if (ended.length > 0) {
    const latest = ended.reduce((left, right) =>
      dayOf(right.effectiveTo)! > dayOf(left.effectiveTo)! ? right : left
    );
    if (latest.returnToTenantFrom === null) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_EXPIRED_NO_RETURN,
        `Override ${latest.versionId} of ${area.key} ended on ${String(
          latest.effectiveTo
        )} and declares no return-to-Tenant day, so nothing governs ${request.businessDate}.`,
        ownership
      );
    }
    const returnDay = dayOf(latest.returnToTenantFrom);
    if (returnDay === null) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_WINDOW_INVALID,
        `Override ${latest.versionId} of ${area.key} declares a return-to-Tenant value that is not a calendar day (${String(
          latest.returnToTenantFrom
        )}).`,
        ownership
      );
    }
    if (businessDay < returnDay) {
      return refuse(
        request,
        FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_EXPIRED_NO_RETURN,
        `Override ${latest.versionId} of ${area.key} ended on ${String(
          latest.effectiveTo
        )} and the Tenant's value only resumes on ${String(
          latest.returnToTenantFrom
        )}; nothing governs ${request.businessDate}.`,
        ownership
      );
    }
  }

  return resolveTenantLayer(area, ownership, request, tenantVersions);
}

/** Build the `RESOLVED` shape from a Book row. */
function resolved(
  area: FinancialPolicyArea,
  ownership: FinancialPolicyOwnershipKind,
  source: BookPolicySource,
  row: BookOverrideDescriptor,
  businessDate: string
): ResolvedBookPolicy {
  return {
    outcome: 'RESOLVED',
    areaKey: area.key,
    ownership,
    source,
    versionId: row.versionId,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    resolvedForBusinessDate: businessDate,
  };
}

/**
 * STEP 4's fallback: the Tenant layer, composed — never re-implemented.
 *
 * The tenant layer's own refusals (`POLICY_NO_APPLICABLE_VERSION`, `POLICY_AMBIGUOUS_VERSION`, …)
 * pass through unchanged, so a caller can tell "the Tenant never published this" from "the Book's
 * override is broken" without reading two vocabularies.
 */
function resolveTenantLayer(
  area: FinancialPolicyArea,
  ownership: FinancialPolicyOwnershipKind,
  request: BookPolicyResolutionRequest,
  tenantVersions: readonly PolicyVersionDescriptor[]
): BookPolicyResolution {
  if (area.scope === null) {
    return refuse(
      request,
      FINANCIAL_POLICY_ERROR.SCOPE_MISSING,
      `${area.key} inherits from the Tenant but declares no configuration scope, so no Tenant value can be read for it.`,
      ownership
    );
  }
  try {
    const tenant = resolveApplicablePolicyVersion(
      { tenantId: request.tenantId, scope: area.scope, businessDate: request.businessDate },
      tenantVersions
    );
    // FL-015 — inheritance is a statement about ACCOUNTS, so it holds only on the exact Chart the
    // Tenant version was written against. TENANT_LOCKED areas carry no pin and are not affected.
    if (ownership === 'INHERITABLE') {
      if (request.bookChartVersionId === null) {
        return refuse(
          request,
          FINANCIAL_POLICY_ERROR.BOOK_CHART_UNKNOWN,
          `Book ${request.bookId} has no chart version, so ${area.key} cannot be inherited.`,
          ownership
        );
      }
      const pin = tenantVersions.find((version) => version.id === tenant.versionId)?.chartVersionId;
      if (pin !== request.bookChartVersionId) {
        return refuse(
          request,
          FINANCIAL_POLICY_ERROR.INHERITED_CHART_MISMATCH,
          `Tenant version ${tenant.versionId} of ${area.key} is pinned to chart ${String(
            pin ?? null
          )}, but Book ${request.bookId} is bound to chart ${request.bookChartVersionId}.`,
          ownership
        );
      }
    }
    return {
      outcome: 'RESOLVED',
      areaKey: area.key,
      ownership,
      source: 'TENANT',
      versionId: tenant.versionId,
      effectiveFrom: tenant.effectiveFrom,
      effectiveTo: tenant.effectiveTo,
      resolvedForBusinessDate: request.businessDate,
    };
  } catch (error) {
    if (error instanceof FinancialPolicyResolutionError) {
      return refuse(request, error.code, error.message, ownership);
    }
    throw error;
  }
}
