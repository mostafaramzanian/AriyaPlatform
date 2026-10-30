import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  HOME_INBOX_SOURCES,
  type InboxActor,
  type InboxSourceRegistryPort,
} from '../../../platform/home-inbox/inbox-source.contract';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import type { CommerceActor } from '../commerce-actor';
import { COMMERCE_FEATURE, COMMERCE_MODULE_ID } from '../commerce.constants';
import { PendingDecisionsService } from './pending-decisions.service';

function toCommerceActor(actor: InboxActor): CommerceActor {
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
 * The Commerce-owned read contract for the Home operational inbox.
 *
 * `PendingDecisionsService.list` IS the module's personal decision queue — the
 * same read `/commerce/pending-decisions` serves: eligibility predicates, tenant
 * scope and `total` are computed there, never restated here. The source declares
 * the same `COMMERCE_READ` permission and `commerce` + `purchase` entitlement
 * the route declares, so the Home projection and the module's own page can never
 * disagree about who the queue is for.
 *
 * The queue is offset-paged; the inbox contract asks for the first page only,
 * and `nextCursor` is null because continuation belongs to the owning route —
 * Home links there rather than re-serving the queue.
 */
@Injectable()
export class CommerceInboxSource implements OnModuleInit {
  constructor(
    @Inject(HOME_INBOX_SOURCES) private readonly registry: InboxSourceRegistryPort,
    private readonly pending: PendingDecisionsService,
  ) {}

  onModuleInit() {
    this.registry.register({
      id: 'COMMERCE_APPROVAL',
      label: 'تصمیمات بازرگانی',
      category: 'ACTION',
      permissions: [Permissions.COMMERCE_READ],
      entitlement: { moduleId: COMMERCE_MODULE_ID, featureId: COMMERCE_FEATURE.PURCHASE },
      read: async (actor) => {
        const page = await this.pending.list(toCommerceActor(actor), { page: 1, pageSize: 20 });
        return {
          items: page.items.map((item) => ({
            id: item.id,
            title:
              item.document?.documentNumber
                ? `سند خرید ${item.document.documentNumber}`
                : (item.stepName ?? 'تصمیم بازرگانی'),
            status: 'در انتظار تصمیم شما',
            timestamp: item.createdAt,
            href: item.purchaseDocumentId
              ? `/admin/commerce/purchases/${item.purchaseDocumentId}`
              : '/admin/commerce/tasks',
          })),
          nextCursor: null,
          pendingCount: page.total,
        };
      },
    });
  }
}
