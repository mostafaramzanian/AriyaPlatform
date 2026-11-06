import {
  MAX_PDF_CONTENT_BYTES,
  PDF_EXTRACTION_FAILURES,
  PDF_TEXT_EXTRACTION_LIMITS,
  extractPdfTextLayer,
  hasConflictingPdfExtension,
  hasPdfSignature,
  isPdfExtractionFailure,
  isPdfMimeType,
  type PdfTextExtractionResult,
} from './pdf-text-extraction';
import {
  buildCorruptPdf,
  buildEncryptedPdf,
  buildImageOnlyPdf,
  buildTextPdf,
  visualOrder,
} from '../../../test/pdf-fixtures';
import { normalizeSearchText } from '../../search/persian-normalize';

/**
 * PHASE SEARCH-CORRESPONDENCE-5: the PDF text-layer extractor, pinned against REAL PDF bytes.
 *
 * WHAT MAKES THESE TESTS WORTH ANYTHING. Every fixture here is a real PDF — a real cross-reference table, a real
 * object graph, a real `Type0` font with a real `ToUnicode` CMap, a real content stream, and for the protected case
 * a real revision-2 encryption dictionary with a real file key. The parser these tests exercise is the production
 * parser, running in the production worker thread, with the production limits. Nothing is stubbed, and no assertion
 * is a substring that could pass by accident: the successful cases assert the extracted text EXACTLY, and every
 * refusal asserts the specific state in the closed vocabulary.
 *
 * THE READING-ORDER CLAIM IS PROVEN, NOT ASSUMED. Right-to-left fixtures are written in VISUAL order — the order
 * every real Persian producer stores — and the tests assert that what comes back is the LOGICAL string that went in.
 * A fixture that stored logical order would pass a naive test while a real Persian PDF failed in production, so the
 * round trip is the point.
 *
 * THE BUDGET IS RAISED FOR THE WHOLE FILE because every parse spawns a real worker thread; `pdf_parser_timeout` is
 * still tested, with a 1 ms budget, and finishes in milliseconds.
 */
jest.setTimeout(60_000);

/** The extracted text, or a failure that names the state — so a wrong reason is a readable test failure. */
function textOf(result: PdfTextExtractionResult): string {
  if (!result.extracted) {
    throw new Error(`expected extracted text, received the failure "${result.failure}"`);
  }

  return result.text;
}

/** The failure a result reports, or a readable error when it unexpectedly succeeded. */
function failureOf(result: PdfTextExtractionResult): string {
  if (result.extracted) {
    throw new Error(`expected a bounded failure, received ${JSON.stringify(result.text)}`);
  }

  return result.failure;
}

describe('pdf-text-extraction — the cheap checks that run before any thread exists', () => {
  it('recognises exactly the one declared type it serves, case- and space-tolerantly', () => {
    expect(isPdfMimeType('application/pdf')).toBe(true);
    expect(isPdfMimeType(' APPLICATION/PDF ')).toBe(true);
    expect(isPdfMimeType('application/pdf; charset=binary')).toBe(false);
    expect(isPdfMimeType('text/plain')).toBe(false);
    expect(isPdfMimeType(null)).toBe(false);
    expect(isPdfMimeType(undefined)).toBe(false);
  });

  it('finds a PDF header at the start and within the offset the specification allows, and nowhere else', () => {
    expect(hasPdfSignature(Buffer.from('%PDF-1.7\n', 'latin1'))).toBe(true);
    // Leading bytes before the header are legal, and real producers write them.
    expect(
      hasPdfSignature(Buffer.concat([Buffer.from('junk!'), Buffer.from('%PDF-1.7', 'latin1')]))
    ).toBe(true);
    expect(hasPdfSignature(Buffer.from('not a pdf at all', 'latin1'))).toBe(false);
    // Shorter than the marker itself.
    expect(hasPdfSignature(Buffer.from('%PDF', 'latin1'))).toBe(false);
    expect(hasPdfSignature(Buffer.alloc(0))).toBe(false);
  });

  it('refuses a name that contradicts the declared type, and accepts a missing extension', () => {
    expect(hasConflictingPdfExtension('report.docx')).toBe(true);
    expect(hasConflictingPdfExtension('report.txt')).toBe(true);
    expect(hasConflictingPdfExtension('report.pdf')).toBe(false);
    expect(hasConflictingPdfExtension('REPORT.PDF')).toBe(false);
    // No extension is not evidence of another format.
    expect(hasConflictingPdfExtension('annual-report')).toBe(false);
    expect(hasConflictingPdfExtension('annual-report.')).toBe(false);
    expect(hasConflictingPdfExtension('archive.tar.gz')).toBe(true);
    expect(hasConflictingPdfExtension(null)).toBe(false);
  });

  it('accepts only members of its own closed failure vocabulary', () => {
    for (const failure of Object.values(PDF_EXTRACTION_FAILURES)) {
      expect(isPdfExtractionFailure(failure)).toBe(true);
    }

    expect(isPdfExtractionFailure('ok')).toBe(false);
    expect(isPdfExtractionFailure(undefined)).toBe(false);
  });

  it('declares a byte ceiling above the text ceiling and below the storage read bound', () => {
    // 2 MiB: four times the text family's 512 KiB, and half of the store's own 4 MiB hard read bound.
    expect(MAX_PDF_CONTENT_BYTES).toBe(2 * 1024 * 1024);
    expect(MAX_PDF_CONTENT_BYTES / (512 * 1024)).toBe(4);
    expect(MAX_PDF_CONTENT_BYTES * 2).toBe(4 * 1024 * 1024);
  });
});

