import {
  COMMERCIAL_ASSUMPTIONS,
  type CommercialAssumption,
} from './commercial-document.constants';
import type { DocumentLineView, DocumentView } from './commercial-document.view';

/**
 * PHASE 8.4 §7/§9/§10: the print template — a PURE function from a `DocumentView` to HTML.
 *
 * WHY EVERY DYNAMIC VALUE GOES THROUGH `escapeHtml`. The customer's name, company, e-mail, address,
 * reference and the operator's notes are all typed by a human, and they all land on this page. A name
 * like `<img src=x onerror=...>` is not a hypothetical: it is the standard payload, and this phase
 * mails the resulting PDF to that same customer. The renderer's network policy
 * (`puppeteer-pdf-renderer.ts`) and its disabled JavaScript mean such a payload cannot DO anything —
 * but a template that let it into the markup would still ship a broken document, so escaping is done
 * here as well. Two independent controls for one property, because a PDF is a thing you cannot
 * un-send.
 *
 * WHAT THE TEMPLATE IS NOT ALLOWED TO DO, and the reason there is a spec for each:
 *
 *   - no arithmetic. Every amount, subtotal, discount, tax figure and total is a string the view
 *     already formatted. The template adds nothing up (§4/§10). `oneTime` and `recurring` are printed
 *     as two separate tables and are never summed into one figure, because there is no honest single
 *     number that adds an implementation fee to a monthly subscription;
 *   - no currency symbol, no conversion, no rounding. `currencyCode` prints as the snapshot recorded
 *     it and the figures print at the snapshot's scale (`formatAmountExact` already applied them);
 *   - no invented facts. A seller field that is not configured prints as a NAMED absence, not as a
 *     blank line a reader could mistake for a real address, and the tax row prints the
 *     `TAX_TREATMENT_NOT_CONFIGURED` state rather than a `0` that reads like a confirmed zero rate;
 *   - no external resource. No image URL, no remote stylesheet, no web font link: the only asset is
 *     the font, which the renderer inlines as a `data:` URI. Nothing on this page can reach the
 *     network, and the renderer would abort it if it tried.
 *
 * NUMERALS ARE PRINTED IN LATIN DIGITS, DELIBERATELY. Converting `1,234.00` to `۱٬۲۳۴٫۰۰` inside the
 * template would be a SECOND formatting of a number the view already formatted — the exact
 * duplication §4 forbids — and it would make the PDF and the API response disagree about what the
 * amount says. Latin digits are the norm in Iranian accounting documents, the text stays greppable in
 * the stored artifact, and the RTL text around them is unaffected.
 *
 * THE TEMPLATE IS ALSO TOTAL, NOT DEFENSIVE. Every branch here handles a state the view can actually
 * be in (no number yet, no tax configured, no lines in a bucket, expired) and there is no `try`. A
 * template that caught its own errors would render a document that silently omitted whatever it
 * failed on, which is the one outcome §7 forbids: a document that is wrong must not be issued at all.
 */

/** The two pieces the renderer needs: the document, and the footer it repeats on every page. */
export interface CommercialPdfTemplate {
  html: string;
  footerHtml: string;
}

/**
 * Escapes text for HTML text content and for a double-quoted attribute. `'` is escaped as well so the
 * same function is safe in a single-quoted attribute, which is how a future template edit would most
 * likely use it.
 */
