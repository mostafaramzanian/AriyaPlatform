/**
 * PHASE 8.4: the constants, the machine-readable qualifiers, and the ONLY readers of the settings a
 * commercial document depends on.
 *
 * WHAT IS DELIBERATELY ABSENT
 * ---------------------------
 * There is no `OFFICIAL_TAX_INVOICE` document type in this file, and there will not be one until the
 * jurisdiction, the seller's tax identity, the tax rules and the fiscal requirements are approved as
 * facts rather than guessed at. A pro forma invoice is a commercial document; this phase says so on
 * the document itself (`PRO_FORMA_DISCLAIMER_FA`) and in every response's qualifiers.
 *
 * EVERY SETTING HERE FAILS CLOSED. A missing seller name, a missing tax configuration or a missing
 * Persian font never produces a document that quietly omits the missing part: the honest answer to
 * "the tax treatment is not configured" is a document that says exactly that — and issuance REFUSES
 * outright when the font is missing, because a Persian PDF rendered without a Persian font is not a
 * worse document, it is an unreadable one.
 */

/** The document types this phase can produce. Note what is NOT here: an official tax invoice. */
export const COMMERCIAL_DOCUMENT_TYPES = ['COMMERCIAL_PROPOSAL', 'PRO_FORMA_INVOICE'] as const;
export type CommercialDocumentType = (typeof COMMERCIAL_DOCUMENT_TYPES)[number];

