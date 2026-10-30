import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { MessagingService } from '../messaging/messaging.service';
import { NotificationService } from '../notifications/notification.service';
import { HOME_INBOX_SOURCES, type InboxSourceRegistryPort } from '../platform/home-inbox/inbox-source.contract';

@Injectable()
export class CoreInboxSources implements OnModuleInit {
  constructor(
    @Inject(HOME_INBOX_SOURCES) private readonly registry: InboxSourceRegistryPort,
    private readonly messaging: MessagingService,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit() {
    this.registry.register({
      id: 'MESSAGE', label: 'پیام‌رسان', category: 'COMMUNICATION', permissions: [],
      read: async (actor, cursor) => {
        const [page, unread] = await Promise.all([
          this.messaging.listConversations(actor.userId, { limit: 20, cursor }),
          this.messaging.unreadCount(actor.userId),
        ]);
        return {
          items: page.items.map((item) => {
            const other = item.members.find((member) => member.id !== actor.userId);
            const name = other ? [other.firstName, other.lastName].filter(Boolean).join(' ') : '';
            return {
              id: item.id, title: item.name ?? (name || 'گفت‌وگو'), status: item.unreadCount > 0 ? 'خوانده‌نشده' : 'خوانده‌شده',
              unread: item.unreadCount > 0, timestamp: (item.lastMessageAt ?? item.createdAt).toISOString(), href: '/admin/messages',
            };
          }),
          nextCursor: page.hasMore ? page.items.at(-1)?.id ?? null : null,
          unreadCount: unread.count,
        };
      },
    });
    this.registry.register({
      id: 'NOTIFICATION', label: 'اعلان‌ها', category: 'NOTIFICATION', permissions: [],
      read: async (actor, cursor) => {
        const [page, unread] = await Promise.all([
          this.notifications.listNotifications(actor.userId, { limit: 20, cursor }),
          this.notifications.getUnreadCount(actor.userId),
        ]);
        return {
          items: page.items.map((item) => ({
            id: item.id, title: item.title, status: item.readAt ? 'خوانده‌شده' : 'خوانده‌نشده',
            unread: !item.readAt, timestamp: item.createdAt.toISOString(), href: '/admin/notifications',
          })),
          nextCursor: page.hasMore ? page.items.at(-1)?.id ?? null : null,
          unreadCount: unread.count,
        };
      },
    });
  }
}
