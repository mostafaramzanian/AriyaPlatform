import { Permissions } from '../../../auth/rbac/constants/permissions';
import type { FinancialConfigurationScope } from './settings';

/**
 * FS-1 — THE FOURTEEN SECTIONS of the Financial tab in the unified Settings Center.
 *
 * WHY THE CATALOGUE IS A SERVER FILE AND NOT A FRONTEND ARRAY
 * -----------------------------------------------------------
 * Two facts decide what a section shows: which permission authorizes editing it, and whether
 * the engine behind it exists yet. Both are contract facts, not presentation choices — a
 * client that hard-coded the list would keep offering a «کدینگ حسابداری» editor after the
 * permission gating it was revoked, and would silently disagree with the server about which
 * sections are live. The web view renders THIS catalogue; it decides nothing itself.
 *
 * THE TWO STATES, AND WHY «آماده — فعال‌نشده» IS A STATE AND NOT A HIDDEN SECTION
 * ---------------------------------------------------------------------------
 * `ACTIVE` means the section has a real, persisted editor behind it today: the base financial
 * configuration and the fiscal calendar, both versioned with the
 * `DRAFT -> VALIDATED -> APPROVED -> PUBLISHED -> ARCHIVED` lifecycle and effective dating; and — since FS-2A /
 * C3 — the chart of accounts, whose versions, ladder and accounts are written through real routes;
 * and — since FS-2B — the analytical dimensions, whose versions and `levels[]` ladder are written
 * through the settings surface's own version routes (decision D1).
 *
 * ONE THING THE CHART’S `ACTIVE` DOES NOT CLAIM, because a state is a promise: its CERTIFICATION is
 * not live. §4.4.2’s dispatch belongs to C4 and a legal dimension pin belongs to FS-2B, so the
 * chart’s summary renders the structural report — blockers and all — and never a “certified” badge.
 *
 * `PREPARED` means the section is part of the agreed Financial surface but its engine does not
 * exist yet. It is LISTED — the owner can see the whole shape of what Financial will configure
 * — and it renders as «آماده — فعال‌نشده» with NO input, NO save button and no dead endpoint.
 * Hiding it would be the other dishonest option: a settings surface that looks complete because
 * the missing half is invisible. What is never done is the third option — a form that accepts
 * values nothing reads.
 *
 * `PREVIEW` IS THE RUNG BETWEEN THEM, added by WP-FINANCIAL-CONFIGURATION-AND-POLICY-MANAGEMENT.
 * It means the section has a REAL, TESTED ENGINE in front of it and no durable half: the
 * dashboard reads live tenant state, and the event→account mapping validates a candidate against
 * the published chart, the dimension rules and the register the caller names — while STORING
 * nothing, because the configuration scope and payload table that would hold a mapping do not
 * exist and need `§P§17-A`. So the section is neither «آماده» (an engine exists and runs) nor
 * `ACTIVE` (nothing is saved, so nothing survives a restart, so the configuration is not
 * administrable yet). Naming that state is what lets §8.1's rule — never show a fully-configured
 * status while an authority is missing — be enforced by the catalogue itself.
 *
 * NO LEGAL RATE LIVES IN THIS FILE, and none may be added: tax, insurance and bonus rates are
 * dated facts that change with legislation, so their sections are `PREPARED` until an engine
 * can store them WITH an effective period. A constant here would be wrong the year the law
 * changed, and nobody would see it change.
 */
export type FinancialSettingsSectionState = 'ACTIVE' | 'PREVIEW' | 'PREPARED';

/** One section of the Financial settings surface. */
export interface FinancialSettingsSection {
  /** Stable key — the URL's `view` value and the client's React key. Never a Persian title. */
  key: string;
  /** «عنوان» — the Persian label the tab renders. */
  title: string;
  /** «توضیح» — one line stating what the section configures. */
  description: string;
  state: FinancialSettingsSectionState;
  /**
   * The permission that authorizes EDITING this section. Reading the section's plan needs
   * `financial.settings.read`; this is the second, narrower question.
   */
  managePermission: string;
  /**
   * The configuration scope whose versioned editor writes this section, or `null` when the
   * section has no editor yet. A non-null scope is only ever paired with `ACTIVE`.
   */
  scope: FinancialConfigurationScope | null;
}