/** The lifecycle states (§5). `DRAFT` is the only state a human may edit in place. */
export const COMMERCIAL_DOCUMENT_STATUSES = [
  'DRAFT',
  'PENDING_REVIEW',
  'APPROVED',
  'ISSUED',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type CommercialDocumentStatus = (typeof COMMERCIAL_DOCUMENT_STATUSES)[number];

/** Who caused a lifecycle event. A customer decision is not a staff action, and the record says so. */
export const COMMERCIAL_DOCUMENT_ACTOR_TYPES = ['STAFF', 'CUSTOMER', 'SYSTEM'] as const;
export type CommercialDocumentActorType = (typeof COMMERCIAL_DOCUMENT_ACTOR_TYPES)[number];

/**
 * The label a reader sees, in both languages, plus the type's tax status. `taxInvoice: false` is
 * DATA, not a comment: the PDF renderer and the API response both read it, so an official-invoice
 * type could not be added later without stating its tax status here.
 */
export const COMMERCIAL_DOCUMENT_TYPE_META: Record<
  CommercialDocumentType,
  { labelFa: string; labelEn: string; taxInvoice: boolean; numberPrefixDefault: string }
> = {
  COMMERCIAL_PROPOSAL: {
    labelFa: 'پیشنهاد تجاری',
    labelEn: 'Commercial Proposal',
    taxInvoice: false,
    numberPrefixDefault: 'CP',
  },
  PRO_FORMA_INVOICE: {
    labelFa: 'پیش‌فاکتور',
    labelEn: 'Pro Forma Invoice',
    taxInvoice: false,
    numberPrefixDefault: 'PF',
  },
};

/** Printed on every pro forma invoice (§7): the claim the document is NOT allowed to make. */
export const PRO_FORMA_DISCLAIMER_FA =
  'این سند «پیش‌فاکتور تجاری» است و فاکتور رسمی مالیاتی محسوب نمی‌شود.';
export const PRO_FORMA_DISCLAIMER_EN =
  'This document is a pro forma invoice. It is not an official tax invoice.';

/**
 * The machine-readable qualifiers attached to every document view, in the same style as PHASE 8.2's
 * `PRICING_ASSUMPTIONS`: a consumer can branch on them, and a document that omits something names
 * what it omitted instead of showing a zero that reads like a fact.
 */
export const COMMERCIAL_ASSUMPTIONS = {
  notATaxInvoice: 'NOT_AN_OFFICIAL_TAX_INVOICE',
  pricesFromIssuedSnapshot: 'AMOUNTS_TAKEN_FROM_THE_ISSUED_PRICING_SNAPSHOT',
  taxNotConfigured: 'TAX_TREATMENT_NOT_CONFIGURED',
  sellerUnconfigured: 'SELLER_DETAILS_PARTLY_UNCONFIGURED',
  paymentTermsNotConfigured: 'PAYMENT_TERMS_NOT_CONFIGURED',
  bucketsNotAdded: 'ONE_TIME_AND_RECURRING_REPORTED_SEPARATELY',
  recurringPeriodExplicit: 'RECURRING_AMOUNTS_CARRY_AN_EXPLICIT_PERIOD',
  noCurrencyConversion: 'NO_CURRENCY_CONVERSION',
  artifactContentHashed: 'ISSUED_PDF_ARTIFACT_IS_CONTENT_HASHED',
  draftNotAnOffer: 'DRAFT_IS_NOT_AN_OFFER',
  numberingIsInternal: 'NUMBERING_SCHEME_IS_INTERNAL_AND_CONFIGURABLE',
} as const;
export type CommercialAssumption = (typeof COMMERCIAL_ASSUMPTIONS)[keyof typeof COMMERCIAL_ASSUMPTIONS];

export const COMMERCIAL_LIMITS = {
  /** Bounded strings: a 4 MB body must not become a 4 MB row and a 40-page PDF. */
  maxCustomerName: 200,
  maxCustomerCompany: 200,
  maxCustomerEmail: 200,
  maxCustomerPhone: 40,
  maxCustomerAddress: 500,
  maxCustomerReference: 200,
  maxNotes: 2_000,
  maxLines: 200,
  /** A validity window that ends before it starts is refused; this bounds the far end. */
  maxValidityDays: 365,
  minValidityDays: 1,
  /** A signed download URL lives long enough to click it, no longer (§8). */
  pdfUrlTtlSeconds: 300,
} as const;

/**
 * How a document number reads: `PREFIX-YYYY-NNNN`, e.g. `CP-2026-0001`.
 *
 * THE YEAR IS THE GREGORIAN YEAR, ON PURPOSE. A Jalali year would be a *business* decision (does the
 * sequence reset at Nowruz or in January?) and §6 of the phase prompt forbids assuming one. The
 * scheme is internal, configurable per type, and §6 of this report records that the format is an
 * outstanding business decision rather than a legal requirement.
 */
export const DOCUMENT_NUMBER_PATTERN = /^[A-Z0-9]{1,8}-(\d{4})-(\d{4,8})$/;

/** Writes the number a sequence entry denotes. Pure: no clock, no database, no locale, no padding
 *  surprises — a 10 000th document is `10000`, not `0000`. */
export function formatDocumentNumber(prefix: string, year: number, sequence: number): string {
  return `${prefix}-${year}-${String(sequence).padStart(4, '0')}`;
}

/** The scope a sequence counter is unique within: one counter per type per year. */
export function numberingScope(type: CommercialDocumentType, year: number): string {
  return `${type}:${year}`;
}

/** This deployment's prefix for a type, or the type's own default. Never taken from a request. */
export function documentNumberPrefix(
  type: CommercialDocumentType,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const specific = String(env[`COMMERCIAL_DOCUMENT_${type}_PREFIX`] ?? '').trim();
  const fallback = COMMERCIAL_DOCUMENT_TYPE_META[type].numberPrefixDefault;
  const candidate = (specific.length > 0 ? specific : fallback).toUpperCase();
  return /^[A-Z0-9]{1,8}$/.test(candidate) ? candidate : fallback;
}

/**
 * How long a newly created document stays valid. Configurable, and bounded when it is nonsense.
 *
 * AN UNSET VARIABLE IS NOT ZERO. `Number('')` is `0`, not `NaN`, and `isSafeInteger(0)` is true — so
 * the obvious one-liner turned "this deployment configured nothing" into a one-day validity window.
 * The spec caught that before it shipped (`commercial-document.numbering.spec.ts`, "bounds the
 * validity window an operator may configure"), and the empty case is now answered explicitly.
 */
export function defaultValidityDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.COMMERCIAL_DOCUMENT_VALIDITY_DAYS ?? '').trim();
  if (raw.length === 0) return 30;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) return 30;
  return Math.min(Math.max(parsed, COMMERCIAL_LIMITS.minValidityDays), COMMERCIAL_LIMITS.maxValidityDays);
}

