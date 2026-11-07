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
import { HR_MODULE_ID } from '../hr.constants';
import { EmployeeRepository } from '../employees/employees.repository';
import { AttendanceRepository, type AttendanceSearchRow } from './attendance.repository';
import { AttendanceVisibilityService } from './attendance-visibility.service';
import {
  attendanceVisibilityIncludes,
  resolveAttendanceSearchVisibility,
} from './attendance-search-visibility';
import { attendanceWorkDateKey } from './attendance-window';

/**
 * Phase HR-SEARCH-3: the HR ATTENDANCE RECORD search source — HR's THIRD participation in the
 * platform's Global Search (`GET /search`), through the P-SEARCH-SOURCE contract and nothing else.
 *
 * WHAT IT IS. It registers ONE source (`hr.attendance-record`) with the platform port, PUSHES the
 * projection HR owns from the writes that change it, and answers the platform's batched authorization
 * question by RE-READING the authoritative `hr_db` rows under HR's OWN rules — the same two rules
 * `AttendanceController` applies, composed by `attendance-search-visibility.ts` so the search and the
 * register page cannot drift.
 *
 * WHAT IT IS NOT. Not a search engine (retrieval, normalization, ranking, paging and the result
 * envelope stay in `src/search/**`); not a Core consumer (no Core Prisma, no `RbacModule`, no
 * `SearchDocument`, no `core_db` — the actor's permission names arrive as IDENTITY in
 * `SearchSourceActorContext`); not an authorization cache (every candidate is re-read from `hr_db`);
 * not a route builder (the platform composes and URL-encodes the href from the registered template);
 * not an entitlement decision (§43.6 puts that question in a controller and in `hr.module.ts` only, and
 * the DESTINATION route carries the gate); and — the rule this source must state most carefully — NOT
 * an attendance calculator. See the class comment's second paragraph below.
 *
 * THE SEPARATION THIS SOURCE MUST NEVER BREAK: SEARCH DISCOVERS, HR CALCULATES
 * ---------------------------------------------------------------------------
 * An `Attendance` row is EVIDENCE, not a verdict. It carries one punch window per employee-day and
 * NOTHING derived — no status, no lateness, no absence, no overtime, no hours arithmetic — because §13
 * requires all of those to be COMPUTED from the punch, the shift and the calendar, and neither the
 * shift nor the calendar is part of this record (the traffic report says so in the product's own words:
 * «وضعیت محاسبه‌شده (حاضر، غایب، تأخیر)، مرخصی، اضافه‌کار و درصد حضور در این مرحله وجود ندارد و نمایش
 * داده نمی‌شود؛ نبودِ رکورد برای یک روز هم به معنای غیبت نیست»).
 *
 * So this adapter calculates NOTHING: it does not subtract timestamps, does not compare a punch to a
 * shift, does not infer absence from a missing row, and does not turn a closed window into a duration.
 * Its index contains no word for a fact the row does not have — «تأخیر» and «غیبت» and «اضافه‌کاری» are
 * deliberately ABSENT from the vocabulary below, so a query about them cannot be answered by this
 * source with a record that merely resembles the question. A question that needs a calculation is the
 * business of the register and the traffic report; search only finds the rows they describe.
 *
 * WHAT IS SEARCHABLE, AND WHAT IS NOT — THE PRIVACY DECISION, STATED ONCE
 * ----------------------------------------------------------------------
 * INDEXED (seven fields, and no eighth):
 *   * `employee.employeeCode` — the person's stable HR code;
 *   * `dateKey` — the Jalali day (`1404/05/12`), the spelling the register renders;
 *   * `workDate` — the same day in Gregorian form (`2026-08-03`), the spelling the register FILTERS by;
 *   * `source` — the row's own code (`DEVICE` | `MANUAL`), plus the same fact in the product's OWN
 *     Persian words («دستگاه حضور و غیاب» / «اصلاح دستی تردد»);
 *   * the day's STATE, again in the product's words («روز باز خروج ثبت‌نشده» / «روز بسته خروج
 *     ثبت‌شده») — the badge the person's own page already shows;
 *   * `ATTENDANCE_DOMAIN_TERMS` — the register's own subject words, so a natural Persian question can
 *     reach this source at all. This is the ONE place a curated vocabulary is used instead of a
 *     database label, because an attendance row has no catalogue of its own (unlike a leave type or a
 *     mission option). Every term is taken from copy this product already shows a user — it invents no
 *     meaning and names no fact the row lacks.
 *
 * NOT INDEXED, AND NOT EVEN FETCHED (`AttendanceRepository.SEARCH_SELECT` is a `select`):
 *   * `reason` — the operator's stated reason on a `MANUAL` correction («دلیل اصلاح»). Private prose
 *     about a person's day, written by somebody else;
 *   * `clockIn`, `clockOut` — the exact instants. A shared index is the wrong place to hold the times
 *     somebody entered and left a building. The projection keeps the STATE they imply and never the
 *     clock.
 * No location, no device identifier, no biometric template, no session token, no audit payload: this
 * table has none of them, and the projection could not carry one if a future column added it.
 *
 * LIFECYCLE: `refresh` is called by `clockIn` (a day opens), `clockOut` (the day CLOSES — an indexed
 * state change) and `adjust` (the `MANUAL` row is created or restated). There is no removal path:
 * `hr_db` deletes no attendance row — a punch that should not count is CORRECTED, never removed, which
 * is what the controller states as "THERE IS NO DELETE ROUTE EITHER. Attendance is evidence".
 *
 * FAILURE: a projection failure logs and returns — the index is a rebuildable cache and must never
 * change the answer of a business write that committed. An authorization failure yields NO entry, never
 * an unauthorized one, and a genuine `hr_db` outage propagates to the platform's own fail-closed
 * reading (the registry logs it by source key and drops this source's candidates while every other
 * source keeps answering).
 *
 * IDENTIFIER: `identifierFormats: ['hr-code']` — see the descriptor's own comment. An employee code
 * names a PERSON, not a day: one code legitimately owns several attendance rows, and the identifier
 * arm returns all of them.
 */
