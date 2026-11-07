import { Injectable } from '@nestjs/common';
import { HrPrismaService } from '../database/hr-prisma.service';
import type { HrEmployeeStatus } from '../dto/hr-query.dto';
import type { EmploymentIntervalCreateData } from '../employment/employment.repository';

/** The writable personal-profile columns of `EmployeeProfile` (§: onboarding). */
export interface EmployeeProfileCreateData {
  firstName?: string;
  lastName?: string;
  fatherName?: string;
  motherName?: string;
  birthDate?: Date;
  maritalStatus?: 'SINGLE' | 'MARRIED' | 'DIVORCED' | 'WIDOWED';
  nationalCode?: string;
  educationDegree?: 'DIPLOMA' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'DOCTORATE' | 'OTHER';
  phoneLandline?: string;
  phoneMobile?: string;
  homeAddress?: string;
}

/** PATCH shape of the profile: every key nullable — `null` is an explicit clear. */
export type EmployeeProfilePatchData = {
  [K in keyof EmployeeProfileCreateData]?: EmployeeProfileCreateData[K] | null;
};

/**
 * PHASE HR-SEARCH-4: the row the EMPLOYEE DIRECTORY search read returns — declared STRUCTURALLY, so
 * the search source and its tests can name the shape without reaching into the generated client.
 *
 * WHAT IT CAN CARRY, AND WHAT IT CANNOT. It holds exactly what the directory source needs to build a
 * PROJECTION at write time and a TITLE and SNIPPET at authorization time, and nothing else:
 *
 *   * the personnel record's identity (`id`), tenant and lifecycle key (`employeeCode`);
 *   * the APPROVED NAME the personnel file holds (`EmployeeProfile.firstName` / `lastName`);
 *   * the CURRENT assignment — the OPEN interval's position title and organization-unit name.
 *
 * FOUR FAMILIES ARE ABSENT ON PURPOSE, AND THE ABSENCE IS A TYPE:
 *   * every other `EmployeeProfile` column — `nationalCode`, `fatherName`, `motherName`, `birthDate`,
 *     `maritalStatus`, `educationDegree`, `phoneLandline`, `phoneMobile`, `homeAddress`. These are
 *     HR-domain PERSONAL data captured at registration, not organization-directory attributes, and a
 *     shared search index is the wrong place to hold any of them;
 *   * `userId` — the Core login link. It is an identity edge, not directory information: whether a
 *     colleague happens to have a system account is not a fact this source publishes, and the field
 *     is deliberately not even FETCHED (see `directorySearchRows` below, whose `select` names six
 *     columns and no more);
 *   * `status` — the personnel file's lifecycle (ACTIVE / INACTIVE / TERMINATED). The directory page
 *     filters by it; the SEARCH source must not, because a repeated «فعال» in every active
 *     employee's document is exactly the kind of generic filler that makes a shared index return
 *     arbitrary people (and a lifecycle label is not a searchable directory attribute anyway);
 *   * everything OUTSIDE the employee — the unit's `code` / `location` / `monthlyBudget` /
 *     `managerName` / `responsibility`, the position's `code` / `grade` / `seniorityBand` /
 *     `capacity`, and the interval's `managerEmployeeId`. None of them is a fact about the PERSON,
 *     and the manager edge in particular is a reporting relationship this source must not present
 *     as a directory attribute.
 *
 * A type that cannot carry them is one more place the privacy decision holds rather than being
 * remembered. Nothing here prevents a future phase from adding a field — it just has to add it HERE
 * first, which is a review.
 */
export interface EmployeeDirectorySearchRow {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeCode: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly positionTitle: string | null;
  readonly organizationUnitName: string | null;
  readonly updatedAt: Date;
}

