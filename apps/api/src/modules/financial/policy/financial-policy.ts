import { Permissions } from '../../../auth/rbac/constants/permissions';
import type { FinancialConfigurationScope } from '../settings/settings';

/**
 * WP-FINANCIAL-CONFIGURATION-AND-POLICY-MANAGEMENT — THE TAXONOMY.
 *
 * WHAT PROBLEM THIS FILE ANSWERS
 * ------------------------------
 * «تنظیمات مالی» is not one thing. A base-currency choice, a chart of accounts, a rounding
 * difference account, an exchange-rate source and a retry interval are five different kinds of
 * fact with five different owners, five lifetimes and five different reasons they may be
 * unavailable on a given day. A settings surface that renders them as one list of key/value
 * boxes is how a tenant ends up able to type a rate policy no authority has approved.
 *
 * So every policy area is CLASSIFIED here, once, and the classification travels with it: which
 * OWNER holds it, which SCOPE it may be stated at, which of §16's seven classes it belongs to,
 * and WHETHER it is live, previewable or blocked — and by exactly what.
 *
 * THE AVAILABILITY LADDER HAS THREE RUNGS, NOT TWO
 * ------------------------------------------------
 * `settings-sections.ts` distinguishes `ACTIVE` (a persisted editor exists) from `PREPARED` (no
 * engine at all). This work package needs the rung between them, because it implements
 * something that is genuinely neither:
 *
 *   `LIVE`     — the value is persisted AND read by a runtime path.
 *   `PREVIEW`  — a real, tested engine exists (validation, resolution, simulation) but the
 *                DURABLE half is withheld for want of an owner-authorized schema change. The
 *                engine's answers are true; they are simply not stored.
 *   `PREPARED` — nothing exists yet.
 *
 * `PREVIEW` is deliberately not called `ACTIVE`: §18 forbids claiming
 * `WP_FINANCIAL_CONFIGURATION_IMPLEMENTED_AND_VERIFIED` while persistence is missing, and a
 * state name is the first place that claim would be made. It is also not called `PREPARED`: the
 * validation engine really runs, and hiding it would understate what a reviewer can exercise.
 *
 * A BLOCKED AREA IS NEVER SHOWN AS CONFIGURED. Every non-`LIVE` area names its dependencies by
 * CODE, and `financialPolicyReadiness()` — the only function that may answer "is this
 * configured?" — cannot return `READY` while any area is not `LIVE`. There is no override flag,
 * because a flag that turned a missing authority green would be the bypass §16 forbids.
 *
 * ADR-0007 ADDS A SECOND AXIS, AND IT IS NOT A SECOND SCOPE
 * ---------------------------------------------------------
 * The ACCEPTED ADR (`docs/ADR/ADR-0007-TENANT-TO-BOOK-POLICY-INHERITANCE.md`) makes
 * tenant→Book inheritance the approved direction: a Book inherits a tenant's PUBLISHED
 * configuration and may override it — but only in the areas the catalogue marks `INHERITABLE`,
 * never against a `MANDATORY` constraint, and never by weakening a posted document.
 *
 * That axis is stated here as `ownership`: a KIND with an AUTHORITY, not a second `scopeLevel`.
 * It changes no behaviour in this file. No area is inheritable today, so `bookOverrideAllowed()`
 * answers `false` everywhere — which is §3.4's fail-closed rule, already in force by construction
 * because no Book-level model exists to read from. The axis is here now so that the day a Book
 * layer is added, "may this Book override?" is a question with one answer in one place instead of
 * a convention spread across a resolver and two screens.
 */

/**
 * The owner of a policy area. NOT the owner of the SCREEN: the Platform Settings module renders
 * every one of these, while the data stays with its owner (`§2`). A `CORE`-owned or
 * `ACCOUNTING`-owned policy is not stored in `finance_db` merely because it appears under the
 * Financial tab.
 */
export const FINANCIAL_POLICY_OWNER = ['FINANCIAL', 'ACCOUNTING', 'CORE', 'PLATFORM'] as const;
export type FinancialPolicyOwner = (typeof FINANCIAL_POLICY_OWNER)[number];

/**
 * The scope a value may legitimately be stated at (`§4`).
 *
 * `SOURCE_EVENT` is its own rung, not a flavour of `BOOK`: an event→account rule is about WHICH
 * DOCUMENT STATE produces a posting, and a per-book rule with no event in it cannot distinguish
 * an issued cheque from a delivered one.
 */
export const FINANCIAL_POLICY_SCOPE_LEVEL = [
  'PLATFORM',
  'TENANT',
  'LEGAL_ENTITY',
  'BOOK',
  'SOURCE_EVENT',
] as const;
export type FinancialPolicyScopeLevel = (typeof FINANCIAL_POLICY_SCOPE_LEVEL)[number];

/**
 * ADR-0007 §2 — WHO MAY STATE A VALUE, and at which level.
 *
 * The four kinds are the ADR's, verbatim. They are not a second spelling of `scopeLevel`: the scope
 * says WHERE an area may be stated, the kind says WHETHER a Book may state its own version and who
 * must not be able to weaken it.
 *
 *   `INHERITABLE`   — the Book inherits the tenant's published version and MAY override it.
 *   `BOOK_REQUIRED` — the value must be stated for the Book; it is never inherited.
 *   `TENANT_LOCKED` — the tenant states it and no Book may override it.
 *   `MANDATORY`     — a security, legal or accounting constraint no override may weaken.
 *
 * `INHERITABLE` IS GRANTED, NEVER ASSUMED. §3 is explicit: inheritance is allowed only where the
 * catalogue states it. So the presence of this member is not evidence that any area may inherit —
 * `bookOverrideAllowed()` is the one function that answers that, and it answers `false` for every
 * area until an owner records an explicit `INHERITABLE`. That is §3.4's "fail closed", moved one
 * step earlier than resolution: the refusal happens at the catalogue, not at the lookup.
 *
 * `MANDATORY` IS NOT A WAY TO STATE A CONFIGURABLE AREA. The constraints it names — a balanced
 * entry, a closed period, no self-approval — are enforced as guards on the posting path, where
 * nobody can edit them; an area in this catalogue exists to be edited. The member is here so the
 * vocabulary is the ADR's, and no area may use it (asserted by test).
 */