@Injectable()
export class AttendanceSearchSourceService implements SearchSourceAdapter {
  private readonly logger = new Logger(AttendanceSearchSourceService.name);

  /**
   * The writer handle `register` returned. Bound to this source's key by the platform, so `project`
   * cannot name another source's namespace even by accident.
   */
  private readonly handle: RegisteredSearchSource;

  readonly descriptor: SearchSourceDescriptor = {
    key: HR_ATTENDANCE_SEARCH_SOURCE_KEY,
    ownerModuleId: HR_MODULE_ID,
    weightClass: HR_ATTENDANCE_SEARCH_SOURCE_WEIGHT_CLASS,
    routeTemplate: HR_ATTENDANCE_SEARCH_SOURCE_ROUTE_TEMPLATE,
    // PHASE SEARCH-ENTITLEMENT: THE TENANCY REQUIREMENT, DECLARED AND NOT DECIDED.
    //
    // `requiredModuleId` is the SAME id `AttendanceController` declares on its own route boundary (the
    // module-level entitlement decorator) and the same one `hr.module.ts` registers, so a Global Search
    // result and the page it navigates to cannot disagree about what the tenancy owns.
    //
    // `requiredFeatureId` IS ABSENT, AND THAT IS THE HONEST DECLARATION RATHER THAN AN OMISSION. HR has
    // exactly two features — `HR_FEATURE.LEAVE` and `HR_FEATURE.MISSION` — provisioned per tenant by
    // their own Core seed migrations, and there is NO `hr/attendance` feature: the register is gated by
    // the MODULE (`AttendanceController`), by `hr.attendance.read` and by the per-user visibility
    // policy, and by nothing else. Declaring a feature id here would either invent one no tenancy can
    // ever hold (which would make this source permanently invisible) or silently borrow
    // `leave`/`mission` (which would gate attendance on a subscription it does not have). So the module
    // level is the whole requirement, exactly as it is on the route.
    requiredModuleId: HR_MODULE_ID,
    // PHASE IDENTIFIER-HARDENING: WHICH IDENTIFIER THIS SOURCE'S ROWS CARRY.
    //
    // `attendanceSearchProjection` indexes `employee.employeeCode`, so an employee code is a claim
    // about these rows and the platform may constrain this source by it: when a query names a code, an
    // attendance row whose employee code is NOT that code is no longer reachable by similarity. That is
    // the rule `identifier-domains.ts` exists for, applied to a THIRD table without adding a line to
    // it: `E-9999` (a code that exists nowhere) must not be answered with somebody else's attendance
    // through the vector arm.
    //
    // NO NEW FORMAT IS INVENTED. `Attendance` has no record number of its own — its identity is
    // `(tenant, employee, workDate, source)`, a composite the owner contract does not spell as a
    // parseable code — so there is nothing here for a second format to describe.
    identifierFormats: ['hr-code'],
  };

