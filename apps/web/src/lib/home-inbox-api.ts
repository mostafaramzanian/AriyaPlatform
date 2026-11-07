import { coreGet } from './core-http';

/**
 * The Home operational-inbox client — `GET /home/inbox`, the server-side
 * aggregation of every source-owned read contract (correspondence, messaging,
 * surveys, HR leave/mission approver queues, commerce pending decisions,
 * financial check actions). Personal notifications are deliberately NOT an inbox source:
 * they belong to the standalone notification center (`/home/notifications`).
 *
 * A source reports its own `state`: `READY` carries `items` and counts, while
 * `FORBIDDEN` / `UNAVAILABLE` / `ERROR` carry none — a failure is never
 * flattened into an empty list or a zero, and the UI must preserve the
 * distinction.
 */
export type InboxSourceId =
  | 'CORRESPONDENCE'
  | 'MESSAGE'
  | 'COMMERCE_APPROVAL'
  | 'HR_LEAVE'
  | 'HR_MISSION'
  | 'FINANCIAL_CHECK'
  | 'SURVEY';

export type InboxSourceState = 'READY' | 'FORBIDDEN' | 'UNAVAILABLE' | 'ERROR';

export interface HomeInboxItem {
  id: string;
  title: string;
  status: string;
  timestamp: string;
  href: string;
  unread?: boolean;
}

export interface HomeInboxSource {
  source: InboxSourceId;
  label: string;
  category: 'ACTION' | 'COMMUNICATION';
  state: InboxSourceState;
  items?: HomeInboxItem[];
  nextCursor?: string | null;
  pendingCount?: number;
  unreadCount?: number;
}

export interface HomeInboxResponse {
  sources: HomeInboxSource[];
  refreshedAt: string;
}

export function fetchHomeInbox(): Promise<HomeInboxResponse> {
  return coreGet<HomeInboxResponse>('/home/inbox');
}