/**
 * The tab gate: the UNION of the eight settings remits. Holding ANY of them opens the tab
 * (with the sections that remit covers); holding none leaves it absent from the Settings
 * Center entirely. This is why FS-1 needs no new feature entitlement — access is decided by
 * RBAC, and module entitlement stays the Financial module's existing answer.
 */
export const FINANCIAL_SETTINGS_TAB_PERMISSIONS: readonly string[] = [
  Permissions.FINANCIAL_SETTINGS_READ,
  Permissions.FINANCIAL_SETTINGS_MANAGE,
  Permissions.FINANCIAL_CHART_MANAGE,
  Permissions.FINANCIAL_DIMENSIONS_MANAGE,
  Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
  Permissions.FINANCIAL_PAYROLL_RULES_MANAGE,
  Permissions.FINANCIAL_TAX_RULES_MANAGE,
  Permissions.FINANCIAL_INTEGRATION_MANAGE,
];

/**
 * The thirteen sections, in the order the tab presents them: the two live editors first, then
 * the accounting core, then the operational areas, then the rule-bearing and integration
 * sections last.
 *
 * TITLES ARE THE REPOSITORY'S OWN WORDS, not a new vocabulary: «اسناد حسابداری و دفاتر کل»,
 * «دریافتنی‌ها و پرداختنی‌ها», «پیش‌بینی جریان وجوه نقد», «اموال و دارایی‌های ثابت»,
 * «بودجه‌بندی و پایش مراکز هزینه» and «خزانه‌داری و گردش صدور چک» are the sub-module names
 * `FinancialHomeView` already uses, so the settings tab and the module home describe the same
 * capability with the same words.
 */