export const FINANCIAL_POLICY_OWNERSHIP_KIND = [
  'INHERITABLE',
  'BOOK_REQUIRED',
  'TENANT_LOCKED',
  'MANDATORY',
] as const;
export type FinancialPolicyOwnershipKind = (typeof FINANCIAL_POLICY_OWNERSHIP_KIND)[number];

/**
 * Why an area's kind is what it is. EVERY area states one, so a reader never has to guess whether a
 * classification was decided by the owner or derived by engineering.
 *
 *   `ADR_0007_6_NAMED`       — §6 names the area: managed at Book level, and not inherited without
 *                              an explicit policy.
 *   `ADR_0007_3_FAIL_CLOSED` — §3/§3.4 derived it: absent an explicit `INHERITABLE`, the area keeps
 *                              the level it is already stated at and no override exists.
 *   `ADR_0007_8_PENDING`     — §8's review has not produced an answer: the kind is NOT stated, so
 *                              the area carries `ownership: null` and no override is possible.
 */
export const FINANCIAL_POLICY_OWNERSHIP_AUTHORITY = [
  'ADR_0007_6_NAMED',
  'ADR_0007_3_FAIL_CLOSED',
  'ADR_0007_8_PENDING',
  'OWNER_DECISION_FL_015',
] as const;
export type FinancialPolicyOwnershipAuthority =
  (typeof FINANCIAL_POLICY_OWNERSHIP_AUTHORITY)[number];

/**
 * ADR-0007 §3 — the order in which policies are applied, first to last.
 *
 * It is DATA because it is a contract: a resolver that applied a tenant version over a Book's
 * override, or that read "no valid policy" as a reason to use a default, would be wrong in a way no
 * type could catch. `FAIL_CLOSED` is last and is the only member with no configuration behind it —
 * the absence of a valid policy is an OUTCOME, not a default.
 */
export const FINANCIAL_POLICY_RESOLUTION_PRIORITY = [
  'MANDATORY_CONSTRAINT',
  'PUBLISHED_BOOK_OVERRIDE',
  'PUBLISHED_TENANT_CONFIGURATION',
  'FAIL_CLOSED',
] as const;
export type FinancialPolicyResolutionStep = (typeof FINANCIAL_POLICY_RESOLUTION_PRIORITY)[number];

/**
 * §16's seven classes. A value is exactly one of them: "is a rounding mode a financial policy or
 * a technical setting" is the question that decides who may change it.
 */
export const FINANCIAL_POLICY_CLASS = [
  'TECHNICAL_PLATFORM_SETTING',
  'TENANT_FINANCIAL_POLICY',
  'LEGAL_ENTITY_POLICY',
  'BOOK_ACCOUNTING_POLICY',
  'SOURCE_EVENT_MAPPING',
  'INTEGRATION_RECOVERY_POLICY',
  'EXTERNAL_AUTHORITY_DEPENDENCY',
] as const;
export type FinancialPolicyClass = (typeof FINANCIAL_POLICY_CLASS)[number];

/** The three rungs. See the header for why the middle one exists. */
export const FINANCIAL_POLICY_AVAILABILITY = ['LIVE', 'PREVIEW', 'PREPARED'] as const;
export type FinancialPolicyAvailability = (typeof FINANCIAL_POLICY_AVAILABILITY)[number];
/**
 * The open decisions that withhold an area, BY CODE.
 *
 * THESE ARE NOT PLACEHOLDERS FOR WORK THE AGENT MAY DO. Each is a decision the owner (or a
 * lawyer, or a schema authority) has not made, and the code is what the overview endpoint and
 * the UI quote instead of a sentence somebody could reword. The set is closed: a new reason to
 * withhold a policy is a new member here, reviewed — never a free-text string at a call site.
 */
export const FINANCIAL_POLICY_DEPENDENCY = {
  /** `G-3` — no genuine Financial source can produce a balanced posting request today. */
  GENUINE_SOURCE_ABSENT: 'GENUINE_SOURCE_ABSENT',
  /** `G-3` — no event→account rule exists, and no table can hold one (needs `§P§17-A`). */
  EVENT_ACCOUNT_RULE_SCHEMA_ABSENT: 'EVENT_ACCOUNT_RULE_SCHEMA_ABSENT',
  /** `§P§17-A` — the Financial schema has no rule scope and no rule payload table. */
  P17_A_FINANCIAL_RULE_PERSISTENCE: 'P17_A_FINANCIAL_RULE_PERSISTENCE',
  /** `§P§17-B` — Accounting has no durable accepted rule-matrix table (`RULE_MATRIX_NOT_ACCEPTED`). */
  P17_B_ACCOUNTING_RULE_MATRIX: 'P17_B_ACCOUNTING_RULE_MATRIX',
  /** `§P§17-C` — `accounting_journal` has no active/inactive column, so "the register is
   *  active" is not a fact any code may assert; it only looks verifiable. */
  P17_C_JOURNAL_LIFECYCLE: 'P17_C_JOURNAL_LIFECYCLE',
  /** `§P§17-D` — no Core permission separates validate / approve / publish / archive. */
  P17_D_PERMISSION_GRANULARITY: 'P17_D_PERMISSION_GRANULARITY',
  /** `G-5` — the official exchange-rate authority and `rate_type` are undecided. */
  FX_AUTHORITY_UNDECIDED: 'FX_AUTHORITY_UNDECIDED',
  /** `G-8` — `accounting_outbox` cannot record retained delivery (`delivered_at` missing). */
  OUTBOX_DELIVERY_STATE_ABSENT: 'OUTBOX_DELIVERY_STATE_ABSENT',
  /** WP-E — the rounding vocabulary (`NONE`, `LINE`) is not owner-ratified as complete. */
  ROUNDING_VOCABULARY_UNRATIFIED: 'ROUNDING_VOCABULARY_UNRATIFIED',
  /** `DR-21` — the six accounting roles are not provisioned. */
  ACCOUNTING_ROLES_UNPROVISIONED: 'ACCOUNTING_ROLES_UNPROVISIONED',
  /** WP-C — no authenticated approver surface consumes an approval policy. */
  APPROVER_SURFACE_ABSENT: 'APPROVER_SURFACE_ABSENT',
} as const;
export type FinancialPolicyDependency =
  (typeof FINANCIAL_POLICY_DEPENDENCY)[keyof typeof FINANCIAL_POLICY_DEPENDENCY];

