import {
  BadgeCheck,
  Bell,
  Boxes,
  CalendarClock,
  LifeBuoy,
  Mail,
  Megaphone,
  MessagesSquare,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * Shared producer-side `sourceType` vocabulary for the Notification Center
 * page and the header bell panel: Persian labels, icon tiles and destination
 * routes. Kept in one place so the two surfaces can never drift.
 */

export const NOTIFICATION_SOURCE_LABELS: Record<string, string> = {
  'check-request': 'درخواست چک',
  leave: 'مرخصی',
  'hr.leave': 'مرخصی',
  attendance: 'تردد',
  'hr.attendance': 'تردد',
  bom: 'ساختار محصول',
  'bom-change': 'تغییر ساختار محصول',
  announcement: 'اطلاعیه',
  letter: 'مکاتبات',
  'correspondence-letter': 'مکاتبات',
  'correspondence-referral': 'ارجاع مکاتبه',
  ticket: 'پشتیبانی',
  message: 'پیام',
  'messaging.message': 'پیام',
  reminder: 'یادآور',
  'calendar.reminder': 'یادآور',
  mission: 'مأموریت',
  'hr.mission': 'مأموریت',
  purchase: 'خرید',
  'purchase-document': 'خرید',
};

const AMBER_TILE = 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400';
const EMERALD_TILE =
  'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
const CYAN_TILE = 'border-cyan-500/30 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400';
const INDIGO_TILE = 'border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400';
const PURPLE_TILE = 'border-purple-500/30 bg-purple-500/10 text-purple-600 dark:text-purple-400';
const SKY_TILE = 'border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400';
const BLUE_TILE = 'border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400';

export const NOTIFICATION_SOURCE_STYLE: Record<string, { tile: string; Icon: LucideIcon }> = {
  reminder: { tile: AMBER_TILE, Icon: CalendarClock },
  'calendar.reminder': { tile: AMBER_TILE, Icon: CalendarClock },
  'check-request': { tile: EMERALD_TILE, Icon: BadgeCheck },
  purchase: { tile: EMERALD_TILE, Icon: BadgeCheck },
  'purchase-document': { tile: EMERALD_TILE, Icon: BadgeCheck },
  leave: { tile: CYAN_TILE, Icon: CalendarClock },
  'hr.leave': { tile: CYAN_TILE, Icon: CalendarClock },
  attendance: { tile: CYAN_TILE, Icon: CalendarClock },
  'hr.attendance': { tile: CYAN_TILE, Icon: CalendarClock },
  mission: { tile: CYAN_TILE, Icon: CalendarClock },
  'hr.mission': { tile: CYAN_TILE, Icon: CalendarClock },
  bom: { tile: INDIGO_TILE, Icon: Boxes },
  'bom-change': { tile: INDIGO_TILE, Icon: Boxes },
  announcement: { tile: PURPLE_TILE, Icon: Megaphone },
  letter: { tile: SKY_TILE, Icon: Mail },
  'correspondence-letter': { tile: SKY_TILE, Icon: Mail },
  'correspondence-referral': { tile: SKY_TILE, Icon: Mail },
  ticket: { tile: BLUE_TILE, Icon: LifeBuoy },
  message: { tile: BLUE_TILE, Icon: MessagesSquare },
  'messaging.message': { tile: BLUE_TILE, Icon: MessagesSquare },
};

export const NOTIFICATION_DEFAULT_STYLE = {
  tile: 'border-slate-500/30 bg-slate-500/10 text-slate-500 dark:text-slate-400',
  Icon: Bell,
};

/**
 * `sourceId` is `{kind}:{recordId}:{status}:{v?}` for request-flow events and a
 * plain value for the older producers — the record id is the second segment
 * when a kind prefix exists, else the whole value. Unknown kinds and malformed
 * ids simply render without a link.
 */
const NOTIFICATION_SOURCE_ROUTES: Record<string, (id: string) => string> = {
  'check-request': (id) => `/home/financial/check-requests/${id}`,
  leave: () => '/home/hr/leave',
  'hr.leave': () => '/home/hr/leave',
  attendance: () => '/home/hr/attendance',
  'hr.attendance': () => '/home/hr/attendance',
  bom: (id) => `/home/production/${id}`,
  'bom-change': (id) => `/home/production/changes/${id}`,
  announcement: () => '/home/announcements',
  letter: (id) => `/home/correspondence/${id}`,
  'correspondence-letter': (id) => `/home/correspondence/${id}`,
  'correspondence-referral': (id) => `/home/correspondence/${id}`,
  ticket: (id) => `/home/support/${id}`,
  message: () => '/home/messages',
  'messaging.message': () => '/home/messages',
  reminder: () => '/home/calendar',
  'calendar.reminder': () => '/home/calendar',
  mission: () => '/home/hr/missions',
  'hr.mission': () => '/home/hr/missions',
  purchase: (id) => `/home/commerce/purchases/${id}`,
  'purchase-document': (id) => `/home/commerce/purchases/${id}`,
};

export function notificationHref(item: {
  sourceType: string | null;
  sourceId: string | null;
}): string | null {
  if (!item.sourceType || !item.sourceId) return null;
  const route = NOTIFICATION_SOURCE_ROUTES[item.sourceType];
  if (!route) return null;
  const id = item.sourceId.includes(':') ? item.sourceId.split(':')[1] : item.sourceId;
  return id ? route(id) : null;
}