  constructor(
    // The platform port. A required dependency on purpose: a missing binding must fail at boot rather
    // than start with a silent half-source.
    @Inject(SEARCH_SOURCE_PORT) port: SearchSourcePort,
    private readonly attendance: AttendanceRepository,
    private readonly visibility: AttendanceVisibilityService,
    private readonly employees: EmployeeRepository
  ) {
    this.handle = port.register(this);
  }

  /**
   * The platform's ONE batched authorization question, answered from `hr_db`.
   *
   * ORDER IS THE DESIGN, and the first three steps cost NO database read at all:
   *  (1) a tenant-less actor has no HR rows to read, and an empty id list has nothing to answer;
   *  (2) the actor's scopes are resolved from the permission names the PLATFORM resolved — an actor
   *      with neither `hr.attendance.read` nor `hr.attendance.read.self` reads nothing, and that
   *      question is asked BEFORE any row is read, so an unreadable candidate never causes a read the
   *      caller has no licence for;
   *  (3) an actor whose scope resolves to an EMPTY employee set is refused rather than widened.
   * Then, and only then: ONE tenant-scoped batch read for the candidates (`findSearchRows`) — never a
   * query per candidate — and each surviving row is re-checked through the SAME set the visibility
   * resolved, so an employee whose link, manager edge or policy changed after the projection was
   * written is simply not returned.
   *
   * A SEARCH PROJECTION IS NEVER AN AUTHORIZATION GRANT: the candidate id and its tenant come from the
   * index, but the row that decides the answer comes from `hr_db`, under `actor.tenantId`. A candidate
   * id belonging to another tenant is absent from the map, so a cross-tenant result is unrepresentable
   * rather than filtered.
   *
   * AN HR OUTAGE IS NOT AN EMPTY RESULT. The repository read is deliberately NOT wrapped in a
   * try/catch: a genuine `hr_db` failure propagates to `SearchSourceService`, which logs it by source
   * key and drops this source's candidates (§31 failure semantics) — the established platform
   * distinction between "infrastructure failed" and "there are no matches".
   */
  async authorize(
    request: SearchSourceAuthorizationRequest
  ): Promise<SearchSourceAuthorizationResult> {
    const { actor, entityIds } = request;

    if (actor.tenantId === null || entityIds.length === 0) return { entries: [] };

    const visibility = await resolveAttendanceSearchVisibility(
      actor.tenantId,
      actor.userId,
      actor.permissions,
      { policy: this.visibility, employees: this.employees }
    );

    if (visibility.scopes.length === 0) return { entries: [] };
    // `null` means the tenant-wide register; an EMPTY set means this actor reaches nobody.
    if (visibility.allowedEmployeeIds !== null && visibility.allowedEmployeeIds.size === 0) {
      return { entries: [] };
    }

    const rows = await this.attendance.findSearchRows(actor.tenantId, entityIds);

    // Requested order, one entry per id, absent ids simply absent. Deduplicated because the platform
    // refuses a duplicated `entityId` for the WHOLE answer: a repeated id must not be able to make
    // every row unauthorized.
    const seen = new Set<string>();
    const entries: SearchSourceAuthorizedEntry[] = [];

    for (const entityId of entityIds) {
      if (seen.has(entityId)) continue;
      seen.add(entityId);

      const row = rows.get(entityId);
      // A stale projection, another tenant's id, a row that is gone — or a row this actor's own
      // visibility does not reach. All four are "nothing", and none of them is an error.
      if (!row || !attendanceVisibilityIncludes(visibility, row.employeeId)) continue;

      entries.push({
        entityId,
        title: attendanceRecordTitle(row),
        snippetFields: attendanceRecordSnippetFields(row),
        timestamp: row.updatedAt,
      });
    }

    return { entries };
  }