/** One dependency, with the words the settings screen shows and what it withholds. */
export interface FinancialPolicyDependencyEntry {
  readonly code: FinancialPolicyDependency;
  /** «عنوان» — the Persian label of the decision. */
  readonly title: string;
  /** What cannot be done until it is decided. */
  readonly blocks: string;
  /** True when no coding work can close it: a human must decide. */
  readonly ownerDecision: boolean;
}

export const FINANCIAL_POLICY_DEPENDENCIES: readonly FinancialPolicyDependencyEntry[] = [
  {
    code: FINANCIAL_POLICY_DEPENDENCY.GENUINE_SOURCE_ABSENT,
    title: 'منبع واقعی رویداد مالی (G-3)',
    blocks: 'ثبت خودکار سند از رویدادهای مالی؛ هیچ رویدادی امروز درخواست پست متوازن تولید نمی‌کند.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.EVENT_ACCOUNT_RULE_SCHEMA_ABSENT,
    title: 'نگاشت رویداد به حساب',
    blocks: 'ذخیرهٔ پایدار قواعد نگاشت؛ اعتبارسنجی و پیش‌نمایش بدون ذخیره‌سازی فعال است.',
    ownerDecision: false,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.P17_A_FINANCIAL_RULE_PERSISTENCE,
    title: 'مجوز §P§17-A — ماندگاری قواعد مالی',
    blocks: 'ایجاد دامنه و جدول بار مفید برای قواعد رویداد در finance_db.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.P17_B_ACCOUNTING_RULE_MATRIX,
    title: 'مجوز §P§17-B — ماتریس قواعد در Accounting',
    blocks: 'ثبت پایدار ماتریس پذیرفته‌شده در accounting_db (RULE_MATRIX_NOT_ACCEPTED).',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.P17_C_JOURNAL_LIFECYCLE,
    title: 'مجوز §P§17-C — چرخهٔ عمر دفتر روزنامه',
    blocks: 'بررسی «فعال بودن» دفتر روزنامه؛ جدول accounting_journal ستون وضعیت ندارد.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.P17_D_PERMISSION_GRANULARITY,
    title: 'مجوز §P§17-D — تفکیک مجوزها',
    blocks: 'تفکیک مجوز اعتبارسنجی، تأیید، انتشار و بایگانی در Core.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.FX_AUTHORITY_UNDECIDED,
    title: 'مرجع رسمی نرخ ارز (G-5)',
    blocks:
      'پیکربندی منبع نرخ و نوع نرخ؛ ثبت ارزی تا انتخاب مرجع به‌صورت fail-closed باقی می‌ماند.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.OUTBOX_DELIVERY_STATE_ABSENT,
    title: 'وضعیت تحویل موفق Outbox (G-8)',
    blocks:
      'پیکربندی هشدار و تلاش مجدد برای تحویل نگه‌داشته‌شده؛ accounting_outbox ستون delivered_at ندارد.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.ROUNDING_VOCABULARY_UNRATIFIED,
    title: 'واژگان سیاست گردکردن (WP-E)',
    blocks: 'اعلام NONE یا LINE به‌عنوان پیش‌فرض سراسری؛ هر مقدار ناشناخته همچنان رد می‌شود.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.ACCOUNTING_ROLES_UNPROVISIONED,
    title: 'نقش‌های حسابداری (DR-21)',
    blocks: 'اعطای مجوز پیکربندی به نقش‌های حسابداری؛ نقش‌ها هنوز ایجاد نشده‌اند.',
    ownerDecision: true,
  },
  {
    code: FINANCIAL_POLICY_DEPENDENCY.APPROVER_SURFACE_ABSENT,
    title: 'سطح تأییدکنندهٔ احرازشده (WP-C)',
    blocks: 'سیاست تأیید اصلاحات؛ سامانه هنوز سطح تأییدکنندهٔ مبتنی بر نشست ندارد.',
    ownerDecision: true,
  },
] as const;
/** One policy area of the Financial & Accounting surface. */
export interface FinancialPolicyArea {
  /** Stable machine key — never a Persian title. */
  readonly key: string;
  /** «عنوان» — what the settings screen shows. */
  readonly title: string;
  /** One line stating what the area configures. */
  readonly description: string;
  readonly policyClass: FinancialPolicyClass;
  readonly owner: FinancialPolicyOwner;
  readonly scopeLevel: FinancialPolicyScopeLevel;
  /**
   * ADR-0007 §2 — who may state this area's value, or `null` while §8's review has no answer yet.
   * `null` is a statement, not a gap: it means NO Book override is possible.
   */
  readonly ownership: FinancialPolicyOwnershipKind | null;
  /** Why `ownership` is what it is (§6 named it, §3.4 derived it, or §8 is still open). */
  readonly ownershipAuthority: FinancialPolicyOwnershipAuthority;
  readonly availability: FinancialPolicyAvailability;
  /** The decisions that withhold the area's durable half. Empty iff the area persists everything. */
  readonly blockedBy: readonly FinancialPolicyDependency[];
  /** The permission that authorizes CHANGING the area (reading the overview needs no more). */
  readonly managePermission: string;
  /**
   * The FS-1 lifecycle scope whose versioned payload carries this area, or `null`.
   * A non-null scope is what makes an editor reproducible; it is never a label.
   */
  readonly scope: FinancialConfigurationScope | null;
  /** The existing settings section whose screen renders the area, or `null` when none does. */
  readonly sectionKey: string | null;
}

