import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { MessagingService } from '../messaging/messaging.service';
import { SurveysService } from '../surveys/surveys.service';
import { HOME_INBOX_SOURCES, type InboxSourceRegistryPort } from '../platform/home-inbox/inbox-source.contract';

@Injectable()
export class CoreInboxSources implements OnModuleInit {
  constructor(
    @Inject(HOME_INBOX_SOURCES) private readonly registry: InboxSourceRegistryPort,
    private readonly messaging: MessagingService,
    private readonly surveys: SurveysService,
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
          /*
           * The Smart Inbox lists only what still needs the reader: a fully-read conversation
           * stays in the messenger itself — this panel is the NEW-items queue, not the archive.
           * The filter runs on the source page's own per-conversation unread flag, so the
           * `unread` badge below can never disagree with the row it decorates.
           */
          items: page.items
            .filter((item) => item.unreadCount > 0)
            .map((item) => {
              const other = item.members.find((member) => member.id !== actor.userId);
              const name = other ? [other.firstName, other.lastName].filter(Boolean).join(' ') : '';
              return {
                id: item.id, title: item.name ?? (name || 'گفت‌وگو'), status: 'خوانده‌نشده',
                unread: true, timestamp: (item.lastMessageAt ?? item.createdAt).toISOString(), href: '/home/messages',
              };
            }),
          nextCursor: page.hasMore ? page.items.at(-1)?.id ?? null : null,
          unreadCount: unread.count,
        };
      },
    });

    /*
     * Phase 2 (Smart Inbox): surveys as a first-class ACTION source. The same
     * visibility predicate as the survey list decides eligibility, so a draft or
     * another tenant's survey can never appear; an answered survey leaves the
     * queue (participation, not reading, is the completion edge); a read-but-
     * unanswered one stays as «خوانده‌شده» so it is not re-flagged as new work.
     * Displaying the card does NOT mark the survey read — only opening the
     * survey page does (POST /surveys/:id/read in CoreSurveyDetailView).
     */
    this.registry.register({
      id: 'SURVEY', label: 'نظر‌سنجی', category: 'ACTION', permissions: [],
      read: (actor, cursor) => this.surveys.inboxPending(actor.userId, cursor),
    });
  }
}
