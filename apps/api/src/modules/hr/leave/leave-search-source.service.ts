import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  SEARCH_SOURCE_PORT,
  type RegisteredSearchSource,
  type SearchProjectionRecord,
  type SearchSourceAdapter,
  type SearchSourceAuthorizationRequest,
  type SearchSourceAuthorizationResult,
  type SearchSourceAuthorizedEntry,
  type SearchSourceDescriptor,
  type SearchSourcePort,
  type SearchWeightClass,
} from '../../../platform/search-source/search-source.contract';
import { HR_FEATURE, HR_MODULE_ID } from '../hr.constants';
import { EmployeeRepository } from '../employees/employees.repository';
import { EmploymentRepository } from '../employment/employment.repository';
import { LeaveRepository, type LeaveRequestSearchRow } from './leave.repository';
import { leaveVisibilityIncludes, resolveLeaveVisibility } from './leave-visibility';

/**
 * Phase HR-SEARCH-1: the HR LEAVE REQUEST search source — HR's first real participation in the
 * platform's Global Search (`GET /search`), through the P-SEARCH-SOURCE contract and nothing
 * else.
 *
 * WHAT IT IS. It registers ONE source (`hr.leave-request`) with the platform port, PUSHES the
 * projection HR owns (employee code, leave type, lifecycle status) from the writes that change
 * it, and answers the platform's batch authorization question by RE-READING the authoritative
 * `hr_db` rows under HR's OWN rules — the same rules its HTTP reads apply, resolved by the
 * shared `leave-visibility.ts` helper so the two cannot drift apart.
 *
 * WHAT IT IS NOT. Not a search engine (retrieval, normalization, ranking, paging and the result
 * envelope stay in `src/search/**`); not a Core consumer (no Core Prisma, no `RbacModule`, no
 * `SearchDocument`, no `core_db` — the actor's permission names arrive as IDENTITY in
 * `SearchSourceActorContext`); not an authorization cache (every candidate is re-read from
 * `hr_db`); not a route builder (the platform composes and URL-encodes the href from the
 * registered template, and HR supplies no URL); not an entitlement decision point (§43.6 puts
 * that question in a controller and in `hr.module.ts` only, and the DESTINATION route carries
 * the gate).
 *
 * WHAT IS SEARCHABLE: `leaveType.name`, `leaveType.code`, `employeeCode` and `status` — four
 * AUTHORED fields and no free text. The PERIOD is not indexed (three low-signal numeric tokens
 * per row, which `ts_rank_cd` flatters) and is rendered from the authoritative row instead. The
 * request's `reason` is NOT indexed and is not even representable in the search row's type: it
 * is text a person wrote about themselves, and the shared index must not become a second copy.
 *
 * LIFECYCLE: `refresh` is called by the create, the restatement, the withdrawal and the
 * DECISION (which moves `PENDING` to `APPROVED`/`REJECTED` and so changes `status`). There is no
 * removal path, because `hr_db` deletes no leave request — a request that must not stand is
 * WITHDRAWN, and that is a status this projection carries.
 *
 * FAILURE: a projection failure logs and returns — the index is a rebuildable cache and must
 * never change the answer of a business write that committed. An authorization failure yields
 * NO entry, never an unauthorized one.
 */
@Injectable()
export class LeaveSearchSourceService implements SearchSourceAdapter {
  private readonly logger = new Logger(LeaveSearchSourceService.name);

  /**
   * The writer handle `register` returned. Bound to this source's key by the platform, so
   * `project` cannot name another source's namespace even by accident.
   */
  private readonly handle: RegisteredSearchSource;

