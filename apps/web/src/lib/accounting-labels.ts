/**
 * WP-05 STEP D — ACCOUNTING labels: the Persian rendering of every code point the
 * GL / Party / AP / AR surface carries, plus the code→sentence error mapping.
 *
 * Same rule as `financial-labels.ts`: the wire carries English code points, a
 * screen renders Persian — never a second vocabulary, never string-matching on an
 * English message.
 */

import { toPersianDigits } from './digits';

export type AccountingTone = 'ok' | 'muted' | 'danger' | 'info';

/** Journal-entry / document lifecycle states → the word a reader sees. */
export const ENTRY_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  SUBMITTED: 'ارسال‌شده',
  APPROVED: 'تأییدشده',
  POSTED: 'ثبت قطعی',
  REVERSED: 'ابطال‌شده',
  VOID: 'باطل',
  PARTIALLY_PAID: 'تسویه جزئی',
  PAID: 'تسویه کامل',
};

export const ENTRY_STATUS_TONES: Record<string, AccountingTone> = {
  DRAFT: 'muted',
  SUBMITTED: 'info',
  APPROVED: 'info',
  POSTED: 'ok',
  REVERSED: 'muted',
  VOID: 'danger',
  PARTIALLY_PAID: 'info',
  PAID: 'ok',
};

export const ENTRY_TYPE_LABELS: Record<string, string> = {
  MANUAL: 'دستی',
  SYSTEM: 'سیستمی',
  OPENING: 'افتتاحیه',
  REVERSAL: 'برگشتی',
  ADJUSTMENT: 'اصلاحی',
};

export const PARTY_KIND_LABELS: Record<string, string> = {
  CUSTOMER: 'مشتری',
  SUPPLIER: 'تأمین‌کننده',
  OTHER: 'سایر',
};

export const PARTY_STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'فعال',
  INACTIVE: 'غیرفعال',
};

export const MONEY_METHOD_LABELS: Record<string, string> = {
  CASH: 'نقدی',
  TRANSFER: 'حواله بانکی',
  CHEQUE: 'چک',
  CARD: 'کارتخوان',
};

export const AGING_BUCKET_LABELS: Record<string, string> = {
  CURRENT: 'جاری / سررسید نگذشته',
  DAYS_1_30: '۱ تا ۳۰ روز گذشته',
  DAYS_31_60: '۳۱ تا ۶۰ روز گذشته',
  DAYS_61_90: '۶۱ تا ۹۰ روز گذشته',
  OVER_90: 'بیش از ۹۰ روز گذشته',
};

export const PERIOD_STATUS_LABELS: Record<string, string> = {
  OPEN: 'باز',
  CLOSED: 'بسته',
  LOCKED: 'قفل‌شده',
};

export const STATEMENT_KIND_LABELS: Record<string, string> = {
  INVOICE: 'فاکتور',
  PAYMENT: 'پرداخت',
  RECEIPT: 'دریافت',
};

export const OPENING_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  RECONCILED: 'تطبیق‌یافته',
  APPROVED: 'تأییدشده',
  POSTED: 'ثبت قطعی',
};

/** PHASE 6 — treasury lifecycle + statement-line states. */
export const TREASURY_STATUS_LABELS: Record<string, string> = {
  EXECUTED: 'اجرا شده',
  REVERSED: 'برگشت‌خورده',
  ISSUED: 'صادر شده',
  RECEIVED: 'دریافت شده',
  DELIVERED: 'تحویل شده',
  DEPOSITED: 'واریز شده',
  CLEARED: 'پاس شده',
  RETURNED: 'برگشتی',
  CANCELLED: 'لغو شده',
  ACTIVE: 'فعال',
  INACTIVE: 'غیرفعال',
  IMPORTED: 'دریافت شده',
  OPEN: 'باز',
  IN_PROGRESS: 'در جریان',
  SUBMITTED: 'ارسال‌شده',
  APPROVED: 'تأییدشده',
};

