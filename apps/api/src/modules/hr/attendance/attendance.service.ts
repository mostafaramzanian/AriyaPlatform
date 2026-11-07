import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  CONNECTION_REGISTRY,
  ConnectionRegistryPort,
} from '../../../messaging/connection-registry';
import { NotificationService } from '../../../notifications/notification.service';
import {
  persistRequestNotifications,
  type RequestNotificationPayload,
} from '../../../notifications/request-notification-copy';
import {
  PERMISSION_AUDIENCE,
  type PermissionAudienceContract,
} from '../../../platform/user-directory/permission-audience.contract';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AttendanceRepository } from './attendance.repository';
import { AttendanceVisibilityService } from './attendance-visibility.service';
import { EmployeeRepository } from '../employees/employees.repository';
import { EmploymentRepository } from '../employment/employment.repository';
import { HrActor } from '../hr-actor';
import { HrAuditGateway } from '../hr-audit.gateway';
import { HR_AUDIT_ACTION, HR_AUDIT_RESOURCE } from '../hr.constants';
import {
  AdjustAttendanceDto,
  ClockInDto,
  ClockOutDto,
  ListAttendanceQueryDto,
  ListMyAttendanceQueryDto,
} from '../dto/attendance.dto';
import { resolvePageWindow } from '../dto/hr-query.dto';
import {
  APP_TIME_ZONE,
  formatJalaliDateKey,
  instantToJalaliDate,
  jalaliToGregorian,
} from '../../../calendar/jalali.util';
import { attendanceWorkDateKey, resolveAttendanceDayBounds } from './attendance-window';
import { AttendanceSearchSourceService } from './attendance-search-source.service';

/**
 * Phase 51-HR-3: the attendance register — `Attendance` in `hr_db`.
 *
 * WHAT THE REGISTER IS, AND WHAT THIS SERVICE REFUSES TO INVENT
 * ------------------------------------------------------------
 * ONE ROW PER EMPLOYEE PER WORK DAY: the day's punch window and nothing derived. There
 * is no `status` field, no late/absent computation and no hours arithmetic, because
 * §13 requires "present | late | absent | leave | mission | holiday | weekend" to be
 * COMPUTED from the punch, the shift and the calendar — and this phase owns only the
 * first of those three. A service that stored its own verdict would produce a second
 * answer that can disagree with the facts it came from, which is the exact defect the
 * audit forbids. What it produces instead is the pair of facts that computation needs:
 * `workDate` (Gregorian) and `dateKey` (Jalali), DERIVED SERVER-SIDE from `clockIn`.
 *
 * THE FOUR RULES THIS SERVICE DOES OWN, EACH WITH A DATABASE GUARANTEE BEHIND IT
 * ----------------------------------------------------------------------------
 *   1. A DAY IS DERIVED, NEVER SUPPLIED. `workDate` and `dateKey` come from `clockIn`
 *      in `APP_TIME_ZONE` (`§8`'s rule: Jalali handling is `jalali.util`, and the zone
 *      is named, never inherited), so a row cannot claim a day that contradicts its own
 *      timestamp — there is no DTO field that could say otherwise.
 *   2. ONE `DEVICE` ROW PER DAY. A second clock-in for the same employee-day is a 409
 *      naming the adjustment route, not a second row: the register answers "was this
 *      person here that day, from when to when" with ONE window.
 *   3. A DAY CANNOT CLOSE BEFORE IT OPENS, and a CLOSED day cannot close again — both
 *      409s here, and `Attendance_punch_order_check` refuses the first in `hr_db` even
 *      for a writer that bypasses this service.
 *   4. A CORRECTION IS A ROW, NOT AN EDIT (§13). `adjust` writes the one `MANUAL` row
 *      for that employee-day and can NEVER touch the `DEVICE` row: `source` is part of
 *      the unique key the upsert presses on, so the statement cannot address the
 *      evidence at all.
 *
 * WHAT THIS SERVICE DELIBERATELY DOES NOT DO — WITH THE PHASE THAT WILL
 * -------------------------------------------------------------------
 *   * SELF-SERVICE IS SCOPE, NOT TRUST. `GET /hr/attendance/me` answers "my own
 *     attendance" by resolving EVERY employee record linked to the authenticated
 *     Core user in this tenant (`listByIdentityUserId` — a `findMany`, never an
 *     arbitrary `findFirst`, because `Employee.userId` is non-unique by design) and
 *     constraining the register read to those ids. The client cannot name the
 *     subject: the self query DTO has no identity field, so a planted `employeeId`
 *     or `tenantId` is a 400 rather than a wider read. An unlinked account gets an
 *     explicit `linked: false` empty page — never a fallback to the register.
 *   * TEAM SCOPE IS A POLICY, NOT A ROLE. `AttendanceVisibilityPolicy` names a
 *     per-user scope RULE (SELF / DIRECT_REPORTS / REPORTING_TREE /
 *     ORGANIZATION_UNIT / TENANT), and `AttendanceVisibilityService.resolve`
 *     computes the allowed employee set at read time from current employment
 *     facts — a transfer changes visibility with no rewrite. A policy can only
 *     ever NARROW the broad `hr.attendance.read` grant; a missing policy
 *     preserves it.
 *   * NO DEVICE INGEST, NO SCHEDULER, NO MATERIALISATION JOB. Nothing here is
 *     time-triggered and nothing runs outside the request that asked for it, which is
 *     what keeps the audit entry, the tenant scope and the HTTP status describing the
 *     same event.
 *
 * TENANCY. Every query begins with `actor.tenantId`, the employee referenced by a write
 * is verified to be the actor's own (`EmployeeRepository.findById` is tenant-scoped),
 * and `Attendance_tenant_employee_fkey` — a composite `(tenant_id, employee_id)` key —
 * makes a cross-tenant row impossible to write even for a writer that bypasses this
 * class entirely.
 */
