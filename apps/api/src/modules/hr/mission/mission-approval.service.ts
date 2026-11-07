import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CONNECTION_REGISTRY, ConnectionRegistryPort } from '../../../messaging/connection-registry';
import { MissionApprovalRepository } from './mission-approval.repository';
import { LeaveApprovalRepository } from '../leave/leave-approval.repository';
import { MissionRepository } from './mission.repository';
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
import { HR_AUDIT_ACTION, HR_AUDIT_RESOURCE } from '../hr.constants';
import {
  resolveMissionApprovalDecisionability,
  resolveSequentialRouting,
  resolveParallelOutcome,
  isDecidableMissionApprovalStepStatus,
} from '../domain/mission-approval';
import type {
  MissionApprovalStepDecision,
  MissionStepState,
  MissionRequestStatus,
  MissionApprovalInstanceStatus,
} from '../domain/mission-approval';
type MissionApprovalDefinitionWithSteps = NonNullable<
  Awaited<ReturnType<MissionApprovalRepository['findDefinitionById']>>
>;

@Injectable()
export class MissionApprovalService {
  constructor(
    private readonly approvalRepo: MissionApprovalRepository,
    private readonly leaveApprovals: LeaveApprovalRepository,
    private readonly missionRepo: MissionRepository,
    private readonly employees: EmployeeRepository,
    private readonly employment: EmploymentRepository,
    private readonly audit: HrAuditGateway,
    private readonly notifications: HrNotificationGateway,
    /** Live fan-out; optional so the service still resolves where no registry is bound. */
    @Optional() @Inject(CONNECTION_REGISTRY) private readonly registry?: ConnectionRegistryPort,
    /**
     * THE PLATFORM SEARCH PROJECTION (Phase HR-SEARCH-2), refreshed after a committed DECISION.
     *
     * A decision is the write that moves the largest share of this source's indexed state: it changes
     * `status` (`IN_APPROVAL` → `APPROVED` / `REJECTED` / `CORRECTION_REQUIRED`) and therefore the text
     * the shared index matches. Optional, like the fan-out above, and refreshed through the
     * `MissionSearchSourceService` rather than by touching the platform index here — this service
     * never learns what a search document is.
     */
    @Optional() private readonly search?: MissionSearchSourceService
  ) {}

  private static throwIfNull<T>(value: T | null, message: string): T {
    if (value === null) throw new NotFoundException(message);
    return value;
  }

  private async resolveActorEmployee(actor: HrActor) {
    if (!actor.userId) {
      throw new ForbiddenException('No identity is resolved for this request.');
    }
    const employee = await this.employees.findByIdentityUserId(actor.tenantId, actor.userId);
    if (!employee) throw new ForbiddenException('No employee record is linked to this identity.');
    return employee;
  }

  private toStepStates(
    steps: readonly { order: number; status: string; required?: boolean }[]
  ): MissionStepState[] {
    return steps.map((s) => ({
      order: s.order,
      status: s.status as MissionStepState['status'],
      required: s.required ?? true,
    }));
  }