export const TREASURY_STATUS_TONES: Record<string, AccountingTone> = {
  EXECUTED: 'ok',
  REVERSED: 'muted',
  ISSUED: 'info',
  RECEIVED: 'info',
  DELIVERED: 'info',
  DEPOSITED: 'info',
  CLEARED: 'ok',
  RETURNED: 'danger',
  CANCELLED: 'muted',
  ACTIVE: 'ok',
  INACTIVE: 'muted',
  IMPORTED: 'info',
  OPEN: 'info',
  IN_PROGRESS: 'info',
  SUBMITTED: 'info',
  APPROVED: 'ok',
};

export const STATEMENT_LINE_STATE_LABELS: Record<string, string> = {
  UNMATCHED: 'تطبیق‌نیافته',
  MATCHED: 'تطبیق‌یافته',
  PARTIAL: 'تطبیق جزئی',
  CLASSIFIED: 'طبقه‌بندی‌شده',
  REJECTED: 'رد شده',
};

export const STATEMENT_CLASSIFICATION_LABELS: Record<string, string> = {
  TIMING: 'مغایرت زمانی',
  BANK_ERROR: 'خطای بانک',
  FEE: 'کارمزد بانک',
  INTEREST: 'سود بانکی',
  OTHER: 'سایر',
};

export const CHECK_DIRECTION_LABELS: Record<string, string> = {
  ISSUED: 'صادره',
  RECEIVED: 'دریافتی',
};

export const PETTY_KIND_LABELS: Record<string, string> = {
  EXPENSE: 'هزینه',
  REPLENISHMENT: 'شارژ مجدد',
  VARIANCE: 'مغایرت',
};

export const TAX_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  VALIDATED: 'اعتبارسنجی‌شده',
  APPROVED: 'تأییدشده',
  PUBLISHED: 'منتشرشده',
  ARCHIVED: 'بایگانی‌شده',
};

export const TAX_KIND_LABELS: Record<string, string> = {
  STANDARD: 'استاندارد',
  REDUCED: 'نرخ کاهشی',
  ZERO_RATED: 'نرخ صفر',
  EXEMPT: 'معاف',
  OUTSIDE_SCOPE: 'خارج از شمول',
  WITHHOLDING: 'کسورات',
};

export const TAX_SIDE_LABELS: Record<string, string> = {
  INPUT: 'خرید',
  OUTPUT: 'فروش',
  BOTH: 'دوطرفه',
};

export const FA_ASSET_STATUS_LABELS: Record<string, string> = {
  REGISTERED: 'ثبت‌شده',
  IN_SERVICE: 'در بهره‌برداری',
  DISPOSED: 'واگذارشده',
};

export const FA_BOOK_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  CAPITALIZED: 'ثبت‌شده در دفتر',
  DEPRECIATING: 'در حال استهلاک',
  FULLY_DEPRECIATED: 'کاملاً مستهلک',
  DISPOSED: 'واگذارشده',
};

export const FA_RUN_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  CALCULATED: 'محاسبه‌شده',
  VALIDATED: 'اعتبارسنجی‌شده',
  APPROVED: 'تأییدشده',
  POSTED: 'ثبت قطعی',
  REVERSED: 'برگشت‌خورده',
};

export const FA_EVENT_KIND_LABELS: Record<string, string> = {
  ACQUISITION: 'تحصیل',
  TRANSFER: 'انتقال',
  IMPAIRMENT: 'کاهش ارزش',
  REVALUATION: 'تجدید ارزیابی',
  DISPOSAL: 'واگذاری',
};

export const FA_EVENT_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  APPROVED: 'تأییدشده',
  POSTED: 'ثبت قطعی',
  RECORDED: 'ثبت‌شده',
  CANCELLED: 'لغوشده',
};

export const FA_METHOD_LABELS: Record<string, string> = {
  STRAIGHT_LINE: 'خط مستقیم',
  DECLINING_BALANCE: 'مانده نزولی',
};

export function faAssetStatusLabel(status: string | undefined): string {
  return status ? (FA_ASSET_STATUS_LABELS[status] ?? status) : '—';
}

