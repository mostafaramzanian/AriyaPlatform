// lib/validation.ts - Form validation schemas using Zod
import { z } from 'zod';
import { toLatinDigits } from './digits';

export const contactFormSchema = z.object({
  name: z
    .string()
    .min(2, { message: 'نام باید حداقل 2 کاراکتر باشد' })
    .max(100, { message: 'نام نباید بیشتر از 100 کاراکتر باشد' }),
  email: z
    .string()
    .email({ message: 'لطفاً یک آدرس ایمیل معتبر وارد کنید' })
    .max(255, { message: 'ایمیل نباید بیشتر از 255 کاراکتر باشد' }),
  company: z
    .string()
    .max(100, { message: 'نام شرکت نباید بیشتر از 100 کاراکتر باشد' })
    .optional()
    .or(z.literal('')),
  message: z
    .string()
    .min(10, { message: 'پیام باید حداقل 10 کاراکتر باشد' })
    .max(5000, { message: 'پیام نباید بیشتر از 5000 کاراکتر باشد' }),
  phone: z
    .string()
    .regex(/^[\+]?[(]?[0-9]{3}[)]?[-\s\.]?[0-9]{3}[-\s\.]?[0-9]{4,6}$/, {
      message: 'لطفاً یک شماره تلفن معتبر وارد کنید',
    })
    .optional()
    .or(z.literal('')),
});

export const bookDemoFormSchema = z.object({
  firstName: z
    .string()
    .min(2, { message: 'نام الزامی است' })
    .max(50),
  lastName: z
    .string()
    .min(2, { message: 'نام خانوادگی الزامی است' })
    .max(50),
  email: z.string().email({ message: 'آدرس ایمیل معتبر نیست' }),
  company: z.string().min(1, { message: 'نام شرکت الزامی است' }).max(100),
  phone: z.string().min(1, { message: 'شماره تلفن الزامی است' }),
  jobTitle: z.string().max(100).optional().or(z.literal('')),
  // PHASE 8.1: `industry` is asked by the demo form and has a column in `core_db."Lead"`. It is
  // optional, so leaving it blank is a valid answer rather than a validation failure.
  industry: z.string().max(100).optional().or(z.literal('')),
  companySize: z.enum(['1-10', '11-50', '51-200', '201-1000', '1000+']),
  useCase: z.string().max(500).optional().or(z.literal('')),
  timeline: z.enum(['immediate', '1-3-months', '3-6-months', 'exploring']),
});

export const newsletterFormSchema = z.object({
  email: z
    .string()
    .email({ message: 'لطفاً یک آدرس ایمیل معتبر وارد کنید' })
    .max(255),
});

/**
 * PHASE 8.3 — the ROI calculator's form contract.
 *
 * IT IS THE FORM'S SHAPE, NOT THE API'S. Percentages are entered the way a person says them ("۳۰")
 * and converted to fractions by `@/lib/roi-request`; amounts are entered as digits and forwarded as
 * exact decimal strings. Keeping the two shapes apart is what stops this schema from drifting into a
 * second, quieter copy of the API's contract — the API validates the body it receives, and that is the
 * boundary that matters.
 *
 * EVERY NUMERIC FIELD IS a number or a digit-string, and every one has an upper bound, so a form
 * cannot post a value the server will refuse for being absurd.
 */
export const ROI_CURRENCIES = ['IRR', 'IRT', 'USD', 'EUR', 'AED'] as const;

export const ROI_IMPLEMENTATION_SOURCES = ['CUSTOMER_ESTIMATE', 'NONE'] as const;

export const ROI_ACTIVITY_GROUPS = [
  'MANUAL_DATA_ENTRY',
  'DUPLICATE_ENTRY_ACROSS_SYSTEMS',
  'SPREADSHEET_RECONCILIATION',
  'REPORT_PREPARATION',
  'APPROVAL_FOLLOW_UP',
  'INVENTORY_RECONCILIATION',
  'PROCUREMENT_ADMINISTRATION',
  'FINANCIAL_CLOSING',
  'DATA_CORRECTION',
  'DOCUMENT_PROCESSING',
] as const;

const digitsOnly = /^[0-9]{1,14}(\.[0-9]{1,2})?$/;

/**
 * AN AMOUNT FIELD READS WHAT A PERSON TYPES: separators, spaces and Persian digits, turned into the
 * exact digit string the API accepts. An empty field becomes `undefined` — NOT zero — so "I did not
 * enter it" stays distinguishable from "it is zero" all the way to the engine (§7).
 */
const amountText = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  const normalized = toLatinDigits(value).trim().replace(/[,\s\u066c]/g, '');
  return normalized.length === 0 ? undefined : normalized;
}, z.string().regex(digitsOnly, { message: 'مبلغ باید عدد باشد' }).optional());

/** A required numeric field: an empty string is a validation error rather than a silent zero. */
const requiredNumber = (max: number, integer = false) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    integer ? z.coerce.number().int().min(0).max(max) : z.coerce.number().min(0).max(max),
  );

/** A percentage the visitor may leave alone, because the schema's default is a declared one. */
const optionalPercent = (fallback: number) =>
  z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().min(0).max(100).default(fallback));

export const roiProcessSchema = z.object({
  activityGroup: z.enum(ROI_ACTIVITY_GROUPS),
  peopleInvolved: requiredNumber(100000, true),
  hoursPerPersonPerMonth: requiredNumber(744),
  /** A percentage as a person says it: 0 to 100. Converted to a fraction before it leaves. */
  savingsPercent: requiredNumber(100),
  /** A loaded hourly cost: the exact digit string the API wants. */
  loadedHourlyCost: z.preprocess(
    (value) => (typeof value === 'string' ? toLatinDigits(value).trim().replace(/[,\s\u066c]/g, '') : value),
    z.string().regex(digitsOnly, { message: 'هزینهٔ ساعتی باید عدد باشد' }),
  ),
  confidence: z.enum(['CUSTOMER_PROVIDED', 'CUSTOMER_ESTIMATE', 'EXTERNAL_BENCHMARK']).default('CUSTOMER_ESTIMATE'),
});

export const roiCalculatorSchema = z.object({
  currencyCode: z.enum(ROI_CURRENCIES),
  evaluationPeriodYears: z.coerce.number().int().min(1).max(10).default(3),
  departments: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? 0 : value),
    z.coerce.number().int().min(0).max(1000).default(0),
  ),
  companySize: z.string().max(20).optional().or(z.literal('')),
  licensedUsers: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().min(1).max(100000),
  ),
  processes: z.array(roiProcessSchema).min(1).max(3),
  systemAnnualAmount: amountText,
  systemAvoidablePercent: optionalPercent(100),
  reworkAnnualCost: amountText,
  reworkAvoidablePercent: optionalPercent(0),
  hostingMonthlyAmount: amountText,
  implementationSource: z.enum(ROI_IMPLEMENTATION_SOURCES),
  oneTimeAmount: amountText,
  monthlyRecurringAmount: amountText,
  overlappingLaborAcknowledged: z.boolean().default(false),
});

export type RoiCalculatorFormData = z.infer<typeof roiCalculatorSchema>;
export type RoiProcessFormData = z.infer<typeof roiProcessSchema>;


export type ContactFormData = z.infer<typeof contactFormSchema>;
export type BookDemoFormData = z.infer<typeof bookDemoFormSchema>;
export type NewsletterFormData = z.infer<typeof newsletterFormSchema>;
