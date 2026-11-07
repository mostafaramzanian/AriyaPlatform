import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  HOME_INBOX_SOURCES,
  type InboxSourceRegistryPort,
} from '../../platform/home-inbox/inbox-source.contract';
import { CorrespondenceService } from './correspondence.service';

/**
 * The correspondence-owned read contract for the Home operational inbox.
 *
 * Ownership stays here, in the module: the aggregator never reaches into
 * `correspondence_db` and never re-states the recipient predicate. `listInbox`
 * and `countInboxUnread` already scope every row by the actor's own recipient
 * edges inside the actor's tenant, so the projection below only renames fields —
 * it cannot widen what the module's own endpoints would answer.
 */
@Injectable()
export class CorrespondenceInboxSource implements OnModuleInit {
  constructor(
    @Inject(HOME_INBOX_SOURCES) private readonly registry: InboxSourceRegistryPort,
    private readonly correspondence: CorrespondenceService,
  ) {}

  onModuleInit() {
    this.registry.register({
      id: 'CORRESPONDENCE',
      label: 'مکاتبات',
      category: 'COMMUNICATION',
      // Personal inbox routes carry no @Roles gate: the recipient edge is the
      // authorization edge, exactly like notifications.
      permissions: [],
      read: async (actor, cursor) => {
        const [page, unread] = await Promise.all([
          this.correspondence.listInbox(actor.userId, { limit: 20, cursor }),
          this.correspondence.countInboxUnread(actor.userId),
        ]);
        return {
          // The Smart Inbox is the NEW-items queue, not the archive: a letter whose read receipt
          // (`readAt`) is already recorded leaves this panel while staying in the inbox proper.
          items: page.items
            .filter((item) => !item.readAt)
            .map((item) => ({
              id: item.itemId,
              title: item.letter.subject,
              status: 'خوانده‌نشده',
              unread: true,
              timestamp: (item.letter.sentAt ?? item.letter.createdAt).toISOString(),
              href: `/home/correspondence/${item.letter.id}`,
            })),
          nextCursor: page.hasMore ? page.items.at(-1)?.itemId ?? null : null,
          unreadCount: unread.count,
        };
      },
    });
  }
}