/**
 * The ONE reduction from a selected database row to the directory search row — an EXPLICIT mapper,
 * never a spread.
 *
 * A spread would be the defect this function exists to prevent: `{ ...row }` on a Prisma result
 * copies whatever the `select` happens to include TODAY, so a later edit that widened the allowlist
 * would silently start projecting a private column into a shared index. Here every field is named,
 * and the two that are nested are read one level at a time.
 *
 * THE CURRENT ASSIGNMENT IS THE OPEN INTERVAL, and `[0]` is honest rather than arbitrary:
 * `EmploymentRecord_no_overlapping_intervals_excl` makes "at most one open interval per employee" a
 * database guarantee, so the array has either one element or none. NO INTERVAL IS A REAL STATE — it
 * is what a terminated employee's file looks like — so the two labels travel as `null` and the
 * projection drops them, rather than the row being suppressed.
 */
function toDirectorySearchRow(row: {
  id: string;
  tenantId: string;
  employeeCode: string;
  updatedAt: Date;
  profile: { firstName: string | null; lastName: string | null } | null;
  employmentRecords: Array<{
    position: { title: string } | null;
    organizationUnit: { name: string } | null;
  }>;
}): EmployeeDirectorySearchRow {
  const current = row.employmentRecords[0];

  return {
    id: row.id,
    tenantId: row.tenantId,
    employeeCode: row.employeeCode,
    firstName: row.profile?.firstName ?? null,
    lastName: row.profile?.lastName ?? null,
    positionTitle: current?.position?.title ?? null,
    organizationUnitName: current?.organizationUnit?.name ?? null,
    updatedAt: row.updatedAt,
  };
}

/**
 * PHASE HR-SEARCH-5: the ACCOUNT LINK of one personnel record — the only fact this module hands to the
 * platform's result-composition stage, and it is read in exactly one statement.
 *
 * WHY IT IS NOT DECLARED NEXT TO `EmployeeDirectorySearchRow`, AND NOT A FIELD ON IT. That type is the
 * DIRECTORY row: the projection reads it, the title is composed from it, and it is deliberately unable to
 * hold the account link — `hr-application-boundaries.spec.ts` asserts that in the type AND in the search
 * read's allowlist, in the same assertion block that pins the nine private profile columns. Adding the link
 * there would put it inside the object that gets INDEXED, one `{ ...row }` away from being published, to
 * answer a question the projection must never ask. The separation is structural: the rows this file selects
 * for the search carry what the search SHOWS, and this type carries what composition COMPARES.
 *
 * `userId` is NULLABLE because §16 makes the login link optional: a personnel record can exist before (or
 * without) a Core account, and such a record simply contributes no identity.
 */
export interface EmployeeDirectoryAccountRow {
  readonly id: string;
  readonly userId: string | null;
}

/**
 * Phase 51-HR-ARCH-1: the `Employee` PERSISTENCE boundary.
 *
 * WHAT THIS FILE OWNS. Every Prisma call for the personnel record: the paged list, the
 * tenant-scoped read, the two duplicate-code pre-checks, the INSERT, the mutable-field
 * UPDATE and the lifecycle transition. `EmployeesService` keeps the rules that make those
 * statements mean something — the code is normalised before it is compared, a duplicate is a
 * 409 and not a 500, an identity link must be a member of the actor's tenant, and the current
 * assignment is derived from history rather than stored here.
 *
 * THE TENANT IS AN ARGUMENT, NEVER AN AMBIENT FACT. `tenantId` is the first parameter of
 * every method and appears in the `where` of every query, including the filter built for the
 * list. That is what `hr-isolation.spec.ts` asserts about this layer.
 *
 * THE ONE CROSS-MODEL WRITE, AND WHY IT IS HERE. `createWithFirstInterval` inserts an
 * `EmploymentRecord` alongside the `Employee` row. It is not a leak of the employment
 * aggregate: an `Employee` without a first interval has no unit, no position, no start date
 * and no honest rendering, so the two rows are ONE aggregate operation and must commit
 * together. Splitting it across two repositories would put half of an atomic write in each
 * one and require the service to drive a transaction the persistence layer could not express
 * — worse for exactly the reason the write is atomic in the first place.
 *
 * NO `findUnique` (it cannot carry a tenant predicate), no audit write (§49 — the service
 * audits), no translated exception (the service owns the domain meaning of a `P2002`).
 */
