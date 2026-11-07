import { Injectable } from '@nestjs/common';
import { HrPrismaService } from '../database/hr-prisma.service';
import type { HrAttendanceSource } from '../dto/hr-query.dto';

/**
 * Phase 51-HR-3: the `Attendance` PERSISTENCE boundary.
 *
 * The mirror of `EmployeeRepository` and `PositionRepository`, for the same reasons:
 * every Prisma call for the register is issued here, the tenant arrives as an argument
 * and appears in the `where` of every query, and `findUnique` is never used because it
 * cannot carry a tenant predicate.
 *
 * WHAT THIS FILE OWNS: the paged register read, the tenant-scoped row read, the
 * identity lookup the uniqueness rule presses on, the INSERT, the clock-out UPDATE and
 * the idempotent correction UPSERT. `AttendanceService` keeps the rules that make those
 * statements mean something — the day is DERIVED from the punch, a second clock-in for
 * the same day is a 409 rather than a second row, a day cannot close before it opens,
 * a correction never touches the `DEVICE` row, and every act is audited.
 *
 * WHY THE CORRECTION IS AN `upsert` AND NOT A `find` THEN `create`-or-`update`: the
 * unique key `(tenantId, employeeId, workDate, source)` is the row's identity, so the
 * database can decide in ONE statement. A read-then-write pair would be correct under
 * the index — the loser of a race gets a `P2002` — but it would surface that race as a
 * 500 instead of the 409/200 the caller deserves, and it would put the same rule in two
 * places. Here the statement is atomic and the service only reports what happened.
 *
 * NO `findUnique` (it cannot carry a tenant predicate), no audit write (§49 — the
 * service audits), no translated exception (the service owns the domain meaning).
 */

/**
 * Phase HR-SEARCH-3: the row the SEARCH read returns — declared STRUCTURALLY, like the register
 * filters above, because this file imports nothing from the generated client.
 *
 * WHAT IT CAN CARRY, AND WHAT IT CANNOT. It holds exactly what the attendance search source needs to
 * build a PROJECTION at write time and a TITLE and SNIPPET at authorization time: the row's identity,
 * its tenant and employee, the day in BOTH spellings the product uses (`dateKey` is the Jalali
 * `YYYY/MM/DD` the register renders, `workDate` the Gregorian `@db.Date` the register filters by), the
 * source (`DEVICE` | `MANUAL`), the day's STATE as a BOOLEAN, and the employee's code.
 *
 * FOUR THINGS ARE ABSENT ON PURPOSE, AND THE ABSENCE IS A TYPE:
 *   * `reason` — the operator's sanitized statement on a `MANUAL` correction («دلیل اصلاح» on the
 *     person's own page). It is the only free text an attendance row has, and it is PRIVATE;
 *   * `clockIn`, `clockOut` — the exact instants. Attendance records are moments of a person's day,
 *     and a shared index is the wrong place to hold them. The projection keeps the STATE they imply
 *     (`hasClockOut`), never the times;
 *   * `employeeId`'s name or any Core identity — this layer never learns about identity.
 * A type that cannot carry them is one more place the privacy decision holds rather than being
 * remembered.
 */
export interface AttendanceSearchRow {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly dateKey: string;
  readonly workDate: Date;
  readonly source: string;
  /** TRUE when the day has a closing punch. Derived from `clockOut`; the instant itself is dropped. */
  readonly hasClockOut: boolean;
  readonly updatedAt: Date;
  readonly employee: { readonly employeeCode: string };
}

/**
 * The ONE reduction from a selected database row to the search row — an EXPLICIT mapper, never a
 * spread.
 *
 * A spread would be the defect this function exists to prevent: `{ ...row }` on a Prisma result copies
 * whatever the `select` happens to include TODAY, so a later edit that adds `reason` or `clockOut` to
 * the allowlist would silently start projecting it. Here every field is named, and `clockOut` is
 * consumed in place (`!== null`) so the instant cannot travel past this line.
 */
