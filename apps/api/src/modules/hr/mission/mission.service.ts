import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CONNECTION_REGISTRY, ConnectionRegistryPort } from '../../../messaging/connection-registry';

import { MissionRepository } from './mission.repository';
import { MissionApprovalRepository } from './mission-approval.repository';
import { MissionPolicyService } from './mission-policy.service';
import { MissionApprovalService } from './mission-approval.service';
import { MissionSearchSourceService } from './mission-search-source.service';
import { EmployeeRepository } from '../employees/employees.repository';
import { EmploymentRepository } from '../employment/employment.repository';
import { HrAuditGateway } from '../hr-audit.gateway';
import {
  HrNotificationGateway,
  missionNotificationContent,
  type HrUserNotificationContent,
} from '../hr-notification.gateway';
import { HrActor } from '../hr-actor';
import {
  HR_AUDIT_ACTION,
  HR_AUDIT_RESOURCE,
  HR_DEFAULT_PAGE_SIZE,
  HR_MAX_PAGE_SIZE,
} from '../hr.constants';
import type { MissionRequestStatus } from '../domain/mission-status';
import {
  isMissionRequestRestatable,
  isTerminalMissionRequestStatus,
} from '../domain/mission-status';
import { validateMissionDateTime } from '../domain/mission-date-time';
import { validateMissionOptionSelections } from '../domain/mission-options';
import type {
  MissionFacts,
  MissionOptionGroupDefinition,
  MissionDurationMode,
} from '../domain/mission-options';

import type {
  CreateMissionRequestDto,
  CreateMyMissionRequestDto,
  UpdateMissionRequestDto,
  CancelMissionRequestDto,
  CreateMissionReportDto,
  CreateMissionOptionGroupDto,
  UpdateMissionOptionGroupDto,
  CreateMissionOptionDto,
  UpdateMissionOptionDto,
  CreateMissionApprovalDefinitionDto,
  UpdateMissionApprovalDefinitionDto,
} from '../dto/mission.dto';

