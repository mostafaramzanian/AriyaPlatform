import {
  COMMERCIAL_ASSUMPTIONS,
  PRO_FORMA_DISCLAIMER_FA,
  type SellerProfile,
} from './commercial-document.constants';
import {
  buildCommercialDocumentTemplate as renderTemplate,
  escapeHtml,
  orUnconfigured,
  type CommercialPdfTemplate,
} from './commercial-document.pdf';
import {
  buildDocumentView,
  type DocumentView,
  type StoredDocumentLine,
  type StoredDocumentRow,
} from './commercial-document.view';

/**
 * ZWNJ (U+200C) IS STRIPPED FROM BOTH SIDES OF EVERY COMPARISON IN THIS SPEC, on purpose.
 *
 * The ZERO WIDTH NON-JOINER is invisible: `پیش‌نویس` and `پیشنویس` are different byte strings that
 * render almost identically, and the difference has no bearing on what these tests are for — which is
 * that the document says the right SENTENCE, escapes it, and never invents a number. A suite that
 * failed because an editor dropped an invisible character would be a suite people learn to re-run
 * rather than read, so the character is normalised away here and asserted nowhere.
 *
 * THE TEMPLATE IS WRAPPED RATHER THAN EDITED: `buildCommercialDocumentTemplate` below shadows the
 * import, so every test in this file compares normalised output without a single `plain(...)` at the
 * call site. The one place that still compares raw output — `orUnconfigured`, which is pure string
 * assembly — normalises explicitly.
 */
const plain = (value: string): string => value.replace(/\u200c/g, '');

function buildCommercialDocumentTemplate(documentView: DocumentView): CommercialPdfTemplate {
  const template = renderTemplate(documentView);
  return { html: plain(template.html), footerHtml: plain(template.footerHtml) };
}

/**
 * PHASE 8.4 §16 — DOMAIN TESTS: the print template.
 *
 * WHAT THESE TESTS ARE FOR. The template is the last stop before a customer receives a file they
 * cannot take back, so every property §7/§9/§10 asks for is asserted here against a REAL view (built by
 * `buildDocumentView`, not a hand-written object): a hand-written view would let the template and the
 * view drift apart while both suites stayed green.
 *
 * The three properties that matter most, and the negative form each takes:
 *
 *   - CUSTOMER TEXT CANNOT BECOME MARKUP. The assertion is not "the fixture is escaped" but "the payload
 *     is absent from the whole document, and its escaped form is present" — so a future edit that
 *     switches to `innerHTML`-style interpolation fails here rather than in production;
 *   - NOTHING IS ADDED UP. The assertion names the number the template must NOT print: the naive sum of
 *     the one-time and monthly figures, which no honest single figure equals (§10);
 *   - A ZERO IS NEVER A FACT. With no tax configured, the tax cell must read as unconfigured; the
 *     negative form asserts the string `0.00` never appears on the page at all.
 */

const NOW = new Date('2026-10-30T00:00:00.000Z');

const SELLER: SellerProfile = {
  legalName: 'Aria Demo Co.',
  registrationNumber: '12345',
  taxIdentifier: null,
  address: 'Tehran',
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
];

function view(input: {
  document?: Partial<StoredDocumentRow>;
  lines?: readonly StoredDocumentLine[];
  seller?: SellerProfile;
  appliedTaxLines?: number;
  now?: Date;
  supersededDocumentNumber?: string | null;
}): DocumentView {
  return buildDocumentView({
    document: row(input.document),
    lines: input.lines ?? LINES,
    seller: input.seller ?? SELLER,
    now: input.now ?? NOW,
    appliedTaxLines: input.appliedTaxLines ?? 0,
    ...(input.supersededDocumentNumber !== undefined
      ? { supersededDocumentNumber: input.supersededDocumentNumber }
      : {}),
  });
}