  /**
   * Pushes (or refreshes) one record's projection through the registered handle.
   *
   * NEVER THROWS, and never reports success it did not have: a refusal, a skip and a storage failure
   * are each logged and the business write that already committed stands. The projection is a cache;
   * the ROW is the truth, and the authoritative re-read is what the platform trusts at query time.
   */
  async project(row: AttendanceSearchRow): Promise<void> {
    try {
      const result = await this.handle.project([attendanceSearchProjection(row)]);

      if (result.status === 'rejected') {
        this.logger.error(
          `Search projection refused for attendance record ${row.id}: ${result.code}`
        );
        return;
      }

      if (result.skipped.length > 0) {
        this.logger.warn(
          `Search projection skipped attendance record ${row.id}: nothing indexable`
        );
      }
    } catch (error) {
      this.logger.error(
        `Search projection failed for attendance record ${row.id}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }

  /**
   * Re-reads ONE record and projects it — the single call site contract for the lifecycle hooks, so a
   * caller never has to know which fields the projection carries.
   *
   * IT RE-READS ON PURPOSE. `source` and the day's STATE are projected and both are written by the
   * lifecycle (`clockIn` writes `DEVICE`, `clockOut` closes the day, `adjust` writes `MANUAL`);
   * `employeeCode` is projected and an employee's code is editable in its own register; `dateKey` is
   * projected and derived server-side. A projection built from the CALLER's copy of the row would be
   * stale in exactly those cases, and `sourceUpdatedAt` would describe a version that never existed.
   *
   * A ROW THAT IS NOT THERE (another tenant's id) is logged and skipped: there is nothing to project,
   * and inventing a removal here would be a deletion path this module does not have.
   */
  async refresh(tenantId: string, attendanceId: string): Promise<void> {
    try {
      const rows = await this.attendance.findSearchRows(tenantId, [attendanceId]);
      const row = rows.get(attendanceId);

      if (!row) {
        this.logger.warn(
          `Search projection skipped attendance record ${attendanceId}: no row in tenant ${tenantId}`
        );
        return;
      }

      await this.project(row);
    } catch (error) {
      this.logger.error(
        `Search projection refresh failed for attendance record ${attendanceId}: ${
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
 *
 * `hr.attendance-record` follows the existing naming: the module (`hr`), the owner's own entity name
 * (`attendance`) and the document it represents (`record`) — the same shape as `hr.leave-request` and
 * `hr.mission-request`, and the same noun the register itself uses («رکورد تردد»).
 */
export const HR_ATTENDANCE_SEARCH_SOURCE_KEY = 'hr.attendance-record';

/**
 * The EXISTING attendance workspace (`apps/web/src/app/home/hr/attendance`), whose page title is
 * «حضور و غیاب» and which the HR navigation already points at.
 *
 * A TEMPLATE WITH NO `:id`, AND THAT IS THE HONEST ANSWER RATHER THAN A SHORTCUT: the attendance
 * surface is one page with day/range filters and NO per-record page — the register has no route that
 * addresses a single row — and the platform's template grammar admits no query string by design. A
 * result therefore lands on the register, unfiltered. (`/home/hr/my-attendance` would be a WORSE
 * destination: it answers only for the caller, so a manager clicking a colleague's row would be sent to
 * a page that cannot show it.) The platform composes the href; HR supplies no URL.
 */
export const HR_ATTENDANCE_SEARCH_SOURCE_ROUTE_TEMPLATE = '/home/hr/attendance';

/**
 * The ranking CLASS this source participates under; the numeric value is the platform's
 * (`SEARCH_WEIGHT_CLASS_FACTORS`). An attendance row is a register record the organization authored
 * about a working day — the same class the leave and mission sources declare.
 */
export const HR_ATTENDANCE_SEARCH_SOURCE_WEIGHT_CLASS: SearchWeightClass = 'PRIMARY';

/**
 * The register's own SUBJECT words, in the product's vocabulary, joined as ONE bounded field.
 *
 * WHY A CURATED VOCABULARY EXISTS HERE AT ALL. Leave and mission are reachable by Persian text because
 * their rows carry a tenant-authored catalogue (`LeaveType.name`, `MissionOption.label`). An attendance
 * row carries NO such text: its only free text is the operator's correction note, which is EXCLUDED.
 * Without a subject vocabulary the projection would hold nothing but codes and digits, and a Persian
 * question about attendance could not reach these rows at all — a source that is indexed and
 * unreachable is a half-source.
 *
 * EVERY TERM IS TAKEN FROM COPY THIS PRODUCT ALREADY SHOWS, and none of them names a fact the row does
 * not carry:
 *   «حضور و غیاب»  the surface's own name       (`apps/web/.../home/hr/attendance/page.tsx` metadata)
 *   «تردد»          the record's own noun        («رکورد تردد», «هنوز رکورد ترددی ثبت نشده است»)
 *   «سوابق حضور»    the register's own subject   («سوابق حضور و غیاب روزانه است»)
 *   «روزانه»        the register's own grain     (one row per employee per WORK DAY)
 *
 * WHAT IS DELIBERATELY ABSENT, because the row cannot support it: «تأخیر», «غیبت», «اضافه‌کاری»,
 * «مرخصی», «مأموریت», «شیفت». A word for a verdict this record does not hold would make a query about
 * that verdict retrieve a row that cannot answer it — precisely the false confidence §4 forbids.
 * Nothing here is the words for a COMPUTATION, and the adapter computes none.
 */
export const ATTENDANCE_DOMAIN_TERMS = 'حضور و غیاب تردد سوابق حضور روزانه';

/**
 * The two sources a row can have, in the product's OWN words. `DEVICE` is the punch path
 * («دستگاه حضور و غیاب») and `MANUAL` is the operator's correction («اصلاح دستی») — the exact phrasing
 * `HrMyAttendanceView` uses to explain the distinction to the person whose day it is.
 *
 * A `Record` keyed by the row's code rather than two named exports, so an unknown code yields the empty
 * string (an absent field the platform drops) instead of a guess or a crash.
 */
export const ATTENDANCE_SOURCE_TEXT: Readonly<Record<string, string>> = Object.freeze({
  DEVICE: 'دستگاه حضور و غیاب',
  MANUAL: 'اصلاح دستی تردد',
});

/**
 * The day's STATE, in the product's own words. A row with no clock-out is a day that has not been
 * closed — «روز باز» in the register's own vocabulary, and explicitly NOT an error, an absence or a
 * missing record.
 */
export const ATTENDANCE_DAY_STATE_TEXT = Object.freeze({
  OPEN: 'روز باز خروج ثبت‌نشده',
  CLOSED: 'روز بسته خروج ثبت‌شده',
});

/** The row's source, in the product's words; an unknown code contributes nothing rather than a guess. */
export function attendanceSourceText(row: AttendanceSearchRow): string {
  return ATTENDANCE_SOURCE_TEXT[row.source] ?? '';
}

/** The day's state, in the product's words. `hasClockOut` is the whole fact; there is no third state. */
export function attendanceDayStateText(row: AttendanceSearchRow): string {
  return row.hasClockOut ? ATTENDANCE_DAY_STATE_TEXT.CLOSED : ATTENDANCE_DAY_STATE_TEXT.OPEN;
}

/**
 * The projection record, built from the AUTHORITATIVE row — pure, exported and testable.
 *
 * `searchContent` is THE ALLOWLIST, in the order a reader would say it: whose day it is, which day it
 * is (in both spellings the product uses), where the row came from, what state the day is in, and the
 * register's subject words. Exactly SEVEN fields, always — the shape does not vary with the row.
 *
 * Raw text on purpose — the platform normalizes it through its ONE pipeline (`buildSearchText`), so no
 * HR-side normalization (digit folding, trimming, case) exists to drift from the query path's. `dateKey`
 * is `1404/05/12` and normalizes to `1404 05 12`, which is what makes a Persian date query — typed with
 * Persian digits or ASCII, with slashes or dashes — reach exactly the rows of that day.
 */
export function attendanceSearchProjection(row: AttendanceSearchRow): SearchProjectionRecord {
  return {
    entityId: row.id,
    tenantId: row.tenantId,
    searchContent: [
      row.employee.employeeCode,
      row.dateKey,
      attendanceWorkDateKey(row.workDate),
      row.source,
      attendanceSourceText(row),
      attendanceDayStateText(row),
      ATTENDANCE_DOMAIN_TERMS,
    ],
    sourceUpdatedAt: row.updatedAt,
  };
}

/**
 * A result's title, from the AUTHORITATIVE row: the person's code and the day — `E-1042 — 1404/05/12`.
 *
 * BOUNDED BY CONSTRUCTION. The platform refuses a title longer than `MAX_SEARCH_RESULT_TITLE_LENGTH`
 * and that refusal drops the WHOLE answer for this source, so the slice is not cosmetic: the code is
 * bounded by its own CHECK and `dateKey` is bounded by its column, but the title is COMPOSED here and
 * therefore clamped here. The id is the fallback, because a result with an empty title is a result
 * nobody can act on — and an empty title is REFUSED by the platform outright.
 *
 * NOTHING DERIVED APPEARS IN IT: no duration, no status, no late/absent verdict. The title says what the
 * row is — a person and a day — and stops there.
 */
export function attendanceRecordTitle(row: AttendanceSearchRow): string {
  const code = row.employee?.employeeCode?.trim() ?? '';
  const day = row.dateKey?.trim() ?? '';
  const title = [code, day].filter((part) => part.length > 0).join(' — ');

  return (title.length > 0 ? title : row.id).slice(0, MAX_SEARCH_RESULT_TITLE_LENGTH);
}

/**
 * The snippet fields, in preference order, read from the AUTHORITATIVE row: the day, the row's source
 * and the day's state — the same three facts the person's own page shows in its table row.
 *
 * THE SOURCE AND THE STATE TRAVEL AS THE PRODUCT'S OWN WORDS rather than as `DEVICE`/`OPEN`, because
 * this vocabulary is ALREADY the server's (it is in the index) and a snippet that read «DEVICE» to a
 * Persian-speaking reader would be a second, worse spelling of a phrase the product has. There is no
 * second label map here: the same two functions feed the projection and the snippet, so what is indexed
 * and what is shown cannot disagree.
 *
 * Every value is bounded by `MAX_SEARCH_CONTENT_FIELD_LENGTH` and there are three of them, well inside
 * the platform's `MAX_SEARCH_SNIPPET_FIELDS`.
 */
export function attendanceRecordSnippetFields(row: AttendanceSearchRow): readonly string[] {
  return [
    row.dateKey,
    attendanceSourceText(row).slice(0, MAX_SEARCH_CONTENT_FIELD_LENGTH),
    attendanceDayStateText(row).slice(0, MAX_SEARCH_CONTENT_FIELD_LENGTH),
  ];
}