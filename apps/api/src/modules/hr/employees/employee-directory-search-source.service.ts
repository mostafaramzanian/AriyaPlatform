import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MAX_SEARCH_CONTENT_FIELD_LENGTH,
  MAX_SEARCH_PROJECTION_BATCH,
  MAX_SEARCH_RESULT_TITLE_LENGTH,
  SEARCH_SOURCE_PORT,
  type RegisteredSearchSource,
  type SearchProjectionRecord,
  type SearchSourceAdapter,
  type SearchSourceAuthorizationRequest,
  type SearchSourceAuthorizationResult,
  type SearchSourceAuthorizedEntry,
  type SearchSourceDescriptor,
  type SearchSourceIdentityAssignment,
  type SearchSourceIdentityRequest,
  type SearchSourceIdentityResult,
  type SearchSourcePort,
  type SearchSourceRelevanceDecision,
  type SearchSourceRelevanceRequest,
  type SearchWeightClass,
} from '../../../platform/search-source/search-source.contract';
import {
  SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
  deriveSearchResultIdentity,
} from '../../../platform/search-source/result-identity';
import { employeeDirectorySearchRelevance } from './employee-directory-search-relevance';
import { HR_MODULE_ID } from '../hr.constants';
import { EmployeeRepository, type EmployeeDirectorySearchRow } from './employees.repository';
import { resolveEmployeeDirectorySearchVisibility } from './employee-directory-visibility';

/**
 * PHASE HR-SEARCH-4: the HR EMPLOYEE DIRECTORY search source â€” HR's FOURTH participation in the
 * platform's Global Search (`GET /search`), through the P-SEARCH-SOURCE contract and nothing else.
 *
 * WHAT IT IS. It registers ONE source (`hr.employee-directory`) with the platform port, PUSHES the
 * projection HR owns from the writes that change it, and answers the platform's batched authorization
 * question by RE-READING the authoritative `hr_db` rows under HR's OWN rule â€” the same
 * `hr.employees.read` permission `EmployeesController` puts on every personnel read, so the search
 * and the directory page cannot drift.
 *
 * WHAT IT IS NOT. Not a second directory API (there is no query method here: the platform retrieves,
 * this source only projects and authorizes); not a Core consumer (no Core Prisma client, no
 * `core_db`, no RBAC import â€” the actor's permission NAMES arrive as identity in
 * `SearchSourceActorContext`, and the Core login link is not even fetched); not an authorization
 * cache (every candidate is re-read from `hr_db`); not a route builder (the platform composes the href
 * from the registered template); and not an entitlement decision (Â§43.6 puts that question in a
 * controller and in `hr.module.ts` only).
 *
 * THE SEPARATION THIS SOURCE MUST NEVER BREAK: SEARCH DISCOVERS PEOPLE, IT DOES NOT PROFILE THEM
 * -------------------------------------------------------------------------------------------
 * A personnel record is the most personal row HR owns, and this adapter is the narrowest gate it has
 * ever been put behind. The projection is FOUR fields â€” the code, the name, the position title and the
 * organization-unit name â€” because those are the four things the directory page itself shows in a row,
 * and nothing else is fetched from the database at all. The employee's private profile columns, their
 * employment history, their manager edge, their attendance, their leave and their compensation are
 * not indexed AND NOT SELECTED: the search read in `EmployeeRepository.findDirectorySearchRows` names
 * its columns, and the row type it returns cannot carry one.
 *
 * NO GENERIC VOCABULARY IS APPENDED. Every other HR source needed a subject vocabulary somewhere.
 * This one does not, and deliberately does NOT get one: a repeated Â«Ú©Ø§Ø±Ù…Ù†Ø¯Â» / Â«Ú©Ø§Ø±Ú©Ù†Ø§Ù†Â» / Â«Ù¾Ø±Ø³Ù†Ù„Â» /
 * Â«Ø¯Ø§ÛŒØ±Ú©ØªÙˆØ±ÛŒÂ» in every document would make a shared index hand out arbitrary colleagues for a query
 * that says nothing about which colleague is wanted â€” the exact failure Â§16 names. A real query reaches
 * a person through the real fields the organization already maintains (their name, their position's
 * title, their unit's name), so Â«Ú©Ø§Ø±Ø´Ù†Ø§Ø³ Ø­Ø³Ø§Ø¨Ø¯Ø§Ø±ÛŒÂ»ØŒ Â«Ù…Ø¯ÛŒØ± Ù…Ø§Ù„ÛŒÂ» and Â«ÙˆØ§Ø­Ø¯ ÙÙ†Ø§ÙˆØ±ÛŒ Ø§Ø·Ù„Ø§Ø¹Ø§ØªÂ» all work
 * because those strings exist on real rows, and a bare Â«Ú©Ø§Ø±Ù…Ù†Ø¯Â» does not because no document contains
 * it.
 *
 * THE NAME IS HR'S OWN. The projection carries `EmployeeProfile.firstName` / `lastName` â€” the name on
 * the personnel file â€” and NOT the Core account's display name. HR holds no rename event for a Core
 * account, so a Core-owned name would be a field this module cannot keep fresh in a shared index; the
 * Core USER source remains the one that indexes the Core identity's own name. Where a personnel file
 * carries no name (a record created before onboarding was completed) the card falls back to the
 * employee code, which is always present â€” so a title is always renderable and never empty.
 *
 * LIFECYCLE: `refresh` is called after `EmployeesService.create`, `.update` and `.setStatus`, after
 * `EmploymentService.openInterval`, `.terminate` and `.rehire`, and after an organization-unit or
 * position rename (`refreshByOrganizationUnit` / `refreshByPosition`) â€” because those are the only real
 * operations that change an indexed field. There is NO removal path: `hr_db` deletes no employee row,
 * and a terminated employment closes an interval rather than erasing the file.
 *
 * FAILURE: a projection failure logs and returns â€” the index is a rebuildable cache and must never
 * change the answer of a business write that committed. An authorization failure yields NO entry,
 * never an unauthorized one, and a genuine `hr_db` outage propagates to the platform's own fail-closed
 * reading (the registry logs it by source key and drops this source's candidates while every other
 * source keeps answering).
 *
 * IDENTIFIER: `identifierFormats: ['hr-code']` â€” see the descriptor's own comment.
 */