describe('pdf-text-extraction — a document that HAS a text layer', () => {
  it('extracts a single-line Latin document exactly', async () => {
    const text = 'WAREHOUSE-AUDIT 2025-04 reference ABC123';

    const extracted = textOf(await extractPdfTextLayer({ bytes: buildTextPdf([[text]]) }));

    expect(extracted).toBe(text);
  });

  it('returns a Persian line in LOGICAL order, though the document stores it in VISUAL order', async () => {
    const logical = 'گزارش شماره آزمایشی درباره قرارداد';

    // The fixture really is stored the way a real producer stores it: the visual form differs from the logical one.
    const pdf = buildTextPdf([[logical]]);
    expect(visualOrder(logical)).not.toBe(logical);

    const extracted = textOf(await extractPdfTextLayer({ bytes: pdf }));

    expect(extracted).toBe(logical);
  });

  it('round-trips Persian and Arabic-Indic numbers EXACTLY, and leaves every Latin identifier alone', async () => {
    /*
     * PHASE SEARCH-CORRESPONDENCE-5A: THE DIGIT QUESTION, ANSWERED BY MEASUREMENT.
     *
     * The previous phase recorded a "limitation": `۱۲۳۴۵` came back as `۵۴۳۲۱`. This test replaces that pin,
     * because the limitation was NOT the parser's. The measurement that settled it:
     *
     *   logical input         `گزارش شماره ۱۲۳۴۵ برای واحد`
     *   written to the stream `دحاو یارب ۵۴۳۲۱ هرامش شرازگ`   ← THE FIXTURE HAD ALREADY REVERSED THE DIGITS
     *   parser output         `گزارش شماره ۵۴۳۲۱ برای واحد`
     *
     * The parser only ever reversed the right-to-left TOKENS; it preserved the digits exactly as the content stream
     * held them — which is right, because a number is a left-to-right run and its visual order IS its logical order.
     * The reversal was introduced by `visualOrder()`: Persian (U+06F0–U+06F9) and Arabic-Indic (U+0660–U+0669) digits
     * sit inside the Arabic block its `RTL_CHARACTER` test matched, so its `DIGITS` branch was unreachable and it
     * reversed the digits' own characters before writing them. `pdf-fixtures.ts` now classifies digits first.
     *
     * NOTHING IN THE PRODUCTION PATH CHANGED FOR THIS, AND NOTHING SHOULD: a digits-only reversal in the extractor
     * would have corrupted real documents, because "was this run stored visually or logically" is not recoverable
     * from extracted text. What the fix proves instead is that the parser needed no such guess.
     *
     * Every case below fails loudly if a digit run, a date, an amount or a Latin identifier is ever reordered.
     */
    const cases: ReadonlyArray<string> = [
      // Persian digits inside a Persian sentence — the original complaint.
      'گزارش شماره ۱۲۳۴۵ برای واحد',
      // Arabic-Indic digits, the other numeral set the parser maps.
      'مبلغ ١٢٣٤٥ ریال',
      // A date: three numeric runs joined by separators must not swap sides.
      'تاریخ ۱۴۰۵/۰۳/۱۵ ثبت شد',
      // An amount with the Arabic thousands separator.
      'مبلغ ۱٬۲۵۰٬۰۰۰ ریال',
      // A reference number, long enough that a partial reversal cannot pass by luck.
      'کد پیگیری ۱۴۰۵۱۲۳۴',
      // Two INDEPENDENT runs in one line: each must keep its own order AND its own value.
      'بند ۱۴۰۵ و بند ۱۴۰۶ اصلاح شد',
      // A line that STARTS with a digit: digits carry no base direction, the Persian text does.
      '۱۴۰۵ بند اصلاحی',
      // A Latin identifier and a Persian number in the SAME sentence: the identifier must not be touched.
      'شناسه MAINT-1405 و ۱۴۰۵ ثبت شد',
      // ASCII digits in Persian text were always correct; the fix must not regress them.
      'بند 1405 اصلاح شد',
    ];

    for (const logical of cases) {
      const extracted = textOf(await extractPdfTextLayer({ bytes: buildTextPdf([[logical]]) }));

      expect(extracted).toBe(logical);
    }

    /*
     * THE ONE PATTERN THAT DOES NOT ROUND-TRIP, AND WHY IT IS THE FIXTURE'S FAULT RATHER THAN THE PARSER'S.
     *
     * A bracket or a guillemet is MIRRORED when it passes through a right-to-left run, as the Unicode bidirectional
     * algorithm requires — so `(۱۴۰۵)` stored visually comes back as `)۱۴۰۵(`. A real producer never triggers this:
     * it emits the MIRRORED glyph in the content stream in the first place, so the parser's un-mirroring restores
     * the original. `visualOrder()` does not mirror (it says so: "bracket mirroring ... not modelled"), which is
     * why this pin exists — it records a limit of the FIXTURE, not of extraction, and it keeps anyone from
     * "fixing" the extractor to compensate for it. The DIGITS inside the brackets stay in order, which is the part
     * Search depends on.
     */
    const bracketed = '(۱۴۰۵) بند اصلاحی';
    expect(textOf(await extractPdfTextLayer({ bytes: buildTextPdf([[bracketed]]) }))).toBe(
      ')۱۴۰۵( بند اصلاحی'
    );
  });

  it('PIN: a combining mark may be moved out of its word, and the search normalizer removes it anyway', async () => {
    // The second measured parser behaviour: «دربارهٔ» (with the combining hamza above) can come back as the base
    // letters with the mark detached. What matters for search is that it is invisible to the query pipeline, which
    // deletes diacritics on both sides — asserted rather than asserted-away.
    const logical = 'دربارهٔ قرارداد';

    const extracted = textOf(await extractPdfTextLayer({ bytes: buildTextPdf([[logical]]) }));

    expect(normalizeSearchText(extracted)).toBe(normalizeSearchText(logical));
  });

  it('drops the ZWNJ the parser removes, and the two spellings stay equally findable', async () => {
    // MEASURED, NOT ASSUMED: the parser removes U+200C from extracted text. That would only matter if it changed
    // what is FINDABLE, so the assertion is about the search question rather than about the character: the ZWNJ
    // spelling and the joined spelling must normalize to the same searchable text, which the query pipeline already
    // guarantees on its own side by deleting ZWNJ from both the index and the query.
    const logical = 'صورتجلسه‌های کمیته‌ی فنی';

    const extracted = textOf(await extractPdfTextLayer({ bytes: buildTextPdf([[logical]]) }));

    const joined = logical.replace(/\u200C/g, '');

    expect(extracted).not.toContain('\u200C');
    expect(extracted).toBe(joined);
    expect(normalizeSearchText(extracted)).toBe(normalizeSearchText(joined));
  });

  it('keeps a Latin identifier inside a Persian sentence intact, characters and order', async () => {
    const logical = 'قرارداد MAINT-1405 به مبلغ کلان بسته شد';

    const extracted = textOf(await extractPdfTextLayer({ bytes: buildTextPdf([[logical]]) }));

    expect(extracted).toBe(logical);
    expect(extracted).toContain('MAINT-1405');
  });

  it('preserves page order, and a phrase on the LAST page survives to the end of the text', async () => {
    const first = 'PAGE-ONE-TOKEN PDFH4K';
    const middle = 'صفحه میانی گزارش';
    const last = 'پایان گزارش PDFL8N';

    const result = await extractPdfTextLayer({
      bytes: buildTextPdf([[first], [middle], [last]]),
    });

    const extracted = textOf(result);

    if (!result.extracted) throw new Error('unreachable');

    expect(result.pageCount).toBe(3);
    expect(result.pagesWithText).toBe(3);
    expect(extracted.indexOf('PDFH4K')).toBeGreaterThanOrEqual(0);
    expect(extracted.indexOf('PDFL8N')).toBeGreaterThan(extracted.indexOf('PDFH4K'));
    // The last page's own words are at the END of the document, not dropped as a prefix of it.
    expect(extracted.trimEnd().endsWith('پایان گزارش PDFL8N')).toBe(true);
  });

  it('reports how many pages carried text when some of them are empty', async () => {
    const result = await extractPdfTextLayer({
      bytes: buildTextPdf([['FIRST-PAGE-TOKEN'], [], ['THIRD-PAGE-TOKEN']]),
    });

    const extracted = textOf(result);

    if (!result.extracted) throw new Error('unreachable');

    expect(result.pageCount).toBe(3);
    expect(result.pagesWithText).toBe(2);
    expect(extracted).toContain('FIRST-PAGE-TOKEN');
    expect(extracted).toContain('THIRD-PAGE-TOKEN');
  });
});