function toSearchRow(row: {
  id: string;
  tenantId: string;
  employeeId: string;
  dateKey: string;
  workDate: Date;
  source: string;
  clockOut: Date | null;
  updatedAt: Date;
  employee: { employeeCode: string };
}): AttendanceSearchRow {
  return {
    id: row.id,
    tenantId: row.tenantId,
    employeeId: row.employeeId,
    dateKey: row.dateKey,
    workDate: row.workDate,
    source: row.source,
    hasClockOut: row.clockOut !== null,
    updatedAt: row.updatedAt,
    employee: { employeeCode: row.employee.employeeCode },
  };
}

@Injectable()
export class AttendanceRepository {
  constructor(private readonly prisma: HrPrismaService) {}

  /**
   * The employee label every register read carries, so a row is renderable without a
   * second query. `employeeCode` is the person's stable, human-facing key; a name would
   * come from Core through `HrIdentityGateway` and is deliberately not resolved here —
   * this layer never learns about identity.
   */
  private static readonly EMPLOYEE_LABEL = {
    employee: { select: { id: true, employeeCode: true } },
  } as const;

  /**
   * The tenant predicate of EVERY read in this file — ONE builder, so the page read and
   * the source counts can never disagree about what a filter meant (the exact shape
   * `PurchaseRepository.buildDocumentWhere` established for its report summary).
   *
   * `search` presses on the EMPLOYEE CODE through a relation pinned to the SAME tenant,
   * so a search can never reach across tenants even though the joined table holds the
   * text. `from`/`to` are already-resolved `Date` bounds on `work_date` (the caller owns
   * the calendar arithmetic — `attendance-window.ts`).
   */
  private static buildWhere(
    tenantId: string,
    filter: {
      employeeId?: string;
      /** Self-service scope: the caller's OWN linked employee ids, resolved server-side. */
      employeeIds?: string[];
      from?: Date;
      to?: Date;
      source?: HrAttendanceSource;
      search?: string;
    }
  ) {
    return {
      tenantId,
      ...(filter.employeeId ? { employeeId: filter.employeeId } : {}),
      ...(filter.employeeIds ? { employeeId: { in: filter.employeeIds } } : {}),
      ...(filter.source ? { source: filter.source } : {}),
      ...(filter.from || filter.to
        ? {
            workDate: {
              ...(filter.from ? { gte: filter.from } : {}),
              ...(filter.to ? { lte: filter.to } : {}),
            },
          }
        : {}),
      ...(filter.search
        ? {
            employee: {
              is: {
                tenantId,
                employeeCode: { contains: filter.search, mode: 'insensitive' as const },
              },
            },
          }
        : {}),
    };
  }

  /**
   * One page of the tenant's register as `[rows, total]`, newest day first.
   *
   * The predicate comes from `buildWhere` — shared verbatim with `countBySource` below.
   */
  async listPage(
    tenantId: string,
    filter: {
      employeeId?: string;
      employeeIds?: string[];
      from?: Date;
      to?: Date;
      source?: HrAttendanceSource;
      search?: string;
    },
    window: { skip: number; take: number }
  ) {
    const where = AttendanceRepository.buildWhere(tenantId, filter);

    return this.prisma.$transaction([
      this.prisma.attendance.findMany({
        where,
        orderBy: [{ workDate: 'desc' }, { clockIn: 'desc' }, { id: 'asc' }],
        skip: window.skip,
        take: window.take,
        include: AttendanceRepository.EMPLOYEE_LABEL,
      }),
      this.prisma.attendance.count({ where }),
    ]);
  }