@Injectable()
export class EmployeeDirectorySearchSourceService implements SearchSourceAdapter {
  private readonly logger = new Logger(EmployeeDirectorySearchSourceService.name);

  /**
   * The writer handle `register` returned. Bound to this source's key by the platform, so `project`
   * cannot name another source's namespace even by accident.
   */
  private readonly handle: RegisteredSearchSource;

  readonly descriptor: SearchSourceDescriptor = {
    key: HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY,
    ownerModuleId: HR_MODULE_ID,
    weightClass: HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_WEIGHT_CLASS,
    routeTemplate: HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_ROUTE_TEMPLATE,
    // THE TENANCY REQUIREMENT, DECLARED AND NOT DECIDED.
    //
    // `requiredModuleId` is the SAME id `EmployeesController` declares on its own route boundary (the
    // module gate the whole personnel surface rides), and by nothing else. `requiredFeatureId` is
    // ABSENT, and that absence is a finding rather than an omission: `HR_FEATURE` declares exactly two
    // members (`leave`, `mission`) and no `hr/employee-directory` feature exists in `ModuleFeature`.
    // Declaring one here would either invent an entitlement no tenancy can ever hold (making the
    // source permanently invisible) or silently borrow `leave`/`mission` (gating the directory on a
    // subscription it does not have). So the module level is the whole requirement, exactly as it is
    // on the route.
    requiredModuleId: HR_MODULE_ID,
    // WHICH IDENTIFIER THIS SOURCE'S ROWS CARRY.
    //
    // `employeeDirectorySearchProjection` indexes `row.employeeCode`, so a personnel code is a claim
    // about these rows and the platform may constrain this source by it: when a query names a code, a
    // colleague whose code is NOT that code is no longer reachable by similarity. That is what makes
    // Â«Ú©Ø¯ Ù¾Ø±Ø³Ù†Ù„ÛŒ E-9999Â» â€” a code that exists nowhere â€” stay silent here instead of resolving to a
    // semantically nearby colleague. NO NEW FORMAT IS INVENTED: `hr-code` is the format the owner
    // contract already declares, parsed by `query-identifiers.ts`, and this file adds no parser.
    identifierFormats: ['hr-code'],
    // WHICH OF TWO CARDS SHOWS WHEN THIS SOURCE AND ANOTHER BOTH REPRESENT ONE PERSON.
    //
    // `RECORD`, and it is the only honest value for this source: an employee row IS a record ABOUT a
    // person — their code, their name, their position, their unit — and the page it navigates to is that
    // person's own file. The other value, `ACCOUNT`, describes a row that IS the person's login. When a
    // person is linked between a login account and this record, the record is the richer answer, so this
    // source must be the one that survives.
    //
    // IT IS A DECLARATION, NOT A WEIGHT. It is consulted ONLY inside one verified identity group whose two
    // scores are within the platform's identity-tie epsilon, so it cannot promote this source over a more
    // relevant one, cannot change `HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_WEIGHT_CLASS` and cannot move a
    // result in any search that has no duplicate subject in it.
    identityRepresentation: 'RECORD',
  };