@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(
    private readonly attendance: AttendanceRepository,
    private readonly employees: EmployeeRepository,
    private readonly audit: HrAuditGateway,
    private readonly visibility: AttendanceVisibilityService,
    // Phase RT-4.0: OPTIONAL trailing deps — spec constructors stay positional-safe;
    // the runtime module binds the global registry, so production fanout is live.
    @Optional() private readonly employment?: EmploymentRepository,
    @Optional() @Inject(CONNECTION_REGISTRY) private readonly registry?: ConnectionRegistryPort,
    // Phase 7.1: the permission→userIds reverse lookup that reaches the REGISTER's own
    // read edge (`hr.attendance.read`) instead of guessing who is watching the register.
    // Exported by `UserDirectoryModule`, which `HrModule` already imports for the identity
    // port — so this is a binding HR already had, not a new dependency. Optional for the
    // same reason as its siblings: an unbound token means no frame, never a failed punch.
    @Optional() @Inject(PERMISSION_AUDIENCE) private readonly audience?: PermissionAudienceContract,
    /** Unified persistent-notification gateway; optional so specs stay positional-safe. */
    @Optional() private readonly notifications?: NotificationService,
    // Phase HR-SEARCH-3: the ATTENDANCE search source, pushed after every write that changes an indexed
    // field — `clockIn` (a day opens), `clockOut` (the day closes) and `adjust` (the `MANUAL` row is
    // created or restated). OPTIONAL for the same reason as its siblings: the existing specs construct
    // this service positionally, and an unbound token means "no projection", never a failed punch.
    // The projection is a CACHE: `refresh` never throws, so a search failure cannot change the answer of
    // a business write that already committed.
    @Optional() private readonly search?: AttendanceSearchSourceService
  ) {}

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  /**
   * The register page, newest day first.
   *
   * The day filter is resolved HERE rather than in the repository, because it is a
   * CALENDAR question (a Jalali day, a Gregorian range) and the persistence layer must
   * stay a layer that only knows how to press on `work_date`. `dateKey` and
   * `from`/`to` both end as the same inclusive bounds, so the day view and the range
   * view cannot mean different things.
   */
  async list(actor: HrActor, query: ListAttendanceQueryDto) {
    const { page, pageSize, skip, take } = resolvePageWindow(query);
    const { from, to } = AttendanceService.resolveDayBounds(query);

    // An explicit per-user policy NARROWS the broad `hr.attendance.read` grant:
    // `allowedEmployeeIds` is the closed set the caller may see, intersected with
    // the requested employee filter. `null` (TENANT scope or no policy) preserves
    // the pre-policy behaviour exactly.
    const scope = await this.visibility.resolve(actor.tenantId, actor.userId);
    if (scope.allowedEmployeeIds !== null) {
      if (query.employeeId && !scope.allowedEmployeeIds.includes(query.employeeId)) {
        return { items: [], total: 0, page, pageSize };
      }
      const employeeIds = query.employeeId ? [query.employeeId] : scope.allowedEmployeeIds;

      const [items, total] = await this.attendance.listPage(
        actor.tenantId,
        {
          employeeIds,
          from,
          to,
          source: query.source,
          search: query.search,
        },
        { skip, take }
      );

      return { items: items.map((row) => AttendanceService.serialize(row)), total, page, pageSize };
    }

    const [items, total] = await this.attendance.listPage(
      actor.tenantId,
      {
        employeeId: query.employeeId,
        from,
        to,
        source: query.source,
        search: query.search,
      },
      { skip, take }
    );

    return { items: items.map((row) => AttendanceService.serialize(row)), total, page, pageSize };
  }

  /**
   * The caller's OWN register page — `GET /hr/attendance/me`.
   *
   * THE SUBJECT IS RESOLVED, NEVER SUPPLIED. `ListMyAttendanceQueryDto` carries no
   * identity field, so the ONLY subject this method can answer for is the one the
   * server derives: every `Employee` of this tenant whose `userId` is the actor's.
   * That is a `findMany` deliberately (see the repository's note): a Core account may
   * legitimately be linked to more than one personnel file — a rehire under the same
   * login — and the honest self scope is all of them, not whichever one happens to
   * sort first.
   *
   * FAIL CLOSED, BOTH ENDS. A request with no authenticated `userId` is a 403 rather
   * than a guess, and an account linked to NO employee record is an explicit
   * `linked: false` empty page — the caller learns the link is missing, which is what
   * HR must fix, without the endpoint ever touching the tenant register.
   */
  async listMine(actor: HrActor, query: ListMyAttendanceQueryDto) {
    if (!actor.userId) {
      throw new ForbiddenException('Self-service attendance requires an authenticated account.');
    }

    const linked = await this.employees.listByIdentityUserId(actor.tenantId, actor.userId);
    const { page, pageSize, skip, take } = resolvePageWindow(query);

    if (linked.length === 0) {
      return { linked: false, employees: [], items: [], total: 0, page, pageSize };
    }

    const { from, to } = AttendanceService.resolveDayBounds(query);
    const employeeIds = linked.map((employee) => employee.id);
    const scope = { employeeIds, from, to, source: query.source };

    const [items, total] = await this.attendance.listPage(actor.tenantId, scope, { skip, take });

    // TODAY, alongside the page: the personal screen's live status card asks "what did
    // today record so far", a question independent of the register's current filter —
    // so it is answered with its own same-scope read rather than guessed from the page.
    const { workDate: todayWorkDate, dateKey: todayKey } = AttendanceService.resolveWorkDay(
      new Date()
    );
    const [todayRows] = await this.attendance.listPage(
      actor.tenantId,
      { employeeIds, from: todayWorkDate, to: todayWorkDate },
      { skip: 0, take: 20 }
    );

    // THE SUMMARY IS FACT-ARITHMETIC OVER THE WHOLE FILTERED SCOPE, not the visible
    // page: days recorded, open days, corrections and the elapsed minutes a CLOSED
    // window carries. Nothing it emits invents a status — the register still has none.
    const summaryRows = await this.attendance.listSelfSummaryRows(actor.tenantId, scope);
    let closedDays = 0;
    let openDays = 0;
    let manualCorrections = 0;
    let totalWorkedMinutes = 0;
    const monthly = new Map<string, { days: number; workedMinutes: number }>();
    for (const row of summaryRows) {
      const monthKey = row.dateKey.slice(0, 7);
      const bucket = monthly.get(monthKey) ?? { days: 0, workedMinutes: 0 };
      bucket.days += 1;
      if (row.source === 'MANUAL') manualCorrections += 1;
      if (row.clockOut) {
        closedDays += 1;
        const minutes = Math.max(
          0,
          Math.round((row.clockOut.getTime() - row.clockIn.getTime()) / 60000)
        );
        totalWorkedMinutes += minutes;
        bucket.workedMinutes += minutes;
      } else {
        openDays += 1;
      }
      monthly.set(monthKey, bucket);
    }

    return {
      linked: true,
      employees: linked,
      items: items.map((row) => AttendanceService.serialize(row)),
      total,
      page,
      pageSize,
      today: {
        dateKey: todayKey,
        rows: todayRows.map((row) => AttendanceService.serialize(row)),
      },
      summary: {
        recordedDays: summaryRows.length,
        closedDays,
        openDays,
        manualCorrections,
        totalWorkedMinutes,
        avgWorkedMinutes: closedDays > 0 ? Math.round(totalWorkedMinutes / closedDays) : 0,
      },
      monthly: [...monthly.entries()]
        .map(([monthKey, bucket]) => ({ monthKey, ...bucket }))
        .sort((a, b) => a.monthKey.localeCompare(b.monthKey)),
    };
  }

  /** One row, or 404 — another tenant's row is indistinguishable from a missing one. */
  async getOne(actor: HrActor, id: string) {
    const row = await this.attendance.findById(actor.tenantId, id);
    if (!row) throw new NotFoundException('Attendance record not found');
    return AttendanceService.serialize(row);
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  /**
   * Opens a day: the punch.
   *
   * ORDER OF OPERATIONS IS THE CONTRACT. The employee is verified first (404 for a
   * foreign or unknown id, 409 for a terminated one), then the day is derived, then the
   * duplicate is checked, and only then is anything written — so a refusal never leaves
   * a row behind, and the caller is told the FIRST thing that is wrong rather than the
   * last.
   */
  async clockIn(actor: HrActor, dto: ClockInDto) {
    const employee = await this.resolveEmployee(actor, dto.employeeId);

    const clockIn = AttendanceService.parseInstant(dto.clockIn, 'clockIn');
    const { workDate, dateKey } = AttendanceService.resolveWorkDay(clockIn);

    const existing = await this.attendance.findDayBySource(
      actor.tenantId,
      employee.id,
      workDate,
      'DEVICE'
    );
    if (existing) {
      throw new ConflictException(
        `This employee already has a recorded clock-in for ${dateKey}; correct that day through the adjustment route instead of opening a second one.`
      );
    }

    const row = await this.createPunch(actor, {
      employeeId: employee.id,
      workDate,
      dateKey,
      clockIn,
    });

    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.CREATE,
      resource: HR_AUDIT_RESOURCE.ATTENDANCE,
      resourceId: row.id,
      newValue: {
        employeeId: row.employeeId,
        dateKey: row.dateKey,
        workDate: AttendanceService.toDateKey(row.workDate),
        clockIn: row.clockIn.toISOString(),
        source: row.source,
      },
    });

    await this.fanout(actor, employee.id, {
      id: row.id,
      kind: 'attendance',
      status: 'recorded',
      v: String(row.updatedAt ?? ''),
    });
    // The projection is pushed AFTER the audit and the fanout: this row's indexed fields are already
    // committed, and the search source re-reads the row itself rather than trusting this copy.
    await this.refreshSearchProjection(actor.tenantId, row.id);
    return AttendanceService.serialize(row);
  }

  /**
   * Closes an open day.
   *
   * ONLY A `DEVICE` ROW IS CLOCKED OUT. A `MANUAL` correction already states its own
   * window (and its reason), so clocking one out would be a second way to write the same
   * field — and a second way to write a field is how two answers start. The caller is
   * told to adjust instead.
   */
  async clockOut(actor: HrActor, id: string, dto: ClockOutDto) {
    const before = await this.getOne(actor, id);

    if (before.source !== 'DEVICE') {
      throw new ConflictException(
        'Only a punch can be clocked out; a manual correction states its own window — adjust it instead.'
      );
    }
    if (before.clockOut) {
      throw new ConflictException('This day is already closed.');
    }

    const clockOut = AttendanceService.parseInstant(dto.clockOut, 'clockOut');
    if (clockOut <= before.clockIn) {
      throw new ConflictException('clockOut must be later than the recorded clockIn.');
    }

    const row = await this.attendance.close(id, clockOut);

    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.UPDATE,
      resource: HR_AUDIT_RESOURCE.ATTENDANCE,
      resourceId: row.id,
      oldValue: { clockOut: null, open: true },
      newValue: {
        clockOut: row.clockOut ? row.clockOut.toISOString() : null,
        dateKey: row.dateKey,
      },
      changedFields: ['clockOut'],
    });

    await this.fanout(actor, before.employeeId, {
      id: row.id,
      kind: 'attendance',
      status: 'closed',
      v: String(row.updatedAt ?? ''),
    });
    // THE DAY'S STATE IS AN INDEXED FIELD, so closing it is a projection change: the row goes from
    // 「روز باز خروج ثبت‌نشده」 to 「روز بسته خروج ثبت‌شده」 in the same document identity.
    await this.refreshSearchProjection(actor.tenantId, row.id);
    return AttendanceService.serialize(row);
  }

  /**
   * Records — or restates — the ONE manual correction for an employee-day (§13).
   *
   * IT CANNOT EDIT THE PUNCH. The statement it drives is keyed on
   * `(tenantId, employeeId, workDate, MANUAL)`, so the `DEVICE` row for that day is not
   * addressable from this path at all. A first correction creates the `MANUAL` row; a
   * second correction of the SAME day sets it, and the audit trail keeps both acts. That
   * is the difference between correcting a register and rewriting it.
   *
   * `reason` is written to the row AND carried on the audit event, because §13 asks a
   * correction to carry "actor + sanitized reason + audit event": the actor and the
   * event identity are stamped by `HrAuditGateway` from the actor, and the reason is
   * stated once by the caller and recorded in both places it is needed.
   */
  async adjust(actor: HrActor, dto: AdjustAttendanceDto) {
    const employee = await this.resolveEmployee(actor, dto.employeeId);

    const clockIn = AttendanceService.parseInstant(dto.clockIn, 'clockIn');
    const clockOut = dto.clockOut ? AttendanceService.parseInstant(dto.clockOut, 'clockOut') : null;

    // 400, not 409: this is an incoherent PAYLOAD (a window that runs backwards), not a
    // contradiction with what is already stored. `Attendance_punch_order_check` refuses
    // it in the database as well, so a future writer cannot introduce one either.
    if (clockOut && clockOut <= clockIn) {
      throw new BadRequestException('clockOut must be later than clockIn.');
    }

    const { workDate, dateKey } = AttendanceService.resolveWorkDay(clockIn);

    const existing = await this.attendance.findDayBySource(
      actor.tenantId,
      employee.id,
      workDate,
      'MANUAL'
    );

    const row = await this.attendance.upsertManual(actor.tenantId, employee.id, workDate, {
      dateKey,
      clockIn,
      clockOut,
      reason: dto.reason,
    });

    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.ADJUST,
      resource: HR_AUDIT_RESOURCE.ATTENDANCE,
      resourceId: row.id,
      oldValue: existing
        ? {
            clockIn: existing.clockIn.toISOString(),
            clockOut: existing.clockOut ? existing.clockOut.toISOString() : null,
          }
        : null,
      newValue: {
        employeeId: row.employeeId,
        dateKey: row.dateKey,
        workDate: AttendanceService.toDateKey(row.workDate),
        clockIn: row.clockIn.toISOString(),
        clockOut: row.clockOut ? row.clockOut.toISOString() : null,
        source: row.source,
        reason: row.reason,
      },
      reason: dto.reason,
    });

    await this.fanout(actor, employee.id, {
      id: row.id,
      kind: 'attendance',
      status: 'adjusted',
      v: String(row.updatedAt ?? ''),
    });
    // A CORRECTION IS A ROW, and its SOURCE (`MANUAL`) is an indexed field — so a first correction
    // creates a document and a restatement refreshes the same one. The private reason it carries is
    // never part of the projection; the search source re-reads the row through a `select` that cannot
    // even fetch it.
    await this.refreshSearchProjection(actor.tenantId, row.id);
    return AttendanceService.serialize(row);
  }

  /**
   * Pushes ONE row's search projection, or does nothing when the source is not bound.
   *
   * AWAITED, exactly as HR's second source does it (`MissionService` awaits `this.search?.refresh(...)`
   * at every lifecycle call site): `refresh` re-reads the authoritative row and never throws, so
   * awaiting it cannot fail this write — it only guarantees the projection is in place by the time the
   * write's OWN response is returned, which is what makes the index observable in the same breath as the
   * row. The business write stays the truth; the projection is a cache a reindex can rebuild.
   */
  private async refreshSearchProjection(
    tenantId: string,
    attendanceId: string
  ): Promise<void> {
    await this.search?.refresh(tenantId, attendanceId);
  }

  /**
   * Phase RT-4.0 / 7.1: one minimal frame to every live recipient a committed punch is FOR,
   * post-commit, never a broadcast. The frame carries no punch detail — id, kind and status
   * only — and every recipient re-reads through its own authorized endpoint, so a stale or
   * forged frame can never show data the recipient was not already entitled to.
   *
   * THREE RULES, EACH DERIVED FROM A REAL READ EDGE, NEVER FROM "who might be interested":
   *
   *   1. THE SUBJECT'S OWN LOGIN (added in 7.1). `/hr/attendance/me` is gated on
   *      `hr.attendance.read.self` and answers for exactly this employee, so their own login
   *      is entitled to know that their day changed. WHY IT MATTERS EVEN WHEN THE SUBJECT IS
   *      THE ACTOR: an actor is a USER, not a tab — the registry fans out to every live
   *      connection that login holds, and suppressing the frame because "their response is
   *      already the truth" left a second tab, a second device or a backgrounded session
   *      rendering the previous answer indefinitely. The redundant read on the acting surface
   *      is bounded (one read of the same window) and authorized, which is the cheaper of the
   *      two failures. `InventoryChangeFanout` reasons identically and for the same reason.
   *
   *   2. THE SUBJECT'S CURRENT DIRECT MANAGER (RT-4.0's audience, unchanged). Their register
   *      is the surface for those punches. THE ACTOR IS STILL FILTERED OUT HERE — the rule
   *      RT-4.0 wrote, kept verbatim — because a manager who is performing the punch has
   *      their answer already, while rule 3 covers the same login's OTHER sessions whenever
   *      they hold the register read.
   *
   *   3. EVERY HOLDER OF `hr.attendance.read` IN THIS TENANT (added in 7.1). That permission
   *      is precisely the register's own read edge: all three attendance registers
   *      (`/home/hr/attendance`, `/home/hr/traffic-report` and the personnel-traffic report)
   *      demand it, and it is the set the API's own `@Roles` gate admits — reversed here by
   *      `PERMISSION_AUDIENCE` rather than guessed. An HR officer viewing the register is NOT
   *      the punched employee's manager, so before this rule a punch they were entitled to see
   *      never reached their screen. The set is tenant-scoped and role-derived; a user whose
   *      `AttendanceVisibilityPolicy` narrows the register re-reads and simply sees the same
   *      answer, which is why a hint (not data) is the right shape for them.
   *
   * A FANOUT FAILURE IS NEVER A WRITE FAILURE — AND NEVER ANOTHER RULE'S FAILURE. Everything
   * here runs after the row, its audit entry and the response are settled, so each rule
   * resolves under its OWN guard: the register audience is read from Core's RBAC graph
   * through a port while rules 1-2 read HR's own tables, and a lookup that throws in one must
   * not cancel the frames the other already resolved. Every failure is logged and swallowed,
   * because a committed punch must not be reported as a 500 over a notification. No registry
   * bound (unit tests) or no recipient resolved → no frame, never a fallback to a broader
   * audience.
   */
  private async fanout(
    actor: HrActor,
    employeeId: string,
    payload: { id: string; kind: 'attendance'; status: string; v?: string }
  ) {
    if (!this.registry) return;
    const recipients = new Set<string>();

    // Rules 1 and 2 — HR's OWN graph, read under one guard because they are the same
    // question asked twice ("who is this person, and who do they report to").
    try {
      // 1 — the subject's own login (self-service surface; also this login's other sessions).
      const subject = await this.employees.findById(actor.tenantId, employeeId);
      if (subject?.userId) recipients.add(subject.userId);

      // 2 — the subject's CURRENT direct manager, resolved now, never cached (a transfer
      //     changes the audience with no rewrite).
      if (this.employment) {
        const managerEmployeeId = await this.employment.findDirectManagerId(
          actor.tenantId,
          employeeId
        );
        if (managerEmployeeId) {
          const manager = await this.employees.findById(actor.tenantId, managerEmployeeId);
          if (manager?.userId && manager.userId !== actor.userId) recipients.add(manager.userId);
        }
      }
    } catch (err) {
      this.logger.warn(
        `attendance fanout could not resolve the subject audience for ${payload.id}: ${(err as Error).message}`
      );
    }

    // 3 — the register's read edge, reversed. A SEPARATE guard on purpose: this is the one
    //     rule that reaches outside HR (Core's RBAC graph, through the port), and its failure
    //     must not suppress the frames rules 1-2 already resolved.
    if (this.audience) {
      try {
        const holders = await this.audience.userIdsWithPermission(
          actor.tenantId,
          Permissions.HR_ATTENDANCE_READ
        );
        for (const userId of holders) if (userId) recipients.add(userId);
      } catch (err) {
        this.logger.warn(
          `attendance fanout could not resolve the register audience for ${payload.id}: ${(err as Error).message}`
        );
      }
    }

    if (recipients.size === 0) return;
    try {
      this.registry.publishToUsers([...recipients], 'request.status_changed', payload);
      persistRequestNotifications(
        this.notifications,
        recipients,
        payload as RequestNotificationPayload
      );
    } catch (err) {
      this.logger.warn(
        `attendance realtime fanout failed for ${payload.id} (${payload.status}): ${(err as Error).message}`
      );
    }
  }

  // -------------------------------------------------------------------------
  // Rules
  // -------------------------------------------------------------------------

  /**
   * The INSERT, with the loser of a concurrent clock-in translated to the same 409 the
   * pre-check produces.
   *
   * The pre-check makes the ordinary case a comprehensible error; the unique index
   * `Attendance_tenantId_employeeId_workDate_source_key` is the ARBITER, and a race must
   * not surface as a 500 for a caller who did nothing wrong. The same fix as
   * `PositionsService.createPositionOrConflict`, for the same reason.
   */
  private async createPunch(
    actor: HrActor,
    punch: { employeeId: string; workDate: Date; dateKey: string; clockIn: Date }
  ) {
    try {
      return await this.attendance.create({
        tenantId: actor.tenantId,
        employeeId: punch.employeeId,
        workDate: punch.workDate,
        dateKey: punch.dateKey,
        clockIn: punch.clockIn,
        clockOut: null,
        source: 'DEVICE',
      });
    } catch (err) {
      if (AttendanceService.isUniqueViolation(err)) {
        throw new ConflictException(
          `This employee already has a recorded clock-in for ${punch.dateKey}; correct that day through the adjustment route instead of opening a second one.`
        );
      }
      throw err;
    }
  }

  /**
   * The employee a register row may be written for, or a refusal.
   *
   * `EmployeeRepository.findById` is tenant-scoped, so another tenant's employee is a 404
   * — the same answer a nonexistent id gets, which is what keeps the two
   * indistinguishable to a caller probing for ids.
   *
   * A TERMINATED employee is a 409: their employment has ended, so a punch for them is
   * not a fact about the organization's work — it is a data-entry error. `INACTIVE` is
   * allowed on purpose: it is an administrative label for a record currently out of use
   * (long-term leave, an archived file), and an inactive person can still be at work.
   */
  private async resolveEmployee(actor: HrActor, employeeId: string) {
    const employee = await this.employees.findById(actor.tenantId, employeeId);
    if (!employee) throw new NotFoundException('Employee not found');
    if (employee.status === 'TERMINATED') {
      throw new ConflictException(
        'Attendance cannot be recorded for a terminated employee; rehire the person first.'
      );
    }
    return employee;
  }

  /**
   * The day a punch belongs to — DERIVED, in ONE place (§8/§13).
   *
   * `APP_TIME_ZONE` is named rather than inherited: `TZ` is empty in the api container,
   * so an ambient default would make the stored day depend on the deployment. The Jalali
   * date comes from `instantToJalaliDate`, the Gregorian civil date from the round trip
   * through `jalaliToGregorian`, and the wire key from `formatJalaliDateKey` — three
   * calls into the ONE implementation of the calendar
   * (`src/calendar/jalali.util.ts`, reused by correspondence for the same reason), so HR
   * cannot drift from the rest of the platform on a month or year boundary.
   *
   * An overnight shift is attributed to the day it CLOCKED IN on: that is the shift's
   * day, and it is what keeps one work day to one row.
   */
  private static resolveWorkDay(clockIn: Date): { workDate: Date; dateKey: string } {
    const jalali = instantToJalaliDate(clockIn, APP_TIME_ZONE);
    const { gy, gm, gd } = jalaliToGregorian(jalali.jy, jalali.jm, jalali.jd);

    return {
      workDate: new Date(Date.UTC(gy, gm - 1, gd)),
      dateKey: formatJalaliDateKey(jalali),
    };
  }

  /**
   * The register's day filter, resolved once — now DELEGATED to
   * `attendance-window.ts` (Phase REPORTING-HR-PERSONNEL-TRAFFIC).
   *
   * The arithmetic moved because the personnel-traffic reporting seam must resolve the
   * exact same «which days?» question, and a second copy inside the reader would be a
   * second opinion about it: a register and its own report could then disagree. The
   * semantics — including every 400 message the resolver raises — are unchanged and
   * still proven by this service's own spec; only the ownership of the implementation
   * moved, so one file answers the question for both readers.
   */
  private static resolveDayBounds(query: ListAttendanceQueryDto): {
    from?: Date;
    to?: Date;
  } {
    return resolveAttendanceDayBounds(query);
  }

  /**
   * An instant, or the server's `now` when the caller supplied none (the punch path).
   *
   * The DTO already requires an explicit offset (`HR_ISO_INSTANT_PATTERN`); this guards
   * the remaining hole in that regex — a well-shaped but nonexistent date such as
   * `2026-02-31T08:00:00+03:30`, which `Date` resolves to `NaN` rather than accepting.
   */
  private static parseInstant(value: string | undefined, field: string): Date {
    if (value === undefined) return new Date();

    const instant = new Date(value);
    if (Number.isNaN(instant.getTime())) {
      throw new BadRequestException(`${field} must be a real ISO-8601 instant`);
    }
    return instant;
  }

  /**
   * The wire view of a register row: `workDate` is a DAY, not an instant.
   *
   * A `@db.Date` column IS a calendar day; its `Date` object is an artifact of the driver, and
   * emitting it as `2026-09-18T00:00:00.000Z` would hand the caller a timestamp that means
   * "midnight UTC" to a reader in Tehran — the exact ambiguity the Jalali `dateKey` exists to
   * remove. The module's other date-only columns already read this way (`EmploymentRecord
   * .startDate`/`.endDate` through `serializeEmploymentRecord`), so a register reads the same as
   * a personnel file. `clockIn` and `clockOut` stay ISO INSTANTS: they are moments, and a moment
   * stripped of its offset is a different moment.
   *
   * Applied at the BOUNDARY only — the five returns below. The rules, the repository and the
   * audit payloads keep working with the stored `Date`, so nothing that compares or writes DAYS
   * can be handed a string.
   */
  private static serialize<T extends { workDate: Date }>(row: T) {
    return { ...row, workDate: AttendanceService.toDateKey(row.workDate) };
  }

  /** `YYYY-MM-DD` for a stored `@db.Date` — the shared day-key reader (attendance-window). */
  private static toDateKey(workDate: Date): string {
    return attendanceWorkDateKey(workDate);
  }

  /**
   * The Prisma unique-constraint code.
   *
   * Read structurally rather than by importing a Prisma error type: this module reaches
   * its database through `HrPrismaService` and deliberately imports nothing from the
   * generated client, which is what keeps a Core client from being reachable here at all
   * (see `hr-isolation.spec.ts`). Core's `integration.service.ts` uses the same shape.
   */
  private static isUniqueViolation(err: unknown): boolean {
    return (err as { code?: string })?.code === 'P2002';
  }
}