describe('PHASE 8.4 template — customer text cannot become markup', () => {
  it('escapes every human-typed field instead of interpolating it', () => {
    const template = buildCommercialDocumentTemplate(
      view({
        document: {
          customerName: '<script>alert("x")</script>',
          customerCompany: 'A & B',
          customerReference: '"><img src=x onerror=alert(1)>',
          notes: '<b>bold</b> & <i>italic</i>',
        },
      }),
    );

    // The payloads are PRESENT, but as text: this is the assertion that fails if interpolation ever
    // stops going through `escapeHtml`.
    expect(template.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(template.html).toContain('A &amp; B');
    expect(template.html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
    expect(template.html).toContain('&lt;b&gt;bold&lt;/b&gt; &amp; &lt;i&gt;italic&lt;/i&gt;');

    // And the markup they would have become is nowhere: no element, and no `<` that opens one.
    expect(template.html).not.toContain('<script>');
    expect(template.html).not.toContain('<img');
    expect(template.html).not.toContain('<b>bold</b>');

    // The `<style>`/`<title>`/`<head>` the template itself writes are the only tags it may add, so the
    // document still parses as the template intended.
    expect(template.html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(template.html.trimEnd().endsWith('</html>')).toBe(true);
  });

  it('escapes the label of a named absence too — the label is not a trusted string either', () => {
    expect(plain(orUnconfigured(null, 'a<b'))).toBe('<span class="unset">a&lt;b تنظیم نشده است</span>');
    expect(plain(orUnconfigured('  ', 'x'))).toContain('تنظیم نشده است');
    expect(orUnconfigured('A & B', 'x')).toBe('A &amp; B');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml("it's")).toBe('it&#39;s');
  });
});

describe('PHASE 8.4 template — purity and completeness', () => {
  it('renders the same bytes for the same view, twice', () => {
    // No clock, no random id, no configuration: a difference here would make the artifact hash
    // meaningless (a re-render could never be compared with what was issued).
    const documentView = view({});
    expect(buildCommercialDocumentTemplate(documentView).html).toBe(
      buildCommercialDocumentTemplate(documentView).html,
    );
  });

  it('hands the renderer a footer that repeats the document identity on every page', () => {
    const template = buildCommercialDocumentTemplate(view({}));
    expect(template.footerHtml).toContain('PF-2026-0007');
    expect(template.footerHtml).toContain('پیشفاکتور');
    // The two class names Chrome substitutes — the renderer's half of the contract.
    expect(template.footerHtml).toContain('class="pageNumber"');
    expect(template.footerHtml).toContain('class="totalPages"');
    // Its own font-family, because the footer is a separate document with its own style scope.
    expect(template.footerHtml).toContain('Vazirmatn');
  });

  it('carries the page-break contract that makes a long table readable', () => {
    const html = buildCommercialDocumentTemplate(view({})).html;
    // Chrome repeats a <thead> on every page ONLY when the stylesheet asks for it.
    expect(html).toContain('table.lines thead { display: table-header-group; }');
    // Seven columns, all labelled: page 4 of a printed document is still self-describing.
    for (const header of ['ردیف', 'شرح', 'کد', 'مقدار', 'بهای واحد', 'دوره']) {
      expect(html).toContain(`>${header}</th>`);
    }
    expect(html).toContain('>مبلغ (USD)</th>');
  });

  it('says a bucket is empty rather than printing an empty table', () => {
    const html = buildCommercialDocumentTemplate(
      view({ lines: LINES.filter((line) => line.bucket === 'ONE_TIME') }),
    ).html;
    expect(html).toContain('ردیفی در این بخش ثبت نشده است.');
    // The one-time table is still there, because it has its line; the recurring one is the empty case.
    expect(html.match(/<table class="lines">/g)).toHaveLength(1);
  });

  it('prints the exact sentence a pro forma invoice must carry, and no tax-invoice claim', () => {
    const html = buildCommercialDocumentTemplate(view({})).html;
    expect(html).toContain(plain(PRO_FORMA_DISCLAIMER_FA));
    expect(html).not.toContain('فاکتور رسمی مالیاتی محسوب میشود.'); // the affirmative form
    expect(view({}).isOfficialTaxInvoice).toBe(false);
  });
});

describe('PHASE 8.4 template — no arithmetic, no conversion, no restatement', () => {
  it('prints the stored figures and never the sum of the two buckets', () => {
    const html = buildCommercialDocumentTemplate(view({})).html;

    expect(html).toContain('10,000.00'); // the stored subtotal, formatted by the view
    expect(html).toContain('500.00'); // the stored discount
    expect(html).toContain('9,500.00'); // the stored one-time total
    expect(html).toContain('1,200.00'); // the stored monthly recurring total
    expect(html).toContain('14,400.00'); // the stored annual recurring total
    expect(html).toContain('23,900.00'); // the stored first-year figure, LABELLED as the snapshot's

    // 9,500.00 + 1,200.00: the tempting, dishonest single number. It must not exist anywhere on the
    // page, because nothing in this domain wrote it.
    expect(html).not.toContain('10,700.00');

    // The buckets are two tables, and the recurring one carries no derived breakdown (§10).
    expect(html.match(/<table class="totals">/g)).toHaveLength(2);
    expect(html).toContain('اقلام یکباره');
    expect(html).toContain('اقلام دورهای (ماهانه)');
    expect(html).toContain('مجموع سال اول');
    expect(html).toContain('مبالغ یکباره و دورهای عمداً در یک عدد جمع نشدهاند.');
    expect(html).toContain('دورهٔ قرارداد این پیشنهاد 12 ماه است.');
  });

  it('reports a tampered stored amount verbatim instead of recomputing it', () => {
    // A subtotal no arithmetic over the lines could produce: 7, not 10 000.
    const html = buildCommercialDocumentTemplate(
      view({ document: { subtotalAmount: '7.00', oneTimeTotal: '7.00' } }),
    ).html;
    expect(html).toContain('<th>جمع اقلام</th><td>7.00</td>');
    expect(html).toContain('<th>جمع مبلغ یکباره (USD)</th><td>7.00</td>');
    // The totals table never shows a figure the row does not carry.
    expect(html).not.toContain('<th>جمع اقلام</th><td>10,000.00</td>');
  });

  it('prints Latin digits, and lets the view own the currency code', () => {
    const html = buildCommercialDocumentTemplate(view({ document: { currencyCode: 'IRR' } })).html;
    // Persian digits would be a SECOND formatting of a number the view already formatted.
    expect(/[۰-۹]/.test(html)).toBe(false);
    expect(html).toContain('(IRR)');
    expect(html).toContain('ارز: IRR');
    // No conversion, no second currency.
    expect(html).not.toContain('USD');
  });

  it('prints no tax figure as a zero when no tax treatment is configured', () => {
    const unconfigured = buildCommercialDocumentTemplate(view({})).html;
    expect(unconfigured).toContain('<th>مالیات</th><td><span class="unset">تنظیم نشده</span></td>');
    // A zero that means "nothing was computed" must not be printable as a number next to a currency.
    expect(unconfigured).not.toContain('>0.00<');

    const configured = buildCommercialDocumentTemplate(
      view({ document: { taxAmount: '450.00' }, appliedTaxLines: 1 }),
    ).html;
    expect(configured).toContain('<th>مالیات</th><td>450.00</td>');
    expect(configured).not.toContain('>تنظیم نشده<');
    expect(configured).not.toContain('مالیات این سند تنظیم نشده است');
  });
});

describe('PHASE 8.4 template — named absences, not blanks', () => {
  it('names every unconfigured seller field instead of leaving a blank line', () => {
    const html = buildCommercialDocumentTemplate(view({})).html;
    for (const label of ['شناسهٔ مالیاتی', 'تلفن', 'رایانامه', 'حساب بانکی (شبا)']) {
      expect(html).toContain(`<span class="unset">${label} تنظیم نشده است</span>`);
    }
    // Configured fields print their value: the named absence is for what is missing, not a blanket.
    expect(html).toContain('Aria Demo Co.');
    expect(html).toContain('12345');
    // And the banner says how many items the reader has to look for.
    expect(html).toContain('(4 مورد در بخش «فروشنده»');
  });

  it('says nothing about configuration when nothing is missing', () => {
    const complete: SellerProfile = {
      legalName: 'Aria Demo Co.',
      registrationNumber: '12345',
      taxIdentifier: '14001234567',
      address: 'Tehran',
      phone: '+982100000000',
      email: 'sales@example.com',
      bankAccount: 'IR000000000000000000000000',
    };
    const html = buildCommercialDocumentTemplate(
      view({ seller: complete, document: { taxAmount: '450.00' }, appliedTaxLines: 1 }),
    ).html;

    // The strongest form of "fail closed": with everything configured, the phrase that marks an
    // absence appears nowhere at all.
    expect(html).not.toContain('تنظیم نشده');
  });

  it('prints only the customer fields that exist, without turning them into absences', () => {
    const html = buildCommercialDocumentTemplate(
      view({
        document: {
          customerCompany: null,
          customerEmail: null,
          customerPhone: null,
          customerAddress: null,
          customerReference: null,
        },
      }),
    ).html;

    const block = /<h3>خریدار<\/h3>([\s\S]*?)<\/dl>/.exec(html)?.[1] ?? '';
    expect(block).toContain('شرکت نمونه');
    expect(block.match(/<dt>/g)).toHaveLength(1); // the NAME, and nothing else
    expect(block).not.toContain('تنظیم نشده');
  });
});

describe('PHASE 8.4 template — the document states its own condition', () => {
  it('marks a draft as a draft, in the header, the banner and the footer', () => {
    const template = buildCommercialDocumentTemplate(
      view({ document: { status: 'DRAFT', documentNumber: null, issueDate: null, issuedAt: null } }),
    );
    expect(template.html).toContain('این سند «پیشنویس» است و تا زمان صدور هیچ تعهدی');
    expect(template.html).toContain('<span class="unset">صادر نشده (بدون شماره)</span>');
    expect(template.html).toContain('<span class="unset">صادر نشده</span>');
    expect(template.footerHtml).toContain('پیشنویس — بدون شماره');
    // The state prints Persian; the stored value stays English in the database (§5).
    expect(template.html).not.toContain('DRAFT');
  });

  it('prints the number, the issue date and the validity of an issued document', () => {
    const html = buildCommercialDocumentTemplate(view({})).html;
    expect(html).toContain('<strong dir="ltr">PF-2026-0007</strong>');
    expect(html).toContain('تاریخ صدور: 2026-10-30');
    expect(html).toContain('معتبر تا: 2026-11-29');
    expect(html).not.toContain('پیشنویس است');
  });

  it('warns about an expired document, and about one that was replaced', () => {
    const expired = buildCommercialDocumentTemplate(
      view({ document: { validUntil: new Date('2026-10-01T00:00:00.000Z') } }),
    ).html;
    expect(expired).toContain('این سند منقضی شده است و مبالغ آن دیگر قابل استناد نیست.');
    expect(expired).toContain('منقضیشده');

    const replaced = buildCommercialDocumentTemplate(
      view({ document: { replacedByDocumentId: 'doc-2' } }),
    ).html;
    expect(replaced).toContain('این سند با سند جانشین در همین زنجیره جایگزین شده است');
    // The id is an internal identifier: it must not leak into a document a customer reads.
    expect(replaced).not.toContain('doc-2');
  });

  it('names the document it supersedes when the caller resolved it', () => {
    const html = buildCommercialDocumentTemplate(
      view({ supersededDocumentNumber: 'PF-2026-0005' }),
    ).html;
    expect(html).toContain('جانشین سند: <span dir="ltr">PF-2026-0005</span>');
  });

  it('prints the qualifiers as sentences, and never as machine tokens', () => {
    const html = buildCommercialDocumentTemplate(view({})).html;
    expect(html).toContain('مبالغ به ارز اعلامشده و بدون تبدیل ارزی درج شدهاند.');
    expect(html).toContain('مبالغ یکباره و دورهای جداگانه گزارش شدهاند');
    expect(html).toContain('شمارهگذاری این سند داخلی و قابل تنظیم است');
    expect(html).toContain('شرایط پرداخت (پیشپرداخت، اقساط و مهلت) در این سند تعیین نشده است.');

    for (const token of Object.values(COMMERCIAL_ASSUMPTIONS)) {
      // An ENUM-ish token on a printed page is noise for a human reader; the API response is where a
      // machine reads them, and the two must not be conflated.
      expect(html).not.toContain(token);
    }
  });

  it('prints the operator notes when there are any, and omits the section when there are not', () => {
    expect(buildCommercialDocumentTemplate(view({ document: { notes: 'تحویل ۴ هفته' } })).html).toContain(
      '<h3>یادداشتها</h3><pre>تحویل ۴ هفته</pre>',
    );
    expect(buildCommercialDocumentTemplate(view({})).html).not.toContain('یادداشتها');
  });

  it('states the contract period in months and names the recurrence', () => {
    const annual = buildCommercialDocumentTemplate(
      view({ document: { recurrence: 'ANNUAL', contractMonths: 24 } }),
    ).html;
    expect(annual).toContain('دورهٔ قرارداد این پیشنهاد 24 ماه است.');
    expect(annual).toContain('مبالغ دورهای این سند سالانه است.');
    expect(annual).toContain('اقلام دورهای (سالانه)');

    const none = buildCommercialDocumentTemplate(
      view({ document: { recurrence: 'NONE' } }),
    ).html;
    expect(none).toContain('این سند مبلغ دورهای ندارد.');
  });
});