  constructor(
    // The platform port. A required dependency on purpose: a missing binding must fail at boot rather
    // than start with a silent half-source.
    @Inject(SEARCH_SOURCE_PORT) port: SearchSourcePort,
    private readonly employees: EmployeeRepository
  ) {
    this.handle = port.register(this);
  }

  /**
   * The platform's ONE batched authorization question, answered from `hr_db`.
   *
   * ORDER IS THE DESIGN, and the first two steps cost NO database read at all:
   *  (1) a tenant-less actor has no personnel records to read, and an empty id list has nothing to
   *      answer;
   *  (2) the actor's permission names are resolved FIRST â€” an actor without `hr.employees.read` reads
   *      nothing, and that question is asked BEFORE any row is read, so an unreadable candidate never
   *      causes a read the caller has no licence for;
   *  (3) then, and only then, ONE tenant-scoped batch read for the candidates â€” never a query per
   *      candidate.
   *
   * A SEARCH PROJECTION IS NEVER AN AUTHORIZATION GRANT: the candidate id and its tenant come from the
   * index, but the row that decides the answer comes from `hr_db`, under `actor.tenantId`. A candidate
   * id belonging to another tenant is absent from the map, so a cross-tenant result is unrepresentable
   * rather than filtered.
   *
   * AN HR OUTAGE IS NOT AN EMPTY RESULT. The repository read is deliberately NOT wrapped in a
   * try/catch: a genuine `hr_db` failure propagates to `SearchSourceService`, which logs it by source
   * key and drops this source's candidates (Â§31 failure semantics) â€” the established platform
   * distinction between "infrastructure failed" and "there are no matches".
   */
  async authorize(
    request: SearchSourceAuthorizationRequest
  ): Promise<SearchSourceAuthorizationResult> {
    const { actor, entityIds } = request;

    if (actor.tenantId === null || entityIds.length === 0) return { entries: [] };

    const visibility = resolveEmployeeDirectorySearchVisibility(actor.permissions);
    if (!visibility.readsDirectory) return { entries: [] };

    const rows = await this.employees.findDirectorySearchRows(actor.tenantId, [
      ...new Set(entityIds),
    ]);
    const byId = new Map(rows.map((row) => [row.id, row]));

    const entries: SearchSourceAuthorizedEntry[] = [];
    const seen = new Set<string>();

    for (const entityId of entityIds) {
      if (seen.has(entityId)) continue;
      seen.add(entityId);

      const row = byId.get(entityId);
      // A stale projection, another tenant's id, a row that is gone â€” all three are "nothing", and
      // none of them is an error. There is no fourth case: this rule is per RECORD, not per field.
      if (!row) continue;

      entries.push({
        entityId,
        title: employeeDirectoryTitle(row),
        snippetFields: employeeDirectorySnippetFields(row),
        timestamp: row.updatedAt,
      });
    }

    return { entries };
  }