/**
 * THE TWELVE AREAS of §8, as POLICY domains rather than as navigation.
 *
 * WHY SOME OF THE TWELVE BECOME ONE AREA. §8's list is a navigation proposal; `journal-registers`
 * and `adjustment-approvals` are both "a rule that decides which accounting construct a document
 * enters", and the chart/dimension pair is ONE published reference contract
 * (`financial-reference/v1`). Splitting them would create two screens writing one contract — the
 * parallel-source-of-truth failure §2 forbids. What is NOT merged is ownership: every area names
 * one owner, and a withheld area names the exact decision it waits for.
 *
 * ORDER IS THE SCREEN'S ORDER: what is live, then what is previewable, then what is blocked.
 */
export const FINANCIAL_POLICY_AREAS: readonly FinancialPolicyArea[] = [
  {
    key: 'entity-settings',
    title: 'اطلاعات پایه مالی',
    description: 'نام قانونی، واحد پول پایه و نمایشی، دقت اعشار و قالب اعداد',
    policyClass: 'TENANT_FINANCIAL_POLICY',
    owner: 'FINANCIAL',
    scopeLevel: 'TENANT',
    ownership: 'TENANT_LOCKED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'LIVE',
    blockedBy: [],
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: 'ENTITY_SETTINGS',
    sectionKey: 'entity-settings',
  },
  {
    key: 'fiscal-calendar',
    title: 'تقویم و سال مالی',
    description: 'آغاز سال مالی، تقسیم دوره‌ها و دورهٔ تعدیلی',
    policyClass: 'TENANT_FINANCIAL_POLICY',
    owner: 'FINANCIAL',
    scopeLevel: 'TENANT',
    ownership: 'TENANT_LOCKED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'LIVE',
    blockedBy: [],
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: 'FISCAL_CALENDAR',
    sectionKey: 'fiscal-calendar',
  },
  {
    key: 'chart-of-accounts',
    title: 'کدینگ حسابداری',
    description: 'ساختار حساب‌ها، پلکان کد و حساب‌های قابل ثبت',
    policyClass: 'TENANT_FINANCIAL_POLICY',
    owner: 'FINANCIAL',
    scopeLevel: 'TENANT',
    ownership: 'TENANT_LOCKED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'LIVE',
    blockedBy: [],
    managePermission: Permissions.FINANCIAL_CHART_MANAGE,
    scope: 'CHART_OF_ACCOUNTS',
    sectionKey: 'chart-of-accounts',
  },
  {
    key: 'analytical-dimensions',
    title: 'تفصیلی شناور و ماتریس قواعد',
    description: 'سطوح تفصیلی، مقادیر و ماتریس الزام/اختیار/ممنوعیت هر حساب',
    policyClass: 'TENANT_FINANCIAL_POLICY',
    owner: 'FINANCIAL',
    scopeLevel: 'TENANT',
    ownership: 'TENANT_LOCKED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'LIVE',
    // THE MATRIX IS LIVE AND DURABLE — in Financial's own versioned tables
    // (`FinancialAccountDimensionRule`, pinned to a dimension version and carried by
    // `financial-reference/v1`). `§C.1` asks whether the Financial aggregate can hold the matrix
    // durably; the answer, read off the schema, is yes. What is still missing is Accounting's
    // durable COPY of the accepted snapshot, which is why `P17_B` stays listed here: the area
    // entry states the persistence that EXISTS and the dependency entry states the gap that
    // remains. `§C.1`'s last sentence still holds — the blocker is not closed because a screen
    // shows rules.
    blockedBy: [FINANCIAL_POLICY_DEPENDENCY.P17_B_ACCOUNTING_RULE_MATRIX],
    managePermission: Permissions.FINANCIAL_DIMENSIONS_MANAGE,
    scope: 'ANALYTICAL_DIMENSIONS',
    sectionKey: 'analytical-dimensions',
  },
  {
    key: 'event-account-mapping',
    title: 'نگاشت رویداد به حساب',
    description: 'حساب بدهکار و بستانکار، منبع مبلغ، ابعاد و نسخهٔ قاعده برای هر رویداد',
    policyClass: 'SOURCE_EVENT_MAPPING',
    owner: 'FINANCIAL',
    scopeLevel: 'SOURCE_EVENT',
    // FL-015 — the owner's explicit, single grant. The mapping's account lines inherit only when the
    // Book's accepted Chart equals the Tenant version's Chart pin; the register binding inside a
    // mapping is never inherited (see `journal-register-mapping`, still BOOK_REQUIRED).
    ownership: 'INHERITABLE',
    ownershipAuthority: 'OWNER_DECISION_FL_015',
    availability: 'PREVIEW',
    // Persistence and the versioned lifecycle now exist; POSTING from the mapping still waits for the
    // genuine source and the journal lifecycle, which is why the area is not yet LIVE for posting.
    blockedBy: [
      FINANCIAL_POLICY_DEPENDENCY.GENUINE_SOURCE_ABSENT,
      FINANCIAL_POLICY_DEPENDENCY.P17_C_JOURNAL_LIFECYCLE,
    ],
    managePermission: Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
    scope: 'ACCOUNTING_RULES',
    sectionKey: 'accounting-rules',
  },
  {
    key: 'journal-register-mapping',
    title: 'نگاشت دفتر روزنامه',
    description: 'انتخاب صریح دفتر روزنامهٔ هر رویداد — بدون پیش‌فرض خودکار',
    policyClass: 'SOURCE_EVENT_MAPPING',
    owner: 'FINANCIAL',
    scopeLevel: 'BOOK',
    ownership: 'BOOK_REQUIRED',
    ownershipAuthority: 'ADR_0007_6_NAMED',
    availability: 'PREVIEW',
    blockedBy: [
      FINANCIAL_POLICY_DEPENDENCY.P17_C_JOURNAL_LIFECYCLE,
      FINANCIAL_POLICY_DEPENDENCY.EVENT_ACCOUNT_RULE_SCHEMA_ABSENT,
    ],
    managePermission: Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
    scope: null,
    sectionKey: 'accounting-rules',
  },
  {
    key: 'rounding-and-currency',
    title: 'سیاست گردکردن و ارز',
    description: 'حالت گردکردن، حساب اختلاف گردکردن، ارز کارکردی و توان اعشار',
    policyClass: 'BOOK_ACCOUNTING_POLICY',
    owner: 'ACCOUNTING',
    scopeLevel: 'BOOK',
    ownership: 'BOOK_REQUIRED',
    ownershipAuthority: 'ADR_0007_6_NAMED',
    availability: 'PREPARED',
    blockedBy: [
      FINANCIAL_POLICY_DEPENDENCY.ROUNDING_VOCABULARY_UNRATIFIED,
      FINANCIAL_POLICY_DEPENDENCY.P17_A_FINANCIAL_RULE_PERSISTENCE,
    ],
    managePermission: Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
    scope: null,
    sectionKey: null,
  },
  {
    key: 'exchange-rate-authority',
    title: 'مرجع نرخ ارز',
    description: 'منبع رسمی نرخ، نوع نرخ و جفت‌ارزهای مجاز — تا تصمیم مالک غیرفعال',
    policyClass: 'EXTERNAL_AUTHORITY_DEPENDENCY',
    owner: 'FINANCIAL',
    scopeLevel: 'BOOK',
    ownership: 'BOOK_REQUIRED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'PREPARED',
    blockedBy: [FINANCIAL_POLICY_DEPENDENCY.FX_AUTHORITY_UNDECIDED],
    managePermission: Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
    scope: null,
    sectionKey: null,
  },
  {
    key: 'adjustment-approval-policy',
    title: 'سیاست تأیید اصلاحات',
    description: 'دسته‌های نیازمند تأیید و تفکیک آمر و تأییدکننده',
    policyClass: 'BOOK_ACCOUNTING_POLICY',
    owner: 'ACCOUNTING',
    scopeLevel: 'BOOK',
    ownership: 'BOOK_REQUIRED',
    ownershipAuthority: 'ADR_0007_6_NAMED',
    availability: 'PREPARED',
    blockedBy: [
      FINANCIAL_POLICY_DEPENDENCY.APPROVER_SURFACE_ABSENT,
      FINANCIAL_POLICY_DEPENDENCY.ACCOUNTING_ROLES_UNPROVISIONED,
    ],
    managePermission: Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
    scope: null,
    sectionKey: null,
  },
  {
    key: 'posting-integration',
    title: 'یکپارچگی ثبت سند',
    description: 'وضعیت فعال‌سازی، اندازهٔ دسته، فاصلهٔ تلاش مجدد و آستانهٔ هشدار',
    policyClass: 'INTEGRATION_RECOVERY_POLICY',
    owner: 'FINANCIAL',
    scopeLevel: 'TENANT',
    ownership: 'TENANT_LOCKED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'PREPARED',
    blockedBy: [
      FINANCIAL_POLICY_DEPENDENCY.GENUINE_SOURCE_ABSENT,
      FINANCIAL_POLICY_DEPENDENCY.ACCOUNTING_ROLES_UNPROVISIONED,
    ],
    managePermission: Permissions.FINANCIAL_INTEGRATION_MANAGE,
    scope: null,
    sectionKey: 'integrations',
  },
  {
    key: 'retry-and-recovery',
    title: 'سیاست تلاش مجدد و بازیابی',
    description: 'پیکربندی تلاش مجدد هر دو sweeper و هشدار کارهای معطل',
    policyClass: 'INTEGRATION_RECOVERY_POLICY',
    owner: 'ACCOUNTING',
    scopeLevel: 'TENANT',
    ownership: 'TENANT_LOCKED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'PREPARED',
    blockedBy: [
      FINANCIAL_POLICY_DEPENDENCY.OUTBOX_DELIVERY_STATE_ABSENT,
      FINANCIAL_POLICY_DEPENDENCY.GENUINE_SOURCE_ABSENT,
    ],
    managePermission: Permissions.FINANCIAL_INTEGRATION_MANAGE,
    scope: null,
    sectionKey: 'integrations',
  },
  {
    key: 'configuration-audit',
    title: 'تاریخچهٔ پیکربندی و حسابرسی',
    description: 'چه کسی، کِی، کدام نسخه را ساخت، تأیید، منتشر یا بایگانی کرد',
    policyClass: 'TECHNICAL_PLATFORM_SETTING',
    owner: 'FINANCIAL',
    scopeLevel: 'TENANT',
    ownership: 'TENANT_LOCKED',
    ownershipAuthority: 'ADR_0007_3_FAIL_CLOSED',
    availability: 'LIVE',
    blockedBy: [],
    managePermission: Permissions.FINANCIAL_SETTINGS_READ,
    scope: null,
    sectionKey: null,
  },
] as const;