export function faBookStatusLabel(status: string | undefined): string {
  return status ? (FA_BOOK_STATUS_LABELS[status] ?? status) : '—';
}

export function faRunStatusLabel(status: string | undefined): string {
  return status ? (FA_RUN_STATUS_LABELS[status] ?? status) : '—';
}

export function faRunStatusTone(status: string | undefined): AccountingTone {
  const map: Record<string, AccountingTone> = {
    DRAFT: 'muted',
    CALCULATED: 'info',
    VALIDATED: 'info',
    APPROVED: 'info',
    POSTED: 'ok',
    REVERSED: 'danger',
  };
  return status ? (map[status] ?? 'muted') : 'muted';
}

export function faBookStatusTone(status: string | undefined): AccountingTone {
  const map: Record<string, AccountingTone> = {
    DRAFT: 'muted',
    CAPITALIZED: 'info',
    DEPRECIATING: 'ok',
    FULLY_DEPRECIATED: 'ok',
    DISPOSED: 'danger',
  };
  return status ? (map[status] ?? 'muted') : 'muted';
}

export function faAssetStatusTone(status: string | undefined): AccountingTone {
  const map: Record<string, AccountingTone> = {
    REGISTERED: 'muted',
    IN_SERVICE: 'ok',
    DISPOSED: 'danger',
  };
  return status ? (map[status] ?? 'muted') : 'muted';
}

export function taxStatusLabel(status: string | undefined): string {
  return status ? (TAX_STATUS_LABELS[status] ?? status) : '—';
}

export function taxStatusTone(status: string | undefined): AccountingTone {
  const map: Record<string, AccountingTone> = {
    DRAFT: 'muted',
    VALIDATED: 'info',
    APPROVED: 'info',
    PUBLISHED: 'ok',
    ARCHIVED: 'danger',
  };
  return status ? (map[status] ?? 'muted') : 'muted';
}

export function accountingStatusLabel(status: string | undefined): string {
  return status ? (ENTRY_STATUS_LABELS[status] ?? status) : '—';
}

export function accountingStatusTone(status: string | undefined): AccountingTone {
  return status ? (ENTRY_STATUS_TONES[status] ?? 'muted') : 'muted';
}

export function treasuryStatusLabel(status: string | undefined): string {
  return status ? (TREASURY_STATUS_LABELS[status] ?? ENTRY_STATUS_LABELS[status] ?? status) : '—';
}

export function treasuryStatusTone(status: string | undefined): AccountingTone {
  return status ? (TREASURY_STATUS_TONES[status] ?? ENTRY_STATUS_TONES[status] ?? 'muted') : 'muted';
}

/** A Decimal string → Persian digits for display. Never arithmetic — presentation only. */
export function moneyLabel(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const text = String(value);
  const [int, frac] = text.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
  return toPersianDigits(frac ? `${grouped}.${frac}` : grouped);
}

/** An ISO date/datetime → YYYY-MM-DD display. No Jalali conversion — the
 *  business date contract on the wire is Gregorian and no rate/calendar policy
 *  exists to convert it; inventing one would fabricate a value. */
export function dateLabel(value: string | null | undefined): string {
  return value ? toPersianDigits(String(value).slice(0, 10)) : '—';
}

/**
 * Domain error codes → the Persian sentence. The technical code stays visible
 * beside it for traceability (the report spec requires both).
 */