  /**
   * PHASE HR-SEARCH-5: is this query this source's business at all?
   *
   * THE DEFECT IT FIXES, MEASURED. This source indexes a personnel code, a name, a position title and an
   * organization-unit name, so it holds NO fact about pay. It nevertheless answered «حقوق کارکنان واحد
   * مالی»: the vector arm scored a member of that unit at 0.47, because the query really does resemble
   * people who work there. The platform cannot tell «حقوق» from «حسابداری» — a deterministic embedding
   * cannot — and the fix therefore cannot be a threshold: it is the SOURCE'S OWN STATEMENT that a
   * compensation question is not something it can answer. A threshold tuned to hide this card would hide
   * genuine role queries at the same similarity, which is a worse product than an honest refusal.
   *
   * WHERE IT RUNS, AND WHY THAT MATTERS. The platform asks this BEFORE the merge and before any
   * authorization call, so a refused source contributes no candidate to `MAX_MERGED_CANDIDATES`, is never
   * handed a list of ids, and appears in no count, no facet and no page. It also means this refusal can
   * never become an access decision: it is asked without an actor and without a tenant, and it answers the
   * same way for everybody.
   *
   * The policy itself — the vocabulary and the two-evidence rule that keeps «کارشناس حقوق» answerable —
   * lives in `employee-directory-search-relevance.ts`, next to its own tests, and NOT here. This method is
   * the one-line wiring, so the refusal can be read in the same place as the descriptor it belongs to.
   */
  relevance(request: SearchSourceRelevanceRequest): SearchSourceRelevanceDecision {
    return employeeDirectorySearchRelevance(request);
  }

  /**
   * PHASE HR-SEARCH-5: which of the ids HR JUST AUTHORIZED are the same PERSON as some other source's
   * result?
   *
   * WHY IT IS ASKED, AND NOT ASSUMED. A person may hold both a login account (Core's `USER` source) and a
   * personnel record (this source). Both cards are authorized, both are correct, and a search showing both
   * is showing one person twice. The platform can compare two strings; it cannot know WHICH of its sources
   * holds a link between them, so it asks the source that holds it — this one.
   *
   * THE LINK IS `Employee.userId`: a validated, opaque Core account id (§14/§15.3), the same fact
   * `Employee_tenantId_userId_idx` exists for. This source does not resolve, verify or read THAT account —
   * it reads its own column, derives an opaque token from it, and hands the token over. Nothing about the
   * account crosses this boundary: not its name, not its email, not whether it still exists.
   *
   * WHAT IS SENT, WHAT COMES BACK. The request carries the ids the platform already AUTHORIZED in this
   * search, and this runs after `authorize` for the same request — so an identity can never describe a row
   * the actor may not read. The answer contains an entry ONLY for ids this source holds a link for. A
   * record with no account link (`userId` is nullable by design), an id this tenancy does not own, and a
   * failed read are all simply ABSENT, and the platform reads absence as "do not group this one". That is
   * the fail-closed direction for a composition fact: an omission can cost a duplicate card, and can never
   * hide a result.
   *
   * THE READ IS NOT WRAPPED, for the same reason `authorize` does not wrap its own: a genuine `hr_db`
   * failure is not "no identities", and the platform's own handler turns a throw into exactly the safe
   * outcome (this source's results stay VISIBLE and ungrouped) while logging it as the error it is.
   */
  async deduplicationIdentities(
    request: SearchSourceIdentityRequest
  ): Promise<SearchSourceIdentityResult> {
    const { actor, entityIds } = request;

    // A tenant-less actor could not have been authorized for a personnel record at all, so there is
    // nothing to compare and no statement is worth issuing. Same guard, same order, as `authorize`.
    if (actor.tenantId === null || entityIds.length === 0) return { assignments: [] };

    const rows = await this.employees.findDirectorySearchAccountIds(actor.tenantId, [
      ...new Set(entityIds),
    ]);

    const assignments: SearchSourceIdentityAssignment[] = [];

    for (const row of rows) {
      // Trimmed, because a stray space in an imported value would derive a token that no account can ever
      // match — a silent non-deduplication rather than a visible one. An empty link is a real state (§16)
      // and contributes nothing.
      const accountId = row.userId?.trim() ?? '';
      if (accountId.length === 0) continue;

      assignments.push({
        entityId: row.id,
        identity: deriveSearchResultIdentity(
          SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
          actor.tenantId,
          accountId
        ),
      });
    }

    return { assignments };
  }

