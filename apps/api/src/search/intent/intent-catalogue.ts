/**
 * PHASE P-INTENT: THE INTENT CATALOGUE — the whole of what "intent discovery" can suggest.
 *
 * WHAT THIS FILE IS, IN ONE SENTENCE
 * ----------------------------------
 * It is a TABLE. There is no logic below this comment: a list of capabilities the platform
 * ALREADY HAS, each bound to (a) the route that performs it, (b) the permission that route's own
 * controller enforces, and (c) the entitlement rows that decide whether a tenant holds it.
 *
 * THE RULES THAT KEEP IT HONEST, AND WHO ENFORCES THEM
 * ----------------------------------------------------
 * 1. NO NEW ROUTES. Every `route` is a page that exists under `apps/web/src/app/home/**`.
 *    `intent-catalogue.spec.ts` WALKS THE APP ROUTER DIRECTORY and fails on a route with no page.
 * 2. NO INVENTED PERMISSIONS. Every `permission` is the string a REAL controller declares, read
 *    from that controller's `@Roles(...)`. It is written through `Permissions` (the RBAC catalogue
 *    in `auth/rbac/constants/permissions.ts`), so a renamed permission is a compile error here
 *    rather than a silently unavailable suggestion. `null` means the destination is a personal
 *    surface with no `@Roles(...)` gate at all — the directory, one's own messages, the whole
 *    requester side of the correspondence module — and the spec asserts those are null against the
 *    controllers, not merely against this comment.
 * 3. THE MODULE/FEATURE IDS ARE LITERALS, ON PURPOSE. `search/**` must not import from
 *    `modules/**` (see `architecture-boundaries.spec.ts`), so the entitlement ids are written as
 *    strings, and `intent-catalogue.spec.ts` reads each module's OWN constants file AS TEXT and
 *    fails if a declared module id or feature id is not declared there. Same
 *    "read the other module's source as text" technique the provisioning gates already use, and
 *    the directional rule stays intact.
 * 4. NO CAPABILITY WITHOUT A BOUNDED CONTEXT BEHIND IT. If a route exists but nothing here can
 *    honestly describe it, the entry is simply absent. A suggestion leading to an empty surface is
 *    worse than no suggestion.
 *
 * HOW TO ADD AN ENTRY (the intended workflow, and it is a DATA change)
 * -------------------------------------------------------------------
 * Add one object, point it at an existing route, copy the `@Roles` string from that route's
 * controller into `permission`, declare the module/feature ids from the module's constants file,
 * write the Persian phrases the entry's users actually type, and run the catalogue spec. Nothing
 * in the resolver, the ranking or the API changes: `MAX_INTENT_SUGGESTIONS` bounds what a user
 * sees and `MAX_INTENT_EMBEDDING_BATCH` bounds what a cold start costs, however the table grows.
 */

import { Permissions } from '../../auth/rbac/constants/permissions';
import type { IntentDefinition } from './intent.types';
import {
  ABSENCE_EXPRESSIONS,
  APPROVAL_VERBS,
  DOMAIN_MISSPELLINGS,
  REQUEST_VERBS,
  SEARCH_VERBS,
  SELF_SCOPE,
  composeTerms,
} from './intent-vocabulary';

/** Persian terms that describe the DIRECTORY and nothing else. */
const DIRECTORY_TERMS: readonly string[] = [
  'دفترچه تلفن',
  'همکاران',
  'کارمندان',
  'پرسنل',
  'شماره داخلی',
  'داخلی',
  'ایمیل همکار',
  'اطلاعات تماس',
];

/** Persian terms for one's OWN message trail. */
const MESSAGING_TERMS: readonly string[] = [
  'پیام',
  'پیامها',
  'گفتگو',
  'چت',
  'مکالمه داخلی',
  'پیام مستقیم',
];

/** Persian terms for the notification centre. */
const NOTIFICATION_TERMS: readonly string[] = ['اعلانها', 'اعلان', 'نوتیفیکیشن', 'پیامهای سیستم'];

/** Persian terms for tenant-wide announcements. */
const ANNOUNCEMENT_TERMS: readonly string[] = ['اطلاعیه', 'اطلاعیهها', 'بخشنامه', 'ابلاغ عمومی'];

/** Persian terms for the requester side of support. */
const SUPPORT_TERMS: readonly string[] = [
  'پشتیبانی',
  'تیکت',
  'درخواست پشتیبانی',
  'مشکل فنی',
  'خطا',
  'خرابی',
];

/** Persian terms for the reminder calendar. */
const CALENDAR_TERMS: readonly string[] = ['تقویم', 'یادآور', 'یادآوری', 'رویدادها', 'جلسه'];

/** Persian terms for the recoverable-deletion surface. */
const TRASH_TERMS: readonly string[] = ['سطل زباله', 'حذف شده', 'بازیابی', 'بازگرداندن'];

/** Persian terms for the survey surface. */
const SURVEY_TERMS: readonly string[] = ['نظرسنجی', 'پرسشنامه', 'رضایتسنجی', 'بازخورد'];

/** Persian terms for the LEAVE domain. Every spelling here is a real one; the normalizer folds
 *  the Arabic-letter and ZWNJ variants, so these are the distinct words people actually use. */
const LEAVE_TERMS: readonly string[] = composeTerms(
  [
    'مرخصی',
    'مرخصی استحقاقی',
    'درخواست مرخصی',
    'ثبت مرخصی',
    'مرخصی ساعتی',
    'مرخصی روزانه',
    'مرخصی بدون حقوق',
    'استحقاقی',
    'مانده مرخصی',
    'غیبت',
  ],
  // Typos that do NOT collapse under normalization, and belong to THIS domain (see
  // `DOMAIN_MISSPELLINGS`): a subject word's variant spelling is evidence, not framing.
  DOMAIN_MISSPELLINGS.LEAVE
);