@Injectable()
export class EmployeeRepository {
  constructor(private readonly prisma: HrPrismaService) {}

  /**
   * One page of the tenant's employees as `[rows, total]`.
   *
   * The assignment filter is a property of the INTERVAL, so it is expressed as a relational
   * filter over `employmentRecords`, pinned to the OPEN interval (`endDate: null`): "who is in
   * Finance now" is what the screen asks. Pinned to the tenant as well, because a caller can
   * only be in one tenant but the row must say so.
   */
  async listPage(
    tenantId: string,
    filter: {
      status?: HrEmployeeStatus;
      search?: string;
      organizationUnitId?: string;
      positionId?: string;
      /** `true` = has a linked Core identity; `false` = no system account. */
      linked?: boolean;
    },
    window: { skip: number; take: number }
  ) {
    const intervalFilter =
      filter.organizationUnitId || filter.positionId
        ? {
            employmentRecords: {
              some: {
                tenantId,
                endDate: null,
                ...(filter.organizationUnitId
                  ? { organizationUnitId: filter.organizationUnitId }
                  : {}),
                ...(filter.positionId ? { positionId: filter.positionId } : {}),
              },
            },
          }
        : {};

    const where = {
      tenantId,
      ...(filter.status ? { status: filter.status } : {}),
      ...intervalFilter,
      ...(filter.search
        ? { employeeCode: { contains: filter.search, mode: 'insensitive' as const } }
        : {}),
      ...(filter.linked === true ? { userId: { not: null } } : {}),
      ...(filter.linked === false ? { userId: null } : {}),
    };

    return this.prisma.$transaction([
      this.prisma.employee.findMany({
        where,
        orderBy: [{ employeeCode: 'asc' }, { id: 'asc' }],
        skip: window.skip,
        take: window.take,
      }),
      this.prisma.employee.count({ where }),
    ]);
  }

  /**
   * The counters of the personnel-directory dashboard, in ONE round trip (ui-redesign).
   *
   * `monthlyHires` is the last six calendar months of `createdAt`, returned oldest-first
   * as `{ month: 'YYYY-MM', count }[]` — months with no hire are absent rather than
   * zeroed, and the caller fills the gaps so the sparkline never invents a value the
   * table cannot show.
   */
  async directorySummary(tenantId: string) {
    const since90 = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setDate(1);
    sixMonthsAgo.setHours(0, 0, 0, 0);
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);

    const [total, active, linked, withoutOpenInterval, hiredLast90Days, monthly] =
      await this.prisma.$transaction([
        this.prisma.employee.count({ where: { tenantId } }),
        this.prisma.employee.count({ where: { tenantId, status: 'ACTIVE' } }),
        this.prisma.employee.count({ where: { tenantId, userId: { not: null } } }),
        this.prisma.employee.count({
          where: { tenantId, employmentRecords: { none: { tenantId, endDate: null } } },
        }),
        this.prisma.employee.count({ where: { tenantId, createdAt: { gte: since90 } } }),
        this.prisma.$queryRaw<Array<{ month: string; count: bigint }>>`
          SELECT to_char(date_trunc('month', "created_at"), 'YYYY-MM') AS month,
                 count(*)::bigint AS count
          FROM "Employee"
          WHERE "tenant_id" = ${tenantId} AND "created_at" >= ${sixMonthsAgo}
          GROUP BY 1
          ORDER BY 1
        `,
      ]);

