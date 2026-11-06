import {
  ATTACHMENT_CONTENT_SKIP_REASONS,
  DOCX_FAILURE_SKIP_REASONS,
  MAX_ATTACHMENT_CONTENT_BYTES,
  MAX_ATTACHMENT_CONTENT_CHARS,
  PDF_FAILURE_SKIP_REASONS,
  SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES,
  UTF16BE_BOM,
  UTF16LE_BOM,
  UTF8_BOM,
  XLSX_FAILURE_SKIP_REASONS,
  attachmentContentByteCeiling,
  attachmentContentEligibility,
  decodeAttachmentBytes,
  extractAttachmentContent,
  looksLikeBinary,
  normalizeExtractedAttachmentText,
} from './attachment-text-extraction';
import { MAX_PDF_CONTENT_BYTES, PDF_EXTRACTION_FAILURES } from './pdf-text-extraction';
import { isDefinitiveExtractionFailure } from './letter-search-source.service';
import { buildEncryptedPdf, buildImageOnlyPdf, buildTextPdf } from '../../../test/pdf-fixtures';
import { DOCX_SENTINELS, buildCanonicalDocx } from '../../../test/docx-fixtures';
import { XLSX_SENTINELS, buildCanonicalXlsx } from '../../../test/xlsx-fixtures';
import {
  DOCX_EXTRACTION_FAILURES,
  DOCX_MIME_TYPE,
  MAX_DOCX_CONTENT_BYTES,
} from './docx-extraction-contract';
import {
  XLSX_EXTRACTION_FAILURES,
  XLSX_MIME_TYPE,
  MAX_XLSX_CONTENT_BYTES,
} from './xlsx-extraction-contract';
import { LETTER_SEARCH_CHUNK_CHARS, planLetterSearchChunks } from './letter-body-text';
import { MAX_ATTACHMENT_CONTENT_CHUNKS } from './letter-search-passages';

/**
 * PHASE SEARCH-CORRESPONDENCE-4: the extractor, pinned case by case against the document shapes it claims.
 *
 * WHAT THESE TESTS ARE FOR. Everything else in this phase — the passage family, the projection, the E2E
 * acceptance — rests on ONE claim: that this function returns either the complete, correctly decoded text of a
 * document or an explicit refusal. So the fixtures are the awkward cases rather than the easy one: Persian
 * orthography a wrong normalizer would fold, a byte-order mark, a NUL in the middle of a file, a document one
 * character over the ceiling, an encoding nothing can decode. Each is asserted against the STATE the extractor
 * reports, never against a substring that could pass by accident.
 *
 * The corpus is synthetic throughout. No confidential correspondence is used anywhere in this file.
 */

/** A Persian sentence with a ZWNJ, a Persian number and a Latin identifier — three things that must survive. */
const PERSIAN_SENTENCE = `صورت‌جلسه دربارهٔ قرارداد MAINT-1405 و مبلغ ۱۲۵۰۰۰ ریال است`;