  /**
   * Phase REPORTING-HR-PERSONNEL-TRAFFIC: per-source counts over the SAME filter the
   * page read above answers — the report summary's database aggregation.
   *
   * WHY A `groupBy` AND NOT A LOOP OVER `listPage`: the summary strip renders numbers
   * for the WHOLE filtered population; answering them by loading the register into
   * application memory would make a report that describes a tenant's traffic read that
   * traffic row by row to describe it. ONE `groupBy`, no rows materialised, and the SAME
   * `buildWhere` predicate as the page read — so the counts and the page can never
   * disagree about what the filter meant, because one place builds it.
   *
   * `Map<HrAttendanceSource, number>` (NOT a plain record) so a caller that forgets to
   * zero-fill gets `undefined` for an absent source rather than a plausible `0` it did
   * not ask for; the reader decides the fill, over the closed two-member vocabulary.
   *
   * Read-only, tenant-scoped first like every method here — which is why it belongs
   * beside the reads rather than behind a second client.
   */
  async countBySource(
    tenantId: string,
    filter: {
      employeeId?: string;
      employeeIds?: string[];
      from?: Date;
      to?: Date;
      source?: HrAttendanceSource;
      search?: string;
    }
  ): Promise<Map<HrAttendanceSource, number>> {
    const where = AttendanceRepository.buildWhere(tenantId, filter);

    const rows = await this.prisma.attendance.groupBy({
      by: ['source'],
      where,
      _count: { _all: true },
    });

    return new Map(rows.map((row) => [row.source, row._count._all]));
  }

  /**
   * How many rows of the SAME filtered population have no clock-out — the report's
   * "open punch window" figure. ONE count over the SAME `buildWhere` predicate, so
   * the number and the page can never disagree about what the filter meant.
   */
  async countOpen(
    tenantId: string,
    filter: {
      employeeId?: string;
      employeeIds?: string[];
      from?: Date;
      to?: Date;
      source?: HrAttendanceSource;
      search?: string;
    }
  ): Promise<number> {
    return this.prisma.attendance.count({
      where: { ...AttendanceRepository.buildWhere(tenantId, filter), clockOut: null },
    });
  }

  /**
   * Self-service summary read: the FACT COLUMNS of the caller's own rows over the
   * same `buildWhere` predicate the page read uses — unpaginated, because a summary
   * that only counted the visible page would under-report the period it claims to
   * describe. Only the four columns the aggregation reads are selected; every
   * derived figure is computed in the service, not stored anywhere.
   */
  async listSelfSummaryRows(
    tenantId: string,
    filter: {
      employeeIds: string[];
      from?: Date;
      to?: Date;
      source?: HrAttendanceSource;
    }
  ) {
    return this.prisma.attendance.findMany({
      where: AttendanceRepository.buildWhere(tenantId, filter),
      select: { dateKey: true, clockIn: true, clockOut: true, source: true },
      orderBy: [{ workDate: 'asc' }, { id: 'asc' }],
    });
  }

  /** The whole row plus its employee label, or `null` — another tenant's row is absent. */
  async findById(tenantId: string, id: string) {
    return this.prisma.attendance.findFirst({
      where: { id, tenantId },
      include: AttendanceRepository.EMPLOYEE_LABEL,
    });
  }

  /**
   * Phase HR-SEARCH-3: the column allowlist the SEARCH read selects.
   *
   * WHY `select` AND NOT THE REGISTER'S `include`: the excluded columns (`reason`, `clockIn`) are then
   * not merely unused — they are never FETCHED, so no later edit can widen the projection by reading a
   * field that was already in memory.
   *
   * `clockOut` IS selected, and it is the one deliberate exception: the projection carries the day's
   * STATE (open until somebody clocks out), and the ONLY way to derive it from `hr_db` is to look at
   * that column. `toSearchRow` reduces it to a boolean in the same function, so the instant does not
   * survive the read. `clockIn` is not selected at all — nothing needs it.
   */
  private static readonly SEARCH_SELECT = {
    id: true,
    tenantId: true,
    employeeId: true,
    dateKey: true,
    workDate: true,
    source: true,
    clockOut: true,
    updatedAt: true,
    employee: { select: { employeeCode: true } },
  } as const;

