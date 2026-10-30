import { COMMERCIAL_ASSUMPTIONS, type SellerProfile } from './commercial-document.constants';
import {
  buildDocumentView,
  daysRemaining,
  formatAmountExact,
  formatQuantityExact,
  periodLabel,
  type StoredDocumentLine,
  type StoredDocumentRow,
} from './commercial-document.view';

/**
 * PHASE 8.4 §16 — DOMAIN TESTS: the document view.
 *
 * WHAT THESE TESTS ARE FOR. §4 says an issued document's amounts come from its snapshot and are never
 * recomputed, and §10 says revenue buckets are never added together. Both are properties of a
 * *derivation*, so the decisive test is negative: change a stored amount to a value no price list could
 * produce, and assert the view reports THAT value. A view that recalculated anything would fail here.
 */

const NOW = new Date('2026-10-30T00:00:00.000Z');

const SELLER: SellerProfile = {
  legalName: 'Aria Demo Co.',
  registrationNumber: null,
  taxIdentifier: null,
  address: null,
  phone: null,
  email: null,
  bankAccount: null,
};

function row(overrides: Partial<StoredDocumentRow> = {}): StoredDocumentRow {
  return {
    id: 'doc-1',
    documentType: 'PRO_FORMA_INVOICE',
    status: 'ISSUED',
    documentNumber: 'PF-2026-0007',
    version: 1,
    rootDocumentId: null,
    supersedesDocumentId: null,
    replacedByDocumentId: null,
    tenantId: 'tenant-1',
    estimateId: 'estimate-1',
    catalogCode: 'aria-erp-standard',
    catalogVersion: 3,
    currencyCode: 'USD',
    currencyScale: 2,
    contractMonths: 12,
    recurrence: 'MONTHLY',
    customerName: 'شرکت نمونه',
    customerCompany: 'Sample Co.',
    customerEmail: 'buyer@example.com',
    customerPhone: null,
    customerAddress: null,
    customerReference: 'RFQ-99',
    notes: null,
    validUntil: new Date('2026-11-29T00:00:00.000Z'),
    issueDate: new Date('2026-10-30T00:00:00.000Z'),
    issuedAt: NOW,
    subtotalAmount: '10000.00',
    discountAmount: '500.00',
    taxAmount: '0.00',
    oneTimeTotal: '9500.00',
    recurringMonthlyTotal: '1200.00',
    recurringAnnualTotal: '14400.00',
    firstYearTotal: '23900.00',
    pdfObjectKey: null,
    pdfSha256: null,
    pdfBytes: null,
    pdfGeneratedAt: null,
    createdByActorId: 'user-1',
    createdAt: NOW,
    ...overrides,
  };
}

const LINES: StoredDocumentLine[] = [
  {
    lineNumber: 2,
    refCode: 'hr',
    kind: 'MODULE',
    displayName: 'ماژول منابع انسانی',
    chargeModel: 'SUBSCRIPTION',
    bucket: 'RECURRING',
    recurrence: 'MONTHLY',
    quantity: '1.0000',
    unitPrice: '1200.0000',
    includedUsers: 0,
    unitLabel: 'ماه',
    lineTotal: '1200.0000',
  },
  {
    lineNumber: 1,
    refCode: 'implementation',
    kind: 'SERVICE',
    displayName: 'استقرار',
    chargeModel: 'ONE_TIME',
    bucket: 'ONE_TIME',
    recurrence: 'NONE',
    quantity: '10.0000',
    unitPrice: '1000.0000',
    includedUsers: 0,
    unitLabel: 'روز',
    lineTotal: '10000.0000',
  },
];

describe('PHASE 8.4 view — amounts come from the record', () => {
  it('reports the stored amounts verbatim, formatted, and recomputes nothing', () => {
    // A subtotal that no arithmetic over `LINES` could produce: 7 instead of 10 000.
    const view = buildDocumentView({
      document: row({ subtotalAmount: '7.00', oneTimeTotal: '7.00' }),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });

    expect(view.totals.subtotalDisplay).toBe('7.00');
    expect(view.totals.oneTimeTotalDisplay).toBe('7.00');
    // The LINES still print what they hold — the view does not "correct" them either.
    expect(view.oneTime.lines[0].lineTotalDisplay).toBe('10,000.00');
  });

  it('keeps the two buckets apart, ordered, and offers no combined total', () => {
    const view = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });

    expect(view.oneTime.lines.map((line) => line.refCode)).toEqual(['implementation']);
    expect(view.recurring.lines.map((line) => line.refCode)).toEqual(['hr']);
    expect(view.oneTime.totalDisplay).toBe('9,500.00');
    expect(view.recurring.totalDisplay).toBe('1,200.00');

    // There is no field that adds the buckets, and no field named like one.
    expect(Object.keys(view)).not.toContain('grandTotal');
    expect(Object.keys(view.totals)).toEqual([
      'subtotalDisplay',
      'discountDisplay',
      'taxDisplay',
      'oneTimeTotalDisplay',
      'monthlyRecurringTotalDisplay',
      'annualRecurringTotalDisplay',
      'firstYearTotalDisplay',
    ]);
  });

  it('states the period of every recurring line instead of implying one', () => {
    const view = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(view.recurring.lines[0]).toMatchObject({ periodFa: 'ماهانه', periodEn: 'per month' });
    expect(view.oneTime.lines[0]).toMatchObject({ periodFa: 'یک‌بار', periodEn: 'one-time' });
    expect(view.recurring.lines[0].quantityDisplay).toBe('1 ماه');
  });
});

