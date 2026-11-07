import {
  COMMERCIAL_ASSUMPTIONS,
  COMMERCIAL_DOCUMENT_TYPE_META,
  PRO_FORMA_DISCLAIMER_EN,
  PRO_FORMA_DISCLAIMER_FA,
  hasConfiguredTax,
  unconfiguredSellerFields,
  type CommercialAssumption,
  type CommercialDocumentStatus,
  type CommercialDocumentType,
  type SellerProfile,
} from './commercial-document.constants';
import { effectiveStatus, isExpired } from './commercial-document.lifecycle';

/**
 * PHASE 8.4 §4/§9/§10: the DOCUMENT VIEW — the one place a stored document becomes something a
 * reader, an API response and a PDF all agree about.
 *
 * WHY IT IS PURE AND SEPARATE FROM THE PDF. §10 says "do not duplicate tax or discount arithmetic in
 * the PDF renderer", and §4 says an issued document's amounts come from its snapshot and are never
 * recomputed. Both properties are cheap to *claim* and easy to break by accident, so the amounts are
 * assembled HERE, from stored values, once — and the print template receives strings it may lay out
 * and must not recalculate. The spec then asserts the strongest available form of it: the view of a
 * stored document equals the snapshot it was built from, field by field, with no price list in scope.
 *
 * ONE-TIME AND RECURRING NEVER MERGE. A recurring amount always carries its period, in words, next to
 * the number (§10). The view has no `grandTotal` field at all, deliberately: there is no honest single
 * number that adds an implementation fee to a monthly subscription, and offering one would invite the
 * reader to make that mistake.
 */

/** A line as stored — every amount an exact decimal string at the document's currency scale. */
export interface StoredDocumentLine {
  lineNumber: number;
  refCode: string;
  kind: string;
  displayName: string;
  chargeModel: string;
  bucket: 'ONE_TIME' | 'RECURRING';
  recurrence: 'NONE' | 'MONTHLY' | 'ANNUAL';
  quantity: string;
  unitPrice: string;
  includedUsers: number;
  unitLabel: string | null;
  lineTotal: string;
}

/** The document row as read. `Date`s, because that is what Prisma returns and what the PDF prints. */
export interface StoredDocumentRow {
  id: string;
  documentType: CommercialDocumentType;
  status: CommercialDocumentStatus;
  documentNumber: string | null;
  version: number;
  rootDocumentId: string | null;
  supersedesDocumentId: string | null;
  replacedByDocumentId: string | null;
  tenantId: string | null;
  estimateId: string;
  catalogCode: string;
  catalogVersion: number;
  currencyCode: string;
  currencyScale: number;
  contractMonths: number;
  recurrence: 'NONE' | 'MONTHLY' | 'ANNUAL';
  customerName: string;
  customerCompany: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  customerReference: string | null;
  notes: string | null;
  validUntil: Date;
  issueDate: Date | null;
  issuedAt: Date | null;
  subtotalAmount: string;
  discountAmount: string;
  taxAmount: string;
  oneTimeTotal: string;
  recurringMonthlyTotal: string;
  recurringAnnualTotal: string;
  firstYearTotal: string;
  pdfObjectKey: string | null;
  pdfSha256: string | null;
  pdfBytes: number | null;
  pdfGeneratedAt: Date | null;
  createdByActorId: string | null;
  createdAt: Date;
}

export interface DocumentLineView {
  lineNumber: number;
  refCode: string;
  displayName: string;
  /** The quantity a reader sees, with the unit when the price list named one. */
  quantityDisplay: string;
  unitPriceDisplay: string;
  lineTotalDisplay: string;
  /** A subscription line states its period; a one-time line states that it recurs never. */
  periodFa: string;
  periodEn: string;
}

export interface DocumentBucketView {
  bucket: 'ONE_TIME' | 'RECURRING';
  lines: DocumentLineView[];
  subtotalDisplay: string;
  discountDisplay: string;
  taxDisplay: string;
  totalDisplay: string;
}

