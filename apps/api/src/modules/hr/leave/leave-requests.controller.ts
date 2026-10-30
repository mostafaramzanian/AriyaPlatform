import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest, Response as ExResponse } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { UploadedFile, UseInterceptors, BadRequestException, Res } from '@nestjs/common';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import {
  RequiresFeature,
  RequiresModule,
} from '../../../platform/entitlement/entitlement.contract';
import { HR_FEATURE, HR_MODULE_ID } from '../hr.constants';
import { LeaveService } from './leave.service';
import { LeaveApprovalService } from './leave-approval.service';
import { resolveHrActor } from '../hr-actor';
import {
  CancelLeaveRequestDto,
  CreateLeaveRequestDto,
  CreateMyLeaveRequestDto,
  ListLeaveRequestsQueryDto,
  ListMyLeaveRequestsQueryDto,
  UpdateLeaveRequestDto,
} from '../dto/leave.dto';
import { ApproveLeaveRequestDto, RejectLeaveRequestDto } from '../dto/leave-approval.dto';

/**
 * Phase 51-HR-3A: the leave REQUEST HTTP surface — `/hr/leave-requests`.
 *
 * TWO PERMISSIONS: `hr.leave.read` on every GET and `hr.leave.manage` on every write, the same
 * split as employees, organization, positions and attendance, for the same reason.
 *
 * THE DECISION ROUTES ARRIVED WITH THE RULE THAT MAKES THEM ANSWERABLE (Phase 54-E). This file
 * used to state, correctly, that there was no approve or reject route: deciding a request needs
 * "who is entitled to decide THIS one?", and no authoritative approval rule existed. Phase 54-E
 * supplies it — `LeaveApprovalDefinition`/`LeaveApprovalStepDefinition` configure the flow, the
 * router snapshots it into `LeaveApprovalInstance`/`LeaveApprovalStepInstance`, and
 * `resolvedApproverEmployeeId` is the answer to the question this header said was unanswerable. The
 * routes are added here rather than in a second controller because the URL is the same resource:
 * `/hr/leave-requests/:id` is what is being decided, and splitting the surface would make two
 * controllers claim one aggregate.
 *
 * THEY ARE GATED BY `hr.leave.approve`, NOT `hr.leave.manage`, and that is a THIRD permission rather
 * than a reuse. Managing a request is acting on WHAT WAS ASKED FOR; approving is acting on the
 * FLOW, as a different person, under a rule somebody else configured. Collapsing them would grant
 * every operator who may correct a typo the authority to decide the request, which is the
 * separation §25 exists to keep — and `hr.leave.approve` is seeded precisely so that a tenant can
 * grant one and not the other.
 *
 * THE GUARD ANSWERS "MAY THIS ACTOR APPROVE LEAVE AT ALL"; the service answers "MAY THIS ACTOR
 * APPROVE THIS STEP" (§25.2), by comparing the actor to the step's resolved approver. The controller
 * can do no more than the first, because a guard sees a route and never a step — so the weaker
 * question is asked here and the stronger one in `LeaveApprovalService`.
 *
 * THERE IS NO DELETE ROUTE EITHER. A request is a record of what somebody asked for: one that
 * should not stand is WITHDRAWN (which stamps `cancelled_at` and is audited with a reason),
 * never removed — which is what keeps the trail of the withdrawal itself intact (§10).
 *
 * THE SELF-SERVICE ROUTES ARE `GET /hr/leave-requests/me` and `GET
 * /hr/leave-requests/me/balance`, gated on `hr.leave.read.self` — a DIFFERENT permission
 * from the register's `hr.leave.read`. The subject is resolved server-side: the service
 * resolves EVERY employee record of this tenant whose `userId` is the actor's
 * (`findMany`, because `Employee.userId` is non-unique by design) and constrains every
 * read to those ids. `Employee.userId` remains optional and non-unique — the link is
 * still not authoritative enough to WRITE as somebody, only to READ the rows already
 * attributed to one's own records.
 *
 * ROUTE ORDER: literal segments are declared before the parameterised `:id` routes so a literal
 * can never be shadowed, matching `AttendanceController` and `EmployeesController`.
 *
 * THE ACTOR IS ALWAYS SERVER-DERIVED. `resolveHrActor(req)` reads the tenant from
 * `RequestContextService` and throws 403 when the request is not tenant-resolved; no route
 * accepts a `tenantId`, and the global `ValidationPipe` (`whitelist` +
 * `forbidNonWhitelisted`) rejects an attempt to send one.
 */
