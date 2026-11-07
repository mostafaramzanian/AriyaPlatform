import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MAX_SEARCH_CONTENT_FIELD_LENGTH,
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
import { MissionRepository, type MissionRequestSearchRow } from './mission.repository';
import { missionVisibilityIncludes, resolveMissionVisibility } from './mission-visibility';

/**
 * Phase HR-SEARCH-2: the HR MISSION REQUEST search source — HR's SECOND participation in the
 * platform's Global Search (`GET /search`), through the P-SEARCH-SOURCE contract and nothing else.
 *
 * WHAT IT IS. It registers ONE source (`hr.mission-request`) with the platform port, PUSHES the
 * projection HR owns (employee code, the tenant's mission-type catalogue labels, the request's three
 * fact codes and its lifecycle status) from the writes that change it, and answers the platform's
 * batch authorization question by RE-READING the authoritative `hr_db` rows under HR's OWN rules —
 * the same rules its HTTP reads apply, resolved by `mission-visibility.ts` so the two cannot drift.
 *
 * WHAT IT IS NOT. Not a search engine (retrieval, normalization, ranking, paging and the result
 * envelope stay in `src/search/**`); not a Core consumer (no Core Prisma, no `RbacModule`, no
 * `SearchDocument`, no `core_db` — the actor's permission names arrive as IDENTITY in
 * `SearchSourceActorContext`); not an authorization cache (every candidate is re-read from `hr_db`);
 * not a route builder (the platform composes and URL-encodes the href from the registered template,
 * and HR supplies no URL); not an entitlement decision (§43.6 puts that question in a controller and
 * in `hr.module.ts` only, and the DESTINATION route carries the gate).
 *
 * WHAT IS SEARCHABLE, AND WHAT IS NOT — THE PRIVACY DECISION, STATED ONCE
 * ----------------------------------------------------------------------
 * INDEXED (six fields, and no seventh):
 *   * `employee.employeeCode`      the requester's stable HR code;
 *   * the tenant's option CATALOGUE labels — the mission's "type". This is HR CONFIGURATION the
 *     tenant's administrators authored ("which kinds of mission exist here"), the direct analogue of
 *     leave's `leaveType.name`, and the reason a Persian query can reach this source lexically at all;
 *   * `durationMode`, `locationType`, `engagementType` — the request's own three FACT codes;
 *   * `status` — the lifecycle state.
 *
 * NOT INDEXED, AND NOT EVEN FETCHED (`MissionRepository.REQUEST_SEARCH_SELECT` is a `select`):
 *   * `destination`   — where a person went. Travel inference from a shared index is a privacy cost
 *                       nobody asked for;
 *   * `description`   — the mission's stated purpose, free text a person wrote about themselves;
 *   * `correctionReason`, `rejectionReason` — a manager's statement about a refusal.
 * A title, a snippet, and every label a reader sees are built from the AUTHORITATIVE row at
 * AUTHORIZATION time; the index holds no raw text and never becomes a second copy of private prose.
 *
 * LIFECYCLE: `refresh` is called by the create, the restatement, the submission, the withdrawal and
 * the approval DECISION (which moves `IN_APPROVAL` to `APPROVED`/`REJECTED`/`CORRECTION_REQUIRED` and
 * so changes `status`). There is no removal path, because `hr_db` deletes no mission request: a
 * request that must not stand is CANCELLED, and that is a status this projection carries.
 *
 * FAILURE: a projection failure logs and returns — the index is a rebuildable cache and must never
 * change the answer of a business write that committed. An authorization failure yields NO entry,
 * never an unauthorized one, and a genuine `hr_db` outage propagates to the platform's own
 * fail-closed reading (the registry logs it by source key and drops this source's candidates while
 * every other source keeps answering).
 *
 * IDENTIFIER: `identifierFormats: ['hr-code']` — see the descriptor's own comment. No NEW format is
 * invented: `MissionRequest` has no request number, and §9's rule is that a format is declared only
 * where the projection CARRIES it and can verify it. The employee code is carried, so it is declared.
 */
@Injectable()
export class MissionSearchSourceService implements SearchSourceAdapter {
  private readonly logger = new Logger(MissionSearchSourceService.name);

  /**
   * The writer handle `register` returned. Bound to this source's key by the platform, so `project`
   * cannot name another source's namespace even by accident.
   */
  private readonly handle: RegisteredSearchSource;