export interface DocumentView {
  documentId: string;
  documentNumber: string | null;
  documentType: CommercialDocumentType;
  typeLabelFa: string;
  typeLabelEn: string;
  /** True only for a type this system is allowed to call an official tax invoice. Today: none. */
  isOfficialTaxInvoice: false;
  /** The exact sentence a pro forma invoice must carry (§7). Null for a proposal. */
  disclaimerFa: string | null;
  disclaimerEn: string | null;
  status: CommercialDocumentStatus;
  statusFa: string;
  version: number;
  supersedesDocumentNumber: string | null;
  replacedByDocumentId: string | null;
  currencyCode: string;
  currencyScale: number;
  customer: {
    name: string;
    company: string | null;
    email: string | null;
    phone: string | null;
    address: string | null;
    reference: string | null;
  };
  seller: SellerProfile;
  sellerUnconfiguredFields: string[];
  pricing: {
    estimateId: string;
    catalogCode: string;
    catalogVersion: number;
  };
  issueDate: string | null;
  issuedAt: string | null;
  validUntil: string;
  validUntilDisplay: string;
  expired: boolean;
  daysRemaining: number;
  /** The period the recurring bucket covers, in months — the contract the offer is written for. */
  contractMonths: number;
  recurrence: 'NONE' | 'MONTHLY' | 'ANNUAL';
  oneTime: DocumentBucketView;
  recurring: DocumentBucketView;
  totals: {
    subtotalDisplay: string;
    discountDisplay: string;
    taxDisplay: string;
    oneTimeTotalDisplay: string;
    monthlyRecurringTotalDisplay: string;
    annualRecurringTotalDisplay: string;
    firstYearTotalDisplay: string;
  };
  taxConfigured: boolean;
  assumptions: CommercialAssumption[];
  notes: string | null;
  artifact: {
    objectKey: string | null;
    sha256: string | null;
    bytes: number | null;
    generatedAt: string | null;
  };
}

/** The Persian label a reader sees for a state. The stored value stays English (§5). */
export const STATUS_LABELS_FA: Record<CommercialDocumentStatus, string> = {
  DRAFT: 'پیش‌نویس',
  PENDING_REVIEW: 'در انتظار بررسی',
  APPROVED: 'تأیید‌شده',
  ISSUED: 'صادر‌شده',
  ACCEPTED: 'پذیرفته‌شده',
  REJECTED: 'رد‌شده',
  EXPIRED: 'منقضی‌شده',
  CANCELLED: 'لغو‌شده',
};

/**
 * A stored amount, as a reader sees it: grouped thousands, at exactly the currency's scale.
 *
 * THE `slice` IS A GUARD, NOT A ROUNDING. 8.2's contract stores every amount already at the
 * currency's scale, so slicing a longer fraction is unreachable for data this system wrote; it exists
 * so a hand-edited row cannot print `1.23456` in a currency with two decimals. **Nothing here rounds,
 * adds or converts** — that is the property §4 and §10 require of the view.
 */
export function formatAmountExact(value: string, scale: number): string {
  const trimmed = String(value).trim();
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = scale > 0 ? fracPart.padEnd(scale, '0').slice(0, scale) : '';
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/** A quantity without trailing zeroes: `25.0000` prints as `25`, `2.5000` as `2.5`. */
export function formatQuantityExact(value: string): string {
  const trimmed = String(value).trim();
  if (!trimmed.includes('.')) return trimmed;
  const stripped = trimmed.replace(/0+$/, '').replace(/\.$/, '');
  return stripped.length > 0 ? stripped : '0';
}

/** The period a recurring line or bucket carries — stated, never implied (§10). */
export function periodLabel(recurrence: 'NONE' | 'MONTHLY' | 'ANNUAL'): { fa: string; en: string } {
  switch (recurrence) {
    case 'MONTHLY':
      return { fa: 'ماهانه', en: 'per month' };
    case 'ANNUAL':
      return { fa: 'سالانه', en: 'per year' };
    default:
      return { fa: 'یک‌بار', en: 'one-time' };
  }
}

/** Days from `now` until `validUntil`, floored at zero: a negative "days remaining" helps nobody. */
export function daysRemaining(validUntil: Date, now: Date): number {
  const ms = validUntil.getTime() - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / (24 * 60 * 60 * 1000));
}