describe('attachment-text-extraction — the declared type decides only whether to try', () => {
  it('accepts exactly the types this phase reads, and they are the route’s own strings', async () => {
    // PHASE SEARCH-CORRESPONDENCE-5 added `application/pdf` and PHASE SEARCH-CORRESPONDENCE-6 added the standard DOCX
    // type: the route already accepted both, and both are now READ — through an isolated worker either way. The set is
    // asserted exactly, so adding or losing a type is a test failure rather than a quiet widening of what untrusted
    // bytes this process will open.
    expect([...SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES].sort()).toEqual([
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/csv',
      'text/plain',
    ]);
  });

  it('refuses every other accepted upload type by NAME, without looking at the bytes', async () => {
    // Every remaining member of the route's allowlist: images, an archive, the legacy binary Office format and the
    // macro-enabled Word type. None is extractable here, and each must say so.
    for (const mimeType of [
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'application/zip',
      'application/msword',
      'application/vnd.ms-word.document.macroEnabled.12',
      'application/vnd.ms-excel',
    ]) {
      expect(attachmentContentEligibility({ mimeType, size: 100 })).toEqual({
        eligible: false,
        reason: ATTACHMENT_CONTENT_SKIP_REASONS.unsupported_format,
      });
    }
  });

  it('is case- and space-insensitive about the type, because the header is client text', async () => {
    expect(attachmentContentEligibility({ mimeType: ' TEXT/Plain ', size: 10 })).toEqual({
      eligible: true,
      mimeType: 'text/plain',
    });
  });

  it('refuses a PARAMETERISED type rather than guessing what it means', async () => {
    // `text/plain; charset=utf-8` is legal and common. It is refused because the stored column holds the raw
    // header, this phase does not own that contract, and inferring a charset from it would be exactly the
    // assumption the decoder exists to avoid. The bytes themselves still decide the encoding.
    expect(
      attachmentContentEligibility({ mimeType: 'text/plain; charset=utf-8', size: 10 })
    ).toEqual({ eligible: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.unsupported_format });
  });

  it('refuses a declared size over the byte ceiling, and treats an unknown size as eligible', async () => {
    expect(
      attachmentContentEligibility({
        mimeType: 'text/plain',
        size: MAX_ATTACHMENT_CONTENT_BYTES + 1,
      })
    ).toEqual({ eligible: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded });

    expect(attachmentContentEligibility({ mimeType: 'text/plain', size: null })).toEqual({
      eligible: true,
      mimeType: 'text/plain',
    });
  });

  it('judges the MEASURED byte count when the extractor actually runs, not the declared one', async () => {
    const oversized = Buffer.alloc(MAX_ATTACHMENT_CONTENT_BYTES + 1, 0x61);

    expect(await extractAttachmentContent({ mimeType: 'text/plain', bytes: oversized })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded,
    });
  });
});
describe('attachment-text-extraction — decoding, and the four checks in order', () => {
  it('decodes UTF-8 Persian with ZWNJ, Persian digits and a Latin token INTACT', async () => {
    const result = decodeAttachmentBytes(Buffer.from(PERSIAN_SENTENCE, 'utf8'));

    expect('text' in result).toBe(true);
    if (!('text' in result)) return;

    // NOT NORMALIZED HERE, on purpose: the yeh/kaf fold, the digit mapping and ZWNJ removal are the search
    // pipeline's job, and a second answer here would make the index and the query disagree.
    expect(result.text).toBe(PERSIAN_SENTENCE);
    expect(result.text).toContain('\u200c');
    expect(result.text).toContain('۱۲۵۰۰۰');
    expect(result.text).toContain('MAINT-1405');
  });

  it('keeps Arabic and Persian orthographic variants distinct: the QUERY path is what equates them', async () => {
    // Arabic yeh (ي) vs Persian yeh (ی), Arabic kaf (ك) vs Persian kaf (ک). Both spellings survive extraction
    // unchanged, because the normalizer equates them — on one side only.
    const mixed = 'كتاب عربي / کتاب فارسی';
    const result = decodeAttachmentBytes(Buffer.from(mixed, 'utf8'));

    expect('text' in result).toBe(true);
    if (!('text' in result)) return;

    expect(result.text).toContain('كتاب');
    expect(result.text).toContain('کتاب');
  });

  it('strips a UTF-8 byte-order mark and honours a UTF-16 one, in both byte orders', async () => {
    expect(decodeAttachmentBytes(Buffer.concat([UTF8_BOM, Buffer.from('سلام', 'utf8')]))).toEqual({
      text: 'سلام',
    });

    expect(
      decodeAttachmentBytes(Buffer.concat([UTF16LE_BOM, Buffer.from('سلام', 'utf16le')]))
    ).toEqual({ text: 'سلام' });

    expect(
      decodeAttachmentBytes(Buffer.concat([UTF16BE_BOM, Buffer.from('سلام', 'utf16le').swap16()]))
    ).toEqual({ text: 'سلام' });
  });

  it('refuses a payload wearing a text label, and calls it invalid_signature', async () => {
    // The classic shape: an ASCII magic header followed by NUL bytes. The upload route accepted it as
    // `text/plain` because the client said so.
    const payload = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64, 0x00)]);

    expect(looksLikeBinary(payload)).toBe(true);
    expect(await extractAttachmentContent({ mimeType: 'text/plain', bytes: payload })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
    });
  });

  it('refuses a control-heavy payload that contains no NUL at all', async () => {
    const controlHeavy = Buffer.from([0x47, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x0e]);

    expect(looksLikeBinary(controlHeavy)).toBe(true);
    expect(decodeAttachmentBytes(controlHeavy)).toEqual({
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
    });
  });

  it('refuses bytes that are neither UTF-8 nor UTF-16, and never indexes replacement characters', async () => {
    // 0xFF is not a legal UTF-8 lead byte, and a cp1256 Persian export is full of such bytes. Decoding it "best
    // effort" would put mojibake into the index; refusing is the honest answer.
    const cp1256 = Buffer.from([0x2f, 0xed, 0xe1, 0xed, 0x20, 0xff]);

    expect(looksLikeBinary(cp1256)).toBe(false);
    expect(decodeAttachmentBytes(cp1256)).toEqual({
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.malformed_document,
    });
  });

  it('treats a truncated multi-byte sequence as malformed rather than as a shorter document', async () => {
    const full = Buffer.from('نامه', 'utf8');
    const truncated = full.subarray(0, full.length - 1);

    expect(decodeAttachmentBytes(truncated)).toEqual({
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.malformed_document,
    });
  });

  it('treats an empty buffer as an EMPTY DOCUMENT, which is a state and not a failure', async () => {
    expect(decodeAttachmentBytes(Buffer.alloc(0))).toEqual({ text: '' });
    expect(
      await extractAttachmentContent({ mimeType: 'text/plain', bytes: Buffer.alloc(0) })
    ).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.empty_document,
    });
  });
});
describe('attachment-text-extraction — structure, meaning and the limits', () => {
  it('keeps line boundaries: paragraphs and CSV rows never run together', async () => {
    const text = normalizeExtractedAttachmentText('بند یک\r\nبند دو\n\nبند سه');

    expect(text).toBe('بند یک\nبند دو\nبند سه');
  });

  it('reads a CSV as its own cells and rows, with no delimiter interpretation and no formula evaluation', async () => {
    // The delimiters ARE the document's own data. Nothing here evaluates `=SUM(...)`, parses quotes or infers a
    // schema: the file is text, the cells are separated by commas, and the search normalizer turns punctuation
    // into token boundaries — so `حمل` is findable inside the third cell without this module pretending to be a
    // spreadsheet reader.
    const csv = 'کد,شرح,مبلغ\n۱,کرایه حمل,۲۵۰۰۰۰\n۲,تجهیزات آزمایشگاه,۹۰۰۰۰۰\n';
    const result = await extractAttachmentContent({
      mimeType: 'text/csv',
      bytes: Buffer.from(csv, 'utf8'),
    });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    expect(result.text.split('\n')).toEqual([
      'کد,شرح,مبلغ',
      '۱,کرایه حمل,۲۵۰۰۰۰',
      '۲,تجهیزات آزمایشگاه,۹۰۰۰۰۰',
    ]);
    expect(result.text).toContain('تجهیزات آزمایشگاه');
  });

  it('collapses non-breaking whitespace and DROPS control characters and BOMs', async () => {
    const messy = `الف\u00a0\u00a0\u2009ب\u0007\u0000ج\uFEFFد`;

    // The runs of non-breaking space become ONE space; the control characters and the BOM are removed rather
    // than turned into spaces, which is the same rule `letter-attachment-name.ts` applies to a file name — a
    // control character is not a word boundary, it is not part of the text at all.
    expect(normalizeExtractedAttachmentText(messy)).toBe('الف بجد');
  });

  it('is DETERMINISTIC: the same bytes yield byte-identical text on every call', async () => {
    const bytes = Buffer.from(`${PERSIAN_SENTENCE}\n${PERSIAN_SENTENCE}`, 'utf8');
    const first = await extractAttachmentContent({ mimeType: 'text/plain', bytes });
    const second = await extractAttachmentContent({ mimeType: 'text/plain', bytes });

    expect(second).toEqual(first);
  });

  it('proves COMPLETE COVERAGE: the phrase in the LAST line is inside the planned passage set', async () => {
    const last = 'بند پایانی درباره تجهیزات آزمایشگاه مرکزی';
    const text = Array.from({ length: 300 }, (_, index) => `ردیف ${index + 1} صورتجلسه`).join('\n');
    const result = await extractAttachmentContent({
      mimeType: 'text/plain',
      bytes: Buffer.from(`${text}\n${last}`, 'utf8'),
    });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    const passages = planLetterSearchChunks(result.text);
    expect(passages.join('\n')).toContain(last);
    // Every planned window is inside the platform's per-field bound, which is what makes the projection
    // acceptable to `SearchSourcePort`.
    for (const passage of passages)
      expect(passage.length).toBeLessThanOrEqual(LETTER_SEARCH_CHUNK_CHARS);
  });

  it('refuses a document over the CHARACTER ceiling instead of truncating it and claiming success', async () => {
    const tooLong = Buffer.from('ا'.repeat(MAX_ATTACHMENT_CONTENT_CHARS + 1), 'utf8');
    expect(tooLong.length).toBeLessThanOrEqual(MAX_ATTACHMENT_CONTENT_BYTES);

    expect(await extractAttachmentContent({ mimeType: 'text/plain', bytes: tooLong })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded,
    });
  });

  it('accepts a document exactly at the character ceiling', async () => {
    const exact = Buffer.from('ا'.repeat(MAX_ATTACHMENT_CONTENT_CHARS), 'utf8');
    const result = await extractAttachmentContent({ mimeType: 'text/plain', bytes: exact });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;
    expect(result.text.length).toBe(MAX_ATTACHMENT_CONTENT_CHARS);
  });

  it('pins the three bounds together, so a drift between them is a test failure', async () => {
    // The character ceiling is what the passage ceiling can actually hold. If one moves without the other, a
    // document that passes extraction could still need more windows than the family can name — and the claim
    // of complete coverage would be false in a way nothing else would catch.
    expect(MAX_ATTACHMENT_CONTENT_CHARS).toBe(
      MAX_ATTACHMENT_CONTENT_CHUNKS * LETTER_SEARCH_CHUNK_CHARS
    );
  });

  it('decodes the largest document it accepts fast enough to run inside a request', async () => {
    // The measurement the design rests on: a full-ceiling decode is milliseconds, not seconds, which is what
    // makes a bounded post-commit extraction defensible on the upload path. The bound asserted here is
    // deliberately loose (CI machines vary); the measured value is recorded in the phase report.
    const bytes = Buffer.from('ا'.repeat(MAX_ATTACHMENT_CONTENT_CHARS), 'utf8');

    const started = process.hrtime.bigint();
    const result = await extractAttachmentContent({ mimeType: 'text/plain', bytes });
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

    expect(result.extracted).toBe(true);
    expect(elapsedMs).toBeLessThan(250);
  });
});