  readonly descriptor: SearchSourceDescriptor = {
    key: HR_MISSION_SEARCH_SOURCE_KEY,
    ownerModuleId: HR_MODULE_ID,
    weightClass: HR_MISSION_SEARCH_SOURCE_WEIGHT_CLASS,
    routeTemplate: HR_MISSION_SEARCH_SOURCE_ROUTE_TEMPLATE,
    // PHASE SEARCH-ENTITLEMENT: THE TENANCY REQUIREMENT, DECLARED AND NOT DECIDED.
    //
    // These two ids are the SAME pair `MissionController` carries in its own boundary decorators and
    // the same pair `hr.module.ts` registers, so a Global Search result and the page it navigates to
    // cannot disagree about what the tenancy owns. HR STATES them and never evaluates them: whether
    // the tenancy holds them is Core's fact, and the platform asks its own registry at query time
    // (§43.6). This file imports nothing from the platform beyond the search-source port, so this
    // adapter cannot refuse or admit anything on tenancy grounds.
    requiredModuleId: HR_MODULE_ID,
    requiredFeatureId: HR_FEATURE.MISSION,
    // PHASE IDENTIFIER-HARDENING: WHICH IDENTIFIER THIS SOURCE'S ROWS CARRY.
    //
    // `missionRequestSearchProjection` indexes `employee.employeeCode`, so an employee code is a
    // claim about these rows and the platform may constrain this source by it: when a query names a
    // code, a mission request whose employee code is NOT that code is no longer reachable by
    // similarity.
    //
    // WHY THE EXISTING FORMAT AND NOT A NEW ONE — AND WHY NOT NOTHING AT ALL. A mission request has
    // NO owner-defined request number, so there is no Mission identifier contract to add: §9's rule
    // is that a format exists only where the owning contract defines it, and inventing one here
    // would be the widest kind of lie. But DECLARING NOTHING IS NOT THE SAFE READING EITHER: this
    // source's rows genuinely carry an employee code, and a source that carries a code without
    // declaring it is a HOLE in the hardening — `E-9999` (a code that exists nowhere) would be
    // answered with its nearest neighbours from THIS namespace, which is exactly the defect
    // `identifier-domains.ts` was written for, on a new table. So the source declares the format it
    // actually carries, and the platform applies its own rule: inside `hr.mission-request`, only the
    // identifier arm may retrieve when a code is named. HR adds no parsing, no branch, no permission.
    identifierFormats: ['hr-code'],
  };

