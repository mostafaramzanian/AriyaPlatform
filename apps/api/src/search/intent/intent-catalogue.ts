/**
 * PHASE P-INTENT (committed in PHASE SEARCH-14): the catalogue of discoverable capabilities.
 *
 * EVERY ENTRY IS A CLAIM THAT CAN BE CHECKED, and each of the four claims below was checked
 * against the code that owns it rather than assumed:
 *
 *   route       a page that exists under `apps/web/src/app` (all eight were verified on disk);
 *   permission  the string that route's own `@Roles(...)` decorator enforces, or `null` when the
 *               route carries none — never invented, never "the closest existing permission";
 *   moduleId    present ONLY where the destination controller carries
 *               `@RequiresModule(...)`/`@RequiresFeature(...)`. Measured: among the eight, ONLY the
 *               two HR controllers do (`leave-requests.controller.ts`, `mission.controller.ts`).
 *               `announcements`, `surveys`, `calendar`, `messaging`, `users` and `correspondence`
 *               carry none, so declaring a module for them would invent an entitlement condition
 *               that no provisioning row could ever satisfy;
 *   vocabulary  `terms` are subject words, `collocations` are expressions that are evidence as a
 *               WHOLE and whose individual words must not become vocabulary. The distinction is
 *               load-bearing — see `IntentDefinition.collocations` and `intent-vocabulary.ts`.
 *
 * WHY THE HR MODULE IDS ARE LITERALS HERE RATHER THAN IMPORTS
 * ----------------------------------------------------------
 * `HR_MODULE_ID` and `HR_FEATURE` live in `apps/api/src/modules/hr/hr.constants.ts`. Importing
 * them into the search capability would make Core's search depend on the HR bounded context in
 * order to describe a destination that Core does not otherwise know exists — the exact
 * coupling the modules are isolated to prevent (and `hr-isolation.spec.ts` asserts that boundary).
 * The strings are therefore written here, and the thing that keeps them true is not a comment but
 * the entitlement registry: a wrong module id resolves to no provisioning row, the availability
 * stage fails closed, and the suggestion simply never appears. `intent-catalogue.spec.ts` pins
 * them so a divergence is a test failure rather than a silent disappearance.
 */

import { Permissions } from '../../auth/rbac/constants/permissions';
import type { IntentDefinition } from './intent.types';

