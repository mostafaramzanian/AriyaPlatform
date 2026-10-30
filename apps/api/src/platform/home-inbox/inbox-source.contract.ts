export const HOME_INBOX_SOURCES = 'HomeInboxSources';
export type InboxSourceId = 'CORRESPONDENCE' | 'MESSAGE' | 'NOTIFICATION' | 'COMMERCE_APPROVAL' | 'HR_LEAVE' | 'HR_MISSION' | 'FINANCIAL_CHECK';
export type InboxCategory = 'ACTION' | 'COMMUNICATION' | 'NOTIFICATION';

export interface InboxActor {
  userId: string;
  tenantId: string;
  permissions: readonly string[];
  requestId: string;
  correlationId?: string;
  ip: string | null;
  userAgent: string | null;
}

export interface InboxItem {
  id: string;
  title: string;
  status: string;
  timestamp: string;
  href: string;
  unread?: boolean;
}

export interface InboxSourcePage {
  items: InboxItem[];
  nextCursor: string | null;
  pendingCount?: number;
  unreadCount?: number;
}

export interface InboxSource {
  id: InboxSourceId;
  label: string;
  category: InboxCategory;
  permissions: readonly string[];
  entitlement?: { moduleId: string; featureId?: string };
  read(actor: InboxActor, cursor?: string): Promise<InboxSourcePage>;
}

export interface InboxSourceRegistryPort {
  register(source: InboxSource): void;
}