/**
 * The seller's own details, from configuration — the ONLY source. §9 forbids inventing an address, a
 * registration number, a tax identifier, a phone number, an e-mail or a bank account (SHEBA/IBAN),
 * so every field is `null` unless an operator set it, and `unconfiguredSellerFields` names what is
 * missing so that the document, the API response and this report can print the truth.
 */
export interface SellerProfile {
  legalName: string | null;
  registrationNumber: string | null;
  taxIdentifier: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  bankAccount: string | null;
}

export function sellerProfile(env: NodeJS.ProcessEnv = process.env): SellerProfile {
  const read = (key: string): string | null => {
    const value = String(env[key] ?? '').trim();
    return value.length > 0 ? value : null;
  };
  return {
    legalName: read('COMMERCIAL_SELLER_LEGAL_NAME'),
    registrationNumber: read('COMMERCIAL_SELLER_REGISTRATION_NUMBER'),
    taxIdentifier: read('COMMERCIAL_SELLER_TAX_IDENTIFIER'),
    address: read('COMMERCIAL_SELLER_ADDRESS'),
    phone: read('COMMERCIAL_SELLER_PHONE'),
    email: read('COMMERCIAL_SELLER_EMAIL'),
    bankAccount: read('COMMERCIAL_SELLER_BANK_ACCOUNT'),
  };
}

/** Which of the profile's fields are unset — NAMES, not booleans, so a report can print them. */
export function unconfiguredSellerFields(profile: SellerProfile): string[] {
  return Object.entries(profile)
    .filter(([, value]) => value === null)
    .map(([key]) => key)
    .sort();
}

/**
 * Is the tax treatment of a commercial document configured?
 *
 * The answer is read from the SNAPSHOT the document was priced by — not from a second configuration
 * source: if 8.2's engine applied a tax line, the treatment came from the approved price list. No
 * jurisdiction's rules have been approved, so on this deployment the answer is currently "no", and
 * the document says so instead of printing a zero that would look like a confirmed zero rate.
 */
export function hasConfiguredTax(taxTotal: string, appliedTaxLines: number): boolean {
  return appliedTaxLines > 0 && Number(taxTotal) !== 0;
}

/** The version of the DOCUMENT renderer, recorded on every issued artifact. */
export const COMMERCIAL_PDF_RENDERER_VERSION = '8.4.0';

/** A4, with the margins the print stylesheet uses. */
export const PDF_PAGE = {
  format: 'A4',
  marginMm: { top: 16, right: 14, bottom: 16, left: 14 },
} as const;

/**
 * Where the Persian font lives. Resolved from configuration with repository-relative defaults,
 * because `@fontsource-variable/vazirmatn` is installed in this monorepo and its **Arabic subset** is
 * what makes the PDF readable. An empty result means "not found", and issuance REFUSES rather than
 * render unshaped Persian (`commercial-document.errors.ts` → `PDF_FONT_NOT_CONFIGURED`).
 */
export function pdfFontCandidatePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = String(env.COMMERCIAL_PDF_FONT_PATH ?? '').trim();
  const roots = [
    // cwd = apps/api (the dev/test default)
    '../../node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2',
    // cwd = repository root (a container that copied the workspace)
    'node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2',
    // cwd = apps/api/dist
    '../../../node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2',
  ];
  return configured.length > 0 ? [configured, ...roots] : roots;
}