function parseIsoDate(iso: string): Date | null {
  const d = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toDayKey(d: Date): string {
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  return utc.toISOString().slice(0, 10);
}

function sanitizePage(page?: number, pageSize?: number): { skip: number; take: number } {
  const p = Math.max(1, page ?? 1);
  const size = Math.min(HR_MAX_PAGE_SIZE, Math.max(1, pageSize ?? HR_DEFAULT_PAGE_SIZE));
  return { skip: (p - 1) * size, take: size };
}

/**
 * A query string is a STRING: `@Query()` is annotated `boolean`, but `?active=false` reaches the
 * service AS `'false'` — two characters of the TRUTHY string. Handed straight to Prisma that
 * filters a `Boolean` column with a string, and the request dies as a 500 before a single row is
 * read; handed to a `!== undefined` guard it silently selects the wrong half of the catalogue.
 * The coercion therefore happens HERE, once, in the same spirit as `sanitizePage` absorbing
 * `pageSize=10`: the two spellings a caller can send (`true`/`false`) survive, and anything else is
 * treated as "no filter" rather than as `true` by accident.
 */
function sanitizeActiveFilter(active?: boolean | string): boolean | undefined {
  if (active === undefined) return undefined;
  if (typeof active === 'boolean') return active;
  const normalized = active.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return undefined;
}

type ResolvedEmployee = { id: string };

/**
 * Phase 55: the Mission request, catalogue and configuration application service.
 *
 * The service owns orchestration: it translates DTOs into domain facts, resolves
 * policy through the Rule Engine, and writes audit and notifications. It does not
 * issue raw Prisma queries; persistence lives in `MissionRepository` and
 * `MissionApprovalRepository`.
 */
@Injectable()
export class MissionService {
  constructor(
    private readonly missionRepo: MissionRepository,
    private readonly approvalRepo: MissionApprovalRepository,
    private readonly approvals: MissionApprovalService,
    private readonly policy: MissionPolicyService,
    private readonly employees: EmployeeRepository,
    private readonly employment: EmploymentRepository,
    private readonly audit: HrAuditGateway,
    private readonly notifications: HrNotificationGateway,
    /** Live fan-out; optional so the service still resolves where no registry is bound. */
    @Optional() @Inject(CONNECTION_REGISTRY) private readonly registry?: ConnectionRegistryPort,
    /**
     * THE PLATFORM SEARCH PROJECTION (Phase HR-SEARCH-2), refreshed AFTER a committed write.
     *
     * OPTIONAL, like the live fan-out above and for the same reason: the projection is a CACHE of a
     * fact `hr_db` already holds, so a service that resolves without it (a unit test, a runtime that
     * does not host the platform search seam) must still work. It is also WHY every call site is
     * `this.search?.refresh(...)`: the index is a rebuildable cache and must never change the answer
     * of a write that committed — `refresh` re-reads the authoritative row and never throws.
     *
     * WHY IT IS REFRESHED HERE RATHER THAN BY A GLOBAL INTERCEPTOR: only this service knows which
     * writes change an INDEXED field (`status`, `employeeCode`, the mission-type labels) and which do
     * not (a catalogue label edit happens in `MissionService.updateOption`, which changes no
     * request's projection until the next lifecycle act re-reads it).
     */
    @Optional() private readonly search?: MissionSearchSourceService
  ) {}

  private static throwIfNull<T>(value: T | null, message: string): T {
    if (value === null) throw new NotFoundException(message);
    return value;
  }

  // -------------------------------------------------------------------------
  // Actor/employee resolution
  // -------------------------------------------------------------------------

  private async resolveEmployee(actor: HrActor, employeeId?: string): Promise<ResolvedEmployee> {
    if (employeeId) {
      const employee = await this.employees.findById(actor.tenantId, employeeId);
      if (!employee) throw new NotFoundException('Employee not found.');
      return employee;
    }

    if (!actor.userId) {
      throw new ForbiddenException('No identity is resolved for this request.');
    }
    const employee = await this.employees.findByIdentityUserId(actor.tenantId, actor.userId);
    if (!employee) throw new ForbiddenException('No employee record is linked to this identity.');
    return employee;
  }

  // -------------------------------------------------------------------------
  // Options and facts
  // -------------------------------------------------------------------------

  private async resolveOptionDefinitions(
    tenantId: string
  ): Promise<readonly MissionOptionGroupDefinition[]> {
    const [groups] = await this.missionRepo.listOptionGroupPage(
      tenantId,
      {},
      { skip: 0, take: HR_MAX_PAGE_SIZE }
    );
    return groups.map((g) => ({
      code: g.code,
      required: g.required,
      options: g.options.map((o) => ({ code: o.code, active: o.active })),
    }));
  }

  private async validateSelectionsAndFacts(
    tenantId: string,
    selections: { optionGroupId: string; missionOptionId: string }[]
  ): Promise<MissionFacts> {
    const [groups] = await this.missionRepo.listOptionGroupPage(
      tenantId,
      { active: true },
      { skip: 0, take: HR_MAX_PAGE_SIZE }
    );
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const optionById = new Map<
      string,
      { id: string; optionGroupId: string; code: string; active: boolean }
    >();
    for (const g of groups) {
      for (const o of g.options) {
        optionById.set(o.id, o);
      }
    }

    const codedSelections: { groupCode: string; optionCode: string }[] = [];
    for (const s of selections) {
      const group = groupById.get(s.optionGroupId);
      if (!group) throw new BadRequestException('Unknown option group.');
      const option = optionById.get(s.missionOptionId);
      if (!option || option.optionGroupId !== group.id)
        throw new BadRequestException('Selected option does not belong to the group.');
      if (!option.active) throw new ConflictException('Selected option is inactive.');
      codedSelections.push({ groupCode: group.code, optionCode: option.code });
    }

    const definitions = await this.resolveOptionDefinitions(tenantId);
    const result = validateMissionOptionSelections(codedSelections, definitions);
    if (!result.ok) throw new BadRequestException(result.reason);
    return result.facts;
  }

  private resolveDatePeriod(dto: { startDate: string; endDate: string }): {
    startDate: Date;
    endDate: Date;
  } {
    const startDate = parseIsoDate(dto.startDate);
    const endDate = parseIsoDate(dto.endDate);
    if (!startDate) throw new BadRequestException('Invalid startDate.');
    if (!endDate) throw new BadRequestException('Invalid endDate.');
    return { startDate, endDate };
  }

  // -------------------------------------------------------------------------
  // Request lifecycle
  // -------------------------------------------------------------------------

  /** `POST /hr/missions/me` — the caller's own mission, submitted for THEMSELVES:
   *  the subject is the actor's linked employee (server-side identity, never a client
   *  field), and the rest of the path is `create`'s own. */
  async createMine(actor: HrActor, dto: CreateMyMissionRequestDto) {
    if (!actor.userId) throw new NotFoundException('No personnel record is linked to this account.');
    const linked = await this.employees.listByIdentityUserId(actor.tenantId, actor.userId);
    const employee = linked.find((e) => e.status === 'ACTIVE') ?? linked[0];
    if (!employee) throw new NotFoundException('No personnel record is linked to this account.');
    const created = await this.create(actor, { ...dto, employeeId: employee.id });
    // Self-service submission is SUBMIT, not draft: the «ارسال درخواست» button routes the
    // new request to the requester's direct manager in the same act, so the employee's
    // one click does what an operator's create-then-submit does in two.
    return this.submit(actor, created.id);
  }

  async create(actor: HrActor, dto: CreateMissionRequestDto) {
    const employee = await this.resolveEmployee(actor, dto.employeeId);
    const facts = await this.validateSelectionsAndFacts(actor.tenantId, dto.selections);
    const { startDate, endDate } = this.resolveDatePeriod(dto);
    const dateValidation = validateMissionDateTime({
      mode: facts.durationMode,
      startDate: dto.startDate,
      endDate: dto.endDate,
      startTime: dto.startTime,
      endTime: dto.endTime,
    });
    if (!dateValidation.ok) throw new BadRequestException(dateValidation.reason);

    const request = await this.missionRepo.createRequest(actor.tenantId, {
      employeeId: employee.id,
      durationMode: facts.durationMode,
      locationType: facts.locationType,
      engagementType: facts.engagementType,
      startDate,
      endDate,
      startTime: dto.startTime ?? null,
      endTime: dto.endTime ?? null,
      destination: dto.destination ?? null,
      description: dto.description ?? null,
    });

    await this.missionRepo.replaceOptionSelections(actor.tenantId, request.id, dto.selections);

    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.CREATE,
      resource: HR_AUDIT_RESOURCE.MISSION,
      resourceId: request.id,
      newValue: {
        employeeId: request.employeeId,
        durationMode: request.durationMode,
        locationType: request.locationType,
        engagementType: request.engagementType,
        startDate: toDayKey(request.startDate),
        endDate: toDayKey(request.endDate),
      },
    });

    // THE SEARCH PROJECTION IS REFRESHED LAST (Phase HR-SEARCH-2): the row committed and the trail was
    // written BEFORE this line, and `refresh` re-reads the row so the `status` a searcher sees is the
    // one `hr_db` holds. A projection failure is reported by the adapter and cannot fail this write.
    await this.search?.refresh(actor.tenantId, request.id);

    return this.serializeRequest(request, { includeApproval: false });
  }

  async getById(actor: HrActor, id: string) {
    const request = MissionService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, id),
      'Mission request not found.'
    );
    return this.serializeRequest(request, { includeApproval: true });
  }

  async list(
    actor: HrActor,
    query: {
      page?: number;
      pageSize?: number;
      employeeId?: string;
      status?: MissionRequestStatus;
      durationMode?: MissionDurationMode;
      from?: string;
      to?: string;
    }
  ) {
    const window = sanitizePage(query.page, query.pageSize);
    let fromDate: Date | undefined;
    let toDate: Date | undefined;
    if (query.from !== undefined) {
      const parsed = parseIsoDate(query.from);
      if (parsed) fromDate = parsed;
    }
    if (query.to !== undefined) {
      const parsed = parseIsoDate(query.to);
      if (parsed) toDate = parsed;
    }
    const [requests, total] = await this.missionRepo.listRequestPage(
      actor.tenantId,
      {
        employeeId: query.employeeId,
        status: query.status,
        durationMode: query.durationMode,
        from: fromDate,
        to: toDate,
      },
      window
    );
    return {
      items: requests.map((r) => this.serializeRequest(r, { includeApproval: false })),
      total,
      page: query.page ?? 1,
      pageSize: window.take,
    };
  }

  /**
   * The caller's OWN requests — `GET /hr/missions/me`.
   *
   * THE SUBJECT IS RESOLVED, NEVER SUPPLIED, as on `AttendanceService.listMine` and
   * `LeaveService.listMine`: every employee record of this tenant whose `userId` is
   * the actor's (a `findMany` — `Employee.userId` is non-unique by design), and the
   * read is constrained to those ids. Fail closed on a missing `userId` (403);
   * report `linked: false` on an unlinked account.
   */
  async listMine(
    actor: HrActor,
    query: {
      page?: number;
      pageSize?: number;
      status?: MissionRequestStatus;
      durationMode?: MissionDurationMode;
      from?: string;
      to?: string;
    }
  ) {
    if (!actor.userId) {
      throw new ForbiddenException(
        'Self-service missions require an authenticated account.'
      );
    }
    const linked = await this.employees.listByIdentityUserId(actor.tenantId, actor.userId);
    const window = sanitizePage(query.page, query.pageSize);
    if (linked.length === 0) {
      return {
        linked: false,
        employees: [],
        items: [],
        total: 0,
        page: query.page ?? 1,
        pageSize: window.take,
      };
    }
    const fromDate = query.from ? parseIsoDate(query.from) : null;
    const toDate = query.to ? parseIsoDate(query.to) : null;
    const [requests, total] = await this.missionRepo.listRequestPage(
      actor.tenantId,
      {
        employeeIds: linked.map((employee) => employee.id),
        status: query.status,
        durationMode: query.durationMode,
        ...(fromDate ? { from: fromDate } : {}),
        ...(toDate ? { to: toDate } : {}),
      },
      window
    );
    return {
      linked: true,
      employees: linked,
      items: requests.map((r) => this.serializeRequest(r, { includeApproval: false })),
      total,
      page: query.page ?? 1,
      pageSize: window.take,
    };
  }

  /**
   * The DIRECT REPORTS' requests — `GET /hr/missions/team`, gated on
   * `hr.mission.read.team`.
   *
   * THE SCOPE IS THE REPORTING LINE, resolved server-side exactly as `listMine` resolves the
   * identity link: the actor's own linked employee records become the manager side of
   * `listEmployeeIdsByManager`, and the page is constrained to the employees whose CURRENT
   * (open, ACTIVE) interval reports to one of them. A caller who manages nobody — an ordinary
   * EMPLOYEE holding the string included — gets an empty page rather than a refusal: "no
   * direct reports" is a state, and the page shape stays the register's own
   * `{ items, total, page, pageSize }`.
   */
  async listTeam(
    actor: HrActor,
    query: {
      page?: number;
      pageSize?: number;
      status?: MissionRequestStatus;
      durationMode?: MissionDurationMode;
      from?: string;
      to?: string;
    }
  ) {
    if (!actor.userId) {
      throw new ForbiddenException(
        'Team missions require an authenticated account.'
      );
    }
    const linked = await this.employees.listByIdentityUserId(actor.tenantId, actor.userId);
    const window = sanitizePage(query.page, query.pageSize);
    if (linked.length === 0) {
      return {
        linked: false,
        employees: [],
        items: [],
        total: 0,
        page: query.page ?? 1,
        pageSize: window.take,
      };
    }
    const reportIds = await this.employment.listEmployeeIdsByManager(
      actor.tenantId,
      linked.map((employee) => employee.id)
    );
    if (reportIds.length === 0) {
      return {
        hasDirectReports: false,
        linked: true,
        employees: linked,
        items: [],
        total: 0,
        page: query.page ?? 1,
        pageSize: window.take,
      };
    }
    const fromDate = query.from ? parseIsoDate(query.from) : null;
    const toDate = query.to ? parseIsoDate(query.to) : null;
    const [requests, total] = await this.missionRepo.listRequestPage(
      actor.tenantId,
      {
        employeeIds: reportIds,
        status: query.status,
        durationMode: query.durationMode,
        ...(fromDate ? { from: fromDate } : {}),
        ...(toDate ? { to: toDate } : {}),
      },
      window
    );
    return {
      linked: true,
      employees: linked,
      items: requests.map((r) => this.serializeRequest(r, { includeApproval: false })),
      hasDirectReports: true,
      total,
      page: query.page ?? 1,
      pageSize: window.take,
    };
  }

  async update(actor: HrActor, id: string, dto: UpdateMissionRequestDto) {
    const before = MissionService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, id),
      'Mission request not found.'
    );
    if (!isMissionRequestRestatable(before.status)) {
      throw new ConflictException(`A ${before.status} request cannot be restated.`);
    }

    let startDate: Date = before.startDate!;
    let endDate: Date = before.endDate!;
    if (dto.startDate !== undefined) {
      const parsed = parseIsoDate(dto.startDate);
      if (!parsed) throw new BadRequestException('Invalid startDate.');
      startDate = parsed;
    }
    if (dto.endDate !== undefined) {
      const parsed = parseIsoDate(dto.endDate);
      if (!parsed) throw new BadRequestException('Invalid endDate.');
      endDate = parsed;
    }

    let facts = {
      durationMode: before.durationMode,
      locationType: before.locationType,
      engagementType: before.engagementType,
    } as MissionFacts;
    let selections =
      before.optionSelections?.map((s) => ({
        optionGroupId: s.optionGroupId,
        missionOptionId: s.missionOptionId,
      })) ?? [];
    if (dto.selections && dto.selections.length > 0) {
      facts = await this.validateSelectionsAndFacts(actor.tenantId, dto.selections);
      selections = dto.selections;
    }

    const dateValidation = validateMissionDateTime({
      mode: facts.durationMode,
      startDate: toDayKey(startDate),
      endDate: toDayKey(endDate),
      startTime: dto.startTime ?? before.startTime ?? undefined,
      endTime: dto.endTime ?? before.endTime ?? undefined,
    });
    if (!dateValidation.ok) throw new BadRequestException(dateValidation.reason);

    const updated = await this.missionRepo.updateRequest(actor.tenantId, id, {
      durationMode: facts.durationMode,
      locationType: facts.locationType,
      engagementType: facts.engagementType,
      startDate: startDate as Date,
      endDate: endDate as Date,
      startTime: dto.startTime !== undefined ? (dto.startTime ?? null) : before.startTime,
      endTime: dto.endTime !== undefined ? (dto.endTime ?? null) : before.endTime,
      destination: dto.destination !== undefined ? (dto.destination ?? null) : before.destination,
      description: dto.description !== undefined ? (dto.description ?? null) : before.description,
    });

    if (dto.selections && dto.selections.length > 0) {
      await this.missionRepo.replaceOptionSelections(actor.tenantId, id, selections);
    }

    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.UPDATE,
      resource: HR_AUDIT_RESOURCE.MISSION,
      resourceId: updated.id,
      newValue: {
        status: updated.status,
        durationMode: updated.durationMode,
        locationType: updated.locationType,
      },
    });

    // `status` is INDEXED and a restatement can change the request's restatable state, so the
    // projection is refreshed FROM THE ROW that was just written (Phase HR-SEARCH-2).
    await this.search?.refresh(actor.tenantId, updated.id);

    return this.serializeRequest(updated, { includeApproval: false });
  }

  async cancel(actor: HrActor, id: string, dto: CancelMissionRequestDto) {
    const before = MissionService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, id),
      'Mission request not found.'
    );
    if (isTerminalMissionRequestStatus(before.status)) {
      throw new ConflictException(`A ${before.status} request cannot be cancelled.`);
    }

    // Resolve still-open approvers BEFORE the cancel lands — afterwards their
    // steps no longer describe who had this request queued.
    const live = await this.approvalRepo.findLiveInstance(actor.tenantId, id);
    const openApprovers = (live?.steps ?? [])
      .filter((s) => s.status === 'ACTIVE' || s.status === 'PENDING')
      .map((s) => s.resolvedApproverEmployeeId)
      .filter((eid): eid is string => typeof eid === 'string');

    const cancelled = await this.missionRepo.markCancelled(actor.tenantId, id, new Date());
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.CANCEL,
      resource: HR_AUDIT_RESOURCE.MISSION,
      resourceId: cancelled.id,
      newValue: { status: cancelled.status, reason: dto.reason },
    });
    const refreshed = MissionService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, id),
      'Mission request not found.'
    );
    // The cancellation reaches the requester (when the actor is someone else)
    // AND every approver whose queue still listed it.
    await this.fanout(actor, [before.employeeId, ...openApprovers], 'request.status_changed', {
      id: cancelled.id,
      kind: 'mission',
      status: cancelled.status,
    });
    // `status` is INDEXED and a withdrawal changes it (`→ CANCELLED`), so the projection is refreshed
    // from the row that was just written, after the trail and the fan-out (Phase HR-SEARCH-2).
    await this.search?.refresh(actor.tenantId, cancelled.id);

    return this.serializeRequest(refreshed, { includeApproval: false });
  }

  /**
   * Resolves employee ids to their linked Core logins and publishes one minimal
   * event frame to each — always the flow's own rows, always post-commit, and
   * never to the actor who just performed the change.
   *
   * The resolution itself lives in `recipientUserIds` because the durable
   * Notification-Centre path needs the SAME audience: one rule, so a live frame and
   * a stored row can never name different people.
   */
  private async fanout(
    actor: HrActor,
    employeeIds: string[],
    event: string,
    payload: unknown
  ) {
    if (!this.registry || employeeIds.length === 0) return;
    // The frame's audience is a refresh hint, so the actor — who just caused it — is
    // removed. The durable path keeps them: see `recipientUserIds`.
    const audience = (await this.recipientUserIds(actor, employeeIds)).filter(
      (userId) => userId !== actor.userId
    );
    if (audience.length > 0) this.registry.publishToUsers(audience, event, payload);
  }

  /**
   * Employee ids → the Core logins that should be told, resolved from the flow's OWN
   * rows under the actor's tenant (`Employee.userId`, never a client-supplied id).
   *
   * Deduplicated, and NOTHING ELSE: this answers "who do the declared recipients resolve
   * to", which is the question both delivery paths ask. The realtime frame additionally
   * removes the actor (below), because its audience is a refresh hint; the durable
   * notification does NOT, because a mission's own outcome can legitimately be addressed
   * to the person who performed the act — a policy auto-approval is announced to the
   * requester, who is also the submitter, and filtering them out would silently drop the
   * outcome the Notification Centre exists to deliver.
   *
   * A personnel record with no linked login contributes nobody rather than an invented
   * recipient — HR history outlives Core accounts (§16), and "no recipient" must stay a
   * no-op.
   */
  private async recipientUserIds(
    actor: HrActor,
    employeeIds: readonly string[]
  ): Promise<string[]> {
    const userIds = new Set<string>();
    for (const employeeId of new Set(employeeIds)) {
      const employee = await this.employees.findById(actor.tenantId, employeeId);
      if (employee?.userId) userIds.add(employee.userId);
    }
    return [...userIds];
  }

  /**
   * The durable half of a Mission announcement (Phase 7.24 F-724-03): ONE in-app
   * Notification-Centre row per recipient, created through the notification boundary.
   *
   * `employeeIds` is the SAME recipient list the transport payload publishes
   * (`recipientEmployeeIds`), so the direct path cannot quietly tell a different audience
   * than the contract names.
   *
   * Called only after the transition has committed — never inside the write — so a
   * rolled-back transition announces nothing, and a notification failure cannot fail a
   * committed act (the gateway reports and swallows it).
   */
  private async deliverMissionNotification(
    actor: HrActor,
    employeeIds: readonly string[],
    content: HrUserNotificationContent
  ): Promise<void> {
    await this.notifications.notifyUsers(
      actor,
      await this.recipientUserIds(actor, employeeIds),
      content
    );
  }

  // -------------------------------------------------------------------------
  // Submit / resubmit
  // -------------------------------------------------------------------------

  async submit(actor: HrActor, id: string) {
    const request = await this.requireRequestForSubmission(actor, id, 'DRAFT');
    return this.performSubmission(actor, request, 1, null);
  }

  async resubmit(actor: HrActor, id: string, dto: UpdateMissionRequestDto) {
    await this.requireRequestForSubmission(actor, id, 'CORRECTION_REQUIRED');
    await this.update(actor, id, dto);
    const request = MissionService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, id),
      'Mission request not found.'
    );
    const liveInstance = await this.approvalRepo.findLiveInstance(actor.tenantId, id);
    return this.performSubmission(
      actor,
      request,
      (request.submittedRevision ?? 0) + 1,
      liveInstance
    );
  }

  private async requireRequestForSubmission(
    actor: HrActor,
    id: string,
    expected: 'DRAFT' | 'CORRECTION_REQUIRED'
  ) {
    const request = MissionService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, id),
      'Mission request not found.'
    );
    if (request.status !== expected) {
      throw new ConflictException(
        `A ${request.status} request cannot be ${expected === 'DRAFT' ? 'submitted' : 'resubmitted'}.`
      );
    }
    return request;
  }

  private async performSubmission(
    actor: HrActor,
    request: NonNullable<Awaited<ReturnType<MissionRepository['findRequestById']>>>,
    submittedRevision: number,
    priorInstance: Awaited<ReturnType<MissionApprovalRepository['findLiveInstance']>> | null
  ) {
    const facts = await this.validateSelectionsAndFacts(
      actor.tenantId,
      (request.optionSelections ?? []).map((s) => ({
        optionGroupId: s.optionGroupId,
        missionOptionId: s.missionOptionId,
      }))
    );
    const dateValidation = validateMissionDateTime({
      mode: facts.durationMode,
      startDate: toDayKey(request.startDate),
      endDate: toDayKey(request.endDate),
      startTime: request.startTime ?? undefined,
      endTime: request.endTime ?? undefined,
    });
    if (!dateValidation.ok) throw new BadRequestException(dateValidation.reason);

    const decision = await this.policy.resolveDecision(actor, facts);
    const refresh = async () =>
      MissionService.throwIfNull(
        await this.missionRepo.findRequestById(actor.tenantId, request.id),
        'Mission request not found.'
      );

    if (decision.kind === 'AUTO_APPROVE') {
      const approvedAt = new Date();
      const submitOutbox = this.audit.buildOutboxPayload(actor, {
        action: HR_AUDIT_ACTION.SUBMIT,
        resource: HR_AUDIT_RESOURCE.MISSION,
        resourceId: request.id,
        newValue: { status: 'APPROVED', submittedRevision },
      });
      const approveOutbox = this.audit.buildOutboxPayload(actor, {
        action: HR_AUDIT_ACTION.APPROVE,
        resource: HR_AUDIT_RESOURCE.MISSION,
        resourceId: request.id,
        newValue: { status: 'APPROVED', ruleVersion: decision.versionLabel },
      });
      await this.missionRepo.submitAndAutoApprove(
        actor.tenantId,
        request.id,
        submittedRevision,
        approvedAt,
        [submitOutbox, approveOutbox],
      );
      const approved = await refresh();
      await this.notifications.notifyApproved(actor, approved.id, request.employeeId);
      // F-724-03: the durable Notification-Centre row for the same fact — created here,
      // after `submitAndAutoApprove` committed, so a failed write notifies nobody.
      await this.deliverMissionNotification(
        actor,
        [request.employeeId],
        missionNotificationContent('mission.approved', approved.id)
      );
      // THE SUBMISSION CHANGED AN INDEXED FIELD (`status` → `APPROVED`/`REJECTED`/`IN_APPROVAL`), so
      // the projection is refreshed from the AUTHORITATIVE row after the transition committed and
      // after the flow's own notifications (Phase HR-SEARCH-2).
      await this.search?.refresh(actor.tenantId, approved.id);

      return this.serializeRequest(approved, { includeApproval: true });
    }

    if (decision.kind === 'AUTO_REJECT') {
      const rejectedAt = new Date();
      const submitOutbox = this.audit.buildOutboxPayload(actor, {
        action: HR_AUDIT_ACTION.SUBMIT,
        resource: HR_AUDIT_RESOURCE.MISSION,
        resourceId: request.id,
        newValue: { status: 'REJECTED', submittedRevision },
      });
      const rejectOutbox = this.audit.buildOutboxPayload(actor, {
        action: HR_AUDIT_ACTION.REJECT,
        resource: HR_AUDIT_RESOURCE.MISSION,
        resourceId: request.id,
        newValue: {
          status: 'REJECTED',
          ruleVersion: decision.versionLabel,
          reasonCode: decision.reasonCode,
        },
      });
      await this.missionRepo.submitAndAutoReject(
        actor.tenantId,
        request.id,
        submittedRevision,
        rejectedAt,
        decision.reasonCode,
        [submitOutbox, rejectOutbox],
      );
      const rejected = await refresh();
      await this.notifications.notifyRejected(
        actor,
        rejected.id,
        request.employeeId,
        decision.reasonCode
      );
      // F-724-03: the same announcement as a durable row. The policy's reason code goes
      // in as the reason the transport payload already carries it.
      await this.deliverMissionNotification(
        actor,
        [request.employeeId],
        missionNotificationContent('mission.rejected', rejected.id, decision.reasonCode)
      );
      // The same indexed-field refresh as the auto-approve branch above, from the row that committed.
      await this.search?.refresh(actor.tenantId, rejected.id);

      return this.serializeRequest(rejected, { includeApproval: true });
    }

    if (decision.kind === 'REQUIRED_APPROVAL') {
      const definition = MissionService.throwIfNull(
        await this.approvalRepo.findDefinitionById(actor.tenantId, decision.approvalDefinitionId),
        'The approval definition selected by policy was not found.'
      );

      const sequenceNumber = priorInstance ? (priorInstance.sequenceNumber ?? 0) + 1 : 1;
      if (priorInstance) {
        await this.approvalRepo.supersedeInstance(actor.tenantId, priorInstance.id, new Date());
      }

      // Mark submitted first (non-transactional — the durable outbox is written
      // together with the IN_APPROVAL transition below).
      await this.missionRepo.markSubmitted(actor.tenantId, request.id, submittedRevision);

      const steps = await this.approvals.prepareInstanceSteps(
        actor.tenantId,
        definition,
        request.employeeId,
        { startDate: request.startDate, endDate: request.endDate }
      );

      const instance = MissionService.throwIfNull(
        await this.approvalRepo.openInstance({
          tenantId: actor.tenantId,
          missionRequestId: request.id,
          approvalDefinitionId: definition.id,
          submissionRevision: submittedRevision,
          routingMode: definition.routingMode,
          parallelCompletionMode: 'ALL_REQUIRED',
          selfApprovalMode: definition.selfApprovalMode,
          sequenceNumber,
          steps,
        }),
        'The approval instance was not created.'
      );

      const outbox = this.audit.buildOutboxPayload(actor, {
        action: priorInstance ? HR_AUDIT_ACTION.RESUBMIT : HR_AUDIT_ACTION.SUBMIT,
        resource: HR_AUDIT_RESOURCE.MISSION,
        resourceId: request.id,
        newValue: {
          status: 'IN_APPROVAL',
          submittedRevision,
          instanceId: instance.id,
          ruleVersion: decision.versionLabel,
        },
      });

      await this.missionRepo.markInApprovalDurable(actor.tenantId, request.id, outbox);
      const inApproval = await refresh();
      const approverIds = instance.steps
        .map((s) => s.resolvedApproverEmployeeId)
        .filter((id): id is string => id !== null);

      if (priorInstance) {
        await this.notifications.notifyResubmitted(
          actor,
          inApproval.id,
          request.employeeId,
          approverIds
        );
        // F-724-03: the durable row for the re-routed request — the same approver set the
        // transport payload names, created after the IN_APPROVAL transition committed.
        await this.deliverMissionNotification(
          actor,
          approverIds,
          missionNotificationContent('mission.resubmitted', inApproval.id)
        );
      } else {
        await this.notifications.notifySubmitted(
          actor,
          inApproval.id,
          request.employeeId,
          approverIds
        );
        // F-724-03: the durable row that puts the request in the approver's Notification
        // Centre as well as in their queue.
        await this.deliverMissionNotification(
          actor,
          approverIds,
          missionNotificationContent('mission.submitted', inApproval.id)
        );
      }
      // Post-commit fan-out: the newly routed approvers see the request enter
      // their queue without a refresh. Audience = the instance's own resolved
      // steps, minus the actor who submitted it.
      await this.fanout(actor, approverIds, 'request.created', {
        id: request.id,
        kind: 'mission',
        status: 'IN_APPROVAL',
      });
      // The routing transition wrote SUBMITTED then IN_APPROVAL; the projection follows the row that
      // committed, after the notifications and the live fan-out (Phase HR-SEARCH-2).
      await this.search?.refresh(actor.tenantId, inApproval.id);

      return this.serializeRequest(inApproval, { includeApproval: true });
    }

    throw new ConflictException('Mission policy did not produce a decision.');
  }

  // -------------------------------------------------------------------------
  // Reports
  // -------------------------------------------------------------------------

  async submitReport(actor: HrActor, requestId: string, dto: CreateMissionReportDto) {
    const request = MissionService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, requestId),
      'Mission request not found.'
    );
    if (request.status !== 'APPROVED') {
      throw new ConflictException('A report may only be submitted for an approved mission.');
    }
    const report = await this.missionRepo.createReport(actor.tenantId, {
      missionRequestId: requestId,
      employeeId: request.employeeId,
      content: dto.content,
    });
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.CREATE,
      resource: HR_AUDIT_RESOURCE.MISSION,
      resourceId: report.id,
      newValue: { missionRequestId: requestId },
    });
    return report;
  }

  async getReport(actor: HrActor, id: string) {
    const report = await this.missionRepo.findReportById(actor.tenantId, id);
    if (!report) throw new NotFoundException('Mission report not found.');
    return report;
  }

  // -------------------------------------------------------------------------
  // Option catalogue
  // -------------------------------------------------------------------------

  async listOptionGroups(
    actor: HrActor,
    query: { active?: boolean | string; page?: number; pageSize?: number }
  ) {
    const window = sanitizePage(query.page, query.pageSize);
    // THE REPOSITORY RETURNS A POSITIONAL TUPLE `[rows, count]`, and every OTHER list on this
    // service answers `{ items, total, page, pageSize }` — `list` above, and `LeaveService`'s
    // register before it. The tuple is destructured HERE rather than spread so the wire shape is
    // uniform: a caller that paged one list and then another must not have to switch shapes.
    const [items, total] = await this.missionRepo.listOptionGroupPage(
      actor.tenantId,
      { active: sanitizeActiveFilter(query.active) },
      window
    );
    return {
      items,
      total,
      // The SAME two expressions `list` uses, so the echoed page is the EFFECTIVE one after
      // `sanitizePage` clamped it — a request for `pageSize=100000` is answered with the real
      // `HR_MAX_PAGE_SIZE`, not with the number that was asked for.
      page: query.page ?? 1,
      pageSize: window.take,
    };
  }

  async getOptionGroup(actor: HrActor, id: string) {
    return MissionService.throwIfNull(
      await this.missionRepo.findOptionGroupById(actor.tenantId, id),
      'Option group not found.'
    );
  }

  async createOptionGroup(actor: HrActor, dto: CreateMissionOptionGroupDto) {
    const group = await this.missionRepo.createOptionGroup(actor.tenantId, {
      code: dto.code,
      label: dto.label,
      required: dto.required,
      sortOrder: dto.sortOrder,
    });
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.CREATE,
      resource: HR_AUDIT_RESOURCE.MISSION_OPTION,
      resourceId: group.id,
      newValue: { code: group.code, label: group.label, required: group.required },
    });
    return group;
  }

  async updateOptionGroup(actor: HrActor, id: string, dto: UpdateMissionOptionGroupDto) {
    const group = await this.missionRepo.updateOptionGroup(actor.tenantId, id, {
      label: dto.label,
      required: dto.required,
      sortOrder: dto.sortOrder,
      active: dto.active,
    });
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.UPDATE,
      resource: HR_AUDIT_RESOURCE.MISSION_OPTION,
      resourceId: group.id,
      newValue: { code: group.code, label: group.label, active: group.active },
    });
    return group;
  }

  async createOption(actor: HrActor, optionGroupId: string, dto: CreateMissionOptionDto) {
    await this.getOptionGroup(actor, optionGroupId);
    const option = await this.missionRepo.createOption(actor.tenantId, optionGroupId, {
      code: dto.code,
      label: dto.label,
      active: dto.active,
      sortOrder: dto.sortOrder,
    });
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.CREATE,
      resource: HR_AUDIT_RESOURCE.MISSION_OPTION,
      resourceId: option.id,
      newValue: { code: option.code, label: option.label, groupId: optionGroupId },
    });
    return option;
  }

  async updateOption(actor: HrActor, id: string, dto: UpdateMissionOptionDto) {
    const option = await this.missionRepo.updateOption(actor.tenantId, id, {
      label: dto.label,
      active: dto.active,
      sortOrder: dto.sortOrder,
    });
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.UPDATE,
      resource: HR_AUDIT_RESOURCE.MISSION_OPTION,
      resourceId: option.id,
      newValue: { code: option.code, label: option.label, active: option.active },
    });
    return option;
  }

  // -------------------------------------------------------------------------
  // Approval definition configuration
  // -------------------------------------------------------------------------

  async listApprovalDefinitions(
    actor: HrActor,
    query: { status?: 'ACTIVE' | 'INACTIVE' | 'DRAFT'; page?: number; pageSize?: number }
  ) {
    const window = sanitizePage(query.page, query.pageSize);
    // The same `[rows, count]` -> `{ items, total, page, pageSize }` normalization `list` and
    // `listOptionGroups` perform, for the same reason: one wire shape for every Mission list.
    const [items, total] = await this.approvalRepo.listDefinitionPage(
      actor.tenantId,
      { status: query.status },
      window
    );
    return {
      items,
      total,
      page: query.page ?? 1,
      pageSize: window.take,
    };
  }

  async getApprovalDefinition(actor: HrActor, id: string) {
    return MissionService.throwIfNull(
      await this.approvalRepo.findDefinitionById(actor.tenantId, id),
      'Approval definition not found.'
    );
  }

  async createApprovalDefinition(actor: HrActor, dto: CreateMissionApprovalDefinitionDto) {
    const definition = await this.approvalRepo.createDefinition(actor.tenantId, {
      name: dto.name,
      routingMode: dto.routingMode,
      parallelCompletionMode: 'ALL_REQUIRED',
      selfApprovalMode: dto.selfApprovalMode,
      steps: dto.steps.map((s) => ({
        order: s.order,
        name: s.name,
        approverEmployeeId: s.approverEmployeeId ?? null,
        approverRole: s.approverRole ?? null,
        required: s.required ?? true,
      })),
    });
    if (!definition) throw new ConflictException('Approval definition could not be created.');
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.CREATE,
      resource: HR_AUDIT_RESOURCE.MISSION_APPROVAL_DEFINITION,
      resourceId: definition.id,
      newValue: { name: definition.name, routingMode: definition.routingMode },
    });
    return definition;
  }

  async updateApprovalDefinition(
    actor: HrActor,
    id: string,
    dto: UpdateMissionApprovalDefinitionDto
  ) {
    const definition = await this.approvalRepo.updateDefinition(actor.tenantId, id, {
      name: dto.name,
      routingMode: dto.routingMode,
      selfApprovalMode: dto.selfApprovalMode,
      status: dto.status,
    });
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.UPDATE,
      resource: HR_AUDIT_RESOURCE.MISSION_APPROVAL_DEFINITION,
      resourceId: definition.id,
      newValue: { name: definition.name, status: definition.status },
    });
    return definition;
  }

  async replaceApprovalDefinitionSteps(
    actor: HrActor,
    id: string,
    steps: CreateMissionApprovalDefinitionDto['steps']
  ) {
    const definition = await this.getApprovalDefinition(actor, id);
    await this.approvalRepo.replaceDefinitionSteps(
      actor.tenantId,
      id,
      steps.map((s) => ({
        order: s.order,
        name: s.name,
        approverEmployeeId: s.approverEmployeeId ?? null,
        approverRole: s.approverRole ?? null,
        required: s.required ?? true,
      }))
    );
    await this.audit.record(actor, {
      action: HR_AUDIT_ACTION.UPDATE,
      resource: HR_AUDIT_RESOURCE.MISSION_APPROVAL_DEFINITION,
      resourceId: definition.id,
      newValue: { stepCount: steps.length },
    });
    return this.getApprovalDefinition(actor, id);
  }

  // -------------------------------------------------------------------------
  // Serialization
  // -------------------------------------------------------------------------

  private serializeRequest(
    request: Awaited<ReturnType<MissionRepository['findRequestById']>>,
    opts: { includeApproval?: boolean }
  ) {
    if (!request) throw new NotFoundException('Mission request not found.');
    const latest = (request.approvalInstances ?? [])[0] ?? null;
    return {
      id: request.id,
      status: request.status,
      submittedRevision: request.submittedRevision,
      employee: request.employee
        ? { id: request.employee.id, employeeCode: request.employee.employeeCode }
        : null,
      durationMode: request.durationMode,
      locationType: request.locationType,
      engagementType: request.engagementType,
      startDate: toDayKey(request.startDate),
      endDate: toDayKey(request.endDate),
      startTime: request.startTime,
      endTime: request.endTime,
      destination: request.destination,
      description: request.description,
      // THE TWO DECISION REASONS THE REQUEST ITSELF CARRIES. They are scalar columns the repository
      // already returns (`findRequestById` uses `include`, never a narrower `select`), and the
      // correction and reject flows write them — but the serializer previously dropped them, so an
      // employee looking at a `CORRECTION_REQUIRED` request could not learn WHY it came back
      // without holding `hr.mission.approve` and reading the approval steps. That put the only
      // explanation of a refusal behind a DIFFERENT permission than the one that may act on it.
      //
      // `null` means "no decision of that kind was recorded", and it stays `null`: no fallback
      // sentence, no copy of the other field, no derivation. A reason is a statement a PERSON made
      // and only the row's own column may supply it.
      correctionReason: request.correctionReason,
      rejectionReason: request.rejectionReason,
      selections: (request.optionSelections ?? []).map((s) => ({
        optionGroupId: s.optionGroupId,
        missionOptionId: s.missionOptionId,
      })),
      approval: opts.includeApproval
        ? latest
          ? {
              id: latest.id,
              status: latest.status,
              routingMode: latest.routingMode,
            }
          : null
        : undefined,
      createdAt: request.createdAt.toISOString(),
      updatedAt: request.updatedAt.toISOString(),
    };
  }
}