export const INTENT_CATALOGUE: readonly IntentDefinition[] = [
  {
    id: 'hr.leave.create',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'leave',
    // `POST hr/leave-requests/me` — the create path on the destination page. The WEAKEST gate on
    // that page, deliberately: it is the permission a plain employee holds, so the suggestion is
    // offered to the people who can actually use it and withheld from those with no HR access.
    permission: Permissions.HR_LEAVE_READ_SELF,
    route: '/admin/hr/leave',
    label: 'ثبت درخواست مرخصی',
    description: 'ثبت مرخصی استحقاقی یا استعلاجی و دیدن مانده آن',
    reason: 'به نظر می‌رسد به ثبت یا پیگیری مرخصی نیاز دارید',
    utterances: [
      'می‌خواهم برای هفته آینده مرخصی بگیرم',
      'ثبت درخواست مرخصی استحقاقی',
      'مانده مرخصی من چقدر است',
    ],
    terms: ['مرخصی', 'استحقاقی', 'استعلاجی', 'مرخصی‌ها', 'بازمانده'],
    collocations: ['مرخصی استحقاقی', 'مرخصی استعلاجی', 'درخواست مرخصی', 'مانده مرخصی'],
    priority: 80,
  },
  {
    id: 'hr.mission.create',
    domain: 'hr',
    moduleId: 'hr',
    featureId: 'mission',
    permission: Permissions.HR_MISSION_READ_SELF,
    route: '/admin/hr/missions',
    label: 'ثبت درخواست مأموریت',
    description: 'ثبت مأموریت کاری و پیگیری وضعیت آن',
    reason: 'به نظر می‌رسد به ثبت یا پیگیری مأموریت نیاز دارید',
    utterances: [
      'برای سفر کاری درخواست مأموریت بزنم',
      'ثبت مأموریت کاری برای دو روز',
      'وضعیت درخواست مأموریت من',
    ],
    // «سفر» alone is NOT here: it is a generic word, and making it a term would make every
    // sentence about travel a mission. It appears only inside a collocation below.
    terms: ['مأموریت', 'ماموریت', 'اعزام', 'مأموریتها'],
    collocations: ['مأموریت کاری', 'درخواست مأموریت', 'سفر کاری', 'هزینه سفر'],
    priority: 70,
  },
  {
    id: 'correspondence.search',
    domain: 'correspondence',
    // NO `moduleId`: `correspondence.controller.ts` carries `@UseGuards(JwtAuthGuard)` and no
    // `@RequiresModule(...)`, so there is no provisioning row that could withhold this route.
    // Declaring one would make the availability stage ask the entitlement registry a question
    // with no answer, and the suggestion would silently never appear.
    permission: null,
    route: '/admin/correspondence/search',
    label: 'جست‌وجوی نامه‌ها',
    description: 'جست‌وجو در نامه‌های دریافتی، ارسالی و پیش‌نویس‌ها',
    reason: 'به نظر می‌رسد دنبال یک نامه یا مکاتبه هستید',
    utterances: [
      'نامه‌های در جریان را نشان بده',
      'جست‌وجو در نامه‌های ارسالی',
      'شماره نامه را پیدا کن',
    ],
    terms: ['نامه', 'نامه‌ها', 'مکاتبه', 'مکاتبات', 'بایگانی', 'پیش‌نویس'],
    collocations: ['نامه اداری', 'نامه رسمی', 'شماره نامه', 'بایگانی نامه'],
    priority: 60,
  },
  {
    id: 'core.announcements',
    domain: 'core',
    // `GET announcements` carries no `@Roles(...)` — reading the tenant's announcements is an
    // ordinary authenticated surface. Only `management` and the write paths are gated by
    // `announcements.manage`, and this intent points at the READ page.
    permission: null,
    route: '/admin/announcements',
    label: 'اعلان‌ها',
    description: 'خواندن اعلان‌ها و اطلاعیه‌های سازمان',
    reason: 'به نظر می‌رسد دنبال اعلان یا اطلاعیه‌ای هستید',
    utterances: ['اعلان‌های جدید را ببینم', 'اطلاعیه سازمان'],
    terms: ['اعلان', 'اعلانها', 'اطلاعیه', 'اطلاعیهها', 'بخشنامه'],
    collocations: ['اعلان جدید', 'اطلاعیه سازمان'],
    priority: 50,
  },
  {
    id: 'core.surveys',
    domain: 'core',
    // `GET surveys` and `POST :id/responses` carry no `@Roles(...)` — answering a survey
    // published to your tenant is an ordinary surface. `admin.surveys.manage` gates CREATION and
    // `admin.surveys.results` gates the results, neither of which this intent points at.
    permission: null,
    route: '/admin/surveys',
    label: 'نظرسنجی‌ها',
    description: 'دیدن نظرسنجی‌های منتشرشده و پاسخ دادن به آن‌ها',
    reason: 'به نظر می‌رسد دنبال نظرسنجی هستید',
    utterances: ['نظرسنجی‌های باز را نشان بده', 'پاسخ دادن به نظرسنجی'],
    terms: ['نظرسنجی', 'نظرسنجیها', 'پرسشنامه'],
    collocations: ['نظرسنجی جدید', 'پاسخ نظرسنجی'],
    priority: 40,
  },
  {
    id: 'core.calendar',
    domain: 'core',
    // `calendar.controller.ts` states in its own header that it has NO `@Roles(...)` gate
    // anywhere, deliberately: a calendar is personal. Authentication is the only gate, so this
    // intent asks the RBAC catalogue nothing and cannot be over-restricted.
    permission: null,
    route: '/admin/calendar',
    label: 'تقویم و یادآورها',
    description: 'دیدن تقویم روز و ماه و ساختن یادآور',
    reason: 'به نظر می‌رسد دنبال تقویم یا یادآور هستید',
    utterances: ['یادآور برای فردا بگذار', 'تقویم این ماه را ببینم'],
    terms: ['تقویم', 'یادآور', 'یاداور', 'رویداد', 'میلادی', 'جلالی', 'شمسی'],
    collocations: ['یادآور جدید', 'تقویم ماه'],
    priority: 30,
  },
  {
    id: 'core.messages',
    domain: 'core',
    // No `@Roles(...)` on `messaging.controller.ts` either — a conversation is personal, not an
    // administrative surface. Again authentication is the only gate.
    permission: null,
    route: '/admin/messages',
    label: 'پیام‌ها و گفت‌وگوها',
    description: 'دیدن گفت‌وگوها و فرستادن پیام',
    reason: 'به نظر می‌رسد دنبال یک گفت‌وگو یا پیام هستید',
    utterances: ['پیام‌های خوانده‌نشده را نشان بده', 'برای همکارم پیام بفرست'],
    terms: ['پیام', 'پیامها', 'گفتگو', 'گفتوگو', 'مکالمه'],
    collocations: ['پیام جدید', 'گفتگوی خصوصی'],
    priority: 20,
  },
  {
    id: 'core.directory',
    domain: 'core',
    // `GET users/directory` carries `@Roles(admin.users.read)` — the ONLY one of the eight Core
    // destinations that is RBAC-gated, and the gate is stated by the destination itself.
    permission: Permissions.ADMIN_USERS_READ,
    route: '/admin/directory',
    label: 'دفترچه تلفن سازمانی',
    description: 'جست‌وجوی همکاران و دیدن مشخصات تماس آن‌ها',
    reason: 'به نظر می‌رسد دنبال مشخصات یک همکار هستید',
    utterances: ['شماره داخلی همکارم را پیدا کن', 'دفترچه تلفن سازمان'],
    terms: ['همکار', 'دفترچه', 'تلفن', 'داخلی', 'پرسنل', 'کارمند'],
    collocations: ['شماره داخلی', 'دفترچه تلفن', 'مشخصات همکار'],
    priority: 10,
  },
];