  /**
   * Pushes (or refreshes) one record's projection through the registered handle.
   *
   * NEVER THROWS, and never reports success it did not have: a refusal, a skip and a storage failure
   * are each logged and the business write that already committed stands. The projection is a cache;
   * the ROW is the truth, and the authoritative re-read is what the platform trusts at query time.
   */
  async project(row: EmployeeDirectorySearchRow): Promise<void> {
    await this.projectRows([row]);
  }

  /**
   * Re-reads ONE personnel record and projects it â€” the single call-site contract for the lifecycle
   * hooks, so a caller never has to know which fields the projection carries.
   *
   * IT RE-READS ON PURPOSE. The name is projected and it is written by `update`; the position title and
   * the unit name are projected and both are written by a transfer, a promotion or a RENAME of the
   * catalogue row they live on; the code is projected and it is editable in its own file. A projection
   * built from the CALLER's copy of the row would be stale in exactly those cases, and
   * `sourceUpdatedAt` would describe a version that never existed.
   *
   * A ROW THAT IS NOT THERE (another tenant's id) is logged and skipped: there is nothing to project,
   * and inventing a removal here would be a deletion path this module does not have.
   */
  async refresh(tenantId: string, employeeId: string): Promise<void> {
    await this.refreshMany(tenantId, [employeeId], { reportMissing: true });
  }

  /**
   * Re-reads and projects a BATCH of personnel records, in chunks the platform's projection bound
   * accepts.
   *
   * CHUNKED, NOT UNBOUNDED: `handle.project` refuses a batch larger than `MAX_SEARCH_PROJECTION_BATCH`,
   * and a refusal is whole-batch â€” so a bulk import of a thousand rows would otherwise project NOTHING
   * while reporting one error. The chunk size is the contract's own constant rather than a second local
   * number, so it cannot drift from the bound it is there to respect.
   *
   * NEVER THROWS. A read failure and a projection failure are both logged; the committed HR write
   * stands either way.
   */
  async refreshMany(
    tenantId: string,
    employeeIds: readonly string[],
    options: { reportMissing?: boolean } = {}
  ): Promise<void> {
    const unique = [
      ...new Set(employeeIds.filter((id) => typeof id === 'string' && id.length > 0)),
    ];
    if (unique.length === 0) return;

    try {
      for (let at = 0; at < unique.length; at += MAX_SEARCH_PROJECTION_BATCH) {
        const slice = unique.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);
        const rows = await this.employees.findDirectorySearchRows(tenantId, slice);

        if (options.reportMissing && rows.length === 0) {
          this.logger.warn(
            `Search projection skipped personnel record ${slice.join(', ')}: no row in tenant ${tenantId}`
          );
          continue;
        }

        await this.projectRows(rows);
      }
    } catch (error) {
      this.logger.error(
        `Search projection refresh failed for personnel record(s) ${unique.join(', ')}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }

  /**
   * Re-projects every employee CURRENTLY assigned to a renamed organization unit.
   *
   * WHY THIS EXISTS. The unit's NAME is an indexed field of every employee currently in it, so a rename
   * silently invalidates all of those documents â€” a stale label in a shared index is worse than a
   * missing one, because it answers with a name the organization no longer uses. ONE bounded query (the
   * open intervals pointing at that unit), then one projection batch.
   */
  async refreshByOrganizationUnit(tenantId: string, organizationUnitId: string): Promise<void> {
    await this.refreshByCatalogue(
      () =>
        this.employees.findDirectorySearchRowsByOrganizationUnits(tenantId, [organizationUnitId]),
      `organization unit ${organizationUnitId}`
    );
  }

  /** The same problem for a renamed position: its TITLE is an indexed field of its current holders. */
  async refreshByPosition(tenantId: string, positionId: string): Promise<void> {
    await this.refreshByCatalogue(
      () => this.employees.findDirectorySearchRowsByPositions(tenantId, [positionId]),
      `position ${positionId}`
    );
  }

  /** The shared body of the two catalogue-rename refreshes: read the affected rows, project them. */
  private async refreshByCatalogue(
    read: () => Promise<EmployeeDirectorySearchRow[]>,
    label: string
  ): Promise<void> {
    try {
      await this.projectRows(await read());
    } catch (error) {
      this.logger.error(
        `Search projection refresh failed after a rename of ${label}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }
  }

