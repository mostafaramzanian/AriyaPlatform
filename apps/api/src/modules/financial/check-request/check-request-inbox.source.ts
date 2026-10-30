import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  HOME_INBOX_SOURCES,
  type InboxActor,
  type InboxSourceRegistryPort,
} from '../../../platform/home-inbox/inbox-source.contract';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import type { FinancialActor } from '../financial-actor';
import { FINANCIAL_FEATURE, FINANCIAL_MODULE_ID } from '../financial.constants';
import { CheckRequestService } from './check-request.service';
import { checkRequestStatusName } from './check-request-status';

function toFinancialActor(actor: InboxActor): FinancialActor {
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
 * The Financial-owned read contract for the Home operational inbox.
 *
 * "What is waiting on me" is answered by `CheckRequestService.listMyActionable`,
 * which derives the actionable states from the published check-issuance process
 * definition (permission per action, self-approval refusal per actor policy)
 * inside the actor's tenant — the same rules `availableActions` and the DECIDE
 * routes enforce. The register read (`GET /financial/check-requests`) is a
 * tenant-wide view and is deliberately NOT what this source serves.
 *
 * The source declares the register's own `FINANCIAL_CHECK_READ` gate plus the
 * module's entitlement pair; a caller whose actionable set is empty because
 * they hold no stage permission gets an honest empty page, never a refusal.
 */
@Injectable()
export class CheckRequestInboxSource implements OnModuleInit {
  constructor(
    @Inject(HOME_INBOX_SOURCES) private readonly registry: InboxSourceRegistryPort,
    private readonly requests: CheckRequestService,
  ) {}

  onModuleInit() {
    this.registry.register({
      id: 'FINANCIAL_CHECK',
      label: 'درخواست‌های چک',
      category: 'ACTION',
      permissions: [Permissions.FINANCIAL_CHECK_READ],
      entitlement: { moduleId: FINANCIAL_MODULE_ID, featureId: FINANCIAL_FEATURE.CHECK_REQUEST },
      read: async (actor) => {
        const { items, total } = await this.requests.listMyActionable(
          toFinancialActor(actor),
          actor.permissions,
          20
        );
        return {
          items: items.map((item) => ({
            id: item.id,
            title: item.title,
            status: checkRequestStatusName(item.status),
            timestamp: item.updatedAt,
            href: `/admin/financial/check-requests/${item.id}`,
          })),
          nextCursor: null,
          pendingCount: total,
        };
      },
    });
  }
}