/* =========================================================================================================
 * PHASE SEARCH-CORRESPONDENCE-5: THE PDF FAMILY, THROUGH THE SHARED ENTRY POINT
 *
 * These tests are about the SEAM rather than about the parser: that a declared `application/pdf` reaches the PDF
 * pipeline, that its failures arrive as members of the shared vocabulary, that its byte ceiling is its own, and that
 * the text it produces is normalized by the SAME function as a `.txt` file's. The parser's own behaviour is pinned in
 * `pdf-text-extraction.spec.ts`, against real PDF bytes.
 * ====================================================================================================== */
describe('attachment-text-extraction — the PDF family at the shared entry point', () => {
  it('gives a PDF its own byte ceiling and leaves the text ceiling untouched', () => {
    expect(attachmentContentByteCeiling('application/pdf')).toBe(MAX_PDF_CONTENT_BYTES);
    expect(attachmentContentByteCeiling(' APPLICATION/PDF ')).toBe(MAX_PDF_CONTENT_BYTES);
    expect(attachmentContentByteCeiling('text/plain')).toBe(MAX_ATTACHMENT_CONTENT_BYTES);
    expect(attachmentContentByteCeiling('text/csv')).toBe(MAX_ATTACHMENT_CONTENT_BYTES);

    // A file between the two ceilings is eligible as a PDF and ineligible as text — the boundary, from both sides.
    const between = MAX_ATTACHMENT_CONTENT_BYTES + 1;

    expect(attachmentContentEligibility({ mimeType: 'application/pdf', size: between })).toEqual({
      eligible: true,
      mimeType: 'application/pdf',
    });
    expect(attachmentContentEligibility({ mimeType: 'text/plain', size: between })).toEqual({
      eligible: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded,
    });

    // Above the PDF ceiling, the PDF is refused too.
    expect(
      attachmentContentEligibility({
        mimeType: 'application/pdf',
        size: MAX_PDF_CONTENT_BYTES + 1,
      })
    ).toEqual({ eligible: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded });
  });

  it('extracts a real text-layer PDF through the same normalizer a text file uses', async () => {
    const document = 'صورتجلسه قرارداد MAINT-1405 بایگانی مرکزی PDFT7K';

    const result = await extractAttachmentContent({
      mimeType: 'application/pdf',
      bytes: buildTextPdf([[document]]),
      fileName: 'minute.pdf',
    });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    // The extracted text is the document's own characters, normalized by the shared function: no control
    // characters, single spaces, and NFKC — which is exactly what the text path produces for the same words.
    expect(result.text).toBe(normalizeExtractedAttachmentText(document));
    expect(result.text).toContain('PDFT7K');
    expect(result.text).toContain('MAINT-1405');
  });

  it('reports a scan as pdf_no_text_layer — a member of the SHARED vocabulary', async () => {
    const result = await extractAttachmentContent({
      mimeType: 'application/pdf',
      bytes: buildImageOnlyPdf(1),
      fileName: 'scan.pdf',
    });

    expect(result).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.pdf_no_text_layer,
    });
  });

  it('reports a protected document as pdf_encrypted', async () => {
    const result = await extractAttachmentContent({
      mimeType: 'application/pdf',
      bytes: buildEncryptedPdf(),
      fileName: 'protected.pdf',
    });

    expect(result).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.pdf_encrypted,
    });
  });

  it('maps bytes that are not a PDF at all onto the EXISTING declaration-and-bytes reasons', async () => {
    // No PDF header: the bytes contradict the declaration.
    expect(
      await extractAttachmentContent({
        mimeType: 'application/pdf',
        bytes: Buffer.from('plain prose, not a PDF', 'utf8'),
        fileName: 'notes.pdf',
      })
    ).toEqual({ extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature });

    // A PDF whose stored NAME says it is something else: the same conflict, from the other side.
    expect(
      await extractAttachmentContent({
        mimeType: 'application/pdf',
        bytes: buildTextPdf([['IGNORED']]),
        fileName: 'minutes.docx',
      })
    ).toEqual({ extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.mime_mismatch });
  });

  it('refuses a PDF the route labelled as text, instead of indexing mojibake', async () => {
    // The declared type decides only whether extraction is ATTEMPTED; the bytes decide whether it succeeds. A PDF
    // wearing `text/plain` is binary, and the text decoder refuses it rather than indexing its structure.
    const result = await extractAttachmentContent({
      mimeType: 'text/plain',
      bytes: buildTextPdf([['PDF-AS-TEXT']]),
      fileName: 'mislabeled.txt',
    });

    expect(result.extracted).toBe(false);
  });

  it('keeps the parser vocabulary and the operator vocabulary in step, exhaustively', () => {
    // A TOTAL map, asserted rather than assumed: every machine code has an operator reason, and every one of those
    // reasons is a member of the shared vocabulary the backfill and reconciliation print.
    const reasons = Object.values(ATTACHMENT_CONTENT_SKIP_REASONS) as readonly string[];

    for (const failure of Object.values(PDF_EXTRACTION_FAILURES)) {
      const reason = PDF_FAILURE_SKIP_REASONS[failure];

      expect(typeof reason).toBe('string');
      expect(reasons).toContain(reason);
    }
  });

  it('treats a file-level PDF refusal as DEFINITIVE and an attempt-level one as TRANSIENT', () => {
    // The split decides whether an existing projection is withdrawn, so it is asserted next to the vocabulary: this
    // is the one place a wrong answer deletes evidence that was still correct.
    for (const reason of [
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_encrypted,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_structural_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_no_text_layer,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_page_limit_exceeded,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_text_item_limit_exceeded,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_text_limit_exceeded,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_unsupported_feature,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_size_limit_exceeded,
    ]) {
      expect(isDefinitiveExtractionFailure(reason)).toBe(true);
    }

    for (const reason of [
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_parser_timeout,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_parser_resource_limit,
      ATTACHMENT_CONTENT_SKIP_REASONS.pdf_parser_internal_error,
    ]) {
      expect(isDefinitiveExtractionFailure(reason)).toBe(false);
    }
  });
});
describe('attachment-text-extraction — the DOCX family at the shared entry point', () => {
  it('applies the DOCX ceiling by declared type, through the same one function', () => {
    expect(
      attachmentContentByteCeiling(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      )
    ).toBe(MAX_DOCX_CONTENT_BYTES);
    expect(
      attachmentContentByteCeiling(
        ' Application/VND.openxmlformats-officedocument.wordprocessingml.document '
      )
    ).toBe(MAX_DOCX_CONTENT_BYTES);

    // The other two families are untouched by this phase, which is asserted here rather than assumed: a `.txt` is still
    // bounded at 512 KiB and a PDF at 2 MiB.
    expect(attachmentContentByteCeiling('text/plain')).toBe(MAX_ATTACHMENT_CONTENT_BYTES);
    expect(attachmentContentByteCeiling('application/pdf')).toBe(MAX_PDF_CONTENT_BYTES);
  });

  it('extracts a real package through the shared entry point, normalized like every other format', async () => {
    const result = await extractAttachmentContent({
      mimeType: DOCX_MIME_TYPE,
      bytes: buildCanonicalDocx(),
    });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    // The text is the document's own, and it went through the SAME normalizer: the phrase from the last cell of the
    // last table is present, and so is the paragraph at the top of the letter.
    expect(result.text).toContain(DOCX_SENTINELS.LAST_TABLE_CELL);
    expect(result.text).toContain(DOCX_SENTINELS.BODY);
    // Nothing a reader cannot see is present.
    expect(result.text).not.toContain(DOCX_SENTINELS.HIDDEN_RUN);
    expect(result.text).not.toContain(DOCX_SENTINELS.DELETED_REVISION);
    expect(result.text).not.toContain(DOCX_SENTINELS.COMMENT);
    expect(result.text).not.toContain(DOCX_SENTINELS.HEADER);
    expect(result.text).not.toContain(DOCX_SENTINELS.EMBEDDED);
  }, 30_000);

  it('keeps the parser vocabulary and the operator vocabulary in step, exhaustively', () => {
    const reasons = Object.values(ATTACHMENT_CONTENT_SKIP_REASONS) as readonly string[];

    for (const failure of Object.values(DOCX_EXTRACTION_FAILURES)) {
      const reason = DOCX_FAILURE_SKIP_REASONS[failure];

      expect(typeof reason).toBe('string');
      expect(reasons).toContain(reason);
    }
  });

  it('never reports a DOCX refusal as success, whatever the code', async () => {
    // A legacy `.doc`: the one shape the phase can detect without opening anything, and the one whose reason must be
    // the operator's own vocabulary rather than a new string.
    const legacy = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(256),
    ]);

    expect(await extractAttachmentContent({ mimeType: DOCX_MIME_TYPE, bytes: legacy })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.encrypted_or_password_protected,
    });
  });

  it('treats a file-level DOCX refusal as DEFINITIVE and an attempt-level one as TRANSIENT', () => {
    for (const reason of [
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_macro_enabled,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_encrypted,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_package_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_entry_rejected,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_unsupported_feature,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_part_missing,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_content_type_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_xml_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_no_text,
    ]) {
      expect(isDefinitiveExtractionFailure(reason)).toBe(true);
    }

    for (const reason of [
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_parser_timeout,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_parser_resource_limit,
      ATTACHMENT_CONTENT_SKIP_REASONS.docx_parser_internal_error,
    ]) {
      expect(isDefinitiveExtractionFailure(reason)).toBe(false);
    }
  });

  it('refuses a DOCX the route labelled as text, instead of indexing its container', async () => {
    const result = await extractAttachmentContent({
      mimeType: 'text/plain',
      bytes: buildCanonicalDocx(),
      fileName: 'mislabeled.txt',
    });

    expect(result.extracted).toBe(false);
  }, 30_000);
});