  constructor(
    // The port — the ONLY platform dependency of this module's search participation. `register`
    // THROWS on a malformed descriptor or a duplicate key, and the throw is deliberately NOT caught:
    // registration is COMPOSITION, and a process that cannot register its source must fail at boot
    // rather than start with a silent half-source.
    @Inject(SEARCH_SOURCE_PORT) port: SearchSourcePort,
    private readonly mission: MissionRepository,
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
   *  (2) the actor's scopes are resolved from the permission names the PLATFORM resolved — an actor
   *      with none of `hr.mission.read`, `.read.self` or `.read.team` reads nothing, and the question
   *      is asked BEFORE any row is read, so an unreadable candidate never causes a read the caller
   *      has no licence for;
   *  (3) an actor whose scope is `LINKED`/`TEAM` and who is linked to nobody resolves to an EMPTY
   *      set, which is a refusal rather than a wider read.
   * Then, and only then: ONE tenant-scoped batch read for the candidates (`findRequestSearchRows`) —
   * never a query per candidate — and each surviving row is re-checked through the SAME `employeeIds`
   * the visibility resolved, so an employee whose link or manager edge disappeared after the
   * projection was written is simply not returned.
   *
   * A SEARCH PROJECTION IS NEVER AN AUTHORIZATION GRANT: the candidate id and its tenant come from
   * the index, but the row that decides the answer comes from `hr_db`, under `actor.tenantId`. A
   * candidate id belonging to another tenant is absent from the map, so a cross-tenant result is
   * unrepresentable rather than filtered.
   *
   * AN HR OUTAGE IS NOT AN EMPTY RESULT. The repository read is deliberately NOT wrapped in a
   * try/catch: a genuine `hr_db` failure propagates to `SearchSourceService`, which logs it by source
   * key and drops this source's candidates (`§31` failure semantics) — the established platform
   * distinction between "infrastructure failed" and "there are no matches".
   */
  async authorize(
    request: SearchSourceAuthorizationRequest
  ): Promise<SearchSourceAuthorizationResult> {
    const { actor, entityIds } = request;

    if (actor.tenantId === null || entityIds.length === 0) {
      return { entries: [] };
    }

    const visibility = await resolveMissionVisibility(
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

    const rows = await this.mission.findRequestSearchRows(actor.tenantId, entityIds);

    // Requested order, one entry per id, absent ids simply absent. Deduplicated because the platform
    // refuses a duplicated `entityId` for the WHOLE answer: a repeated id must not be able to make
    // every row unauthorized.
    const seen = new Set<string>();
    const entries: SearchSourceAuthorizedEntry[] = [];

    for (const entityId of entityIds) {
      if (seen.has(entityId)) continue;
      seen.add(entityId);

      const row = rows.get(entityId);
      // Stale projection, another tenant's id, a row that is gone — or a row this actor's own
      // visibility does not reach. All four are "nothing", and none of them is an error.
      if (!row || !missionVisibilityIncludes(visibility, row.employeeId)) continue;

      entries.push({
        entityId,
        title: missionRequestTitle(row),
        snippetFields: missionRequestSnippetFields(row),
        timestamp: row.updatedAt,
      });
    }

    return { entries };
  }

  /**
   * Pushes (or refreshes) one request's projection through the registered handle.
   *
   * NEVER THROWS, and never reports success it did not have: a refusal, a skip and a storage failure
   * are each logged and the business write that already committed stands. The projection is a cache;
   * the ROW is the truth, and the authoritative re-read is what the platform trusts at query time.
   */
  async project(row: MissionRequestSearchRow): Promise<void> {
    try {
      const result = await this.handle.project([missionRequestSearchProjection(row)]);

      if (result.status === 'rejected') {
        this.logger.error(
          `Search projection refused for mission request ${row.id}: ${result.code}`
        );
        return;
      }

      if (result.skipped.length > 0) {
        this.logger.warn(
          `Search projection skipped mission request ${row.id}: nothing indexable`
        );
      }
    } catch (error) {
      this.logger.error(
        `Search projection failed for mission request ${row.id}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }

  /**
   * Re-reads ONE request and projects it — the single call site contract for the lifecycle hooks, so
   * a caller never has to know which fields the projection carries.
   *
   * IT RE-READS ON PURPOSE. `status` is projected and every lifecycle act writes it; `employeeCode`
   * is projected and an employee's code is editable in its own register; the mission-type labels are
   * projected and the tenant's option catalogue is editable. A projection built from the CALLER's
   * copy of the row would be stale in exactly those cases, and `sourceUpdatedAt` would describe a
   * version that never existed.
   *
   * A ROW THAT IS NOT THERE (deleted, or another tenant's id) is logged and skipped: there is nothing
   * to project, and inventing a removal here would be a deletion path this module does not have.
   */
  async refresh(tenantId: string, requestId: string): Promise<void> {
    try {
      const rows = await this.mission.findRequestSearchRows(tenantId, [requestId]);
      const row = rows.get(requestId);

      if (!row) {
        this.logger.warn(
          `Search projection skipped mission request ${requestId}: no row in tenant ${tenantId}`
        );
        return;
      }

      await this.project(row);
    } catch (error) {
      this.logger.error(
        `Search projection refresh failed for mission request ${requestId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }
}

/**
 * The stable source key. Exported because the WEB label map is keyed by it (as a literal there, like
 * every other client-side identifier: `SEARCH_EXTERNAL_SOURCE_LABELS`) and the tests compare the two —
 * a rename must fail a test, not silently unlabel a result. It is a key, never a label.
 */
export const HR_MISSION_SEARCH_SOURCE_KEY = 'hr.mission-request';

/**
 * The EXISTING mission workspace (`apps/web/src/app/home/hr/missions`), which the HR navigation
 * already points at and where the mission intents already navigate
 * (`hr.mission.create` / `.mine` → `/home/hr/missions`, `intent-catalogue.ts`).
 *
 * A TEMPLATE WITH NO `:id`, AND THAT IS THE HONEST ANSWER RATHER THAN A SHORTCUT: the mission
 * surface is one page with tabs (`?tab=mine|team|approvals|configuration`) and NO per-request page,
 * so no existing route can address a single request — and the platform's template grammar admits no
 * query string by design. A result therefore lands on the workspace. The platform composes the href;
 * HR supplies no URL.
 */
export const HR_MISSION_SEARCH_SOURCE_ROUTE_TEMPLATE = '/home/hr/missions';

/**
 * The ranking CLASS this source participates under; the numeric value is the platform's
 * (`SEARCH_WEIGHT_CLASS_FACTORS`). A mission request is authored, intentional content — the same
 * class the leave source declares, and the same class the register's own authority justifies.
 */
export const HR_MISSION_SEARCH_SOURCE_WEIGHT_CLASS: SearchWeightClass = 'PRIMARY';

/**
 * The mission's "type", as ONE bounded string, from the AUTHORITATIVE row's option selections.
 *
 * WHY THE TENANT'S CATALOGUE LABELS AND NOT THE REQUESTER'S WORDS. `MissionOptionGroup.label` and
 * `MissionOption.label` are HR configuration: the vocabulary an administrator authored for "which
 * kinds of mission exist here". That is the direct analogue of leave's `leaveType.name`, it is the
 * only field through which a Persian query can reach this source LEXICALLY, and it is not text any
 * employee wrote. `destination` and `description` — which ARE — stay out (see the class header).
 *
 * WHY IT IS ONE FIELD AND BOUNDED. `searchContent` is capped at `MAX_SEARCH_CONTENT_FIELDS` (8) and
 * each field at `MAX_SEARCH_CONTENT_FIELD_LENGTH` (2000), and a tenant may configure any number of
 * groups. One joined field keeps the projection's SHAPE constant — six fields, always — instead of
 * letting a tenant's catalogue decide how many fields a document has, and the slice keeps the value
 * inside the platform's bound so a projection can never be REFUSED for length and leave the source
 * silently unindexed. Empty labels contribute nothing.
 */
export function missionTypeText(row: MissionRequestSearchRow): string {
  const parts: string[] = [];

  for (const selection of row.optionSelections) {
    for (const label of [selection.optionGroup.label, selection.option.label]) {
      const trimmed = label?.trim() ?? '';
      if (trimmed.length > 0) parts.push(trimmed);
    }
  }

  return parts.join(' ').slice(0, MAX_SEARCH_CONTENT_FIELD_LENGTH);
}

/**
 * The projection record, built from the AUTHORITATIVE row — pure, exported and testable.
 *
 * `searchContent` is THE ALLOWLIST, in the order a reader would say it: whose request it is, what kind
 * of mission it is, which facts it states, and where it stands. Exactly SIX fields, always — the shape
 * does not vary with a tenant's catalogue.
 *
 * Raw text on purpose — the platform normalizes it through its ONE pipeline (`buildSearchText`), so no
 * HR-side normalization (digit folding, trimming, case) exists to drift from the query path's. An
 * EMPTY field is harmless: the platform joins and normalizes them all, and refuses only a content list
 * that normalizes to nothing.
 */
export function missionRequestSearchProjection(
  row: MissionRequestSearchRow
): SearchProjectionRecord {
  return {
    entityId: row.id,
    tenantId: row.tenantId,
    searchContent: [
      row.employee.employeeCode,
      missionTypeText(row),
      row.durationMode,
      row.locationType,
      row.engagementType,
      row.status,
    ],
    sourceUpdatedAt: row.updatedAt,
  };
}

/**
 * A result's title, from the AUTHORITATIVE row: the person's code and the mission's type —
 * `E-1042 — مدت مأموریت روزانه محل مأموریت خارج از شهر`.
 *
 * BOUNDED BY CONSTRUCTION. The platform refuses a title longer than `MAX_SEARCH_RESULT_TITLE_LENGTH`
 * and that refusal drops the WHOLE answer for this source, so the slice is not cosmetic:
 * `employeeCode` is bounded by its own CHECK and `missionTypeText` is bounded by the content-field
 * limit, but the title is COMPOSED here and therefore clamped here. The id is the fallback, because a
 * result with an empty title is a result nobody can act on — and an empty title is REFUSED by the
 * platform outright (`title.trim().length === 0`).
 */
export function missionRequestTitle(row: MissionRequestSearchRow): string {
  const code = row.employee?.employeeCode?.trim() ?? '';
  const type = missionTypeText(row);
  const title = [code, type].filter((part) => part.length > 0).join(' — ');

  return (title.length > 0 ? title : row.id).slice(0, MAX_SEARCH_RESULT_TITLE_LENGTH);
}

/**
 * The snippet fields, in preference order, read from the AUTHORITATIVE row: the mission's type, the
 * period it covers, and the state it stands in.
 *
 * THE STATUS TRAVELS AS ITS CODE (`IN_APPROVAL`), NOT AS A TRANSLATION. Persian UI vocabulary lives in
 * the web client, exactly as `SEARCH_SOURCE_LABELS` does; a second label map on the server would be a
 * second vocabulary to keep in step.
 */
export function missionRequestSnippetFields(
  row: MissionRequestSearchRow
): readonly string[] {
  return [missionTypeText(row), missionRequestPeriodLabel(row), row.status];
}

/** `2026-03-01 – 2026-03-05`, or `2026-03-01 08:00–12:00` for an HOURLY request. */
export function missionRequestPeriodLabel(row: MissionRequestSearchRow): string {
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