// Phase 54-C (D14, §43.6): TWO declarations, and the module one is not redundant. A feature is
// only ever reachable BEHIND its module (§43.9), and gate 3 of §43.10 requires every HR
// controller to state the module it needs on its own surface — so `@RequiresModule` is declared
// here as well as `@RequiresFeature`, and the two agree by construction because both name
// `HR_MODULE_ID`. The guard merges them into one question (module, then feature) and refuses
// with a frozen §43.2 code; HR never learns the answer itself.
@Controller('hr/leave-requests')
@RequiresModule(HR_MODULE_ID)
@RequiresFeature(HR_MODULE_ID, HR_FEATURE.LEAVE)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class LeaveRequestsController {
  constructor(
    private readonly leave: LeaveService,
    private readonly approvals: LeaveApprovalService
  ) {}

  // -- Reads ----------------------------------------------------------------

  @Get()
  @Roles(Permissions.HR_LEAVE_READ)
  async list(@Request() req: ExRequest, @Query() query: ListLeaveRequestsQueryDto) {
    return this.leave.list(resolveHrActor(req), query);
  }

  /**
   * The personal leave page, before `:id` — the literal segment wins.
   *
   * `me` answers for the CALLER ONLY, gated on `hr.leave.read.self` — NOT
   * `hr.leave.read`, so a staff account reads its own requests without holding the
   * register. The service resolves the linked employee records from the actor; the
   * self query DTO has no identity field, so a planted `employeeId`/`tenantId` is a
   * 400, not a wider page.
   */
  @Get('me')
  @Roles(Permissions.HR_LEAVE_READ_SELF)
  async listMine(
    @Request() req: ExRequest,
    @Query() query: ListMyLeaveRequestsQueryDto
  ) {
    return this.leave.listMine(resolveHrActor(req), query);
  }

  /**
   * The caller's OWN submission — `POST /hr/leave-requests/me`, gated on
   * `hr.leave.read.self` like its sibling reads: asking for leave IS the self-service
   * act the read entitlements describe, and routing the new request to the requester's
   * direct manager happens inside `create` exactly as it does for an operator's entry.
   * The DTO has no identity field, so a planted `employeeId` is a 400, not a request
   * written under somebody else's name.
   */
  @Post('me')
  @Roles(Permissions.HR_LEAVE_READ_SELF)
  async createMine(@Request() req: ExRequest, @Body() dto: CreateMyLeaveRequestDto) {
    return this.leave.createMine(resolveHrActor(req), dto);
  }

  /** Attaches the ONE optional evidence file to the caller's own request —
   *  `POST /hr/leave-requests/:id/attachment`, gated on `hr.leave.read.self` like
   *  the sibling writes: the service verifies the request belongs to a linked
   *  employee of the actor, so a foreign id is a 404, not a wider write. */
  @Post(':id/attachment')
  @Roles(Permissions.HR_LEAVE_READ_SELF)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  async uploadMineAttachment(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer }
  ) {
    if (!file) throw new BadRequestException('A file is required.');
    return this.leave.uploadMineAttachment(resolveHrActor(req), id, file);
  }

  /** The attachment bytes — `GET /hr/leave-requests/:id/attachment`. The request's
   *  READ grants apply (self / team / approve / register): the approver the file is
   *  FOR holds `hr.leave.approve`, the requester holds `read.self`, HR holds `read`. */
  @Get(':id/attachment')
  @Roles(Permissions.HR_LEAVE_READ_SELF, Permissions.HR_LEAVE_READ_TEAM, Permissions.HR_LEAVE_READ, Permissions.HR_LEAVE_APPROVE)
  async getAttachment(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Res() res: ExResponse
  ) {
    const attachment = await this.leave.getAttachment(resolveHrActor(req), id);
    res.setHeader('Content-Type', attachment.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(attachment.fileName)}"`);
    res.end(attachment.content);
  }

  /**
   * The caller's own entitlement position per leave type — computed from the
   * governing policy limits through the same runtime engine a submission is judged
   * by. `me/balance` is declared before `:id` for the same reason `me` is.
   */
  @Get('me/balance')
  @Roles(Permissions.HR_LEAVE_READ_SELF)
  async balanceMine(@Request() req: ExRequest) {
    return this.leave.balanceMine(resolveHrActor(req));
  }

  /**
   * The steps waiting on the CALLER — `GET /hr/leave-requests/approvals/pending`, gated on
   * `hr.leave.approve` because its whole content is "what am I entitled to decide".
   *
   * Declared before `@Get(':id')` on the same literal-before-parameter rule `me` follows, even
   * though the two segments cannot be swallowed by one `:id` — an order-dependent route is a
   * landmine the next edit should not have to rediscover.
   *
   * The subject is resolved server-side and is the UNION of every personnel record linked to
   * the login: `Employee.userId` is non-unique by design, so a single-record lookup would
   * silently drop steps waiting on the actor's other record. An unlinked account answers `[]`
   * rather than 403 — not being an approver is a state, not an error.
   */
  @Get('approvals/pending')
  @Roles(Permissions.HR_LEAVE_APPROVE)
  async listPendingApprovals(@Request() req: ExRequest) {
    return this.approvals.listMyQueue(resolveHrActor(req));
  }

  /**
   * The DIRECT REPORTS' requests — `GET /hr/leave-requests/team`, gated on
   * `hr.leave.read.team`.
   *
   * The scope is the reporting line, resolved server-side: the actor's own linked employee
   * records become the manager side of the active employment edges, and the page is
   * constrained to THEIR direct reports — never to a caller-supplied `employeeId`. A caller
   * who manages nobody gets an empty page rather than a refusal, and a non-manager EMPLOYEE
   * holding the string still reads nothing they should not.
   */
  @Get('team')
  @Roles(Permissions.HR_LEAVE_READ_TEAM)
  async listTeam(
    @Request() req: ExRequest,
    @Query() query: ListLeaveRequestsQueryDto
  ) {
    return this.leave.listTeam(resolveHrActor(req), query);
  }

  @Get(':id')
  @Roles(Permissions.HR_LEAVE_READ)
  async getOne(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string
  ) {
    return this.leave.getOne(resolveHrActor(req), id);
  }

  // -- Writes ---------------------------------------------------------------

  /**
   * Submits a request. 201 with the row as it was STORED: `status` and `cancelledAt` come back
   * from the database rather than from the body, because neither is a caller's to choose.
   */
  @Post()
  @HttpCode(201)
  @Roles(Permissions.HR_LEAVE_MANAGE)
  async create(@Request() req: ExRequest, @Body() dto: CreateLeaveRequestDto) {
    return this.leave.create(resolveHrActor(req), dto);
  }

  /**
   * Withdraws a pending request. 200 rather than 201 because nothing is created: the call
   * moves the row it addresses from `PENDING` to `CANCELLED`, and the response is that row.
   * A second attempt is a 409 — `CANCELLED` is terminal, so a second withdrawal instant can
   * never overwrite the first.
   */
  @Post(':id/cancel')
  @HttpCode(200)
  @Roles(Permissions.HR_LEAVE_MANAGE)
  async cancel(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: CancelLeaveRequestDto
  ) {
    return this.leave.cancel(resolveHrActor(req), id, dto);
  }

  /**
   * Restates a pending request's own content. 200 — the request already existed, and what
   * changes is the row it stands for.
   */
  @Patch(':id')
  @HttpCode(200)
  @Roles(Permissions.HR_LEAVE_MANAGE)
  async update(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateLeaveRequestDto
  ) {
    return this.leave.update(resolveHrActor(req), id, dto);
  }

  // -- Approvals — the flow, and the decision (§18) -------------------------

  /**
   * The request's CURRENT flow — the instance, its steps in `order`, and the rule version the
   * decisions are made under.
   *
   * `hr.leave.read` rather than `hr.leave.approve`: SEEING which step is waiting is the same
   * authority as seeing the request, and the approver who may decide it already has both. A flow
   * read gated by the approval permission would make a request's progress invisible to the operator
   * who must answer "why is this stuck?".
   *
   * A request with NO live flow answers `null` rather than a 404 (§18.5) — an ungoverned request is
   * a legitimate state, not a missing one.
   */
  @Get(':id/approval')
  @Roles(Permissions.HR_LEAVE_READ)
  async getApprovalFlow(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string
  ) {
    return this.approvals.getLiveFlow(resolveHrActor(req), id);
  }

  /**
   * Approves the step that is currently `ACTIVE`. 200 rather than 201: nothing is created, and the
   * response states what the decision did to the request, the flow and the step.
   *
   * The decided step is READ from the live flow and never named here (see `ApproveLeaveRequestDto`),
   * which is what stops a later step being decided out of turn.
   */
  @Post(':id/approve')
  @HttpCode(200)
  @Roles(Permissions.HR_LEAVE_APPROVE)
  async approve(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: ApproveLeaveRequestDto
  ) {
    return this.approvals.approve(resolveHrActor(req), id, dto.reason);
  }

  /**
   * Rejects the step that is currently `ACTIVE`, which ENDS the flow wherever it stands. 200, for
   * the same reason as above: the act moves rows that already exist.
   *
   * A SEPARATE ROUTE FROM `approve`, not a flag on it, because the decision is what the permission
   * gates — see the DTO header. It is also what the audit trail names (§49), so `approve` and
   * `reject` are queryable apart.
   */
  @Post(':id/reject')
  @HttpCode(200)
  @Roles(Permissions.HR_LEAVE_APPROVE)
  async reject(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: RejectLeaveRequestDto
  ) {
    return this.approvals.reject(resolveHrActor(req), id, dto.reason);
  }
}