describe('attachment-text-extraction — the XLSX family at the shared entry point', () => {
  it('applies the XLSX ceiling by declared type, through the same one function', () => {
    expect(attachmentContentByteCeiling(XLSX_MIME_TYPE)).toBe(MAX_XLSX_CONTENT_BYTES);
    expect(attachmentContentByteCeiling(` ${XLSX_MIME_TYPE.toUpperCase()} `)).toBe(
      MAX_XLSX_CONTENT_BYTES
    );

    // The other three families are untouched by this phase, which is asserted here rather than assumed.
    expect(attachmentContentByteCeiling('text/plain')).toBe(MAX_ATTACHMENT_CONTENT_BYTES);
    expect(attachmentContentByteCeiling('application/pdf')).toBe(MAX_PDF_CONTENT_BYTES);
    expect(
      attachmentContentByteCeiling(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      )
    ).toBe(MAX_DOCX_CONTENT_BYTES);
  });

  it('extracts a real workbook through the shared entry point, normalized like every other format', async () => {
    const result = await extractAttachmentContent({
      mimeType: XLSX_MIME_TYPE,
      bytes: buildCanonicalXlsx(),
    });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    // The text is the workbook's own, and it went through the SAME normalizer: the phrase from the first sheet and the
    // token from the LAST visible sheet are both present.
    expect(result.text).toContain(XLSX_SENTINELS.SHARED_FIRST);
    expect(result.text).toContain(XLSX_SENTINELS.LAST_CELL);
    // Nothing a reader is not shown is present: no hidden tab, no chart part, no phonetic hint.
    expect(result.text).not.toContain(XLSX_SENTINELS.HIDDEN_SHEET);
    expect(result.text).not.toContain(XLSX_SENTINELS.CHART_SHEET);
    expect(result.text).not.toContain(XLSX_SENTINELS.PHONETIC);
  }, 30_000);

  it('keeps the parser vocabulary and the operator vocabulary in step, exhaustively', () => {
    const reasons = Object.values(ATTACHMENT_CONTENT_SKIP_REASONS) as readonly string[];

    for (const failure of Object.values(XLSX_EXTRACTION_FAILURES)) {
      const reason = XLSX_FAILURE_SKIP_REASONS[failure];

      expect(typeof reason).toBe('string');
      expect(reasons).toContain(reason);
    }
  });

  it('collapses the structural capacities onto ONE reason and the text ceiling onto the shared one', () => {
    for (const failure of [
      XLSX_EXTRACTION_FAILURES.xlsx_worksheet_limit_exceeded,
      XLSX_EXTRACTION_FAILURES.xlsx_cell_limit_exceeded,
      XLSX_EXTRACTION_FAILURES.xlsx_cell_text_limit_exceeded,
      XLSX_EXTRACTION_FAILURES.xlsx_shared_string_limit_exceeded,
      XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded,
    ]) {
      expect(XLSX_FAILURE_SKIP_REASONS[failure]).toBe(
        ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded
      );
    }

    expect(XLSX_FAILURE_SKIP_REASONS[XLSX_EXTRACTION_FAILURES.xlsx_text_limit_exceeded]).toBe(
      ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded
    );
    expect(XLSX_FAILURE_SKIP_REASONS[XLSX_EXTRACTION_FAILURES.xlsx_size_limit_exceeded]).toBe(
      ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded
    );
    expect(XLSX_FAILURE_SKIP_REASONS[XLSX_EXTRACTION_FAILURES.xlsx_signature_missing]).toBe(
      ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature
    );
    expect(XLSX_FAILURE_SKIP_REASONS[XLSX_EXTRACTION_FAILURES.xlsx_type_conflict]).toBe(
      ATTACHMENT_CONTENT_SKIP_REASONS.mime_mismatch
    );
  });

  it('never reports a spreadsheet refusal as success, whatever the code', async () => {
    // A legacy `.xls`: the one shape the phase can detect without opening anything, and the one whose reason must be the
    // operator's own vocabulary rather than a new string.
    const legacy = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(256),
    ]);

    expect(await extractAttachmentContent({ mimeType: XLSX_MIME_TYPE, bytes: legacy })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.encrypted_or_password_protected,
    });
  });

  it('treats a file-level XLSX refusal as DEFINITIVE and an attempt-level one as TRANSIENT', () => {
    for (const reason of [
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_macro_enabled,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_encrypted,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_package_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_entry_rejected,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_unsupported_feature,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_part_missing,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_content_type_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_relationship_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_external_relationship,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_xml_invalid,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_no_text,
    ]) {
      expect(isDefinitiveExtractionFailure(reason)).toBe(true);
    }

    for (const reason of [
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_parser_timeout,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_parser_resource_limit,
      ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_parser_internal_error,
    ]) {
      expect(isDefinitiveExtractionFailure(reason)).toBe(false);
    }
  });
});
