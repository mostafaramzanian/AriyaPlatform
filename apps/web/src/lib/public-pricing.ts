/**
 * PHASE 8.1 — the public price list, as a configuration surface that is EMPTY on purpose.
 *
 * WHAT THIS FILE REPLACES. `/pricing` used to render `$99` and `$299` per month, "کاربران نامحدود",
 * "تضمین SLA", "تمام ماژول‌ها", and an English FAQ promising a 20% annual discount, a 14-day free
 * trial with full access and acceptance of "all major credit cards". None of those numbers or
 * promises exist in Aria's commercial reality: they were template text. Publishing them is not a
 * placeholder problem — a visitor can act on a price, and a price the business never agreed to is a
 * misrepresentation that a page cannot take back.
 *
 * WHAT IT IS NOW. The page is driven by this file, and this file says `PUBLIC_PRICING_ENABLED =
 * false` with an empty tier list, because no verified price list has been supplied. The public page
 * therefore describes the commercial MODEL (which is a business decision that HAS been made: a
 * hybrid of perpetual licence, subscription and services) and the shape of each offering, and then
 * asks the visitor for the information a real quote needs. When a verified price list arrives, it is
 * entered as `PUBLIC_PRICING_TIERS` and `PUBLIC_PRICING_ENABLED` is flipped — no page edit, and no
 * number ever typed into JSX.
 *
 * MONEY IS NEVER A FLOAT HERE. `amountMinor` is an integer in the currency's minor unit (rial/toman
 * have no minor unit in practice, so it is the whole amount), and the currency is an explicit code.
 * Phase 8.2's pricing engine reads the same shape, so the public page and the quote cannot drift.
 */

export const PUBLIC_PRICING_ENABLED = false;

export type BillingInterval = 'monthly' | 'annual' | 'one-time';

export interface PublicPricingTier {
  /** Stable identifier; also the key a quote line will carry. */
  code: string;
  name: string;
  description: string;
  /** Integer amount in the currency's minor unit. */
  amountMinor: number;
  /** ISO 4217 code, or 'IRT' for toman where the business chooses that unit. */
  currency: string;
  billingInterval: BillingInterval;
  features: string[];
}

/**
 * EMPTY UNTIL VERIFIED. Every entry added here must be a price the business has approved for public
 * display; `apps/web/src/components/marketing/__tests__/PublicPricingHonesty.spec.ts` fails the
 * build while pricing is disabled and any amount is present.
 */
export const PUBLIC_PRICING_TIERS: PublicPricingTier[] = [];

export interface PublicPricingProfile {
  code: string;
  name: string;
  fits: string;
  included: string[];
  /** What the visitor should expect to discuss, stated as scope rather than as a price. */
  scopeNotes: string[];
}

/**
 * The three profiles the page may always describe, because they describe SCOPE, not money: what is
 * included, who it fits, and what has to be settled before a number exists.
 */
export const PUBLIC_PRICING_PROFILES: PublicPricingProfile[] = [
  {
    code: 'team',
    name: 'تیم‌های کوچک',
    fits: 'برای سازمان‌هایی که می‌خواهند یک یا دو حوزهٔ کاری را استاندارد کنند.',
    included: [
      'ماژول‌های پایه بر اساس نیاز اعلام‌شده',
      'کاربران محدود بر اساس دامنهٔ توافق‌شده',
      'استقرار استاندارد',
    ],
    scopeNotes: ['تعداد کاربران و ماژول‌ها', 'نیاز به انتقال داده از سیستم فعلی'],
  },
  {
    code: 'growth',
    name: 'سازمان‌های در حال رشد',
    fits: 'برای سازمان‌هایی که چند واحد را روی یک پلتفرم یکپارچه می‌آورند.',
    included: [
      'چند ماژول به‌هم‌پیوسته (منابع انسانی، خرید، انبار، مالی، تولید)',
      'گردش‌کار‌ها و سطوح تأیید',
      'گزارش‌های مدیریتی',
      'یکپارچه‌سازی با سیستم‌های موجود',
    ],
    scopeNotes: ['تعداد واحد‌ها و شعبه‌ها', 'دامنهٔ یکپارچه‌سازی', 'آموزش کاربران'],
  },
  {
    code: 'enterprise',
    name: 'سازمان‌های بزرگ',
    fits: 'برای سازمان‌هایی با چند شخصیت حقوقی، فرایند‌های پیچیده و الزامات استقرار اختصاصی.',
    included: [
      'ترکیب سفارشی ماژول‌ها',
      'استقرار اختصاصی و تنظیمات امنیتی',
      'یکپارچه‌سازی‌های اختصاصی',
      'پشتیبانی و نگهداشت با دامنهٔ توافق‌شده',
    ],
    scopeNotes: ['معماری استقرار', 'الزامات انطباق و حسابرسی', 'برنامهٔ مهاجرت داده و تحویل'],
  },
];

export interface CommercialModel {
  code: 'perpetual' | 'subscription' | 'hybrid';
  name: string;
  description: string;
  components: string[];
}

/**
 * The commercial models Aria supports. These are the models the business has decided to offer; the
 * page states the MODEL and never a number, because the number depends on scope.
 */
export const PUBLIC_COMMERCIAL_MODELS: CommercialModel[] = [
  {
    code: 'perpetual',
    name: 'لایسنس دائمی',
    description: 'پرداخت یک‌باره برای حق استفاده، همراه با خدمات اجرا و نگهداشت.',
    components: ['لایسنس ماژول‌ها', 'پیاده‌سازی و استقرار', 'مهاجرت داده', 'آموزش', 'پشتیبانی و نگهداشت'],
  },
  {
    code: 'subscription',
    name: 'اشتراک',
    description: 'هزینهٔ دوره‌ای بر اساس ماژول‌ها و تعداد کاربران، با شروع سریع‌تر.',
    components: ['اشتراک ماژول‌ها', 'کاربران مجاز', 'سطح پشتیبانی', 'استقرار و فعال‌سازی اولیه'],
  },
  {
    code: 'hybrid',
    name: 'ترکیبی',
    description: 'ترکیب لایسنس، اشتراک و خدمات، متناسب با بخش‌های مختلف سازمان.',
    components: [
      'لایسنس برای هستهٔ پایدار',
      'اشتراک برای حوزه‌های در حال رشد',
      'خدمات پیاده‌سازی و یکپارچه‌سازی',
      'توسعهٔ سفارشی در صورت نیاز',
    ],
  },
];
