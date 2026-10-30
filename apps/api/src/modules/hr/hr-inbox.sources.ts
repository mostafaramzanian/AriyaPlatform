import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  HOME_INBOX_SOURCES,
  type InboxActor,
  type InboxSourceRegistryPort,
} from '../../platform/home-inbox/inbox-source.contract';
import { Permissions } from '../../auth/rbac/constants/permissions';
import type { HrActor } from './hr-actor';
import { HR_FEATURE, HR_MODULE_ID } from './hr.constants';
import { LeaveApprovalService } from './leave/leave-approval.service';
import { MissionApprovalService } from './mission/mission-approval.service';

const HOME_INBOX_PAGE = 20;

function toHrActor(actor: InboxActor): HrActor {
  return {
    tenantId: actor.tenantId,
    userId: actor.userId,
    requestId: actor.requestId,
    correlationId: actor.correlationId,
    ip: actor.ip,
    userAgent: actor.userAgent,
  };
}

/**
 * The HR-owned read contracts for the Home operational inbox — one source per
 * approver queue, registered from inside the module that owns the queue.
 *
 * The aggregator supplies only the resolved identity; `listMyQueue` and
 * `listPendingApprovals` re-derive the actor's linked personnel records and
 * apply the tenant predicate themselves, so the projection cannot widen the
 * module's own answer. Each source declares the same permission + entitlement
 * its queue route declares, so an operator who could not open the workspace
 * never sees the source at all.
 *
 * Neither queue is cursor-paged today: the contract answers the top slice plus
 * `pendingCount` (the queue's true length), and `nextCursor` stays null rather
 * than inventing a pagination the source does not have.
 */
@Injectable()
export class HrInboxSources implements OnModuleInit {
  constructor(
    @Inject(HOME_INBOX_SOURCES) private readonly registry: InboxSourceRegistryPort,
    private readonly leaveApprovals: LeaveApprovalService,
    private readonly missionApprovals: MissionApprovalService,
  ) {}

  onModuleInit() {
    this.registry.register({
      id: 'HR_LEAVE',
      label: 'تأیید مرخصی',
      category: 'ACTION',
      permissions: [Permissions.HR_LEAVE_APPROVE],
      entitlement: { moduleId: HR_MODULE_ID, featureId: HR_FEATURE.LEAVE },
      read: async (actor) => {
        const steps = await this.leaveApprovals.listMyQueue(toHrActor(actor));
        return {
          items: steps.slice(0, HOME_INBOX_PAGE).map((step) => {
            const instance = step.approvalInstance;
            const range = [instance.requestStartDate, instance.requestEndDate]
              .filter(Boolean)
              .map((date) => new Date(date).toLocaleDateString('fa-IR'))
              .join(' تا ');
            return {
              id: instance.leaveRequestId,
              title: range ? `درخواست مرخصی (${range})` : 'درخواست مرخصی',
              status: 'در انتظار تأیید شما',
              timestamp: step.createdAt.toISOString(),
              href: '/admin/hr/leave/approvals',
            };
          }),
          nextCursor: null,
          pendingCount: steps.length,
        };
      },
    });

    this.registry.register({
      id: 'HR_MISSION',
      label: 'تأیید مأموریت',
      category: 'ACTION',
      permissions: [Permissions.HR_MISSION_APPROVE],
      entitlement: { moduleId: HR_MODULE_ID, featureId: HR_FEATURE.MISSION },
      read: async (actor) => {
        const requests = await this.missionApprovals.listPendingApprovals(toHrActor(actor));
        return {
          items: requests.slice(0, HOME_INBOX_PAGE).map((request) => ({
            id: request.id,
            title: request.destination ? `مأموریت — ${request.destination}` : 'درخواست مأموریت',
            status: 'در انتظار تأیید شما',
            timestamp: request.createdAt,
            href: '/admin/hr/missions/approvals',
          })),
          nextCursor: null,
          pendingCount: requests.length,
        };
      },
    });
  }
}