/** The area a key names, or `undefined`. Used by the controller's self-check and the spec. */
export function findFinancialPolicyArea(key: string): FinancialPolicyArea | undefined {
  return FINANCIAL_POLICY_AREAS.find((area) => area.key === key);
}

/**
 * ADR-0007 §3 — may a Book state its own version of this area?
 *
 * `false` for every area today, and that is the point: inheritance is GRANTED by an explicit
 * `INHERITABLE`, so the default answer is a refusal. This is the single place a future override
 * editor, a resolver and the spec ask, so no second reading of the rule can appear.
 *
 * A `null` ownership (the kind §8 has not produced) is also `false` — an unanswered question cannot
 * be a permission.
 */
export function bookOverrideAllowed(area: FinancialPolicyArea): boolean {
  return area.ownership === 'INHERITABLE';
}

/**
 * The areas ADR-0007 §8 has not classified yet — the owner's worklist, derived rather than typed.
 *
 * Nobody in engineering may shorten this list by choosing a kind: the kind is a BUSINESS decision
 * about who owns the value, and the ADR states the direction without assigning it area by area.
 */
export function areasAwaitingOwnershipDecision(): readonly FinancialPolicyArea[] {
  return FINANCIAL_POLICY_AREAS.filter((area) => area.ownership === null);
}