  readonly descriptor: SearchSourceDescriptor = {
    key: HR_LEAVE_SEARCH_SOURCE_KEY,
    ownerModuleId: HR_MODULE_ID,
    weightClass: HR_LEAVE_SEARCH_SOURCE_WEIGHT_CLASS,
    routeTemplate: HR_LEAVE_SEARCH_SOURCE_ROUTE_TEMPLATE,
    // PHASE SEARCH-ENTITLEMENT: THE TENANCY REQUIREMENT, DECLARED AND NOT DECIDED.
    //
    // These two ids are the SAME pair the leave controllers carry in their own boundary
    // decorators and the same pair `hr.module.ts` registers, so a Global Search result and the
    // page it navigates to cannot disagree about what the tenancy owns. HR STATES them and never
    // evaluates them: whether the tenancy holds them is Core's fact, and the platform asks its
    // own registry at query time (§43.6). This file imports nothing from the platform beyond the
    // search-source port, so this adapter cannot refuse or admit anything on tenancy grounds —
    // the ids are data on a descriptor the platform validated at boot.
    requiredModuleId: HR_MODULE_ID,
    requiredFeatureId: HR_FEATURE.LEAVE,
    // PHASE IDENTIFIER-HARDENING: WHICH IDENTIFIER THIS SOURCE'S ROWS CARRY.
    //
    // `leaveRequestSearchProjection` indexes `employee.employeeCode`, so an employee code is a claim
    // about these rows and the platform may constrain this source by it: when a query names a code, a
    // leave request whose employee code is NOT that code is no longer reachable by similarity. HR
    // DECLARES the format and the platform applies the rule (`identifier-domains.ts`) — HR adds no
    // parsing, no branch and no permission to this adapter, and the authorization below is untouched.
    identifierFormats: ['hr-code'],
  };

  constructor(
    // The port — the ONLY platform dependency of this module's search participation.
    // `register` THROWS on a malformed descriptor or a duplicate key, and the throw is
    // deliberately NOT caught: registration is COMPOSITION, and a process that cannot register
    // its source must fail at boot rather than start with a silent half-source.
    @Inject(SEARCH_SOURCE_PORT) port: SearchSourcePort,
    private readonly leave: LeaveRepository,
    private readonly employees: EmployeeRepository,
    private readonly employment: EmploymentRepository
  ) {
    this.handle = port.register(this);
  }

  /**
   * The platform's ONE batched authorization question, answered from `hr_db`.
   *
   * ORDER IS THE DESIGN, and the first three steps cost NO database read at all:
   *  (1) a tenant-less actor has no HR rows to read, and an empty id list has nothing to answer;
   *  (2) the actor's scopes are resolved from the permission names the PLATFORM resolved —
   *      an actor with none of `hr.leave.read`, `.read.self` or `.read.team` reads nothing, and
   *      the question is asked BEFORE any row is read, so an unreadable candidate never causes a
   *      read the caller has no licence for;
   *  (3) an actor whose scope is `LINKED`/`TEAM` and who is linked to nobody resolves to an
   *      EMPTY set, which is a refusal rather than a wider read.
   * Then, and only then: ONE tenant-scoped batch read for the candidates (`findRequestSearchRows`)
   * — never a query per candidate — and each surviving row is re-checked through the SAME
   * `employeeIds` the visibility resolved, so an employee whose link or manager edge disappeared
   * after the projection was written is simply not returned.
   *
   * `tenantId` comes from the platform's server-resolved actor context, and the row read is
   * scoped by it: a candidate id that belongs to another tenant is absent from the map, so a
   * cross-tenant result is unrepresentable rather than filtered.
   */
  async authorize(
    request: SearchSourceAuthorizationRequest
  ): Promise<SearchSourceAuthorizationResult> {
    const { actor, entityIds } = request;

    if (actor.tenantId === null || entityIds.length === 0) {
      return { entries: [] };
    }

    const visibility = await resolveLeaveVisibility(
      actor.tenantId,
      actor.userId,
      actor.permissions,
      { employees: this.employees, employment: this.employment }
    );

    if (visibility.scopes.length === 0) return { entries: [] };
    // `null` means the tenant-wide register; an EMPTY set means this actor reaches nobody.
    if (visibility.employeeIds !== null && visibility.employeeIds.size === 0) {
      return { entries: [] };
    }

    const rows = await this.leave.findRequestSearchRows(actor.tenantId, entityIds);

    // Requested order, one entry per id, absent ids simply absent. Deduplicated because the
    // platform refuses a duplicated `entityId` for the WHOLE answer: a repeated id must not be
    // able to make every HR row unauthorized.
    const seen = new Set<string>();
    const entries: SearchSourceAuthorizedEntry[] = [];

    for (const entityId of entityIds) {
      if (seen.has(entityId)) continue;
      seen.add(entityId);

      const row = rows.get(entityId);
      // Stale projection, another tenant's id, a row that is gone — or a row this actor's own
      // visibility does not reach. All four are "nothing", and none of them is an error.
      if (!row || !leaveVisibilityIncludes(visibility, row.employeeId)) continue;

      entries.push({
        entityId,
        title: leaveRequestTitle(row),
        snippetFields: leaveRequestSnippetFields(row),
        timestamp: row.updatedAt,
      });
    }

    return { entries };
  }