/**
 * LEAVE COLLOCATIONS — the ABSENCE EXPRESSIONS THAT MUST NOT LEAK THEIR WORDS.
 *
 * «سر کار نیام» cannot go into `LEAVE_TERMS`: a term is tokenized, so it would make the bare words
 * «سر» and «کار» leave vocabulary, and «کار» is one of the commonest words in a Persian office
 * sentence («باید برای کار شرکت …», «ساعت کار»). As a collocation the span is matched by
 * containment and nothing else is claimed.
 */
const LEAVE_COLLOCATIONS: readonly string[] = [
  'سر کار نیام',
  'سر کار نمیام',
  'محل کار نباشم',
  'از کارم مرخص',
  'استراحت کاری',
  'حضور نداشتن',
  'غیبت داشتن',
];

/**
 * The LEAVE terms for the SELF-SERVICE surfaces: the domain's nouns PLUS the absence verbs.
 *
 * WHY ONLY THESE TWO ENTRIES CARRY THE VERBS. Inverse document frequency is measured over the
 * CATALOGUE, so a word that five entries list is worth less than one that two list — and the absence
 * verbs are exactly the words whose worth has to survive that, because on an install with no
 * embedding credential they are the only subject evidence a colloquial sentence offers. A manager's
 * sentence about absence is phrased differently («غیبت زیرمجموعههام»), and the manager surfaces
 * reach it through the words they already have.
 */
const SELF_LEAVE_TERMS: readonly string[] = composeTerms(LEAVE_TERMS, ABSENCE_EXPRESSIONS);

/**
 * MISSION COLLOCATIONS — business travel expressed without the word «مأموریت».
 *
 * «باید برای کار شرکت به شهر دیگری بروم» is the phase's own example of a sentence that names no
 * capability at all. The span «شهر دیگری» is what distinguishes it from every other sentence
 * containing «کار» and «شرکت», and — because it is a collocation rather than a term — the words
 * «شهر» and «دیگری» never become mission vocabulary.
 */
const MISSION_COLLOCATIONS: readonly string[] = [
  'شهر دیگری',
  'شهر دیگر',
  'برای کار شرکت',
  'سفر اداری',
];

/** ATTENDANCE COLLOCATIONS — hours worked, said the way the phase's example says it. */
const ATTENDANCE_COLLOCATIONS: readonly string[] = [
  'چند ساعت کار',
  'ساعت کار کرده',
  'ساعت کار کردم',
];


/** Persian terms for the MISSION (business-trip) domain. */
const MISSION_TERMS: readonly string[] = [
  'مأموریت',
  'ماموریت',
  'درخواست مأموریت',
  'ثبت مأموریت',
  'مأموریت کاری',
  'مأموریت اداری',
  'سفر کاری',
  'هزینه مأموریت',
];

/** Persian terms for attendance/time-tracking. */
const ATTENDANCE_TERMS: readonly string[] = composeTerms(
  [
    'تردد',
    'ترددها',
    'حضور و غیاب',
    'ورود و خروج',
    'کارکرد',
    'ساعت کاری',
    'ثبت ورود',
    'ثبت خروج',
    'کارت زدن',
    'اضافه کار',
  ],
  DOMAIN_MISSPELLINGS.ATTENDANCE
);

/**
 * The catalogue.
 *
 * ORDER IS IRRELEVANT TO BOTH LATENCY AND RANKING: the resolver scores every entry, sorts by
 * score, applies `priority` only as a tie-break, and only then asks the platform about a bounded
 * prefix. Entries are grouped by domain purely so a reviewer can see which parts of the product
 * the table covers.
 */