/** The dependency entry for a code. Every `blockedBy` member resolves, by test. */
export function findFinancialPolicyDependency(
  code: FinancialPolicyDependency
): FinancialPolicyDependencyEntry | undefined {
  return FINANCIAL_POLICY_DEPENDENCIES.find((entry) => entry.code === code);
}
/**
 * WHAT THE OVERVIEW MAY SAY ABOUT READINESS — and there are only three words.
 *
 * `READY` requires EVERY area to be `LIVE`. That is deliberately the strictest rule available:
 * a `PREVIEW` area means its configuration cannot be stored, which means a tenant's policies do
 * not survive a restart, which means the truthful answer to "is this configured?" is no.
 * `BLOCKED` names the codes; `INCOMPLETE` says something is missing without naming an authority
 * the platform may not invent.
 *
 * THERE IS NO FOURTH MEMBER AND NO FORCE FLAG. §8.1's "do not show a green fully configured
 * status while G-5, G-8 ... remain unresolved" is implemented by construction rather than by a
 * caller remembering it.
 */
export const FINANCIAL_POLICY_READINESS = ['READY', 'INCOMPLETE', 'BLOCKED'] as const;
export type FinancialPolicyReadiness = (typeof FINANCIAL_POLICY_READINESS)[number];

export interface FinancialPolicyReadinessReport {
  readonly status: FinancialPolicyReadiness;
  readonly liveAreas: number;
  readonly previewAreas: number;
  readonly preparedAreas: number;
  /** Every dependency currently withholding an area, in catalogue order and de-duplicated. */
  readonly openDependencies: readonly FinancialPolicyDependency[];
  /** True only when `status === 'READY'`. A client must never compute this itself. */
  readonly fullyConfigured: boolean;
}

export function financialPolicyReadiness(): FinancialPolicyReadinessReport {
  const live = FINANCIAL_POLICY_AREAS.filter((area) => area.availability === 'LIVE');
  const preview = FINANCIAL_POLICY_AREAS.filter((area) => area.availability === 'PREVIEW');
  const prepared = FINANCIAL_POLICY_AREAS.filter((area) => area.availability === 'PREPARED');

  const open = new Set<FinancialPolicyDependency>();
  for (const area of FINANCIAL_POLICY_AREAS) {
    for (const code of area.blockedBy) open.add(code);
  }
  const openDependencies = FINANCIAL_POLICY_DEPENDENCIES.map((entry) => entry.code).filter((code) =>
    open.has(code)
  );

  const status: FinancialPolicyReadiness =
    openDependencies.length === 0 && live.length === FINANCIAL_POLICY_AREAS.length
      ? 'READY'
      : prepared.length > 0
        ? 'BLOCKED'
        : 'INCOMPLETE';

  return {
    status,
    liveAreas: live.length,
    previewAreas: preview.length,
    preparedAreas: prepared.length,
    openDependencies,
    fullyConfigured: status === 'READY',
  };
}
/**
 * WHERE A MAPPING'S AMOUNT COMES FROM (`§A.3`).
 *
 * A closed, typed list — never an expression, never a SQL fragment, never a field name the
 * caller invents. `DOCUMENT_HEADER_AMOUNT` is a member even though no Financial document
 * carries one today: the refusal `POLICY_AMOUNT_SOURCE_UNAVAILABLE` is what proves the engine
 * checks the claim instead of trusting it.
 */
export const FINANCIAL_AMOUNT_SOURCE = [
  /** A persisted allocation row's amount — the only amount Financial actually holds. */
  'PERSISTED_ALLOCATION_AMOUNT',
  /** A verified financial line's amount. */
  'VERIFIED_LINE_AMOUNT',
  /** A document header's amount. No Financial document carries one today. */
  'DOCUMENT_HEADER_AMOUNT',
] as const;
export type FinancialAmountSource = (typeof FINANCIAL_AMOUNT_SOURCE)[number];

/** One GENUINE Financial source event: a triple the source can actually emit, plus its amount source. */
export interface FinancialSourceEvent {
  /** Stable machine key of the registered event. */
  readonly key: string;
  readonly sourceContext: string;
  readonly sourceType: string;
  /** The ONE state eligible to post. A mapping for any other state is refused. */
  readonly sourceState: string;
  /** «عنوان» — the Persian label the picker shows. */
  readonly title: string;
  /** Where the amount comes from, in the source's own words. */
  readonly amountSource: FinancialAmountSource;
  /** The owner column that holds the amount, so provenance is answerable without a join guess. */
  readonly amountOwner: string;
  /** The Persian sentence a reviewer reads about what this event can and cannot do. */
  readonly note: string;
}

/**
 * THE GENUINE SOURCE EVENTS — the closed list of what Financial can emit TODAY.
 *
 * §A's rule: "Only create configuration options for real source-event contracts that exist in
 * the repository. Never invent a source event just to populate a dropdown."
 *
 * SO THIS LIST HAS EXACTLY ONE MEMBER, and that is the finding rather than an omission. The
 * repository contains one Financial business flow with a replayable posting contract:
 *
 *   `financial` / `CHECK_ISSUE` / `ISSUED`
 *     proven end-to-end by the WP-G real-PostgreSQL acceptance suite
 *     (`apps/api/test/accounting-posting-intent-real.e2e-spec.ts`), which posted a balanced
 *     request carrying exactly this triple through the neutral bridge.
 *
 * THE SECOND CANDIDATE IS DELIBERATELY ABSENT. A completed delivery
 * (`CHECK_REQUEST` / `COMPLETED`) is a real business event, but `10` §E.2 requires an amount
 * and neither `CheckRequest` nor `CheckDelivery` carries one: the only amount in the source is
 * `CheckAllocation.checkAmount` (`Decimal(18,0)`, and the allocation is an OPTIONAL child). A
 * registry entry for it would populate a dropdown with an event whose amount §A.3 forbids
 * inventing. That refusal IS `G-3`, stated as data a test can read.
 */