  /**
   * Resolve the concrete approver for each definition step. Primary approver is the
   * configured employee; if an active Leave substitution covers the mission period,
   * the substitute acts instead. No fallback and no invented role resolver.
   */
  async prepareInstanceSteps(
    tenantId: string,
    definition: MissionApprovalDefinitionWithSteps,
    requesterEmployeeId: string,
    range: { startDate: Date; endDate: Date }
  ) {
    const primaryIds = definition.steps
      .map((s) => s.approverEmployeeId)
      .filter((id): id is string => id !== null && id !== undefined);

    const substitutions: { primaryEmployeeId: string; id: string; substituteEmployeeId: string }[] =
      primaryIds.length > 0
        ? await this.leaveApprovals.listEffectiveSubstitutions(tenantId, primaryIds, range)
        : [];
    const substituteByPrimary = new Map<string, { id: string; substituteEmployeeId: string }>();
    for (const sub of substitutions) {
      if (!substituteByPrimary.has(sub.primaryEmployeeId)) {
        substituteByPrimary.set(sub.primaryEmployeeId, {
          id: sub.id,
          substituteEmployeeId: sub.substituteEmployeeId,
        });
      }
    }

    // DIRECT_MANAGER is the ONE role this method resolves, and it is resolved HERE rather than
    // in the caller because "who is the requester's manager" is a routing fact the step must
    // carry, not a policy question. `findDirectManagerId` is fail-closed (no open interval, no
    // manager on it, or the edge pointing at the requester all answer `null`), and `null` is a
    // CONFLICT — not a `NO_RESOLUTION` step: a mission submitted into an unroutable state would
    // sit in `IN_APPROVAL` forever with nobody able to decide it, which is a worse failure than
    // refusing the submission while it is still correctable.
    const managerId = definition.steps.some(
      (s) =>
        (!s.approverEmployeeId || s.approverEmployeeId.length === 0) &&
        s.approverRole === 'DIRECT_MANAGER'
    )
      ? await this.employment.findDirectManagerId(tenantId, requesterEmployeeId)
      : undefined;

    return definition.steps.map((step) => {
      if (step.approverRole && (!step.approverEmployeeId || step.approverEmployeeId.length === 0)) {
        if (step.approverRole !== 'DIRECT_MANAGER') {
          throw new ConflictException(
            'Role-based approver resolution is not available for Mission; the step must name a concrete approverEmployeeId.'
          );
        }
        if (!managerId) {
          throw new ConflictException(
            'The requester has no direct manager on their current employment record, so the mission cannot be routed for approval.'
          );
        }
        return {
          approvalStepDefinitionId: step.id,
          order: step.order,
          resolvedApproverEmployeeId: managerId,
          resolutionReason: 'PRIMARY' as const,
          resolutionSignal: null,
        };
      }

      if (!step.approverEmployeeId || step.approverEmployeeId.length === 0) {
        return {
          approvalStepDefinitionId: step.id,
          order: step.order,
          resolvedApproverEmployeeId: null,
          resolutionReason: 'NO_RESOLUTION' as const,
          resolutionSignal: null,
        };
      }

      const substitute = substituteByPrimary.get(step.approverEmployeeId);
      if (substitute) {
        return {
          approvalStepDefinitionId: step.id,
          order: step.order,
          resolvedApproverEmployeeId: substitute.substituteEmployeeId,
          resolutionReason: 'SUBSTITUTE' as const,
          resolutionSignal: substitute.id,
        };
      }

      return {
        approvalStepDefinitionId: step.id,
        order: step.order,
        resolvedApproverEmployeeId: step.approverEmployeeId,
        resolutionReason: 'PRIMARY' as const,
        resolutionSignal: null,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Queue / detail
  // -------------------------------------------------------------------------

  async listPendingApprovals(actor: HrActor) {
    // EVERY personnel record linked to the login, not one: `Employee.userId` is non-unique by
    // design (`listByIdentityUserId`), so the queue is the UNION over all linked ids — picking
    // a single record would silently drop steps waiting on the actor's other record.
    if (!actor.userId) {
      throw new ForbiddenException('No identity is resolved for this request.');
    }
    const linked = await this.employees.listByIdentityUserId(actor.tenantId, actor.userId);
    if (linked.length === 0) {
      throw new ForbiddenException('No employee record is linked to this identity.');
    }
    const stepRowsNested = await Promise.all(
      linked.map((employee) =>
        this.approvalRepo.listActiveStepsForApprover(actor.tenantId, employee.id)
      )
    );
    const stepRows = stepRowsNested.flat();
    const requestIds = [
      ...new Set(
        stepRows.map((s: { instance: { missionRequestId: string } }) => s.instance.missionRequestId)
      ),
    ];
    const requests = await Promise.all(
      requestIds.map((id) => this.missionRepo.findRequestById(actor.tenantId, id))
    );
    return requests
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .map((r) => this.serializeRequest(r));
  }

  async getApprovalDetail(actor: HrActor, requestId: string) {
    const request = MissionApprovalService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, requestId),
      'Mission request not found.'
    );
    const actorEmployee = await this.resolveActorEmployee(actor);
    const instance = await this.approvalRepo.findLiveInstance(actor.tenantId, requestId);
    if (!instance) return { request: this.serializeRequest(request), instance: null };

    const activeSteps = instance.steps.filter((s) => s.status === 'ACTIVE');
    const canDecideAny = activeSteps.some((s) =>
      this.isDecider(
        actorEmployee.id,
        s.resolvedApproverEmployeeId,
        request.employeeId,
        instance.selfApprovalMode
      )
    );
    return {
      request: this.serializeRequest(request),
      instance: {
        id: instance.id,
        status: instance.status,
        routingMode: instance.routingMode,
        sequenceNumber: instance.sequenceNumber,
        submissionRevision: instance.submissionRevision,
        canDecide: canDecideAny,
        steps: instance.steps.map((s) => ({
          order: s.order,
          status: s.status,
          decision: s.decision,
          decisionReason: s.decisionReason,
          decidedByEmployeeId: s.decidedByEmployeeId,
          resolvedApproverEmployeeId: s.resolvedApproverEmployeeId,
          resolutionReason: s.resolutionReason,
          decidableByActor: this.isDecider(
            actorEmployee.id,
            s.resolvedApproverEmployeeId,
            request.employeeId,
            instance.selfApprovalMode
          ),
        })),
      },
    };
  }

  private isDecider(
    deciderEmployeeId: string,
    resolvedApproverEmployeeId: string | null,
    requesterEmployeeId: string,
    selfApprovalMode: 'NOT_ALLOWED' | 'ALLOWED'
  ): boolean {
    const result = resolveMissionApprovalDecisionability({
      deciderEmployeeId,
      resolvedApproverEmployeeId,
      requesterEmployeeId,
      selfApprovalMode,
    });
    return result.decidableByActor;
  }

  private serializeRequest(request: Awaited<ReturnType<MissionRepository['findRequestById']>>) {
    if (!request) throw new NotFoundException('Mission request not found.');
    const toDay = (d: Date) =>
      new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
        .toISOString()
        .slice(0, 10);
    return {
      id: request.id,
      status: request.status,
      employeeId: request.employeeId,
      durationMode: request.durationMode,
      locationType: request.locationType,
      engagementType: request.engagementType,
      startDate: toDay(request.startDate),
      endDate: toDay(request.endDate),
      startTime: request.startTime,
      endTime: request.endTime,
      destination: request.destination,
      description: request.description,
      createdAt: request.createdAt.toISOString(),
      updatedAt: request.updatedAt.toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // Decisions
  // -------------------------------------------------------------------------

  async approve(actor: HrActor, requestId: string, reason: string | null) {
    return this.decide(actor, requestId, 'APPROVED', reason ?? null);
  }

  async reject(actor: HrActor, requestId: string, reason: string) {
    if (!reason || reason.trim().length === 0)
      throw new ConflictException('Rejection reason is required.');
    return this.decide(actor, requestId, 'REJECTED', reason);
  }

  async requestCorrection(actor: HrActor, requestId: string, reason: string) {
    if (!reason || reason.trim().length === 0)
      throw new ConflictException('Correction reason is required.');
    return this.decide(actor, requestId, 'CORRECTION_REQUIRED', reason);
  }

  /**
   * Employee ids → the Core logins that should be told, resolved from the flow's OWN rows
   * under the actor's tenant (`Employee.userId`, never a client-supplied id).
   *
   * Deduplicated, and NOTHING ELSE: this answers "who do the declared recipients resolve
   * to". The `request.status_changed` frame below additionally removes the actor because
   * its audience is a refresh hint; the durable notification does not, because a decision
   * outcome can legitimately be addressed to the person who performed the act (a policy
   * auto-approval is announced to the requester, who is also the submitter), and filtering
   * them out would silently drop the outcome the Notification Centre exists to deliver.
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
   * The durable half of a Mission decision (Phase 7.24 F-724-03): ONE in-app
   * Notification-Centre row per recipient, through the notification boundary.
   *
   * `employeeIds` is the SAME recipient list the transport payload publishes, so the
   * direct path cannot quietly tell a different audience than the contract names.
   *
   * Called from the decision paths only AFTER `recordDecision` committed and the request
   * was re-read — never inside the write — so a refused or failed decision announces
   * nothing, and an absent notification cannot fail a decision that already stands.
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

  private async decide(
    actor: HrActor,
    requestId: string,
    decision: MissionApprovalStepDecision,
    reason: string | null
  ) {
    const request = MissionApprovalService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, requestId),
      'Mission request not found.'
    );
    if (request.status !== 'IN_APPROVAL') {
      throw new ConflictException(`A ${request.status} request is not in approval.`);
    }

    const instance = await this.approvalRepo.findLiveInstance(actor.tenantId, requestId);
    if (!instance || !instance.steps.some((s) => s.status === 'ACTIVE')) {
      throw new ConflictException('No active approval step is currently decisionable.');
    }

    const actorEmployee = await this.resolveActorEmployee(actor);
    const activeSteps = instance.steps.filter((s) =>
      isDecidableMissionApprovalStepStatus(s.status)
    );
    const eligibleStep = activeSteps.find((s) =>
      this.isDecider(
        actorEmployee.id,
        s.resolvedApproverEmployeeId,
        request.employeeId,
        instance.selfApprovalMode
      )
    );
    if (!eligibleStep) {
      throw new ForbiddenException(
        'You are not the resolved approver of any currently active step.'
      );
    }

    const stepStates = this.toStepStates(instance.steps);
    const pendingDisposition =
      decision === 'REJECTED' ? 'SKIP' : decision === 'CORRECTION_REQUIRED' ? 'CANCEL' : null;

    let requestStatus: MissionRequestStatus;
    let instanceStatus: MissionApprovalInstanceStatus;
    let nextStepOrder: number | null = null;

    if (instance.routingMode === 'SEQUENTIAL') {
      const routing = resolveSequentialRouting({
        decision,
        order: eligibleStep.order,
        stepCount: instance.steps.length,
        hasNextStep: eligibleStep.order < instance.steps.length,
      });
      requestStatus = routing.requestStatus;
      instanceStatus = routing.instanceStatus;
      nextStepOrder = routing.nextStepOrder;
    } else {
      const nextStates = stepStates.map((s) =>
        s.order === eligibleStep.order
          ? { ...s, status: decision as MissionStepState['status'] }
          : s
      );
      const outcome = resolveParallelOutcome(nextStates);
      requestStatus = outcome.requestStatus;
      instanceStatus = outcome.instanceStatus;
    }

    const decidedAt = new Date();

    const action =
      decision === 'APPROVED'
        ? HR_AUDIT_ACTION.APPROVE
        : decision === 'REJECTED'
          ? HR_AUDIT_ACTION.REJECT
          : HR_AUDIT_ACTION.CORRECTION;
    const outbox = this.audit.buildOutboxPayload(actor, {
      action,
      resource: HR_AUDIT_RESOURCE.MISSION,
      resourceId: request.id,
      newValue: { status: requestStatus, stepOrder: eligibleStep.order, reason },
    });

    await this.approvalRepo.recordDecision({
      tenantId: actor.tenantId,
      missionRequestId: request.id,
      approvalInstanceId: instance.id,
      stepOrder: eligibleStep.order,
      decision,
      decidedByEmployeeId: actorEmployee.id,
      decisionReason: reason,
      decidedAt,
      requestStatus,
      instanceStatus,
      nextStepOrder,
      pendingDisposition,
      outbox,
    });

    const refreshed = MissionApprovalService.throwIfNull(
      await this.missionRepo.findRequestById(actor.tenantId, requestId),
      'Mission request not found.'
    );

    if (
      decision === 'APPROVED' &&
      (requestStatus === 'APPROVED' || instanceStatus === 'COMPLETED')
    ) {
      await this.notifications.notifyApproved(actor, request.id, request.employeeId);
      // F-724-03: the durable row for the same fact, after `recordDecision` committed —
      // the requester learns the outcome in the Notification Centre, not only in the queue.
      await this.deliverMissionNotification(
        actor,
        [request.employeeId],
        missionNotificationContent('mission.approved', request.id)
      );
    } else if (decision === 'APPROVED' && instanceStatus === 'ACTIVE' && nextStepOrder !== null) {
      const next = await this.approvalRepo.describeInstance(actor.tenantId, instance.id);
      const nextStep = next?.steps.find((s) => s.order === nextStepOrder && s.status === 'ACTIVE');
      if (nextStep?.resolvedApproverEmployeeId) {
        await this.notifications.notifyNextApprover(actor, request.id, request.employeeId, [
          nextStep.resolvedApproverEmployeeId,
        ]);
        // F-724-03: the next approver gets the durable row too, addressed from the
        // instance's own resolved step — the same person the frame names.
        await this.deliverMissionNotification(
          actor,
          [nextStep.resolvedApproverEmployeeId],
          missionNotificationContent('mission.next_approver', request.id)
        );
      }
    } else if (decision === 'REJECTED') {
      await this.notifications.notifyRejected(actor, request.id, request.employeeId, reason);
      await this.deliverMissionNotification(
        actor,
        [request.employeeId],
        missionNotificationContent('mission.rejected', request.id, reason)
      );
    } else if (decision === 'CORRECTION_REQUIRED') {
      await this.notifications.notifyCorrection(actor, request.id, request.employeeId, reason);
      await this.deliverMissionNotification(
        actor,
        [request.employeeId],
        missionNotificationContent('mission.correction', request.id, reason)
      );
    }

    // Fan out AFTER the write committed — the event is a hint, Postgres is the
    // truth. Audience is resolved from the flow's OWN rows: the requester's
    // linked login plus every still-open approver's linked login. Nobody else
    // learns the request id exists.
    if (this.registry) {
      const audience = new Set<string>();
      const owner = await this.employees.findById(actor.tenantId, request.employeeId);
      if (owner?.userId) audience.add(owner.userId);
      for (const step of instance.steps) {
        if (step.status !== 'ACTIVE' && step.status !== 'PENDING') continue;
        if (!step.resolvedApproverEmployeeId) continue;
        const approver = await this.employees.findById(actor.tenantId, step.resolvedApproverEmployeeId);
        if (approver?.userId) audience.add(approver.userId);
      }
      audience.delete(actor.userId ?? '');
      if (audience.size > 0) {
        this.registry.publishToUsers([...audience], 'request.status_changed', {
          id: request.id,
          kind: 'mission',
          status: requestStatus,
        });
      }
    }

    // THE DECISION CHANGED AN INDEXED FIELD (`status`), so the projection is refreshed FROM THE ROW
    // that committed, after `recordDecision`, after the notifications and after the fan-out.
    // `refresh` never throws: a search failure cannot turn a committed decision into an error
    // (Phase HR-SEARCH-2).
    await this.search?.refresh(actor.tenantId, request.id);

    return this.serializeRequest(refreshed);
  }
}