  /** The ONE place a projection batch is submitted, so the chunking and the logging cannot diverge. */
  private async projectRows(rows: readonly EmployeeDirectorySearchRow[]): Promise<void> {
    if (rows.length === 0) return;

    for (let at = 0; at < rows.length; at += MAX_SEARCH_PROJECTION_BATCH) {
      const chunk = rows.slice(at, at + MAX_SEARCH_PROJECTION_BATCH);

      try {
        const result = await this.handle.project(chunk.map(employeeDirectorySearchProjection));

        if (result.status === 'rejected') {
          this.logger.error(
            `Search projection refused for ${chunk.length} personnel record(s): ${result.code}`
          );
          continue;
        }

        if (result.skipped.length > 0) {
          this.logger.warn(
            `Search projection skipped ${result.skipped.length} personnel record(s): nothing indexable`
          );
        }
      } catch (error) {
        this.logger.error(
          `Search projection failed for ${chunk.length} personnel record(s): ${
            error instanceof Error ? error.message : 'unknown error'
          }`
        );
      }
    }
  }
}
/**
 * The stable source key. Exported because the WEB label map is keyed by it (as a literal there, like
 * every other client-side identifier: `SEARCH_EXTERNAL_SOURCE_LABELS`) and the tests compare the two â€”
 * a rename must fail a test, not silently unlabel a result. It is a key, never a label.
 *
 * `hr.employee-directory` is the key the phase brief preferred, and it satisfies the contract's own
 * grammar (`SEARCH_SOURCE_KEY_PATTERN`: lowercase, dot- or hyphen-separated) without a single change to
 * it. It names the module (`hr`), the owner's own entity (`employee`) and the SURFACE the row is a row
 * of (`directory`) â€” the same "module + owner noun + document" shape as `hr.leave-request`,
 * `hr.mission-request` and `hr.attendance-record`, and the same word the surface itself uses
 * (Â«Ø¯Ø§ÛŒØ±Ú©ØªÙˆØ±ÛŒ Ø³Ø§Ø²Ù…Ø§Ù†Â»).
 */
export const HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY = 'hr.employee-directory';

/**
 * The DIRECTORY PAGE a result lands on â€” `/home/hr/employees/<id>`, the personnel file
 * (`apps/web/src/app/home/hr/employees/[id]/page.tsx`). The platform composes the href and URL-encodes
 * the employee id; HR supplies no URL and the template carries no query string by design (its grammar
 * admits none). A result therefore lands on the record itself, not on a filtered list â€” which is the
 * only destination that shows the person the search found.
 */
export const HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_ROUTE_TEMPLATE = '/home/hr/employees/:id';

/**
 * The ranking CLASS this source participates under; the numeric value is the platform's
 * (`SEARCH_WEIGHT_CLASS_FACTORS`). A personnel record is an authored organizational document â€” the same
 * class the leave, mission and attendance sources declare â€” and NOT a special "people" weight: inventing
 * one would change the ranking of every other source's results against this one without evidence.
 */
export const HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_WEIGHT_CLASS: SearchWeightClass = 'PRIMARY';

/**
 * The person's name as the PERSONNEL FILE holds it â€” `firstName lastName`, trimmed, with the empty
 * halves dropped. `''` when the file carries no name at all, which is a real state: a personnel record
 * can be created before onboarding is completed.
 *
 * NO FALLBACK TO A LOGIN AND NO FALLBACK TO A CODE HERE. This function answers exactly "what is the
 * personnel name", so the projection and the title each decide for themselves what to do with an empty
 * answer â€” which is what keeps the indexed text and the displayed title from disagreeing.
 */
export function employeeDirectoryDisplayName(row: EmployeeDirectorySearchRow): string {
  return [row.firstName, row.lastName]
    .filter((part): part is string => typeof part === 'string')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(' ')
    .trim();
}