describe('PHASE 8.4 view — the honest qualifiers', () => {
  it('says the tax treatment is unconfigured when nothing taxed the document', () => {
    const view = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(view.taxConfigured).toBe(false);
    expect(view.assumptions).toContain(COMMERCIAL_ASSUMPTIONS.taxNotConfigured);
    expect(view.totals.taxDisplay).toBe('0.00');
  });

  it('reports tax as configured only when the SNAPSHOT applied a tax line', () => {
    const view = buildDocumentView({
      document: row({ taxAmount: '900.00' }),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 1,
    });
    expect(view.taxConfigured).toBe(true);
    expect(view.assumptions).not.toContain(COMMERCIAL_ASSUMPTIONS.taxNotConfigured);
  });

  it('names the seller fields that are missing rather than printing blanks', () => {
    const view = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(view.sellerUnconfiguredFields).toEqual([
      'address',
      'bankAccount',
      'email',
      'phone',
      'registrationNumber',
      'taxIdentifier',
    ]);
    expect(view.assumptions).toContain(COMMERCIAL_ASSUMPTIONS.sellerUnconfigured);
  });

  it('carries the pro forma disclaimer on a pro forma invoice and never on a proposal', () => {
    const proForma = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(proForma.isOfficialTaxInvoice).toBe(false);
    expect(proForma.disclaimerFa).toContain('فاکتور رسمی مالیاتی محسوب نمی‌شود');
    expect(proForma.disclaimerEn).toContain('not an official tax invoice');
    expect(proForma.assumptions).toContain(COMMERCIAL_ASSUMPTIONS.notATaxInvoice);

    const proposal = buildDocumentView({
      document: row({ documentType: 'COMMERCIAL_PROPOSAL' }),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(proposal.disclaimerFa).toBeNull();
    expect(proposal.disclaimerEn).toBeNull();
    expect(proposal.typeLabelFa).toBe('پیشنهاد تجاری');
  });

  it('calls a draft a draft: not an offer, and issued is not', () => {
    const draft = buildDocumentView({
      document: row({ status: 'DRAFT', documentNumber: null }),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(draft.documentNumber).toBeNull();
    expect(draft.statusFa).toBe('پیش‌نویس');
    expect(draft.assumptions).toContain(COMMERCIAL_ASSUMPTIONS.draftNotAnOffer);

    const issued = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(issued.assumptions).not.toContain(COMMERCIAL_ASSUMPTIONS.draftNotAnOffer);
  });

  it('materialises expiry on read and reports the days left', () => {
    const lapsed = buildDocumentView({
      document: row({ validUntil: new Date('2026-10-01T00:00:00.000Z') }),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(lapsed.status).toBe('EXPIRED');
    expect(lapsed.expired).toBe(true);
    expect(lapsed.daysRemaining).toBe(0);

    const open = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(open.status).toBe('ISSUED');
    expect(open.daysRemaining).toBe(30);
  });

  it('only claims a hashed artifact when the document has one', () => {
    const withoutArtifact = buildDocumentView({
      document: row(),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(withoutArtifact.artifact.sha256).toBeNull();
    expect(withoutArtifact.assumptions).not.toContain(COMMERCIAL_ASSUMPTIONS.artifactContentHashed);

    const withArtifact = buildDocumentView({
      document: row({ pdfObjectKey: 'commercial/t/doc-1/v1.pdf', pdfSha256: 'a'.repeat(64), pdfBytes: 20_480 }),
      lines: LINES,
      seller: SELLER,
      now: NOW,
      appliedTaxLines: 0,
    });
    expect(withArtifact.assumptions).toContain(COMMERCIAL_ASSUMPTIONS.artifactContentHashed);
    expect(withArtifact.artifact).toEqual({
      objectKey: 'commercial/t/doc-1/v1.pdf',
      sha256: 'a'.repeat(64),
      bytes: 20_480,
      generatedAt: null,
    });
  });
});

describe('PHASE 8.4 view — formatting helpers', () => {
  it('groups thousands and honours the currency scale, without rounding a value it was given', () => {
    expect(formatAmountExact('1234567.5', 2)).toBe('1,234,567.50');
    expect(formatAmountExact('1234567', 0)).toBe('1,234,567');
    expect(formatAmountExact('-1234.567', 2)).toBe('-1,234.56');
    expect(formatAmountExact('0.00', 2)).toBe('0.00');
  });

  it('drops trailing zeroes from a quantity', () => {
    expect(formatQuantityExact('25.0000')).toBe('25');
    expect(formatQuantityExact('2.5000')).toBe('2.5');
    expect(formatQuantityExact('1')).toBe('1');
  });

  it('labels the three recurrences', () => {
    expect(periodLabel('MONTHLY').fa).toBe('ماهانه');
    expect(periodLabel('ANNUAL').en).toBe('per year');
    expect(periodLabel('NONE').fa).toBe('یک‌بار');
  });

  it('counts whole days remaining, never negative', () => {
    expect(daysRemaining(new Date('2026-10-31T00:00:00.000Z'), NOW)).toBe(1);
    expect(daysRemaining(new Date('2026-10-29T00:00:00.000Z'), NOW)).toBe(0);
  });
});