const ERROR_MESSAGES: Record<string, string> = {
  ACCOUNTING_PERIOD_NOT_OPEN: 'دوره مالی مربوطه باز نیست؛ ثبت در دوره بسته یا قفل‌شده مجاز نیست.',
  ACCOUNTING_JOURNAL_NOT_FOUND: 'دفتر روزنامه موردنیاز برای این دفتر حسابداری تعریف نشده است.',
  ACCOUNTING_ENTRY_NOT_FOUND: 'سند موردنظر یافت نشد.',
  ACCOUNTING_BOOK_NOT_FOUND: 'دفتر حسابداری یافت نشد.',
  ACCOUNTING_BOOK_NOT_ACTIVE: 'دفتر حسابداری فعال نیست.',
  ACCOUNTING_LEGAL_ENTITY_NOT_FOUND: 'شخصیت حقوقی یافت نشد.',
  ACCOUNTING_ENTRY_UNBALANCED: 'سند تراز نیست؛ جمع بدهکار و بستانکار باید برابر باشد.',
  ACCOUNTING_ENTRY_ALREADY_POSTED: 'این سند قبلاً ثبت قطعی شده است.',
  ACCOUNTING_ENTRY_STATE_INVALID: 'این عملیات با وضعیت فعلی سند سازگار نیست.',
  ACCOUNTING_PROVENANCE_MISSING: 'اطلاعات منشأ سند ناقص است.',
  ACCOUNTING_SELF_APPROVAL_FORBIDDEN: 'ایجادکننده سند نمی‌تواند خود آن را تأیید کند.',
  ACCOUNTING_APPROVAL_REQUIRED: 'برای این عملیات تأیید مستقل لازم است.',
  ACCOUNTING_TENANT_REQUIRED: 'دامنه سازمان مشخص نیست.',
  ACCOUNTING_ACCOUNT_UNRESOLVED: 'حساب انتخاب‌شده در نسخه پذیرفته‌شده دفتر قابل استفاده نیست.',
  ACCOUNTING_DIMENSION_INVALID: 'ابعاد تحلیلی نامعتبر است.',
  ACCOUNTING_POSTING_RESULT_NOT_FOUND: 'نتیجه ثبت یافت نشد.',
  ACCOUNTING_PARTY_NOT_FOUND: 'طرف حساب یافت نشد.',
  ACCOUNTING_PARTY_NOT_ACTIVE: 'طرف حساب فعال نیست یا نوع آن برای این سند مناسب نیست.',
  ACCOUNTING_PARTY_CONTROL_ACCOUNT_INVALID: 'حساب کنترل طرف حساب معتبر نیست.',
  ACCOUNTING_AP_INVOICE_NOT_FOUND: 'فاکتور خرید یافت نشد.',
  ACCOUNTING_AP_INVOICE_STATE_INVALID: 'این عملیات با وضعیت فعلی فاکتور خرید سازگار نیست.',
  ACCOUNTING_AP_INVOICE_DUPLICATE: 'فاکتوری با این شماره برای این تأمین‌کننده ثبت شده است.',
  ACCOUNTING_AP_INVOICE_INVALID: 'اطلاعات فاکتور خرید ناقص یا نامعتبر است.',
  ACCOUNTING_AP_PAYMENT_NOT_FOUND: 'پرداخت یافت نشد.',
  ACCOUNTING_AP_PAYMENT_STATE_INVALID: 'این عملیات با وضعیت فعلی پرداخت سازگار نیست.',
  ACCOUNTING_AP_ALLOCATION_EXCEEDS: 'مبلغ تخصیص بیش از مانده مجاز است.',
  ACCOUNTING_AP_ALLOCATION_TOTAL_MISMATCH: 'جمع تخصیص‌های پرداخت از مبلغ آن بیشتر است.',
  ACCOUNTING_AR_INVOICE_NOT_FOUND: 'فاکتور فروش یافت نشد.',
  ACCOUNTING_AR_INVOICE_STATE_INVALID: 'این عملیات با وضعیت فعلی فاکتور فروش سازگار نیست.',
  ACCOUNTING_AR_INVOICE_DUPLICATE: 'فاکتوری با این شماره برای این مشتری ثبت شده است.',
  ACCOUNTING_AR_INVOICE_INVALID: 'اطلاعات فاکتور فروش ناقص یا نامعتبر است.',
  ACCOUNTING_AR_RECEIPT_NOT_FOUND: 'دریافت یافت نشد.',
  ACCOUNTING_AR_RECEIPT_STATE_INVALID: 'این عملیات با وضعیت فعلی دریافت سازگار نیست.',
  ACCOUNTING_AR_ALLOCATION_EXCEEDS: 'مبلغ تخصیص بیش از مانده مجاز است.',
  ACCOUNTING_AR_ALLOCATION_TOTAL_MISMATCH: 'جمع تخصیص‌های دریافت از مبلغ آن بیشتر است.',
  ACCOUNTING_TAX_NOT_FOUND: 'سیاست مالیاتی یافت نشد.',
  ACCOUNTING_TAX_STATE_INVALID: 'این عملیات با وضعیت فعلی سیاست مالیاتی سازگار نیست.',
  ACCOUNTING_TAX_INVALID: 'اطلاعات سیاست مالیاتی ناقص یا نامعتبر است.',
  ACCOUNTING_TAX_CONFIGURATION_REQUIRED:
    'پیکربندی مالیاتی برای این دفتر یا کد مالیاتی معتبر/کامل نیست — REQUIRES_CONFIGURATION',
  ACCOUNTING_FIXED_ASSET_NOT_FOUND: 'دارایی ثابت یا رویداد مربوطه یافت نشد.',
  ACCOUNTING_FIXED_ASSET_STATE_INVALID: 'این عملیات با وضعیت فعلی دارایی یا اجرای استهلاک سازگار نیست.',
  ACCOUNTING_FIXED_ASSET_INVALID: 'اطلاعات دارایی ثابت ناقص یا نامعتبر است.',
  ACCOUNTING_FIXED_ASSET_DUPLICATE: 'دارایی یا اجرای استهلاکی با این مشخصات قبلاً ثبت شده است.',
  ACCOUNTING_FIXED_ASSET_CONFIGURATION_REQUIRED:
    'حساب انتخاب‌شده در نسخه پذیرفته‌شده دفتر قابل ثبت نیست — REQUIRES_CONFIGURATION',
  ACCOUNTING_DIMENSION_RULE_FORBIDDEN: 'بعد تحلیلی روی این حساب مجاز نیست.',
  ACCOUNTING_REQUIRES_CONFIGURATION:
    'پیکربندی حسابداری برای این عملیات کامل نیست؛ حساب یا سیاست موردنیاز تعریف نشده است.',
  ACCOUNTING_INVENTORY_NOT_FOUND: 'رکورد موجودی یا تعهد دریافت موردنظر یافت نشد.',
  ACCOUNTING_INVENTORY_STATE_INVALID:
    'این عملیات با وضعیت فعلی تعهد یا سند سازگار نیست؛ ممکن است هم‌زمان تغییر کرده باشد.',
  ACCOUNTING_INVENTORY_SNAPSHOT_STALE: 'تصویر موجودی به‌روز نیست؛ اجرای ارزش‌گذاری تازه لازم است.',
  ACCOUNTING_INVENTORY_INVALID:
    'مقدار یا مبلغ تطبیق نامعتبر است، یا از مانده مجاز تعهد/فاکتور بیشتر است.',
  ACCOUNTING_INVENTORY_CONFIGURATION_REQUIRED:
    'پیکربندی ارزش‌گذاری موجودی کامل نیست؛ حساب اختلاف قیمت یا سیاست معتبر یافت نشد.',
  ACCOUNTING_INVENTORY_INSUFFICIENT_STOCK: 'موجودی کافی برای این عملیات وجود ندارد.',
};

/** Persian sentence + the technical code, for traceability. */
export function accountingErrorMessage(error: unknown, fallback = 'عملیات با خطا مواجه شد.'): string {
  const code =
    error && typeof error === 'object'
      ? ((error as { details?: { code?: string } }).details?.code ??
        (error as { code?: string }).code)
      : undefined;
  const message = code && ERROR_MESSAGES[code] ? ERROR_MESSAGES[code] : fallback;
  return code ? `${message} (کد: ${code})` : message;
}

/** The known code, when one exists — used by tests and by badge rendering. */
export function accountingErrorCode(error: unknown): string | undefined {
  return error && typeof error === 'object'
    ? ((error as { details?: { code?: string } }).details?.code ??
        (error as { code?: string }).code)
    : undefined;
}