export const FINANCIAL_SETTINGS_SECTIONS: readonly FinancialSettingsSection[] = [
  {
    key: 'configuration-overview',
    title: 'نمای کلی پیکربندی',
    description: 'نسخهٔ منتشرشدهٔ هر حوزه، پیش‌نویس‌ها، وابستگی‌های باز و وضعیت یکپارچگی ثبت سند',
    // WP-FINANCIAL-CONFIGURATION — `PREVIEW`, and the exact reason: the dashboard behind this
    // section is LIVE (it reads the tenant's versions, the published chart, the rule matrix and
    // the posting-intent backlog through their owners' own readers), and there is nothing to
    // SAVE on it. A read-only dashboard is not `ACTIVE` (no editor) and not `PREPARED` (it really
    // runs), so it takes the third state.
    state: 'PREVIEW',
    // The remit that would authorize changing the configuration this panel summarises. It is NOT
    // a claim that the panel is editable: `PREVIEW` sections have no editor at all, and the web
    // component renders no input regardless of the caller's grants.
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: null,
  },
  {
    key: 'entity-settings',
    title: 'اطلاعات پایه مالی',
    description: 'نام قانونی شرکت، واحد پول پایه و نمایش، قالب اعداد و تقویم مالی',
    state: 'ACTIVE',
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: 'ENTITY_SETTINGS',
  },
  {
    key: 'fiscal-calendar',
    title: 'تقویم و سال مالی',
    description: 'آغاز سال مالی، تقسیم دوره‌های حسابداری و دوره تعدیلی',
    state: 'ACTIVE',
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: 'FISCAL_CALENDAR',
  },
  {
    key: 'chart-of-accounts',
    title: 'کدینگ حسابداری',
    description: 'ساختار حساب‌ها، گروه‌ها و سرفصل‌های دفتر کل',
    // FS-2A / C3 — THE FLIP, and this is the phase that may make it: the section now has a real,
    // persisted editor behind it (`financial/chart/:versionId/…`), which is exactly what this
    // file’s own rule requires of `ACTIVE`. What is NOT yet live is named rather than hidden: the
    // structure’s CERTIFICATION (§4.4.2’s dispatch) is C4’s, and FS-2B’s dimension payload is what
    // makes a legal pin possible at all — so the summary this section renders is the structural
    // REPORT (`GET …/validation`, blockers included), never a claim that a chart can be certified.
    state: 'ACTIVE',
    managePermission: Permissions.FINANCIAL_CHART_MANAGE,
    scope: 'CHART_OF_ACCOUNTS',
  },
  {
    key: 'analytical-dimensions',
    title: 'تفصیلی شناور',
    description: 'ابعاد تحلیلی و تفصیلی‌های قابل تخصیص به سند',
    // FS-2B / D6 — THE SECOND FLIP, on the same footing as C3's: the section now has a real,
    // persisted editor behind it (`POST|PUT /financial/settings/analytical-dimensions/versions`
    // write `ANALYTICAL_DIMENSIONS` versions on the SAME lifecycle, and shape the ladder through
    // the nested `levels[]` payload of decision D1), which is what this file requires of `ACTIVE`.
    // WHAT IT DOES NOT CLAIM is named rather than hidden: revision 2.4 gives this scope no route
    // for individual levels, values or the account-rule matrix, so those exist in the domain and
    // the schema only — the section promises a versioned ladder editor, and nothing it cannot save.
    state: 'ACTIVE',
    managePermission: Permissions.FINANCIAL_DIMENSIONS_MANAGE,
    scope: 'ANALYTICAL_DIMENSIONS',
  },
  {
    key: 'accounting-rules',
    title: 'اسناد و قواعد حسابداری',
    description: 'قالب سند حسابداری، معین، تفصیلی و بستن حساب‌ها',
    // WP-FINANCIAL-CONFIGURATION — `PREPARED` -> `PREVIEW`. The mapping engine EXISTS (event
    // registry, deterministic resolution, validation against the published chart and the rule
    // matrix, and a dry run that names the lines it would post), and the durable half does not:
    // `FinancialConfigurationScope` has no member for a rule payload and no table can hold one,
    // which is `§P§17-A`. So the section offers a real VALIDATOR and never a Save button — which
    // is exactly the distinction `PREVIEW` names and the one a reviewer needs in order to trust
    // either state.
    state: 'PREVIEW',
    managePermission: Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
    scope: null,
  },
  {
    key: 'treasury',
    title: 'خزانه‌داری و گردش صدور چک',
    description: 'فرایند صدور چک، تخصیص، بررسی اسناد و تحویل',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: null,
  },
  {
    key: 'receivables-payables',
    title: 'دریافتنی‌ها و پرداختنی‌ها',
    description: 'مدیریت بدهکاران، بستانکاران و تعهدات نقدی',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: null,
  },
  {
    key: 'cash-flow',
    title: 'پیش‌بینی جریان وجوه نقد',
    description: 'تحلیل روندهای ورودی و خروجی وجوه',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: null,
  },
  {
    key: 'fixed-assets',
    title: 'اموال و دارایی‌های ثابت',
    description: 'پلاک‌کوبی، استهلاک انباشته و ارزش دفتری',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: null,
  },
  {
    key: 'budget-centres',
    title: 'بودجه‌بندی و پایش مراکز هزینه',
    description: 'تخصیص سرفصل‌ها و پایش انحرافات',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_SETTINGS_MANAGE,
    scope: null,
  },
  {
    key: 'payroll',
    title: 'حقوق و دستمزد',
    description: 'قواعد محاسبه حقوق، مزایا و کسورات با تاریخ اعتبار',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_PAYROLL_RULES_MANAGE,
    scope: null,
  },
  {
    key: 'tax-rules',
    title: 'تنظیمات مالیاتی و قواعد قانونی',
    description: 'نرخ‌ها و قواعد قانونی، هر یک با بازه اعتبار خود',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_TAX_RULES_MANAGE,
    scope: null,
  },
  {
    key: 'integrations',
    title: 'اتصال به سایر ماژول‌ها',
    description: 'اتصال مالی به فروش، خرید، انبار و منابع انسانی',
    state: 'PREPARED',
    managePermission: Permissions.FINANCIAL_INTEGRATION_MANAGE,
    scope: null,
  },
] as const;

/** True when the caller holds ANY of the eight remits — the tab gate. */
export function canOpenFinancialSettings(permissions: readonly string[]): boolean {
  return FINANCIAL_SETTINGS_TAB_PERMISSIONS.some((permission) =>
    permissions.includes(permission)
  );
}

/**
 * True when the caller may EDIT one section. A caller who holds `financial.settings.read` but
 * none of the section remits still SEES the section — reading its plan is what the read remit
 * is for — it simply renders read-only.
 */
export function canEditFinancialSettingsSection(
  section: FinancialSettingsSection,
  permissions: readonly string[]
): boolean {
  return permissions.includes(section.managePermission);
}

/** The section a `key` names, or `undefined`. Used by the controller's self-check and the spec. */
export function findFinancialSettingsSection(
  key: string
): FinancialSettingsSection | undefined {
  return FINANCIAL_SETTINGS_SECTIONS.find((section) => section.key === key);
}