  /**
   * Pushes (or refreshes) one request's projection through the registered handle.
   *
   * NEVER THROWS, and never reports success it did not have: a refusal, a skip and a storage
   * failure are each logged and the business write that already committed stands. The projection
   * is a cache; the ROW is the truth, and the authoritative re-read is what the platform trusts
   * at query time.
   */
  async project(row: LeaveRequestSearchRow): Promise<void> {
    try {
      const result = await this.handle.project([leaveRequestSearchProjection(row)]);

      if (result.status === 'rejected') {
        this.logger.error(
          `Search projection refused for leave request ${row.id}: ${result.code}`
        );
        return;
      }

      if (result.skipped.length > 0) {
        this.logger.warn(
          `Search projection skipped leave request ${row.id}: nothing indexable`
        );
      }
    } catch (error) {
      this.logger.error(
        `Search projection failed for leave request ${row.id}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }

  /**
   * Re-reads ONE request and projects it — the single call site contract for the lifecycle
   * hooks, so a caller never has to know which fields the projection carries.
   *
   * IT RE-READS ON PURPOSE. `status` is projected and a decision writes it; `employeeCode` and
   * the leave type's labels are projected and both are editable in their own catalogues. A
   * projection built from the CALLER's copy of the row would be stale in exactly those cases,
   * and `sourceUpdatedAt` would describe a version that never existed.
   *
   * A ROW THAT IS NOT THERE (deleted, or another tenant's id) is logged and skipped: there is
   * nothing to project, and inventing a removal here would be a deletion path this module does
   * not have.
   */
  async refresh(tenantId: string, requestId: string): Promise<void> {
    try {
      const rows = await this.leave.findRequestSearchRows(tenantId, [requestId]);
      const row = rows.get(requestId);

      if (!row) {
        this.logger.warn(
          `Search projection skipped leave request ${requestId}: no row in tenant ${tenantId}`
        );
        return;
      }

      await this.project(row);
    } catch (error) {
      this.logger.error(
        `Search projection refresh failed for leave request ${requestId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }
}

/**
 * The stable source key. Exported because the WEB label map is keyed by it (as a literal there,
 * like every other client-side identifier: `SEARCH_EXTERNAL_SOURCE_LABELS`) and the tests compare
 * the two — a rename must fail a test, not silently unlabel a result. It is a key, never a label.
 */
export const HR_LEAVE_SEARCH_SOURCE_KEY = 'hr.leave-request';

/**
 * The EXISTING leave workspace (`apps/web/src/app/home/hr/leave`), which the HR navigation
 * already points at (`core-nav.spec.ts` pins `/home/hr/leave` for all four leave permissions).
 *
 * A TEMPLATE WITH NO `:id`, AND THAT IS THE HONEST ANSWER RATHER THAN A SHORTCUT: the leave
 * surface is one page with tabs (`?tab=mine|team|organization|approvals`) and NO per-request
 * page, so no existing route can address a single request — and the platform's template grammar
 * admits no query string by design. A result therefore lands on the workspace. The platform
 * composes the href; HR supplies no URL.
 */
export const HR_LEAVE_SEARCH_SOURCE_ROUTE_TEMPLATE = '/home/hr/leave';

/**
 * The ranking CLASS this source participates under; the numeric value is the platform's
 * (`SEARCH_WEIGHT_CLASS_FACTORS`). See the class header for why a leave request is authored,
 * intentional and therefore full-weight rather than `SUPPORTING`.
 */
export const HR_LEAVE_SEARCH_SOURCE_WEIGHT_CLASS: SearchWeightClass = 'PRIMARY';


/**
 * The projection record, built from the AUTHORITATIVE row — pure, exported and testable.
 *
 * `searchContent` is the allowlist, in the order a reader would say it: what was asked for, under
 * which code, by whom, and where it stands. Raw text on purpose — the platform normalizes it
 * through its ONE pipeline, so no HR-side normalization (digit folding, trimming, case) exists to
 * drift from the query path's.
 */
export function leaveRequestSearchProjection(row: LeaveRequestSearchRow): SearchProjectionRecord {
  return {
    entityId: row.id,
    tenantId: row.tenantId,
    searchContent: [row.leaveType.name, row.leaveType.code, row.employee.employeeCode, row.status],
    sourceUpdatedAt: row.updatedAt,
  };
}

/**
 * A result's title, from the AUTHORITATIVE row: the person's code and the kind of leave —
 * `E-1042 — مرخصی استحقاقی`.
 *
 * BOUNDED BY CONSTRUCTION. The platform refuses a title longer than
 * `MAX_SEARCH_RESULT_TITLE_LENGTH`, and that refusal drops the WHOLE answer for this source, so
 * the slice is not cosmetic: `employeeCode` is at most 64 characters by its own CHECK and a type
 * name is a catalogue label, but the title is composed here and therefore clamped here. The id is
 * the fallback, because a result with an empty title is a result nobody can act on.
 */
export function leaveRequestTitle(row: LeaveRequestSearchRow): string {
  const code = row.employee.employeeCode?.trim() ?? '';
  const type = row.leaveType.name?.trim() ?? '';
  const title = [code, type].filter((part) => part.length > 0).join(' — ');

  return (title.length > 0 ? title : row.id).slice(0, MAX_SEARCH_RESULT_TITLE_LENGTH);
}

/**
 * The snippet fields, in preference order, read from the AUTHORITATIVE row: the kind of leave,
 * the period it covers, and the state it stands in.
 *
 * THE STATUS TRAVELS AS ITS CODE (`PENDING`), NOT AS A TRANSLATION. Persian UI vocabulary lives in
 * the web client (`hrLeaveRequestStatusLabel`), exactly as `SEARCH_SOURCE_LABELS` does; a second
 * label map on the server would be a second vocabulary to keep in step.
 */
export function leaveRequestSnippetFields(row: LeaveRequestSearchRow): readonly string[] {
  return [row.leaveType.name, leaveRequestPeriodLabel(row), row.status];
}

/** `2026-03-01 – 2026-03-05`, or `2026-03-01 08:00–12:00` for an HOURLY request. */
export function leaveRequestPeriodLabel(row: LeaveRequestSearchRow): string {
  const start = dayKey(row.startDate);
  const end = dayKey(row.endDate);
  const range = start === end ? start : `${start} – ${end}`;

  if (row.startTime && row.endTime) return `${range} ${row.startTime}–${row.endTime}`;

  return range;
}

/** `YYYY-MM-DD` for a stored `@db.Date`, read back in UTC so the day never shifts. */
function dayKey(day: Date): string {
  return day.toISOString().slice(0, 10);
}