/** ISO date (no time) for a printed date — a validity date is a day, not an instant. */
export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface BuildDocumentViewInput {
  document: StoredDocumentRow;
  lines: readonly StoredDocumentLine[];
  seller: SellerProfile;
  /** The moment the view is asked for; expiry is evaluated against THIS, not against a cron (§5). */
  now: Date;
  /** How many TAX adjustments the pricing snapshot applied — the only tax evidence there is (§10). */
  appliedTaxLines: number;
  /** The number of the document this one supersedes, when the caller resolved it (§5). */
  supersededDocumentNumber?: string | null;
}

/**
 * The document, as a reader/API/PDF sees it. PURE: the same input gives the same output, the caller
 * supplies `now` (this function owns no clock), and **no price list is in scope anywhere in it**.
 */
export function buildDocumentView(input: BuildDocumentViewInput): DocumentView {
  const { document: row, lines, seller, now, appliedTaxLines } = input;
  const meta = COMMERCIAL_DOCUMENT_TYPE_META[row.documentType];
  const status = effectiveStatus(row.status, row.validUntil, now);
  const taxConfigured = hasConfiguredTax(row.taxAmount, appliedTaxLines);
  const missingSeller = unconfiguredSellerFields(seller);

  const lineView = (line: StoredDocumentLine): DocumentLineView => {
    const period = periodLabel(line.recurrence);
    const quantity = formatQuantityExact(line.quantity);
    return {
      lineNumber: line.lineNumber,
      refCode: line.refCode,
      displayName: line.displayName,
      quantityDisplay: line.unitLabel ? `${quantity} ${line.unitLabel}` : quantity,
      unitPriceDisplay: formatAmountExact(line.unitPrice, row.currencyScale),
      lineTotalDisplay: formatAmountExact(line.lineTotal, row.currencyScale),
      periodFa: period.fa,
      periodEn: period.en,
    };
  };

  const bucketOf = (
    bucket: 'ONE_TIME' | 'RECURRING',
    subtotal: string,
    discount: string,
    tax: string,
    total: string,
  ): DocumentBucketView => ({
    bucket,
    lines: lines
      .filter((line) => line.bucket === bucket)
      .slice()
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map(lineView),
    subtotalDisplay: formatAmountExact(subtotal, row.currencyScale),
    discountDisplay: formatAmountExact(discount, row.currencyScale),
    taxDisplay: formatAmountExact(tax, row.currencyScale),
    totalDisplay: formatAmountExact(total, row.currencyScale),
  });

  /**
   * THE QUALIFIERS ARE BUILT FROM THE DOCUMENT, not from a wish: a document whose tax total is zero
   * with no tax line applied carries `TAX_TREATMENT_NOT_CONFIGURED`, and an unconfigured seller is
   * named field by field rather than hidden behind a blank line on the page.
   */
  const assumptions: CommercialAssumption[] = [
    COMMERCIAL_ASSUMPTIONS.notATaxInvoice,
    COMMERCIAL_ASSUMPTIONS.pricesFromIssuedSnapshot,
    COMMERCIAL_ASSUMPTIONS.bucketsNotAdded,
    COMMERCIAL_ASSUMPTIONS.recurringPeriodExplicit,
    COMMERCIAL_ASSUMPTIONS.noCurrencyConversion,
    COMMERCIAL_ASSUMPTIONS.numberingIsInternal,
    COMMERCIAL_ASSUMPTIONS.paymentTermsNotConfigured,
  ];
  if (status === 'DRAFT' || status === 'PENDING_REVIEW') {
    assumptions.push(COMMERCIAL_ASSUMPTIONS.draftNotAnOffer);
  }
  if (!taxConfigured) assumptions.push(COMMERCIAL_ASSUMPTIONS.taxNotConfigured);
  if (missingSeller.length > 0) assumptions.push(COMMERCIAL_ASSUMPTIONS.sellerUnconfigured);
  if (row.pdfSha256 !== null) assumptions.push(COMMERCIAL_ASSUMPTIONS.artifactContentHashed);

  return {
    documentId: row.id,
    documentNumber: row.documentNumber,
    documentType: row.documentType,
    typeLabelFa: meta.labelFa,
    typeLabelEn: meta.labelEn,
    isOfficialTaxInvoice: false,
    disclaimerFa: row.documentType === 'PRO_FORMA_INVOICE' ? PRO_FORMA_DISCLAIMER_FA : null,
    disclaimerEn: row.documentType === 'PRO_FORMA_INVOICE' ? PRO_FORMA_DISCLAIMER_EN : null,
    status,
    statusFa: STATUS_LABELS_FA[status],
    version: row.version,
    supersedesDocumentNumber: input.supersededDocumentNumber ?? null,
    replacedByDocumentId: row.replacedByDocumentId,
    currencyCode: row.currencyCode,
    currencyScale: row.currencyScale,
    customer: {
      name: row.customerName,
      company: row.customerCompany,
      email: row.customerEmail,
      phone: row.customerPhone,
      address: row.customerAddress,
      reference: row.customerReference,
    },
    seller,
    sellerUnconfiguredFields: missingSeller,
    pricing: {
      estimateId: row.estimateId,
      catalogCode: row.catalogCode,
      catalogVersion: row.catalogVersion,
    },
    issueDate: row.issueDate ? toIsoDate(row.issueDate) : null,
    issuedAt: row.issuedAt ? row.issuedAt.toISOString() : null,
    validUntil: toIsoDate(row.validUntil),
    validUntilDisplay: toIsoDate(row.validUntil),
    expired: isExpired(row.validUntil, now),
    daysRemaining: daysRemaining(row.validUntil, now),
    contractMonths: row.contractMonths,
    recurrence: row.recurrence,
    oneTime: bucketOf('ONE_TIME', row.subtotalAmount, row.discountAmount, row.taxAmount, row.oneTimeTotal),
    // THE RECURRING BUCKET'S SUBTOTAL/DISCOUNT/TAX ARE NOT RE-DERIVED HERE. The row records the
    // recurring figures as monthly/annual totals (8.2's columns), so the bucket's own total is
    // `recurringMonthlyTotal` and the rest is `0`: printing a reconstructed recurring subtotal would
    // be a SECOND derivation of a number 8.2 already recorded, which §4 forbids.
    recurring: bucketOf('RECURRING', '0', '0', '0', row.recurringMonthlyTotal),
    totals: {
      subtotalDisplay: formatAmountExact(row.subtotalAmount, row.currencyScale),
      discountDisplay: formatAmountExact(row.discountAmount, row.currencyScale),
      taxDisplay: formatAmountExact(row.taxAmount, row.currencyScale),
      oneTimeTotalDisplay: formatAmountExact(row.oneTimeTotal, row.currencyScale),
      monthlyRecurringTotalDisplay: formatAmountExact(row.recurringMonthlyTotal, row.currencyScale),
      annualRecurringTotalDisplay: formatAmountExact(row.recurringAnnualTotal, row.currencyScale),
      firstYearTotalDisplay: formatAmountExact(row.firstYearTotal, row.currencyScale),
    },
    taxConfigured,
    assumptions,
    notes: row.notes,
    artifact: {
      objectKey: row.pdfObjectKey,
      sha256: row.pdfSha256,
      bytes: row.pdfBytes,
      generatedAt: row.pdfGeneratedAt ? row.pdfGeneratedAt.toISOString() : null,
    },
  };
}