/**
 * The projection record, built from the AUTHORITATIVE row â€” pure, exported and testable.
 *
 * `searchContent` is THE ALLOWLIST, and it is FOUR fields: whose file it is (the personnel code), what
 * they are called, what their position is titled, and which organization unit they are in. That is the
 * whole row a directory reader sees, and there is no fifth field.
 *
 * WHAT IS DELIBERATELY ABSENT, in both directions:
 *   * no generic domain vocabulary. Other HR sources carry a curated subject phrase because their rows
 *     have no catalogue text of their own; a personnel record is MADE of catalogue text (a name, a
 *     position title, a unit name). Appending Â«Ú©Ø§Ø±Ù…Ù†Ø¯Â» to every document would make the index answer a
 *     contentless query with an arbitrary colleague â€” Â§9's named mistake, refused here;
 *   * no lifecycle label, no employment type, no hire date, no manager, no contact detail, and nothing
 *     from the private profile. None of them is a directory ATTRIBUTE, and each would either pollute
 *     every vector or publish a personal fact.
 *
 * Raw text on purpose â€” the platform normalizes it through its ONE pipeline (`buildSearchText`), so no
 * HR-side normalization exists to drift from the query path's. An empty field contributes nothing (the
 * platform drops blank values), which is why the two optional labels travel as `''` rather than being
 * conditionally omitted: the SHAPE of the array is then a constant, and a test can assert it.
 */
export function employeeDirectorySearchProjection(
  row: EmployeeDirectorySearchRow
): SearchProjectionRecord {
  return {
    entityId: row.id,
    tenantId: row.tenantId,
    searchContent: [
      row.employeeCode,
      employeeDirectoryDisplayName(row),
      row.positionTitle ?? '',
      row.organizationUnitName ?? '',
    ],
    sourceUpdatedAt: row.updatedAt,
  };
}

/**
 * A result's title, from the AUTHORITATIVE row: the person and the code that identifies them —
 * `مهسا رضایی — E-7001`, or `E-7001` alone when the file carries no name.
 *
 * WHY THE CODE IS IN THE TITLE. Two colleagues may legitimately share a name, and §4 forbids resolving
 * that by silently picking one: the card has to be DISTINGUISHABLE, and the personnel code is the
 * organization's own answer to "which one". It is not a leak — the code is the key the directory table
 * prints for every row, to the same holder of the same permission this source requires.
 *
 * BOUNDED BY CONSTRUCTION. The platform refuses a title longer than `MAX_SEARCH_RESULT_TITLE_LENGTH`
 * and that refusal drops the WHOLE answer for this source, so the slice is not cosmetic: two
 * 128-character name columns plus a code can exceed the bound, and the title is COMPOSED here and
 * therefore clamped here. The id is the fallback, because an empty title is REFUSED by the platform
 * outright and a result nobody can act on is not a result.
 */
export function employeeDirectoryTitle(row: EmployeeDirectorySearchRow): string {
  const name = employeeDirectoryDisplayName(row);
  const code = row.employeeCode?.trim() ?? '';
  const title = [name, code].filter((part) => part.length > 0).join(' — ');

  return (title.length > 0 ? title : row.id).slice(0, MAX_SEARCH_RESULT_TITLE_LENGTH);
}

/**
 * The snippet fields, in preference order, read from the AUTHORITATIVE row: the position, the
 * organization unit, and the code.
 *
 * IN THAT ORDER, because the snippet is what distinguishes one card from another: two people named
 * «مهسا رضایی» are told apart by «کارشناس حسابداری» versus «کارشناس فروش», and «واحد مالی» versus
 * «واحد فروش». The code comes last because it already leads the title.
 *
 * Every value is bounded by `MAX_SEARCH_CONTENT_FIELD_LENGTH` and there are three of them, well inside
 * the platform's `MAX_SEARCH_SNIPPET_FIELDS`.
 */
export function employeeDirectorySnippetFields(row: EmployeeDirectorySearchRow): readonly string[] {
  return [
    (row.positionTitle ?? '').slice(0, MAX_SEARCH_CONTENT_FIELD_LENGTH),
    (row.organizationUnitName ?? '').slice(0, MAX_SEARCH_CONTENT_FIELD_LENGTH),
    row.employeeCode.slice(0, MAX_SEARCH_CONTENT_FIELD_LENGTH),
  ];
}