describe('pdf-text-extraction — every way a PDF contributes nothing, named exactly', () => {
  it('reports an image-only page as having no text layer, and never guesses at OCR', async () => {
    const result = await extractPdfTextLayer({ bytes: buildImageOnlyPdf(2) });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_no_text_layer);
    expect(result).not.toHaveProperty('text');
  });

  it('reports a genuinely encrypted document as password-protected', async () => {
    const result = await extractPdfTextLayer({ bytes: buildEncryptedPdf() });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_encrypted);
  });

  it('reports a header with no object graph as structurally invalid', async () => {
    const result = await extractPdfTextLayer({ bytes: buildCorruptPdf() });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_structural_invalid);
  });

  it('refuses bytes declared as a PDF that carry no PDF header at all, without starting a parser', async () => {
    const result = await extractPdfTextLayer({
      bytes: Buffer.from('این یک فایل متنی است، نه PDF', 'utf8'),
    });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_signature_missing);
  });

  it('refuses a file whose NAME contradicts its declared PDF type, before reading a byte of it', async () => {
    const result = await extractPdfTextLayer({
      bytes: buildTextPdf([['IGNORED-TOKEN']]),
      declaredFileName: 'annual-report.docx',
    });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_type_conflict);
  });

  it('refuses an object above the PDF byte ceiling on its MEASURED size', async () => {
    const oversized = Buffer.alloc(MAX_PDF_CONTENT_BYTES + 1, 0x20);
    oversized.write('%PDF-1.7', 0, 'latin1');

    const result = await extractPdfTextLayer({ bytes: oversized });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_size_limit_exceeded);
  });

  it('refuses a document with more pages than the declared ceiling', async () => {
    const pages = Array.from({ length: PDF_TEXT_EXTRACTION_LIMITS.MAX_PAGES + 1 }, (_, index) => [
      `PAGE ${index + 1}`,
    ]);

    const result = await extractPdfTextLayer({ bytes: buildTextPdf(pages) });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_page_limit_exceeded);
  });

  it('refuses a document whose text exceeds the declared character ceiling, and returns no prefix', async () => {
    // MEASURED SHAPE, NOT A GUESS. The parser drops text drawn outside the page box, so one enormous line cannot
    // exceed the ceiling — the fixture has to put the volume where a real document puts it: across many pages, each
    // one holding lines that fit on it. 90 pages × 10 lines × 100 characters is 90 000 characters, which is over the
    // ceiling and under the page ceiling.
    const page = Array.from({ length: 10 }, () => 'Q'.repeat(100));
    const pages = Array.from({ length: 90 }, () => page);

    const result = await extractPdfTextLayer({ bytes: buildTextPdf(pages) });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_text_limit_exceeded);
    expect(result).not.toHaveProperty('text');
  });

  it('does not refuse a document that fits under the ceiling, measured on the SAME fixture shape', async () => {
    // The complement of the test above, so the ceiling is a boundary rather than a blanket refusal: the same page
    // shape at 10 pages is ~8 900 characters and must be accepted in full.
    const page = Array.from({ length: 10 }, () => 'Q'.repeat(100));
    const pages = Array.from({ length: 10 }, () => page);

    const result = await extractPdfTextLayer({ bytes: buildTextPdf(pages) });

    const extracted = textOf(result);

    if (!result.extracted) throw new Error('unreachable');

    expect(result.pageCount).toBe(10);
    expect(result.pagesWithText).toBe(10);
    expect(extracted.length).toBe(8_899);
  });

  it('TERMINATES the parser thread when its budget expires, and reports the timeout', async () => {
    // A 1 ms budget cannot be met by any worker, so this exercises the real termination path — the thread is
    // killed rather than awaited — in milliseconds instead of waiting out a budget meant for real documents.
    const startedAt = Date.now();

    const result = await extractPdfTextLayer({
      bytes: buildTextPdf([['BUDGET-TOKEN']]),
      budgetMs: 1,
    });

    expect(failureOf(result)).toBe(PDF_EXTRACTION_FAILURES.pdf_parser_timeout);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it('never throws, whatever it is handed', async () => {
    // The contract is a VALUE for every input, because a rejection here would escape into an upload route.
    const shapes = [
      Buffer.alloc(0),
      Buffer.from('%PDF-', 'latin1'),
      Buffer.from('%PDF-' + '\u0000'.repeat(64), 'latin1'),
      Buffer.concat([Buffer.from('%PDF-1.7\n', 'latin1'), Buffer.alloc(4096, 0xff)]),
    ];

    for (const bytes of shapes) {
      const result = await extractPdfTextLayer({ bytes });

      expect(typeof result.extracted).toBe('boolean');
      if (!result.extracted) expect(isPdfExtractionFailure(result.failure)).toBe(true);
    }
  });
});