export const FINANCIAL_SOURCE_EVENTS: readonly FinancialSourceEvent[] = [
  {
    key: 'financial.check-issue.issued',
    sourceContext: 'financial',
    sourceType: 'CHECK_ISSUE',
    sourceState: 'ISSUED',
    title: 'صدور چک',
    amountSource: 'PERSISTED_ALLOCATION_AMOUNT',
    amountOwner: 'CheckAllocation.checkAmount',
    note: 'تنها رویدادی که قرارداد پست قابل تکرار دارد؛ مبلغ از ردیف تخصیص پایدار خوانده می‌شود.',
  },
] as const;

/** The registered event for a (context, type, state) triple, or `null` when it is unknown. */
export function findFinancialSourceEvent(
  sourceContext: string,
  sourceType: string,
  sourceState: string
): FinancialSourceEvent | null {
  return (
    FINANCIAL_SOURCE_EVENTS.find(
      (event) =>
        event.sourceContext === sourceContext &&
        event.sourceType === sourceType &&
        event.sourceState === sourceState
    ) ?? null
  );
}

/** Every registered event of one (context, type) pair — used to refuse an ineligible STATE. */
export function findFinancialSourceEventsOfType(
  sourceContext: string,
  sourceType: string
): readonly FinancialSourceEvent[] {
  return FINANCIAL_SOURCE_EVENTS.filter(
    (event) => event.sourceContext === sourceContext && event.sourceType === sourceType
  );
}

/**
 * THE MAPPING CONTRACT VERSION.
 *
 * A candidate states which contract version wrote it and the runtime refuses a version it does
 * not implement (`POLICY_SCHEMA_VERSION_UNSUPPORTED`). Without this, a rule written by a newer
 * release would be read by an older runtime as "a rule with no amount source" and quietly
 * produce nothing — the exact failure a version field exists to prevent.
 */
export const FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION =
  'financial-event-account-mapping/v1' as const;

/**
 * The rounding policies the RUNNING Writer understands (`WP-E`, measured on real PostgreSQL).
 *
 * MIRRORED, NOT REDECLARED: enforcement lives in
 * `modules/accounting/posting/accounting-rounding.ts`, which refuses anything else with
 * `ACCOUNTING_ROUNDING_POLICY_UNSUPPORTED`. The list is repeated here so a FINANCIAL-side
 * validation can refuse an unsupported value BEFORE anything is written; `financial-policy.spec.ts`
 * pins the members so the two cannot drift silently. A mapping may never designate one of them
 * as a universal default (`§D.2`).
 */
export const FINANCIAL_ROUNDING_POLICIES = ['NONE', 'LINE'] as const;
export type FinancialRoundingPolicy = (typeof FINANCIAL_ROUNDING_POLICIES)[number];
/**
 * THE TYPED REFUSALS of the policy engine.
 *
 * Codes, not sentences: the web layer maps them to Persian (`financial-labels.ts` convention)
 * and a test asserts the code rather than a wording somebody may improve. The prefix is
 * `POLICY_` and never `ACCOUNTING_*`, because none of them is raised by the ledger — a reader
 * must be able to tell which side refused.
 */