export function escapeHtml(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A configured value, or the NAMED absence — never an empty cell (see the file header).
 *
 * The LABEL is the caller's, and it is what makes the absence readable: a reader sees
 * "شمارهٔ ثبت تنظیم نشده است" rather than a colon with nothing after it, which is exactly the
 * difference between "we did not fill this in" and "this is empty because the answer is nothing".
 */
export function orUnconfigured(value: string | null | undefined, label: string): string {
  const trimmed = String(value ?? '').trim();
  return trimmed.length > 0
    ? escapeHtml(trimmed)
    : `<span class="unset">${escapeHtml(label)} تنظیم نشده است</span>`;
}

/**
 * The Persian sentence each qualifier stands for, on the page.
 *
 * NOT EVERY QUALIFIER HAS ONE, AND THAT IS THE POINT. `NOT_AN_OFFICIAL_TAX_INVOICE` is already the
 * loudest banner on the page, `DRAFT_IS_NOT_AN_OFFER` is the draft banner, and
 * `ISSUED_PDF_ARTIFACT_IS_CONTENT_HASHED` is a statement about the file rather than about the offer.
 * A qualifier with no sentence simply does not appear here — the machine-readable list in the API
 * response still carries it, so nothing is lost by not repeating it on paper.
 *
 * THE MAP IS TYPED BY `CommercialAssumption`, so a qualifier that is renamed or added in the constants
 * cannot leave a stale key behind without failing to compile.
 */
const ASSUMPTION_NOTES_FA: Partial<Record<CommercialAssumption, string>> = {
  [COMMERCIAL_ASSUMPTIONS.taxNotConfigured]:
    'مالیات این سند تنظیم نشده است: هیچ قاعدهٔ مالیاتی تأیید‌شده‌ای وجود ندارد و رقم مالیات در این سند درج نمی‌شود.',
  [COMMERCIAL_ASSUMPTIONS.sellerUnconfigured]:
    'بخشی از اطلاعات هویتی فروشنده در تنظیمات این استقرار ثبت نشده است.',
  [COMMERCIAL_ASSUMPTIONS.paymentTermsNotConfigured]:
    'شرایط پرداخت (پیش‌پرداخت، اقساط و مهلت) در این سند تعیین نشده است.',
  [COMMERCIAL_ASSUMPTIONS.noCurrencyConversion]:
    'مبالغ به ارز اعلام‌شده و بدون تبدیل ارزی درج شده‌اند.',
  [COMMERCIAL_ASSUMPTIONS.bucketsNotAdded]:
    'مبالغ یکباره و دور‌های جداگانه گزارش شده‌اند و با هم جمع نشده‌اند.',
  [COMMERCIAL_ASSUMPTIONS.recurringPeriodExplicit]:
    'هر مبلغ دور‌های با ذکر دورهٔ خود (ماهانه یا سالانه) درج شده است.',
  [COMMERCIAL_ASSUMPTIONS.numberingIsInternal]:
    'شماره‌گذاری این سند داخلی و قابل تنظیم است و ادعای انطباق با الزامات قانونی فاکتور را ندارد.',
};

/** The banner a document that is not yet an offer carries (§5: a draft is not an offer). */
const DRAFT_BANNER_FA =
  'این سند «پیشنویس» است و تا زمان صدور هیچ تعهدی برای هیچ‌یک از طرفین ایجاد نمی‌کند.';

/**
 * The banner an expired document carries.
 *
 * IT IS A STATEMENT, NOT AN INFERENCE. The view decides `expired` (against the moment the view was
 * asked for, §5) and this banner prints the consequence a reader cares about: the amounts are no
 * longer quotable. An expired document is still printable — that is the whole reason it must SAY it is
 * expired rather than refuse to print, since whoever finds it in an inbox a year later needs to see
 * why it cannot be honoured.
 */
const EXPIRED_BANNER_FA = 'این سند منقضی شده است و مبالغ آن دیگر قابل استناد نیست.';

/**
 * The print stylesheet.
 *
 * `thead { display: table-header-group }` IS THE PAGE-BREAK CONTRACT: Chrome repeats a table's header
 * on every page when the table is taller than one page, which is what makes a 200-line document
 * readable rather than a mystery of unlabelled columns after page one. `page-break-inside: avoid` on
 * the rows keeps a line item that wraps onto two visual lines from being split across the page
 * boundary, and `break-inside: avoid` does the same for the totals block.
 *
 * `@page` DOES NOT SET MARGINS. The page margins come from the renderer's own options
 * (`PDF_PAGE.marginMm`), because Chrome reserves the footer area out of THAT margin: two sources for
 * one measurement is how a footer ends up overlapping the last table row.
 */
const PRINT_STYLES = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: 'Vazirmatn', 'Tahoma', sans-serif;
    direction: rtl;
    text-align: right;
    color: #17202a;
    font-size: 10.5pt;
    line-height: 1.7;
  }
  h1, h2, h3 { margin: 0; font-weight: 700; }
  .doc-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #17202a;
    padding-bottom: 6px;
    margin-bottom: 10px;
  }
  .doc-header .type { font-size: 15pt; }
  .doc-header .meta { font-size: 9pt; text-align: left; direction: rtl; }
  .doc-header .meta div { white-space: nowrap; }
  .unset { color: #8a5a00; font-style: italic; }
  .banner {
    border: 1px solid #8a5a00;
    background: #fdf3e0;
    color: #6b4600;
    padding: 6px 8px;
    margin: 8px 0;
    font-size: 9.5pt;
    break-inside: avoid;
  }
  .banner.critical { border-color: #a02020; background: #fbeaea; color: #7d1818; }
  .parties { display: flex; gap: 12px; margin-bottom: 10px; }
  .party { flex: 1; border: 1px solid #d5d8dc; padding: 6px 8px; break-inside: avoid; }
  .party h3 { font-size: 10pt; margin-bottom: 3px; }
  .party dl { margin: 0; font-size: 9.5pt; }
  .party dt { color: #566573; font-weight: 400; display: inline; }
  .party dd { display: inline; margin: 0 0 0 4px; }
  .party dd::after { content: ''; display: block; }
  table.lines { width: 100%; border-collapse: collapse; margin: 6px 0 10px; }
  table.lines thead { display: table-header-group; }
  table.lines th, table.lines td {
    border: 1px solid #d5d8dc;
    padding: 4px 6px;
    font-size: 9.5pt;
    vertical-align: top;
  }
  table.lines th { background: #eef1f4; font-weight: 700; white-space: nowrap; }
  table.lines tr { page-break-inside: avoid; break-inside: avoid; }
  td.num, th.num { text-align: left; direction: ltr; white-space: nowrap; }
  td.desc { word-break: break-word; }
  .bucket-title { font-size: 11pt; margin: 10px 0 2px; }
  .totals { width: 60%; margin-right: auto; margin-left: 0; border-collapse: collapse; break-inside: avoid; }
  .totals th, .totals td { border: 1px solid #d5d8dc; padding: 3px 6px; font-size: 9.5pt; }
  .totals th { background: #eef1f4; text-align: right; font-weight: 400; }
  .totals td { text-align: left; direction: ltr; white-space: nowrap; }
  .totals tr.grand th, .totals tr.grand td { font-weight: 700; background: #f7f9fa; }
  .notes { border-top: 1px dashed #c8ccd0; margin-top: 12px; padding-top: 6px; font-size: 9.5pt; break-inside: avoid; }
  .notes pre { font-family: inherit; white-space: pre-wrap; margin: 0; }
  .footer-note { margin-top: 14px; font-size: 8.5pt; color: #566573; }
  .qualifiers { margin: 6px 0 0; padding: 0 14px 0 0; font-size: 8.5pt; color: #566573; }
  .qualifiers li { margin: 0; }
`;

/**
 * The footer Chrome repeats on every page. It is its OWN document with its own style scope, so it
 * cannot inherit the body's `font-family`: the renderer injects the font there too — which is why the
 * `font-family` here is written out rather than inherited.
 *
 * A DRAFT HAS NO NUMBER, and the footer says so instead of leaving a gap: "پیشنویس — بدون شماره" is
 * the honest label for a document whose number does not exist yet, and it is the same fact the header
 * carries. The page counters are `<span class="pageNumber">`/`<span class="totalPages">`, the two
 * class names Chrome substitutes — the renderer's half of the contract (`pdf-renderer.port.ts`).
 */
function buildFooterHtml(view: DocumentView): string {
  const label = view.documentNumber ? escapeHtml(view.documentNumber) : 'پیش‌نویس — بدون شماره';
  return `<div style="width:100%;font-size:8pt;color:#566573;padding:0 2mm;display:flex;justify-content:space-between;direction:rtl;font-family:'Vazirmatn',Tahoma,sans-serif;">
  <span>${escapeHtml(view.typeLabelFa)} — ${label}</span>
  <span>صفحهٔ <span class="pageNumber"></span> از <span class="totalPages"></span></span>
</div>`;
}

/**
 * The header: what the document is, which number it carries, and which dates bound it.
 *
 * THE TYPE IS PRINTED IN BOTH LANGUAGES, because the Persian name is what the customer reads and the
 * English name is what matches the stored `documentType` — the same two-sidedness the API response
 * has. The status prints the Persian label and the stored state stays English in the database (§5).
 */
function buildHeader(view: DocumentView): string {
  const number = view.documentNumber
    ? `<div>شماره: <strong dir="ltr">${escapeHtml(view.documentNumber)}</strong></div>`
    : '<div>شماره: <span class="unset">صادر نشده (بدون شماره)</span></div>';

  // The chain is visible on BOTH ends: a replacement names what it supersedes, and the older document
  // says that it was replaced (in `buildBanners`, since "this is no longer the offer" is a warning).
  const supersedes = view.supersedesDocumentNumber
    ? `<div>جانشین سند: <span dir="ltr">${escapeHtml(view.supersedesDocumentNumber)}</span></div>`
    : '';

  return `<div class="doc-header">
    <div>
      <h1 class="type">${escapeHtml(view.typeLabelFa)}</h1>
      <div>${escapeHtml(view.typeLabelEn)}</div>
      <div>وضعیت: <strong>${escapeHtml(view.statusFa)}</strong> — نسخهٔ ${escapeHtml(String(view.version))}</div>
    </div>
    <div class="meta">
      ${number}
      ${supersedes}
      <div>تاریخ صدور: ${view.issueDate ? escapeHtml(view.issueDate) : '<span class="unset">صادر نشده</span>'}</div>
      <div>معتبر تا: ${escapeHtml(view.validUntilDisplay)}</div>
      <div>ارز: ${escapeHtml(view.currencyCode)}</div>
    </div>
  </div>`;
}

/**
 * The warnings, in the order a reader needs them: what the document IS NOT, then what is MISSING from
 * it, then the state of the offer.
 *
 * EACH BANNER IS A FACT THE VIEW ALREADY DECIDED. The template never inspects a date, a total or a
 * configuration value to work out whether a warning applies: `disclaimerFa`, `expired`, `status` and
 * `taxConfigured` are all fields, so the spec can drive every combination and assert the exact
 * sentences — and a change of policy belongs in the view rather than in the printer.
 */
function buildBanners(view: DocumentView): string {
  const banners: string[] = [];

  if (view.disclaimerFa) {
    // A pro forma invoice says on its face that it is not a tax invoice (§7). This is the one
    // statement the document MUST carry, so it is the loudest thing on the page.
    banners.push(`<div class="banner critical">${escapeHtml(view.disclaimerFa)}</div>`);
  }

  if (view.status === 'DRAFT' || view.status === 'PENDING_REVIEW') {
    banners.push(`<div class="banner">${DRAFT_BANNER_FA}</div>`);
  }

  if (view.status === 'EXPIRED' || view.expired) {
    banners.push(`<div class="banner critical">${EXPIRED_BANNER_FA}</div>`);
  }

  if (view.replacedByDocumentId !== null) {
    // THE REPLACEMENT'S NUMBER IS NOT PRINTED, BECAUSE THE VIEW DOES NOT CARRY IT. Printing the id
    // would be worse than printing nothing — a UUID is not something a reader can act on. What the
    // reader must know is the consequence, and the consequence is that this page is no longer the
    // offer: the newer document in the same chain is.
    banners.push(
      '<div class="banner critical">این سند با سند جانشین در همین زنجیره جایگزین شده است و مبلغ ' +
        'معتبر همان سند جانشین است.</div>',
    );
  }

  if (!view.taxConfigured) {
    banners.push(
      `<div class="banner">${ASSUMPTION_NOTES_FA[COMMERCIAL_ASSUMPTIONS.taxNotConfigured]}</div>`,
    );
  }

  if (view.sellerUnconfiguredFields.length > 0) {
    // THE COUNT, NOT THE FIELD NAMES. The names in the view are stable English keys, and printing
    // `bankAccount` in the middle of a Persian sentence would be the kind of half-translated document
    // this phase exists to avoid. The seller block below names each missing item in Persian instead,
    // and this banner points at it.
    banners.push(
      `<div class="banner">${ASSUMPTION_NOTES_FA[COMMERCIAL_ASSUMPTIONS.sellerUnconfigured]} ` +
        `(${String(view.sellerUnconfiguredFields.length)} مورد در بخش «فروشنده» با «تنظیم نشده است» مشخص شده است.)</div>`,
    );
  }

  return banners.join('\n  ');
}

/** The seller's own block: EVERY field prints, and a missing one prints as a named absence. */
function buildSellerBlock(view: DocumentView): string {
  return `<div class="party">
    <h3>فروشنده</h3>
    <dl>
      <dt>نام حقوقی:</dt><dd>${orUnconfigured(view.seller.legalName, 'نام حقوقی فروشنده')}</dd>
      <dt>شمارهٔ ثبت:</dt><dd>${orUnconfigured(view.seller.registrationNumber, 'شمارهٔ ثبت')}</dd>
      <dt>شناسهٔ مالیاتی:</dt><dd>${orUnconfigured(view.seller.taxIdentifier, 'شناسهٔ مالیاتی')}</dd>
      <dt>نشانی:</dt><dd>${orUnconfigured(view.seller.address, 'نشانی')}</dd>
      <dt>تلفن:</dt><dd>${orUnconfigured(view.seller.phone, 'تلفن')}</dd>
      <dt>رایانامه:</dt><dd>${orUnconfigured(view.seller.email, 'رایانامه')}</dd>
      <dt>حساب بانکی:</dt><dd>${orUnconfigured(view.seller.bankAccount, 'حساب بانکی (شبا)')}</dd>
    </dl>
  </div>`;
}

/**
 * The customer's block: ONLY the fields that exist.
 *
 * The asymmetry with the seller is deliberate. A missing SELLER detail leaves the document
 * substantively incomplete, so the reader must see that it is missing. A missing CUSTOMER detail is
 * simply something nobody typed about a party who already knows their own telephone number — and a
 * page of `تنظیم نشده` rows about the addressee would be noise that makes the two cases
 * indistinguishable. The NAME is the one exception: it is required at creation (§9), so it prints
 * even when empty, which can only mean a row was written before that rule existed.
 */
function buildCustomerBlock(view: DocumentView): string {
  const rows: string[] = [];
  const add = (label: string, value: string | null) => {
    const trimmed = String(value ?? '').trim();
    if (trimmed.length > 0) {
      rows.push(`<dt>${escapeHtml(label)}:</dt><dd>${escapeHtml(trimmed)}</dd>`);
    }
  };
  add('شرکت / سازمان', view.customer.company);
  add('رایانامه', view.customer.email);
  add('تلفن', view.customer.phone);
  add('نشانی', view.customer.address);
  add('ارجاع مشتری', view.customer.reference);

  return `<div class="party">
    <h3>خریدار</h3>
    <dl>
      <dt>نام:</dt><dd>${escapeHtml(view.customer.name)}</dd>
      ${rows.join('\n      ')}
    </dl>
  </div>`;
}

/**
 * One bucket's table. An EMPTY BUCKET SAYS SO: it prints "ردیفی در این بخش ثبت نشده است." rather than
 * an empty table body, because an empty table looks like a rendering failure while a sentence is a
 * fact about the offer. That matters most for a proposal with no recurring items at all.
 *
 * THE HEADER REPEATS ON EVERY PAGE (`table.lines thead { display: table-header-group }` in the
 * stylesheet), and the amount column's header names the currency so that page 4 of a printed document
 * is still self-describing.
 */
function buildLinesTable(view: DocumentView, lines: readonly DocumentLineView[]): string {
  if (lines.length === 0) {
    return '<p class="unset">ردیفی در این بخش ثبت نشده است.</p>';
  }

  const rows = lines
    .map(
      (line) => `<tr>
        <td class="num">${escapeHtml(String(line.lineNumber))}</td>
        <td class="desc">${escapeHtml(line.displayName)}</td>
        <td class="desc">${escapeHtml(line.refCode)}</td>
        <td class="num">${escapeHtml(line.quantityDisplay)}</td>
        <td class="num">${escapeHtml(line.unitPriceDisplay)}</td>
        <td class="desc">${escapeHtml(line.periodFa)}</td>
        <td class="num">${escapeHtml(line.lineTotalDisplay)}</td>
      </tr>`,
    )
    .join('\n');

  return `<table class="lines">
    <thead>
      <tr>
        <th class="num">ردیف</th>
        <th class="desc">شرح</th>
        <th class="desc">کد</th>
        <th class="num">مقدار</th>
        <th class="num">بهای واحد</th>
        <th class="desc">دوره</th>
        <th class="num">مبلغ (${escapeHtml(view.currencyCode)})</th>
      </tr>
    </thead>
    <tbody>
${rows}
    </tbody>
  </table>`;
}

/**
 * The totals: TWO tables, and each bucket's figures stay in its own (§10).
 *
 * WHY THE RECURRING TABLE HAS NO SUBTOTAL/DISCOUNT/TAX ROWS. The stored document records recurring
 * amounts as monthly and annual TOTALS; it does not record a recurring subtotal or a recurring
 * discount, and the view says so by leaving those cells as placeholder zeros. Printing them would put
 * three `0.00` rows under a heading that reads like a computed breakdown — the exact "zero that reads
 * like a fact" this phase refuses. So the recurring table prints what the snapshot actually recorded,
 * and nothing else.
 *
 * WHY THE FIRST-YEAR FIGURE IS STILL PRINTED, LABELLED. It is a figure the PRICING SNAPSHOT computed
 * (8.2's own column) and the API response carries; it is not computed here, and its label states what
 * it is made of, so no reader can mistake it for the document's single grand total. The template does
 * no arithmetic on any of these strings — every one of them is one the view formatted.
 */
function buildTotals(view: DocumentView): string {
  // The tax cells are the one place the template substitutes anything: when `taxConfigured` is false
  // the stored amount is a zero that means "nothing was computed", and printing `0.00` would state a
  // confirmed zero rate — a claim nobody approved. The cell therefore prints the NAMED absence, the
  // same fact the response's `TAX_TREATMENT_NOT_CONFIGURED` qualifier carries.
  const taxCell = view.taxConfigured
    ? escapeHtml(view.totals.taxDisplay)
    : '<span class="unset">تنظیم نشده</span>';

  return `<div class="bucket-title">جمع‌ها</div>
  <table class="totals">
    <tbody>
      <tr><th>جمع اقلام</th><td>${escapeHtml(view.totals.subtotalDisplay)}</td></tr>
      <tr><th>تخفیف</th><td>${escapeHtml(view.totals.discountDisplay)}</td></tr>
      <tr><th>مالیات</th><td>${taxCell}</td></tr>
      <tr class="grand"><th>جمع مبلغ یک‌باره (${escapeHtml(view.currencyCode)})</th><td>${escapeHtml(view.totals.oneTimeTotalDisplay)}</td></tr>
    </tbody>
  </table>

  <table class="totals">
    <tbody>
      <tr><th>مبلغ ماهانهٔ دوره‌ای</th><td>${escapeHtml(view.totals.monthlyRecurringTotalDisplay)}</td></tr>
      <tr><th>مبلغ سالانهٔ دوره‌ای</th><td>${escapeHtml(view.totals.annualRecurringTotalDisplay)}</td></tr>
      <tr class="grand"><th>مجموع سال اول (طبق سابقهٔ قیمت‌گذاری؛ یک‌باره به‌همراه دوازده دورهٔ ماهانه)</th><td>${escapeHtml(view.totals.firstYearTotalDisplay)}</td></tr>
    </tbody>
  </table>`;
}

/**
 * The sentence that states the contract the offer was written for.
 *
 * IT SAYS THE PERIOD IN WORDS AND IN MONTHS, because a recurring amount without its period is the
 * single most misleading thing a commercial document can print (§10), and it repeats the fact that the
 * two buckets were not added together — which is also a machine-readable qualifier, printed here where
 * the reader will actually see it.
 */
function buildContractNote(view: DocumentView): string {
  const periodFa = view.recurrence === 'MONTHLY' ? 'ماهانه' : 'سالانه';
  const recurrenceSentence =
    view.recurrence === 'NONE'
      ? 'این سند مبلغ دوره‌ای ندارد.'
      : `مبالغ دوره‌ای این سند ${periodFa} است.`;

  return `<p class="footer-note">
    دورهٔ قرارداد این پیشنهاد ${escapeHtml(String(view.contractMonths))} ماه است. ${recurrenceSentence}
    مبالغ یک‌باره و دوره‌ای عمداً در یک عدد جمع نشده‌اند.
  </p>`;
}

/**
 * The template's entry point: `view` in, `{ html, footerHtml }` out.
 *
 * IT IS PURE — no clock, no filesystem, no configuration, no database, no random id — and that is a
 * security property rather than tidiness: the same stored document must render the same bytes, so that
 * a re-render can be compared against the issued artifact's hash and a difference can only mean the
 * TEMPLATE changed (`COMMERCIAL_PDF_RENDERER_VERSION`), never that a hidden input did.
 *
 * THE QUALIFIER LIST AT THE END IS A FILTERED SUBSET, on purpose. The response carries every qualifier
 * machine-readably; a printed page carries only the ones that have a sentence for a human, so
 * `AMOUNTS_TAKEN_FROM_THE_ISSUED_PRICING_SNAPSHOT` — which the provenance paragraph below states in
 * words — does not appear twice in two different vocabularies.
 */
export function buildCommercialDocumentTemplate(view: DocumentView): CommercialPdfTemplate {
  const qualifierNotes = view.assumptions
    .map((qualifier) => ASSUMPTION_NOTES_FA[qualifier])
    .filter((note): note is string => typeof note === 'string');

  const recurringTitle =
    view.recurrence === 'NONE'
      ? 'اقلام دوره‌ای (بدون دورهٔ تعریف‌شده)'
      : `اقلام دوره‌ای (${view.recurrence === 'MONTHLY' ? 'ماهانه' : 'سالانه'})`;

  const html = `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(view.typeLabelFa)} ${view.documentNumber ? escapeHtml(view.documentNumber) : 'پیش‌نویس'}</title>
<style>${PRINT_STYLES}</style>
</head>
<body>
  ${buildHeader(view)}
  ${buildBanners(view)}

  <div class="parties">
    ${buildSellerBlock(view)}
    ${buildCustomerBlock(view)}
  </div>

  <div class="bucket-title">اقلام یک‌باره</div>
  ${buildLinesTable(view, view.oneTime.lines)}

  <div class="bucket-title">${recurringTitle}</div>
  ${buildLinesTable(view, view.recurring.lines)}

  ${buildTotals(view)}

  ${
    view.notes
      ? `<div class="notes"><h3>یادداشت‌ها</h3><pre>${escapeHtml(view.notes)}</pre></div>`
      : ''
  }

  ${
    qualifierNotes.length > 0
      ? `<div class="notes"><h3>توضیحات و محدودیت‌ها</h3><ul class="qualifiers">${qualifierNotes
          .map((note) => `<li>${escapeHtml(note)}</li>`)
          .join('')}</ul></div>`
      : ''
  }

  ${buildContractNote(view)}

  <p class="footer-note">
    مبالغ این سند از سابقهٔ قیمت‌گذاری <span dir="ltr">${escapeHtml(view.pricing.estimateId)}</span>
    (فهرست <span dir="ltr">${escapeHtml(view.pricing.catalogCode)}</span> نسخهٔ
    <span dir="ltr">${escapeHtml(String(view.pricing.catalogVersion))}</span>) باز‌نویسی شده‌اند و در این
    سند بازمحاسبه نمی‌شوند.${view.artifact.sha256 ? ` اثر انگشت فایل: <span dir="ltr">${escapeHtml(view.artifact.sha256)}</span>` : ''}
  </p>
</body>
</html>`;

  return { html, footerHtml: buildFooterHtml(view) };
}