    return {
      total,
      active,
      linked,
      unlinked: total - linked,
      withoutOpenInterval,
      hiredLast90Days,
      monthlyHires: monthly.map((row) => ({ month: row.month, count: Number(row.count) })),
    };
  }

  /** The whole employee row — including its personal profile — or `null`. */
  async findById(tenantId: string, id: string) {
    return this.prisma.employee.findFirst({ where: { id, tenantId }, include: { profile: true } });
  }

  /**
   * The personnel record for a Core identity, or `null` (Phase 54-E §25.2).
   *
   * WHY THIS READ EXISTS, AND WHY IT IS SCOPED. A decision's decider is never sent by the client
   * (see `dto/leave-approval.dto.ts`): the service knows the ACTOR — a Core `userId` — and a
   * `LeaveApprovalStepInstance.decidedByEmployeeId` must be an `Employee.id` of this tenant. This
   * is the one lookup that crosses that boundary, and it does so in the safe direction: a Core id
   * is turned into an HR id, never the reverse, so nothing here exposes a login.
   *
   * IT IS NOT UNIQUE, AND THAT IS THE SCHEMA'S DECISION RATHER THAN AN OVERSIGHT. `Employee.userId`
   * carries no `@@unique([tenantId, userId])` because HR history outlives Core accounts: a login
   * may be reassigned, and a former holder's record must keep naming the identity that acted. So
   * `findFirst` is the honest read — the method says "the personnel record", and the ordering makes
   * which one it is DETERMINISTIC (oldest `createdAt`, then `id`) rather than whatever the planner
   * happens to return. A caller that needs to detect the ambiguity reads the list; the decision
   * path, which needs the actor's record, gets a stable answer instead of a flaky one.
   *
   * The index `Employee_tenantId_userId_idx` exists for exactly this lookup, and `tenantId` is the
   * FIRST predicate — the boundary guard (`hr-isolation.spec.ts` rule 6) requires every repository
   * read to name its tenant first, so this cannot be called across tenants by accident.
   */
  async findByIdentityUserId(tenantId: string, userId: string) {
    return this.prisma.employee.findFirst({
      where: { tenantId, userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * EVERY personnel record linked to a Core identity in this tenant (self-service).
   *
   * WHY `findMany` AND NOT `findFirst`: `Employee.userId` is non-unique BY DESIGN — a
   * reassigned login leaves the former holder's record naming it. Picking one row
   * arbitrarily would silently scope self-service data to whichever record the planner
   * returned first; the self read instead treats ALL linked records as the caller's
   * scope, which is both deterministic and the honest answer to «which records of mine
   * may I see». The result is only `{ id, employeeCode }` — the caller needs the ids
   * to scope a further query, and the code to show the person which file a row is in.
   */
  async listByIdentityUserId(tenantId: string, userId: string) {
    return this.prisma.employee.findMany({
      where: { tenantId, userId },
      select: { id: true, employeeCode: true, status: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * PHASE HR-SEARCH-4: the DIRECTORY READ — the one source of truth for "what a directory search may
   * see about these personnel records".
   *
   * A SELECT, NOT AN INCLUDE. `findById` uses `include: { profile: true }` because the personnel file
   * screen renders the whole profile; this read does the opposite and names its columns, so the nine
   * private profile columns have no path into a search projection. The nested `employmentRecords`
   * select is pinned to the OPEN interval (`endDate: null`, plus the tenant — the same nested-tenant
   * predicate `listPage` established) so a historical transfer can never supply a stale unit or
   * position.
   *
   * THREE CALLERS, ONE STATEMENT SHAPE, and the `filter` union is why they share it:
   *   * `ids` — the query path (`authorize`) and the per-employee lifecycle refresh;
   *   * `organizationUnitIds` — a UNIT RENAME, which changes the organization-unit field of every
   *     employee currently assigned to it;
   *   * `positionIds` — a POSITION RENAME, the same problem for the position title.
   * The last two are what make §10's "if an organization-unit or position label changes, refresh the
   * affected employee projections" true rather than aspirational; both are ONE bounded query rather
   * than a scan of the tenant's directory.
   *
   * `tenantId` IS THE FIRST PREDICATE of the outer `where` and is repeated inside BOTH nested
   * predicates, which is the rule `hr-isolation.spec.ts` asserts for every read in this layer. An
   * empty `filter` is deliberately not a "read everything" mode: each method below supplies exactly
   * one clause, so an empty call cannot happen by accident.
   */
  private async directorySearchRows(
    tenantId: string,
    filter: {
      ids?: readonly string[];
      organizationUnitIds?: readonly string[];
      positionIds?: readonly string[];
    }
  ): Promise<EmployeeDirectorySearchRow[]> {
    const intervalWhere = {
      tenantId,
      endDate: null,
      ...(filter.organizationUnitIds
        ? { organizationUnitId: { in: [...filter.organizationUnitIds] } }
        : {}),
      ...(filter.positionIds ? { positionId: { in: [...filter.positionIds] } } : {}),
    };

    const rows = await this.prisma.employee.findMany({
      where: {
        tenantId,
        ...(filter.ids ? { id: { in: [...filter.ids] } } : {}),
        ...(filter.organizationUnitIds || filter.positionIds
          ? { employmentRecords: { some: intervalWhere } }
          : {}),
      },
      select: {
        id: true,
        tenantId: true,
        employeeCode: true,
        updatedAt: true,
        profile: { select: { firstName: true, lastName: true } },
        employmentRecords: {
          where: { tenantId, endDate: null },
          select: {
            position: { select: { title: true } },
            organizationUnit: { select: { name: true } },
          },
        },
      },
    });

    return rows.map(toDirectorySearchRow);
  }

  /**
   * The directory search rows for a batch of personnel-record ids.
   *
   * BATCHED BY CONSTRUCTION — the platform asks about a whole candidate set in ONE call, and a read
   * per candidate is the N+1 the search contract forbids. Ids that do not exist, or belong to another
   * tenant, are simply ABSENT from the answer; the caller treats absence as "nothing", which is the
   * fail-closed reading.
   */
  async findDirectorySearchRows(
    tenantId: string,
    ids: readonly string[]
  ): Promise<EmployeeDirectorySearchRow[]> {
    return this.directorySearchRows(tenantId, { ids });
  }

  /** The directory rows of everyone CURRENTLY assigned to these units — the unit-rename refresh. */
  async findDirectorySearchRowsByOrganizationUnits(
    tenantId: string,
    organizationUnitIds: readonly string[]
  ): Promise<EmployeeDirectorySearchRow[]> {
    return this.directorySearchRows(tenantId, { organizationUnitIds });
  }

  /** The directory rows of everyone CURRENTLY holding one of these positions — the position-rename refresh. */
  async findDirectorySearchRowsByPositions(
    tenantId: string,
    positionIds: readonly string[]
  ): Promise<EmployeeDirectorySearchRow[]> {
    return this.directorySearchRows(tenantId, { positionIds });
  }

  /**
   * PHASE HR-SEARCH-5: the account link of a batch of personnel records.
   *
   * WHAT IT IS FOR, AND WHAT IT IS NOT. The platform's result-composition stage compares an OPAQUE token
   * derived from one fact that both sides hold. For this source that fact is the account id
   * (`Employee.userId`), so the platform needs it — and ONLY it — for the ids HR has just AUTHORIZED. The
   * answer never reaches a projection, a snippet, a title or a response: it is compared, server-side,
   * inside one search request and then discarded with the request.
   *
   * WHY A SECOND READ RATHER THAN A WIDER FIRST ONE. The directory search read is allowlisted to the six
   * columns the projection and the title need, and it is asserted that way. Widening it would make that
   * assertion weaker for every future reader of the row in exchange for one column used by one caller.
   * This read is two columns, is reached only from `deduplicationIdentities`, and is scoped to the ids the
   * caller's own authorization already approved.
   *
   * TENANT-SCOPED LIKE EVERY OTHER STATEMENT HERE, so an id from another tenancy is ABSENT rather than
   * answered — the same fail-closed reading `findDirectorySearchRows` documents. A record whose link is
   * `null` is present with a `null` link, which is a real state (§16) and not an error.
   */
  async findDirectorySearchAccountIds(
    tenantId: string,
    ids: readonly string[]
  ): Promise<EmployeeDirectoryAccountRow[]> {
    if (ids.length === 0) return [];

    return this.prisma.employee.findMany({
      where: { tenantId, id: { in: [...ids] } },
      select: { id: true, userId: true },
    });
  }

  /** The pre-check for a duplicate code on create. The unique index is the arbiter. */
  async findIdByCode(tenantId: string, employeeCode: string) {
    return this.prisma.employee.findFirst({
      where: { tenantId, employeeCode },
      select: { id: true },
    });
  }

  /**
   * Every code the tenant owns that starts with `prefix` — the read behind
   * `GET /hr/employees/next-code`.
   *
   * Codes only, never rows: the generator asks «what sequences already exist under this
   * prefix», and shipping ids or statuses with the answer would be data the caller has no
   * use for. The prefix is applied verbatim by the database (a `startsWith` on the unique
   * `(tenant_id, employee_code)` index's leading column), and `tenantId` is the FIRST
   * predicate, as every read in this layer requires.
   */
  async listCodesWithPrefix(tenantId: string, prefix: string) {
    const rows = await this.prisma.employee.findMany({
      where: { tenantId, employeeCode: { startsWith: prefix } },
      select: { employeeCode: true },
    });

    return rows.map((row) => row.employeeCode);
  }

  /** The same pre-check on update, excluding the row being edited. */
  async findIdByCodeExcludingId(tenantId: string, employeeCode: string, excludeId: string) {
    return this.prisma.employee.findFirst({
      where: { tenantId, employeeCode, id: { not: excludeId } },
      select: { id: true },
    });
  }

  /**
   * The personnel record and its first interval, in ONE transaction.
   *
   * The transaction is here rather than in the service because it is a property of the write,
   * not of the request: either both rows exist or neither does. A `P2002` from either INSERT
   * escapes untranslated; the caller turns it into the 409 that names the duplicate code.
   *
   * `firstInterval` IS A BUILDER, NOT A PAYLOAD, and the row's own id is the reason: the
   * interval points at the employee row this transaction is about to create, so its payload
   * cannot exist one line earlier. Passing a function keeps the interval's shape defined
   * exactly once (`EmploymentService.buildIntervalData`) while the write stays atomic — a
   * payload parameter would force the caller either to invent an id or to split the
   * transaction, which is the whole defect this method exists to prevent.
   */
  async createWithFirstInterval(
    employee: {
      tenantId: string;
      userId: string | null;
      employeeCode: string;
      status: HrEmployeeStatus | null;
    },
    firstInterval: (employeeId: string) => EmploymentIntervalCreateData,
    profile?: EmployeeProfileCreateData | null
  ) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.employee.create({
        data: {
          tenantId: employee.tenantId,
          userId: employee.userId,
          employeeCode: employee.employeeCode,
          ...(employee.status ? { status: employee.status } : {}),
        },
      });

      await tx.employmentRecord.create({ data: firstInterval(created.id) });

      if (profile) {
        await tx.employeeProfile.create({
          data: { tenantId: employee.tenantId, employeeId: created.id, ...profile },
        });
      }

      return created;
    });
  }

  /**
   * Upserts the personal profile of a tenant-scoped employee. Every key in
   * `data` is written as given — `null` values are REAL clears, which is what
   * PATCH semantics mean for a one-to-one profile row.
   */
  async upsertProfile(tenantId: string, employeeId: string, data: EmployeeProfilePatchData) {
    return this.prisma.employeeProfile.upsert({
      where: { tenantId_employeeId: { tenantId, employeeId } },
      create: { tenantId, employeeId, ...data },
      update: data,
    });
  }

  /** The mutable columns of an employee. `id` alone: the tenant-scoped read already ran. */
  async updateFields(
    id: string,
    data: { employeeCode?: string; userId?: string | null; status?: HrEmployeeStatus }
  ) {
    return this.prisma.employee.update({ where: { id }, data });
  }

  /**
   * The lifecycle transition ACTIVE ⇄ INACTIVE.
   *
   * `TERMINATED` is never written here: terminating an employment closes the open interval on
   * a chosen date and is a different act with a different audit action. That rule lives in the
   * service; this method writes the value it is given.
   */
  async setStatus(id: string, status: HrEmployeeStatus) {
    return this.prisma.employee.update({ where: { id }, data: { status } });
  }
}