export const INTENT_CATALOGUE: readonly IntentDefinition[] = [
  // ---------------------------------------------------------------- CORE
  {
    id: 'core.directory.search',
    domain: 'core',
    permission: null,
    route: '/home/directory',
    label: 'جستجوی همکاران در دفترچه تلفن',
    description: 'یافتن همکار، شماره داخلی و اطلاعات تماس در دفترچه تلفن سازمان.',
    reason: 'دفترچه تلفن سازمان با همین واژهها جستجو میشود.',
    utterances: ['شماره داخلی فلانی چند است', 'اطلاعات تماس همکاران را میخواهم', 'دفترچه تلفن'],
    terms: composeTerms(DIRECTORY_TERMS, SEARCH_VERBS),
    priority: 20,
  },
  {
    id: 'core.messages.search',
    domain: 'core',
    permission: null,
    route: '/home/messages',
    label: 'جستجوی پیامهای داخلی',
    description: 'دیدن گفتگوهای داخلی و یافتن پیام میان همکاران.',
    reason: 'پیامهای داخلی شما با همین واژهها جستجو میشوند.',
    utterances: ['پیامهایی که با فلانی رد و بدل کردم', 'گفتگوهای من', 'چتهایم را ببینم'],
    terms: composeTerms(MESSAGING_TERMS, SEARCH_VERBS),
    priority: 12,
  },
  {
    id: 'core.notifications.view',
    domain: 'core',
    permission: null,
    route: '/home/notifications',
    label: 'دیدن اعلانها',
    description: 'مرکز اعلانها: رویدادهایی که سامانه برای شما ثبت کرده است.',
    reason: 'اعلانهای شما در مرکز اعلانها فهرست شدهاند.',
    utterances: ['اعلانهای من', 'نوتیفیکیشنها را ببینم', 'چه خبر آمده'],
    terms: NOTIFICATION_TERMS,
    priority: 8,
  },
  {
    id: 'core.announcements.view',
    domain: 'core',
    permission: null,
    route: '/home/announcements',
    label: 'دیدن اطلاعیهها',
    description: 'اطلاعیههای سازمانی و ابلاغهای عمومی سازمان.',
    reason: 'اطلاعیههای سازمان در این صفحه منتشر میشوند.',
    utterances: ['اطلاعیهها را ببینم', 'بخشنامههای جدید', 'ابلاغهای سازمان'],
    terms: ANNOUNCEMENT_TERMS,
    priority: 8,
  },
  {
    id: 'core.support.create',
    domain: 'core',
    permission: null,
    route: '/home/support/new',
    label: 'ثبت تیکت پشتیبانی',
    description: 'ارسال درخواست پشتیبانی جدید به تیم فنی.',
    reason: 'برای این موضوع میتوانید از همین واژهها تیکت پشتیبانی ثبت کنید.',
    utterances: ['میخواهم تیکت پشتیبانی ثبت کنم', 'مشکل فنی دارم', 'سامانه خطا میدهد'],
    terms: composeTerms(SUPPORT_TERMS, REQUEST_VERBS),
    priority: 30,
  },
  {
    id: 'core.support.search',
    domain: 'core',
    permission: null,
    route: '/home/support',
    label: 'پیگیری درخواستهای پشتیبانی',
    description: 'فهرست تیکتهای پشتیبانی ثبتشده و وضعیت آنها.',
    reason: 'تیکتهای پشتیبانی شما در این صفحه پیگیری میشوند.',
    utterances: ['تیکتهای من چه وضعیتی دارند', 'درخواست پشتیبانی من', 'پیگیری مشکل فنی'],
    terms: composeTerms(SUPPORT_TERMS, SEARCH_VERBS),
    priority: 18,
  },
  {
    id: 'core.calendar.view',
    domain: 'core',
    permission: null,
    route: '/home/calendar',
    label: 'دیدن تقویم و یادآورها',
    description: 'رویدادها، جلسات و یادآورهای شخصی شما.',
    reason: 'رویدادها و یادآورهای شما در تقویم ثبت شدهاند.',
    utterances: ['تقویم من', 'یادآورهای امروز', 'جلسات این هفته'],
    terms: CALENDAR_TERMS,
    priority: 8,
  },
  {
    id: 'core.trash.view',
    domain: 'core',
    permission: null,
    route: '/home/trash',
    label: 'سطل زباله و بازیابی',
    description: 'دیدن اقلام حذفشده و، در صورت دارا بودن مجوز، بازیابی آنها.',
    reason: 'اقلام حذفشده در سطل زباله نگهداری میشوند.',
    utterances: ['چیزی را اشتباه حذف کردم', 'بازیابی حذفشدهها', 'سطل زباله'],
    terms: TRASH_TERMS,
    priority: 10,
  },
  {
    id: 'core.surveys.view',
    domain: 'core',
    permission: null,
    route: '/home/surveys',
    label: 'دیدن نظرسنجیها',
    description: 'نظرسنجیهای در دسترس، پرسشنامهها و بازخوردها.',
    reason: 'نظرسنجیهای در دسترس در این صفحه فهرست شدهاند.',
    utterances: ['نظرسنجیها', 'پرسشنامه رضایت', 'بازخورد سازمان'],
    terms: SURVEY_TERMS,
    priority: 6,
  },

  // ---------------------------------------------------------------- HR
  // The HR entries are the ones the phase's acceptance scenarios exercise, which is why they
  // carry the most utterances: `hr.leave.create` and `hr.mission.create` must be reachable from a
  // sentence, with NO provider credential available, from the deterministic arm alone.
  {
    id: 'hr.leave.create',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'leave',
    // `POST /hr/leave/me` — a self-service submission. HR gates it with the SELF read permission
    // rather than a `manage` permission, because filing one's own request is not administration.
    permission: Permissions.HR_LEAVE_READ_SELF,
    route: '/home/hr/leave',
    label: 'ثبت درخواست مرخصی',
    description: 'ثبت درخواست مرخصی برای خودتان و پیگیری وضعیت آن.',
    reason: 'ثبت و پیگیری مرخصی از همین صفحه انجام میشود.',
    utterances: [
      'میخوام مرخصی ثبت کنم',
      'میخواهم درخواست مرخصی بدهم',
      'مرخصی استحقاقی برای فردا ثبت کن',
      'چطور مرخصی بگیرم',
    ],
    // The absence idioms: «سر کار نیام», «محل کار نباشم», «از کارم مرخص». Spans only — see
    // `LEAVE_COLLOCATIONS` for why «سر» and «کار» must never become leave vocabulary.
    collocations: LEAVE_COLLOCATIONS,
    // The SELF-SERVICE term set: leave nouns plus the first-person absence verbs (see
    // `SELF_LEAVE_TERMS`).
    terms: composeTerms(SELF_LEAVE_TERMS, REQUEST_VERBS),
    priority: 40,
  },
  {
    id: 'hr.leave.mine',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'leave',
    permission: Permissions.HR_LEAVE_READ_SELF,
    route: '/home/hr/leave',
    label: 'دیدن مرخصیهای من',
    description: 'فهرست درخواستهای مرخصی خودتان و مانده استحقاقی.',
    reason: 'درخواستهای مرخصی خودتان در همین صفحه فهرست شدهاند.',
    utterances: ['مرخصیهای من', 'مانده مرخصی من چقدر است', 'وضعیت درخواست مرخصی من'],
    terms: composeTerms(SELF_LEAVE_TERMS, SELF_SCOPE, SEARCH_VERBS),
    priority: 22,
  },
  {
    id: 'hr.leave.approvals',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'leave',
    permission: Permissions.HR_LEAVE_APPROVE,
    route: '/home/hr/leave/approvals',
    label: 'تأیید درخواستهای مرخصی',
    description: 'کارتابل درخواستهای مرخصی که منتظر تصمیم شما هستند.',
    reason: 'درخواستهای مرخصی در انتظار تأیید شما در این کارتابلاند.',
    utterances: [
      'درخواستهایی که باید تأیید کنم',
      'تأیید مرخصی کارمندان',
      'مرخصیهای در انتظار تأیید',
      'کارتابل مرخصی',
    ],
    terms: composeTerms(LEAVE_TERMS, APPROVAL_VERBS),
    priority: 26,
  },
  {
    id: 'hr.leave.team',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'leave',
    permission: Permissions.HR_LEAVE_READ_TEAM,
    route: '/home/hr/leave/team',
    label: 'مرخصیهای تیم من',
    description: 'گزارش مرخصی اعضای تیم تحت مدیریت شما.',
    reason: 'مرخصی اعضای تیم شما در این صفحه گزارش میشود.',
    utterances: ['مرخصی تیم من', 'مرخصی همکاران زیرمجموعه', 'غیبتهای تیم'],
    terms: composeTerms(LEAVE_TERMS, ['تیم', 'زیرمجموعه', 'اعضای تیم']),
    priority: 16,
  },
  {
    id: 'hr.leave.policies',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'leave',
    permission: Permissions.HR_LEAVE_POLICY,
    route: '/home/hr/leave-policies',
    label: 'سیاستهای مرخصی',
    description: 'تعریف و ویرایش سیاستهای مرخصی سازمان.',
    reason: 'سیاستهای مرخصی سازمان در این صفحه نگهداری میشوند.',
    utterances: ['سیاستهای مرخصی', 'قوانین مرخصی سازمان', 'انواع مرخصی'],
    // The page's own subject words as SINGLE words, plus the phrases people type. A list of phrases
    // alone leaves an entry with no vocabulary at all once spans stop contributing tokens.
    terms: composeTerms(['سیاست', 'قوانین', 'آییننامه', 'سیاست مرخصی', 'قوانین مرخصی', 'انواع مرخصی', 'آییننامه مرخصی']),
    priority: 10,
  },
  {
    id: 'hr.mission.create',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'mission',
    // `POST /hr/missions/me` — same self-service shape as leave.
    permission: Permissions.HR_MISSION_READ_SELF,
    route: '/home/hr/missions',
    label: 'ثبت درخواست مأموریت',
    description: 'ثبت مأموریت کاری برای خودتان و پیگیری وضعیت آن.',
    reason: 'ثبت و پیگیری مأموریت از همین صفحه انجام میشود.',
    utterances: [
      'میخوام مأموریت ثبت کنم',
      'درخواست مأموریت کاری',
      'مأموریت برای شهرستان ثبت کن',
      'چطور مأموریت ثبت کنم',
    ],
    // «شهر دیگری», «برای کار شرکت»: business travel with none of the mission vocabulary, as spans
    // rather than as words, so «شهر» and «کار» stay neutral.
    collocations: MISSION_COLLOCATIONS,
    terms: composeTerms(MISSION_TERMS, REQUEST_VERBS),
    priority: 40,
  },
  {
    id: 'hr.mission.mine',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'mission',
    permission: Permissions.HR_MISSION_READ_SELF,
    route: '/home/hr/missions',
    label: 'دیدن مأموریتهای من',
    description: 'فهرست درخواستهای مأموریت خودتان و وضعیت آنها.',
    reason: 'درخواستهای مأموریت خودتان در همین صفحه فهرست شدهاند.',
    utterances: ['مأموریتهای من', 'وضعیت مأموریت من', 'مأموریتهای ثبتشده من'],
    terms: composeTerms(MISSION_TERMS, SELF_SCOPE, SEARCH_VERBS),
    priority: 22,
  },
  {
    id: 'hr.mission.approvals',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'mission',
    permission: Permissions.HR_MISSION_APPROVE,
    route: '/home/hr/missions/approvals',
    label: 'تأیید درخواستهای مأموریت',
    description: 'کارتابل درخواستهای مأموریت که منتظر تصمیم شما هستند.',
    reason: 'درخواستهای مأموریت در انتظار تأیید شما در این کارتابلاند.',
    utterances: [
      'مأموریتهای در انتظار تأیید',
      'تأیید مأموریت کارمندان',
      'درخواستهایی که باید تأیید کنم',
    ],
    terms: composeTerms(MISSION_TERMS, APPROVAL_VERBS),
    priority: 24,
  },
  {
    id: 'hr.mission.team',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'mission',
    permission: Permissions.HR_MISSION_READ_TEAM,
    route: '/home/hr/missions/team',
    label: 'مأموریتهای تیم من',
    description: 'گزارش مأموریت اعضای تیم تحت مدیریت شما.',
    reason: 'مأموریت اعضای تیم شما در این صفحه گزارش میشود.',
    utterances: ['مأموریت تیم من', 'مأموریت زیرمجموعهها'],
    terms: composeTerms(MISSION_TERMS, ['تیم', 'زیرمجموعه', 'اعضای تیم']),
    priority: 14,
  },
  {
    id: 'hr.attendance.mine',
    domain: 'hr',
    moduleId: 'hr',
    // Attendance is gated at the MODULE level only: HR declares no attendance feature, so the
    // feature id is deliberately absent rather than invented.
    permission: Permissions.HR_ATTENDANCE_READ_SELF,
    route: '/home/hr/my-attendance',
    label: 'ترددهای من',
    description: 'ورود و خروج، کارکرد و اضافهکار خودتان.',
    reason: 'ترددهای خودتان در همین صفحه نمایش داده میشوند.',
    utterances: ['ترددهای من', 'کارکرد این ماه من', 'ورود و خروج من'],
    // «چند ساعت کار کردهام» — the phase's hours-worked sentence, as a span: «ساعت» and «کار» on
    // their own are ordinary office words and must stay that way.
    collocations: ATTENDANCE_COLLOCATIONS,
    terms: composeTerms(ATTENDANCE_TERMS, SELF_SCOPE),
    priority: 26,
  },
  {
    id: 'hr.attendance.register',
    domain: 'hr',
    moduleId: 'hr',
    permission: Permissions.HR_ATTENDANCE_READ,
    route: '/home/hr/attendance',
    label: 'تردد همه کارکنان',
    description: 'تردد و کارکرد کارکنان سازمان با امکان اصلاح.',
    reason: 'تردد کارکنان در همین صفحه ثبت و مرور میشود.',
    utterances: ['تردد کارکنان', 'حضور و غیاب همه', 'اصلاح تردد'],
    terms: composeTerms(ATTENDANCE_TERMS, SEARCH_VERBS),
    priority: 18,
  },
  {
    id: 'hr.attendance.traffic',
    domain: 'hr',
    moduleId: 'hr',
    permission: Permissions.HR_ATTENDANCE_READ,
    route: '/home/hr/traffic-report',
    label: 'گزارش تردد پرسنل',
    description: 'گزارش تحلیلی تردد کارکنان در یک بازه زمانی.',
    reason: 'گزارش تردد پرسنل از همین صفحه گرفته میشود.',
    utterances: ['گزارش تردد پرسنل', 'آمار حضور و غیاب'],
    terms: composeTerms(ATTENDANCE_TERMS, ['گزارش', 'آمار', 'پرسنل']),
    priority: 14,
  },
  {
    id: 'hr.employee.search',
    domain: 'hr',
    moduleId: 'hr',
    permission: Permissions.HR_EMPLOYEES_READ,
    route: '/home/hr/employees',
    label: 'جستجوی کارکنان',
    description: 'پرونده شغلی کارکنان: مشخصات، سمت و اطلاعات سازمانی.',
    reason: 'پرونده کارکنان در همین صفحه جستجو میشود.',
    utterances: ['پرونده کارمند فلانی', 'کارکنان واحد مالی', 'اطلاعات پرسنلی'],
    terms: composeTerms(
      ['کارکنان', 'کارمند', 'پرسنل', 'پرسنلی', 'اطلاعات پرسنلی', 'پرونده پرسنلی', 'نیروی انسانی'],
      SEARCH_VERBS,
    ),
    priority: 24,
  },
  {
    id: 'hr.positions.view',
    domain: 'hr',
    moduleId: 'hr',
    permission: Permissions.HR_POSITIONS_READ,
    route: '/home/hr/positions',
    label: 'مشاغل و سمتهای سازمانی',
    description: 'فهرست سمتهای تعریفشده در ساختار سازمانی.',
    reason: 'مشاغل سازمان در همین صفحه فهرست شدهاند.',
    utterances: ['سمتهای سازمان', 'مشاغل تعریفشده', 'پست سازمانی'],
    terms: ['سمت', 'پست سازمانی', 'مشاغل', 'عنوان شغلی'],
    priority: 10,
  },
  {
    id: 'hr.organization.view',
    domain: 'hr',
    moduleId: 'hr',
    permission: Permissions.HR_ORGANIZATION_READ,
    route: '/home/hr/organization',
    label: 'ساختار سازمانی',
    description: 'واحدها و چارت سازمانی به همراه سلسلهمراتب.',
    reason: 'ساختار و چارت سازمانی در همین صفحه نمایش داده میشود.',
    utterances: ['چارت سازمانی', 'ساختار سازمان', 'واحدهای سازمان'],
    terms: ['ساختار', 'چارت', 'واحد', 'چارت سازمانی', 'ساختار سازمان', 'واحد سازمانی', 'سلسله مراتب'],
    priority: 10,
  },

  // ---------------------------------------------------------------- CORRESPONDENCE
  // NO `moduleId` ANYWHERE IN THIS GROUP, and that is a FACT ABOUT THE MODULE rather than an
  // omission: `correspondence.controller.ts` carries `@UseGuards(JwtAuthGuard)` and no
  // `@RequiresModule(...)`/`@RequiresFeature(...)` at all. Correspondence is not a separately
  // sellable capability, so there is no entitlement question to ask, and inventing one would make
  // these suggestions vanish for a reason the module does not have.
  // Every destination here is PERSONAL mail, so `permission` is `null`, matching the controller's
  // own absence of `@Roles(...)` on its personal routes.
  {
    id: 'correspondence.search',
    domain: 'correspondence',
    permission: null,
    route: '/home/correspondence/search',
    label: 'جستجوی مکاتبات',
    description: 'جستجوی متن نامهها، پیشنویسها و مکاتبات اداری.',
    reason: 'متن مکاتبات با همین واژهها جستجو میشود.',
    utterances: ['نامه مربوط به فلان موضوع', 'مکاتبه با آن شرکت', 'جستجوی نامه'],
    terms: composeTerms(['نامه', 'مکاتبه', 'مکاتبات', 'بایگانی نامه', 'متن نامه'], SEARCH_VERBS),
    priority: 25,
  },
  {
    id: 'correspondence.new',
    domain: 'correspondence',
    permission: null,
    route: '/home/correspondence/new',
    label: 'نگارش نامه جدید',
    description: 'ساخت پیشنویس مکاتبه جدید با قالب سازمانی.',
    reason: 'نگارش مکاتبه جدید از همین صفحه آغاز میشود.',
    utterances: ['میخوام نامه بنویسم', 'نگارش مکاتبه جدید', 'پیشنویس نامه'],
    terms: composeTerms(['نگارش نامه', 'نامه جدید', 'نوشتن نامه', 'مکاتبه جدید'], REQUEST_VERBS),
    priority: 24,
  },
  {
    id: 'correspondence.drafts',
    domain: 'correspondence',
    permission: null,
    route: '/home/correspondence/drafts',
    label: 'پیشنویسهای من',
    description: 'مکاتبات ناتمام و پیشنویسهای ذخیرهشده شما.',
    reason: 'پیشنویسهای شما در همین صفحه نگهداری میشوند.',
    utterances: ['پیشنویسهای من', 'نامههای ناتمام', 'نامه ذخیرهشده'],
    terms: composeTerms(['پیشنویس', 'نامه ناتمام', 'ذخیرهشده'], SELF_SCOPE),
    priority: 14,
  },
  {
    id: 'correspondence.sent',
    domain: 'correspondence',
    permission: null,
    route: '/home/correspondence/sent',
    label: 'مکاتبات ارسالی',
    description: 'نامهها و مکاتباتی که شما ارسال کردهاید.',
    reason: 'مکاتبات ارسالی شما در همین صفحه فهرست شدهاند.',
    utterances: ['نامههای ارسالی من', 'چه نامهای فرستادم', 'ارسالیها'],
    terms: composeTerms(['ارسالی', 'نامههای ارسالی', 'مکاتبات ارسالی'], SELF_SCOPE),
    priority: 14,
  },
  {
    id: 'correspondence.inbox',
    domain: 'correspondence',
    permission: null,
    route: '/home/correspondence',
    label: 'کارتابل مکاتبات',
    description: 'نامههای در جریان و مکاتباتی که به شما ارجاع شده است.',
    reason: 'نامههای در جریان شما در کارتابل مکاتباتاند.',
    utterances: ['نامههای در جریان', 'کارتابل نامهها', 'مکاتبات من'],
    terms: composeTerms(
      ['کارتابل نامه', 'نامه در جریان', 'ارجاع نامه', 'دریافتی', 'نامه دریافتی'],
      SELF_SCOPE
    ),
    priority: 12,
  },

  // ---------------------------------------------------------------- COMMERCE
  {
    id: 'commerce.purchase.create',
    domain: 'commerce',
    moduleId: 'commerce',
    featureId: 'purchase',
    permission: Permissions.COMMERCE_MANAGE,
    route: '/home/commerce/purchases/new',
    label: 'ثبت درخواست خرید',
    description: 'ایجاد درخواست خرید جدید در چرخه تأیید تجاری.',
    reason: 'ثبت درخواست خرید از همین صفحه انجام میشود.',
    utterances: ['میخوام درخواست خرید بزنم', 'ثبت درخواست خرید جدید', 'خرید کالا درخواست'],
    // «ثبت درخواست خرید» is the page's own phrase and it is a SPAN, not a token: the words around
    // «خرید» are ordinary, and the create page is distinguished from the tracking list by them.
    terms: composeTerms(
      ['درخواست خرید', 'ثبت خرید', 'خرید کالا', 'سفارش خرید', 'ثبت درخواست خرید', 'ثبت درخواست خرید جدید'],
      REQUEST_VERBS
    ),
    priority: 34,
  },
  {
    id: 'commerce.purchase.search',
    domain: 'commerce',
    moduleId: 'commerce',
    featureId: 'purchase',
    permission: Permissions.COMMERCE_READ,
    route: '/home/commerce/purchases',
    label: 'جستجوی درخواستهای خرید',
    description: 'فهرست و پیگیری درخواستهای خرید سازمان.',
    reason: 'درخواستهای خرید با همین واژهها فهرست میشوند.',
    utterances: ['وضعیت درخواست خرید', 'درخواستهای خرید باز', 'خریدهای در جریان'],
    terms: composeTerms(['درخواست خرید', 'خرید', 'سفارش خرید', 'چرخه خرید'], SEARCH_VERBS),
    priority: 20,
  },
  {
    id: 'commerce.supplier.search',
    domain: 'commerce',
    moduleId: 'commerce',
    featureId: 'purchase',
    permission: Permissions.COMMERCE_READ,
    route: '/home/commerce/suppliers',
    label: 'جستجوی تأمینکنندگان',
    description: 'اطلاعات تأمینکنندگان، مانده حساب و سابقه خرید.',
    reason: 'تأمینکنندگان با همین واژهها جستجو میشوند.',
    utterances: ['اطلاعات تأمینکننده', 'مانده حساب تأمینکننده', 'فهرست فروشندگان'],
    terms: composeTerms(
      ['تامین کننده', 'تأمینکننده', 'فروشنده', 'پیمانکار', 'مانده حساب'],
      SEARCH_VERBS,
    ),
    priority: 18,
  },

  // ---------------------------------------------------------------- INVENTORY
  // Inventory declares exactly one feature (`stock`), which covers warehouses, items and the
  // ledger — so every entry below carries the same module/feature pair and differs only in the
  // permission its destination enforces.
  {
    id: 'inventory.stock.lookup',
    domain: 'inventory',
    moduleId: 'inventory',
    featureId: 'stock',
    permission: Permissions.INVENTORY_READ,
    route: '/home/inventory/stock',
    label: 'موجودی کالا در انبار',
    description: 'مانده موجودی کالاها به تفکیک انبار و محل نگهداری.',
    reason: 'مانده موجودی از همین صفحه خوانده میشود.',
    utterances: ['موجودی کالا چقدر است', 'مانده انبار', 'موجودی فلان قطعه', 'کالا در انبار هست'],
    // «مانده» is the word for a BALANCE and it belongs to the balance page; «مانده کالا» and
    // «موجودی انبار» stay as phrases because that is how they are typed.
    terms: composeTerms(
      ['موجودی', 'مانده', 'انبار', 'استوک', 'مانده کالا', 'مانده انبار', 'موجودی انبار'],
      SEARCH_VERBS
    ),
    priority: 32,
  },
  {
    id: 'inventory.item.search',
    domain: 'inventory',
    moduleId: 'inventory',
    featureId: 'stock',
    permission: Permissions.INVENTORY_READ,
    route: '/home/inventory/items',
    label: 'جستجوی اقلام انبار',
    description: 'کاتالوگ اقلام: کد کالا، واحد شمارش و مشخصات.',
    reason: 'اقلام انبار در همین صفحه فهرست شدهاند.',
    utterances: ['کد کالا را میخواهم', 'فهرست اقلام', 'مشخصات قطعه'],
    terms: composeTerms(['کالا', 'قلم', 'کد کالا', 'اقلام', 'قطعه'], SEARCH_VERBS),
    priority: 20,
  },
  {
    id: 'inventory.movement.search',
    domain: 'inventory',
    moduleId: 'inventory',
    featureId: 'stock',
    permission: Permissions.INVENTORY_READ,
    route: '/home/inventory/movements',
    label: 'گردش کالا و تراکنشهای انبار',
    description: 'ورود، خروج و انتقالهای ثبتشده روی موجودی.',
    reason: 'گردش کالا در همین صفحه ثبت و مرور میشود.',
    utterances: ['گردش کالا', 'ورود و خروج انبار', 'رسید انبار', 'حواله انبار'],
    terms: composeTerms(['گردش کالا', 'رسید انبار', 'حواله انبار', 'ورود انبار', 'خروج انبار'], SEARCH_VERBS),
    priority: 16,
  },
  {
    id: 'inventory.warehouse.search',
    domain: 'inventory',
    moduleId: 'inventory',
    featureId: 'stock',
    permission: Permissions.INVENTORY_READ,
    route: '/home/inventory/warehouses',
    label: 'انبارها و محلهای نگهداری',
    description: 'فهرست انبارها و محلهای نگهداری تعریفشده.',
    reason: 'انبارها و محلها در همین صفحه تعریف شدهاند.',
    utterances: ['انبارهای سازمان', 'محل نگهداری کالا', 'انبار مرکزی'],
    terms: ['انبار', 'انبار مرکزی', 'محل نگهداری', 'قفسه'],
    priority: 12,
  },

  // ---------------------------------------------------------------- PRODUCTION
  {
    id: 'production.bom.search',
    domain: 'production',
    moduleId: 'production',
    featureId: 'bom',
    permission: Permissions.PRODUCTION_BOM_READ,
    route: '/home/production',
    label: 'جستجوی فرمول ساخت و درخت محصول',
    description: 'فهرست BOMهای تعریفشده و اجزای هر محصول.',
    reason: 'فرمولهای ساخت در همین صفحه فهرست شدهاند.',
    utterances: ['فرمول ساخت محصول', 'درخت محصول', 'اجزای محصول', 'BOM را ببینم'],
    terms: composeTerms(['فرمول ساخت', 'درخت محصول', 'اجزای محصول', 'ساخت'], SEARCH_VERBS),
    priority: 22,
  },
  {
    id: 'production.bom.create',
    domain: 'production',
    moduleId: 'production',
    featureId: 'bom',
    permission: Permissions.PRODUCTION_BOM_MANAGE,
    route: '/home/production/new',
    label: 'تعریف فرمول ساخت جدید',
    description: 'ایجاد و مسیردهی BOM جدید برای یک محصول.',
    reason: 'تعریف فرمول ساخت از همین صفحه انجام میشود.',
    utterances: ['میخوام فرمول ساخت بسازم', 'تعریف BOM جدید', 'ساخت فرمول محصول'],
    terms: composeTerms(['تعریف فرمول ساخت', 'فرمول ساخت جدید', 'BOM جدید'], REQUEST_VERBS),
    priority: 28,
  },

  // ---------------------------------------------------------------- FINANCIAL
  {
    id: 'financial.check.search',
    domain: 'financial',
    moduleId: 'financial',
    featureId: 'check-request',
    permission: Permissions.FINANCIAL_CHECK_READ,
    route: '/home/financial/check-requests',
    label: 'درخواستهای صدور چک',
    description: 'فهرست درخواستهای چک و وضعیت هر یک در چرخه.',
    reason: 'درخواستهای چک در همین صفحه پیگیری میشوند.',
    utterances: ['درخواست چک من', 'وضعیت چک', 'چکهای در جریان'],
    terms: composeTerms(['چک', 'درخواست چک', 'صدور چک', 'چرخه چک'], SEARCH_VERBS),
    priority: 26,
  },
  {
    id: 'financial.check.create',
    domain: 'financial',
    moduleId: 'financial',
    featureId: 'check-request',
    permission: Permissions.FINANCIAL_CHECK_MANAGE,
    route: '/home/financial/check-requests/new',
    label: 'ثبت درخواست چک',
    description: 'ایجاد درخواست صدور چک و ارسال آن به چرخه تأیید.',
    reason: 'ثبت درخواست چک از همین صفحه انجام میشود.',
    utterances: ['میخوام درخواست چک بزنم', 'ثبت درخواست چک جدید'],
    // «درخواست چک» and «صدور چک» are shared with the tracking page ON PURPOSE: the sentence alone
    // does not say which of the two the person wants, and `priority` is what makes the filing page
    // the safer default (see `IntentDefinition.priority`).
    terms: composeTerms(
      ['چک', 'درخواست چک', 'صدور چک', 'چک جدید', 'ثبت درخواست چک', 'درخواست چک جدید', 'صدور چک جدید'],
      REQUEST_VERBS
    ),
    priority: 34,
  },

  // ---------------------------------------------------------------- REPORTING
  // These are the ANALYTIC destinations, not the operational ones: they exist so that a question
  // phrased as "report/statistics for X" lands on the module's report surface instead of its
  // working list. `moduleId`/`featureId` therefore name the module that OWNS the data, which is
  // exactly what the report controller's own `@RequiresModule`/`@RequiresFeature` name.
  {
    id: 'reporting.hr.leave',
    domain: 'reporting',
    moduleId: 'hr',
    featureId: 'leave',
    permission: Permissions.HR_LEAVE_READ,
    route: '/home/reporting/hr/leave-requests',
    label: 'گزارش مرخصی کارکنان',
    description: 'گزارش تحلیلی درخواستهای مرخصی سازمان با خروجی Excel و Word.',
    reason: 'گزارش مرخصی از همین صفحه گرفته میشود.',
    utterances: ['گزارش مرخصی', 'آمار مرخصی کارکنان', 'گزارش مرخصی ماهانه'],
    terms: composeTerms(LEAVE_TERMS, ['گزارش', 'آمار']),
    priority: 12,
  },
  {
    id: 'reporting.hr.mission',
    domain: 'reporting',
    moduleId: 'hr',
    featureId: 'mission',
    permission: Permissions.HR_MISSION_READ,
    route: '/home/reporting/hr/mission-requests',
    label: 'گزارش مأموریت کارکنان',
    description: 'گزارش تحلیلی درخواستهای مأموریت سازمان با خروجی Excel و Word.',
    reason: 'گزارش مأموریت از همین صفحه گرفته میشود.',
    utterances: ['گزارش مأموریت', 'آمار مأموریتها', 'گزارش مأموریت ماهانه'],
    terms: composeTerms(MISSION_TERMS, ['گزارش', 'آمار']),
    priority: 12,
  },
  {
    id: 'reporting.hr.traffic',
    domain: 'reporting',
    moduleId: 'hr',
    permission: Permissions.HR_ATTENDANCE_READ,
    route: '/home/reporting/hr/personnel-traffic',
    label: 'گزارش تردد پرسنل',
    description: 'گزارش حضور و غیاب پرسنل در بازه زمانی با خروجی Excel و Word.',
    reason: 'گزارش تردد پرسنل از همین صفحه گرفته میشود.',
    utterances: ['گزارش حضور و غیاب', 'آمار تردد پرسنل', 'گزارش کارکرد ماهانه'],
    terms: composeTerms(ATTENDANCE_TERMS, ['گزارش', 'آمار']),
    priority: 12,
  },
  {
    id: 'reporting.purchase',
    domain: 'reporting',
    moduleId: 'commerce',
    featureId: 'purchase',
    permission: Permissions.COMMERCE_READ,
    route: '/home/reporting/purchase-requests',
    label: 'گزارش درخواستهای خرید',
    description: 'گزارش تحلیلی درخواستهای خرید سازمان با خروجی Excel و Word.',
    reason: 'گزارش درخواستهای خرید از همین صفحه گرفته میشود.',
    utterances: ['گزارش خرید', 'آمار درخواستهای خرید', 'گزارش خرید ماهانه'],
    terms: composeTerms(['درخواست خرید', 'خرید'], ['گزارش', 'آمار']),
    priority: 12,
  },
  {
    id: 'reporting.payment',
    domain: 'reporting',
    moduleId: 'commerce',
    featureId: 'purchase',
    permission: Permissions.COMMERCE_READ,
    route: '/home/reporting/commerce/payment-history',
    label: 'گزارش سابقه پرداخت',
    description: 'سابقه پرداختهای ثبتشده روی درخواستهای خرید.',
    reason: 'سابقه پرداخت از همین صفحه گزارش میشود.',
    utterances: ['سابقه پرداخت', 'پرداختهای انجامشده', 'گزارش پرداخت به تأمینکننده'],
    terms: composeTerms(['پرداخت', 'سابقه پرداخت', 'تسویه'], ['گزارش', 'آمار']),
    priority: 12,
  },
  {
    id: 'reporting.production',
    domain: 'reporting',
    moduleId: 'production',
    featureId: 'bom',
    permission: Permissions.PRODUCTION_BOM_READ,
    route: '/home/reporting/production',
    label: 'گزارش تولید و فرمول ساخت',
    description: 'گزارش تحلیلی BOMها و چرخه ساخت.',
    reason: 'گزارش تولید از همین صفحه گرفته میشود.',
    utterances: ['گزارش تولید', 'گزارش فرمول ساخت', 'آمار BOM'],
    terms: composeTerms(['فرمول ساخت', 'تولید'], ['گزارش', 'آمار']),
    priority: 10,
  },

  // NO `reporting.check_requests` ENTRY, AND ITS ABSENCE IS A FINDING.
  //
  // The Financial report surface in `apps/web` is `/home/reporting/check-requests/[id]` — a DETAIL
  // page that requires an id the searcher does not have. There is no report LIST page to navigate
  // to, so a suggestion would either be a dead link or a duplicate of
  // `financial.check.search` (which is where a user asking about checks actually wants to land).
  // The catalogue spec walks the route tree and fails on a route with no page, which is how this was
  // caught; the honest fix is an absent entry, not an invented page.
];