  /**
   * ONE tenant-scoped batch read answers the platform's authorization question about a BOUNDED set of
   * candidate ids — never a query per candidate.
   *
   * KEYED BY ID so the caller can re-order, drop absent ids and dedupe without a second read. THE
   * TENANT IS A PARAMETER AND IS IN THE `where`, so a candidate id belonging to another tenant is
   * simply ABSENT from the answer, and the authorization result then omits it — the fail-closed
   * direction the platform expects.
   *
   * IT SELECTS THE ALLOWLIST, NOT THE ROW: see `SEARCH_SELECT`. `reason` never leaves `hr_db` on this
   * path, and the instants leave only as the `hasClockOut` boolean.
   */
  async findSearchRows(
    tenantId: string,
    ids: readonly string[]
  ): Promise<Map<string, AttendanceSearchRow>> {
    const found = new Map<string, AttendanceSearchRow>();
    if (ids.length === 0) return found;

    const rows = await this.prisma.attendance.findMany({
      where: { tenantId, id: { in: [...ids] } },
      select: AttendanceRepository.SEARCH_SELECT,
    });

    for (const row of rows) found.set(row.id, toSearchRow(row));

    return found;
  }

  /**
   * The row's identity, read: one day, one employee, one source.
   *
   * `source` is a parameter rather than a constant because the caller asks two different
   * questions with the same statement — "is this day already open?" (`DEVICE`) and "is
   * there already a correction for it?" (`MANUAL`) — and both are answered by the unique
   * key. The insert can still race; `Attendance_tenantId_employeeId_workDate_source_key`
   * is the arbiter, and the service turns the loser's `P2002` into a 409.
   */
  async findDayBySource(
    tenantId: string,
    employeeId: string,
    workDate: Date,
    source: HrAttendanceSource
  ) {
    return this.prisma.attendance.findFirst({
      where: { tenantId, employeeId, workDate, source },
      select: { id: true, clockIn: true, clockOut: true },
    });
  }

  /** The INSERT for a punch. `source` is decided by the service, never by a caller. */
  async create(data: {
    tenantId: string;
    employeeId: string;
    workDate: Date;
    dateKey: string;
    clockIn: Date;
    clockOut: Date | null;
    source: HrAttendanceSource;
    reason?: string | null;
  }) {
    return this.prisma.attendance.create({
      data: {
        tenantId: data.tenantId,
        employeeId: data.employeeId,
        workDate: data.workDate,
        dateKey: data.dateKey,
        clockIn: data.clockIn,
        clockOut: data.clockOut,
        source: data.source,
        ...(data.reason !== undefined ? { reason: data.reason } : {}),
      },
      include: AttendanceRepository.EMPLOYEE_LABEL,
    });
  }

  /**
   * The clock-out. `id` alone: the tenant-scoped read already ran in the service, which
   * is the only shape in which an id-only predicate is allowed here (see
   * `hr-isolation.spec.ts` rule 7).
   */
  async close(id: string, clockOut: Date) {
    return this.prisma.attendance.update({
      where: { id },
      data: { clockOut },
      include: AttendanceRepository.EMPLOYEE_LABEL,
    });
  }

  /**
   * The MANUAL correction: create the row for this employee-day if it does not exist,
   * otherwise SET it. The `DEVICE` row is unreachable from here by construction —
   * `source` is part of the key, and it is a constant in both halves of the statement,
   * so no payload this method can be given turns the correction into an edit of the
   * evidence (§13).
   *
   * The compound key's own `where` carries the tenant, which is why this method needs no
   * separate tenant read to be tenant-safe: the key IS `(tenantId, employeeId, workDate,
   * source)`, so a caller cannot address another tenant's row even by guessing ids.
   */
  async upsertManual(
    tenantId: string,
    employeeId: string,
    workDate: Date,
    data: { dateKey: string; clockIn: Date; clockOut: Date | null; reason: string }
  ) {
    return this.prisma.attendance.upsert({
      where: {
        tenantId_employeeId_workDate_source: {
          tenantId,
          employeeId,
          workDate,
          source: 'MANUAL',
        },
      },
      update: {
        dateKey: data.dateKey,
        clockIn: data.clockIn,
        clockOut: data.clockOut,
        reason: data.reason,
      },
      create: {
        tenantId,
        employeeId,
        workDate,
        dateKey: data.dateKey,
        clockIn: data.clockIn,
        clockOut: data.clockOut,
        source: 'MANUAL',
        reason: data.reason,
      },
      include: AttendanceRepository.EMPLOYEE_LABEL,
    });
  }
}