export const FINANCIAL_POLICY_ERROR = {
  /** No published version is in force for the stated scope and business date. */
  NO_APPLICABLE_VERSION: 'POLICY_NO_APPLICABLE_VERSION',
  /** More than one published version overlaps the business date — refused as ambiguity. */
  AMBIGUOUS_VERSION: 'POLICY_AMBIGUOUS_VERSION',
  /** A published version carries no usable effective interval. */
  EFFECTIVE_INTERVAL_INVALID: 'POLICY_EFFECTIVE_INTERVAL_INVALID',
  /** The only candidate exists but was never published. */
  VERSION_NOT_PUBLISHED: 'POLICY_VERSION_NOT_PUBLISHED',
  /** The business date precedes the matched version's `effectiveFrom`. */
  NOT_YET_EFFECTIVE: 'POLICY_NOT_YET_EFFECTIVE',
  /** The matched mapping is outside its own effective window. */
  MAPPING_EXPIRED: 'POLICY_MAPPING_EXPIRED',
  /** Two mapping rows of one version match the same event — refused as ambiguity. */
  AMBIGUOUS_MAPPING: 'POLICY_AMBIGUOUS_MAPPING',
  /** No mapping row matched the requested event. */
  NO_APPLICABLE_MAPPING: 'POLICY_NO_APPLICABLE_MAPPING',
  /** The source event is not a registered Financial contract. */
  SOURCE_EVENT_UNKNOWN: 'POLICY_SOURCE_EVENT_UNKNOWN',
  /** The event exists, but the stated state is not the one eligible to post. */
  SOURCE_STATE_NOT_ELIGIBLE: 'POLICY_SOURCE_STATE_NOT_ELIGIBLE',
  /** The mapping contract version is one this runtime does not implement. */
  SCHEMA_VERSION_UNSUPPORTED: 'POLICY_SCHEMA_VERSION_UNSUPPORTED',
  /** The account identity is not in the published chart. */
  ACCOUNT_UNKNOWN: 'POLICY_ACCOUNT_UNKNOWN',
  ACCOUNT_INACTIVE: 'POLICY_ACCOUNT_INACTIVE',
  ACCOUNT_NOT_POSTING: 'POLICY_ACCOUNT_NOT_POSTING',
  /** The mapping names no journal register, or names one that is not a uuid (§B: no default). */
  JOURNAL_REQUIRED: 'POLICY_JOURNAL_REQUIRED',
  /** The mapping's amount source is not one the declared event can supply. */
  AMOUNT_SOURCE_UNAVAILABLE: 'POLICY_AMOUNT_SOURCE_UNAVAILABLE',
  /** No amount was supplied, so no line can be built. */
  AMOUNT_MISSING: 'POLICY_AMOUNT_MISSING',
  /** The constructed lines do not balance exactly. */
  DEBIT_CREDIT_UNBALANCED: 'POLICY_DEBIT_CREDIT_UNBALANCED',
  /** A dimension level is not in the published dimension version. */
  DIMENSION_LEVEL_UNKNOWN: 'POLICY_DIMENSION_LEVEL_UNKNOWN',
  /** A dimension value does not belong to the level it is stated under. */
  DIMENSION_VALUE_UNKNOWN: 'POLICY_DIMENSION_VALUE_UNKNOWN',
  /** The rule matrix marks the level FORBIDDEN for the account. */
  DIMENSION_FORBIDDEN: 'POLICY_DIMENSION_FORBIDDEN',
  /** The rule matrix marks the level REQUIRED and the line omits it. */
  DIMENSION_REQUIRED_MISSING: 'POLICY_DIMENSION_REQUIRED_MISSING',
  /** A rounding policy the Writer does not implement. */
  ROUNDING_POLICY_UNSUPPORTED: 'POLICY_ROUNDING_POLICY_UNSUPPORTED',
  /** `LINE` rounding was configured without a valid difference account. */
  ROUNDING_ACCOUNT_INVALID: 'POLICY_ROUNDING_ACCOUNT_INVALID',
  /** A foreign-currency posting with no authoritative rate snapshot (G-5). */
  FX_AUTHORITY_UNAVAILABLE: 'POLICY_FX_AUTHORITY_UNAVAILABLE',
  /** The mapping states no rule version. Never defaulted. */
  RULE_VERSION_MISSING: 'POLICY_RULE_VERSION_MISSING',
  /**
   * ADR-0007 §3 — the BOOK LAYER's refusals.
   *
   * A second family, raised by `resolveBookPolicy` rather than by the tenant-version lookup, and
   * named `POLICY_*` (never `POLICY_POSTING_*`) so it cannot be confused with the posting-source
   * vocabulary of §J. Every member is a refusal, never a fallback: §3.4 says an unresolved policy
   * stops the operation, and these are the exact places it stops.
   */
  UNKNOWN_POLICY_AREA: 'POLICY_UNKNOWN_AREA',
  /** `ownership` is `null` — ADR-0007 §8 has not classified the area (§3.4: not a permission). */
  OWNERSHIP_UNCLASSIFIED: 'POLICY_OWNERSHIP_UNCLASSIFIED',
  /** The area inherits, but no configuration scope exists to read the tenant value from. */
  SCOPE_MISSING: 'POLICY_SCOPE_MISSING',
  /** A Book stated a value for an area no level may override. */
  MANDATORY_OVERRIDE_REJECTED: 'POLICY_MANDATORY_OVERRIDE_REJECTED',
  /** A Book stated a value for an area the Tenant owns. */
  TENANT_LOCKED_OVERRIDE_REJECTED: 'POLICY_TENANT_LOCKED_OVERRIDE_REJECTED',
  /** A `BOOK_REQUIRED` area holds no published Book value, so nothing governs. */
  NO_BOOK_POLICY: 'POLICY_NO_BOOK_POLICY',
  /** A `BOOK_REQUIRED` area holds Book rows, none published. */
  BOOK_POLICY_NOT_PUBLISHED: 'POLICY_BOOK_POLICY_NOT_PUBLISHED',
  /** A `BOOK_REQUIRED` area's published values are all closed before the business date. */
  BOOK_POLICY_EXPIRED: 'POLICY_BOOK_POLICY_EXPIRED',
  /** Two published Book values of a `BOOK_REQUIRED` area cover the day. */
  AMBIGUOUS_BOOK_POLICY: 'POLICY_AMBIGUOUS_BOOK_POLICY',
  /** A Book override carries no usable window — `effectiveTo` is REQUIRED and must be later. */
  BOOK_OVERRIDE_WINDOW_INVALID: 'POLICY_BOOK_OVERRIDE_WINDOW_INVALID',
  /** A Book override ended, and the Book declared no return-to-Tenant day. */
  BOOK_OVERRIDE_EXPIRED_NO_RETURN: 'POLICY_BOOK_OVERRIDE_EXPIRED_NO_RETURN',
  /** A Book override does not state which chart version its accounts belong to. */
  BOOK_OVERRIDE_CHART_UNSTATED: 'POLICY_BOOK_OVERRIDE_CHART_UNSTATED',
  /** A Book override names a chart version that is not the one in force for that Book. */
  BOOK_OVERRIDE_CHART_MISMATCH: 'POLICY_BOOK_OVERRIDE_CHART_MISMATCH',
  /** No chart version can be established for the Book, so an override cannot be validated. */
  BOOK_CHART_UNKNOWN: 'POLICY_BOOK_CHART_UNKNOWN',
  /** FL-015 — the Tenant version's Chart pin is not the Book's Chart; inheritance is refused. */
  INHERITED_CHART_MISMATCH: 'POLICY_INHERITED_CHART_MISMATCH',
  /**
   * The mapping cannot be PERSISTED, because the schema cannot hold it (`§P§17-A`).
   *
   * NOT A FAULT OF THE CANDIDATE — a fact about the SYSTEM, and it is reported with
   * `severity: 'system'` so no screen may render it as "your form has a mistake".
   */
  PERSISTENCE_UNAVAILABLE: 'POLICY_PERSISTENCE_UNAVAILABLE',
} as const;
export type FinancialPolicyErrorCode =
  (typeof FINANCIAL_POLICY_ERROR)[keyof typeof FINANCIAL_POLICY_ERROR];

/** A code that is the CANDIDATE's fault versus one that is the PLATFORM's state. */
export function isCandidatePolicyError(code: FinancialPolicyErrorCode): boolean {
  return code !== FINANCIAL_POLICY_ERROR.PERSISTENCE_UNAVAILABLE;
}
