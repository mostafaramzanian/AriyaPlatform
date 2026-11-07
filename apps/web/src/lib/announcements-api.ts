import { coreDelete, coreGet, corePatch, corePost, corePostForm } from './core-http';

export interface Announcement {
  id: string;
  title: string;
  body: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  publisherName: string | null;
  startsAt: string | null;
  endsAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  audienceMode: 'ALL' | 'USERS' | 'GROUPS';
  readAt?: string | null;
  attachments?: AnnouncementAttachment[];
}

export type AudienceMode = 'ALL' | 'USERS' | 'GROUPS';

export interface AnnouncementPage {
  items: Announcement[];
  total: number;
  page: number;
  pageSize: number;
  /** Management register only — per-status register totals for the banner tiles. */
  statusCounts?: Record<'DRAFT' | 'PUBLISHED' | 'ARCHIVED', number>;
}

export interface AnnouncementInput {
  title: string;
  body: string;
  startsAt?: string | null;
  endsAt?: string | null;
  /**
   * Jalali window (preferred over the ISO pair when sent): `YYYY/MM/DD` date +
   * `HH:mm` Tehran wall time. The server derives the instant — the client does
   * no calendar math.
   */
  startsAtJalali?: string | null;
  endsAtJalali?: string | null;
  startsAtTime?: string | null;
  endsAtTime?: string | null;
  audienceMode?: AudienceMode;
  audienceUserIds?: string[];
  audienceGroupKeys?: string[];
}

export interface AnnouncementAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export async function uploadAnnouncementAttachment(
  id: string,
  file: File
): Promise<AnnouncementAttachment> {
  const body = new FormData();
  body.append('file', file);
  return corePostForm(`/announcements/${encodeURIComponent(id)}/attachments`, body);
}

export function removeAnnouncementAttachment(attachmentId: string): Promise<{ removed: boolean }> {
  return coreDelete(`/announcements/attachments/${encodeURIComponent(attachmentId)}`);
}

export async function getAnnouncementAttachmentUrl(attachmentId: string): Promise<string> {
  const res = await coreGet<{ url: string }>(
    `/announcements/attachments/${encodeURIComponent(attachmentId)}/url`
  );
  return res.url;
}

export function markAnnouncementRead(id: string): Promise<{ read: boolean }> {
  return corePost(`/announcements/${encodeURIComponent(id)}/read`, {});
}

export interface ReadReportRow {
  id: string;
  name: string | null;
  email: string;
  readAt: string | null;
}
export interface ReadReport {
  audienceMode: 'ALL' | 'USERS' | 'GROUPS';
  resolvable: boolean;
  total: number;
  read: number;
  unread: number;
  items: ReadReportRow[];
  page: number;
  pageSize: number;
  filteredTotal?: number;
}
export function fetchReadReport(
  id: string,
  page = 1,
  filter: 'all' | 'read' | 'unread' = 'all',
  q = ''
): Promise<ReadReport> {
  const p = new URLSearchParams({ page: String(page), pageSize: '20', filter });
  if (q.trim()) p.set('q', q.trim());
  return coreGet(`/announcements/${encodeURIComponent(id)}/read-report?${p}`);
}

export interface AnnouncementListOptions {
  status?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  audienceMode?: AudienceMode;
  q?: string;
  sort?: 'newest' | 'oldest';
}

export function listAnnouncements(
  page = 1,
  management = false,
  options: AnnouncementListOptions = {}
): Promise<AnnouncementPage> {
  const p = new URLSearchParams({ page: String(page), pageSize: '10' });
  if (management) {
    if (options.status) p.set('status', options.status);
    if (options.audienceMode) p.set('audienceMode', options.audienceMode);
    if (options.q?.trim()) p.set('q', options.q.trim());
    if (options.sort) p.set('sort', options.sort);
  }
  return coreGet(`/announcements${management ? '/management' : ''}?${p}`);
}

/**
 * The caller's unread announcement count — Phase 7.23 / D-722-2, option (a) (the owner's
 * ruling: a BOUNDED AGGREGATE, not a declared ten-row window).
 *
 * The number a chip shows has to be an aggregate: `listAnnouncements` returns ten rows, so
 * counting `readAt === null` among them reads zero as soon as the unread ones fall off page
 * one. The server computes this through the same visibility predicate as the list, so the
 * count and the rows can never disagree about what the caller may see.
 *
 * No recipient and no tenant is sent, because the contract has none: the subject is the
 * authenticated caller. Same shape as `/notifications/unread-count`, so the two chips beside
 * each other are the same kind of number.
 */
export interface AnnouncementsUnreadCount {
  count: number;
}

export function getAnnouncementsUnreadCount(): Promise<AnnouncementsUnreadCount> {
  return coreGet<AnnouncementsUnreadCount>('/announcements/unread-count');
}

export function createAnnouncement(input: AnnouncementInput): Promise<Announcement> {
  return corePost('/announcements', input);
}

export function editAnnouncement(
  id: string,
  input: AnnouncementInput & { version: number }
): Promise<Announcement> {
  return corePatch(`/announcements/${encodeURIComponent(id)}`, input);
}

export function transitionAnnouncement(
  id: string,
  status: 'PUBLISHED' | 'ARCHIVED',
  version: number
): Promise<Announcement> {
  return corePatch(`/announcements/${encodeURIComponent(id)}/status`, { status, version });
}
