import {
  ATTACHMENT_CONTENT_SKIP_REASONS,
  MAX_ATTACHMENT_CONTENT_BYTES,
  MAX_ATTACHMENT_CONTENT_CHARS,
  SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES,
  UTF16BE_BOM,
  UTF16LE_BOM,
  UTF8_BOM,
  attachmentContentEligibility,
  decodeAttachmentBytes,
  extractAttachmentContent,
  looksLikeBinary,
  normalizeExtractedAttachmentText,
} from './attachment-text-extraction';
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
  it('accepts exactly the two types this phase reads, and they are the route’s own strings', () => {
    expect([...SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES].sort()).toEqual(['text/csv', 'text/plain']);
  });

  it('refuses every other accepted upload type by NAME, without looking at the bytes', () => {
    // Every remaining member of the route's allowlist: images, an archive, a PDF, the two Office container
    // formats and the legacy binary one. None is extractable here, and each must say so.
    for (const mimeType of [
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'application/pdf',
      'application/zip',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ]) {
      expect(attachmentContentEligibility({ mimeType, size: 100 })).toEqual({
        eligible: false,
        reason: ATTACHMENT_CONTENT_SKIP_REASONS.unsupported_format,
      });
    }
  });

  it('is case- and space-insensitive about the type, because the header is client text', () => {
    expect(attachmentContentEligibility({ mimeType: ' TEXT/Plain ', size: 10 })).toEqual({
      eligible: true,
      mimeType: 'text/plain',
    });
  });

  it('refuses a PARAMETERISED type rather than guessing what it means', () => {
    // `text/plain; charset=utf-8` is legal and common. It is refused because the stored column holds the raw
    // header, this phase does not own that contract, and inferring a charset from it would be exactly the
    // assumption the decoder exists to avoid. The bytes themselves still decide the encoding.
    expect(
      attachmentContentEligibility({ mimeType: 'text/plain; charset=utf-8', size: 10 })
    ).toEqual({ eligible: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.unsupported_format });
  });

  it('refuses a declared size over the byte ceiling, and treats an unknown size as eligible', () => {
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

  it('judges the MEASURED byte count when the extractor actually runs, not the declared one', () => {
    const oversized = Buffer.alloc(MAX_ATTACHMENT_CONTENT_BYTES + 1, 0x61);

    expect(extractAttachmentContent({ mimeType: 'text/plain', bytes: oversized })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded,
    });
  });
});
describe('attachment-text-extraction — decoding, and the four checks in order', () => {
  it('decodes UTF-8 Persian with ZWNJ, Persian digits and a Latin token INTACT', () => {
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

  it('keeps Arabic and Persian orthographic variants distinct: the QUERY path is what equates them', () => {
    // Arabic yeh (ي) vs Persian yeh (ی), Arabic kaf (ك) vs Persian kaf (ک). Both spellings survive extraction
    // unchanged, because the normalizer equates them — on one side only.
    const mixed = 'كتاب عربي / کتاب فارسی';
    const result = decodeAttachmentBytes(Buffer.from(mixed, 'utf8'));

    expect('text' in result).toBe(true);
    if (!('text' in result)) return;

    expect(result.text).toContain('كتاب');
    expect(result.text).toContain('کتاب');
  });

  it('strips a UTF-8 byte-order mark and honours a UTF-16 one, in both byte orders', () => {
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

  it('refuses a payload wearing a text label, and calls it invalid_signature', () => {
    // The classic shape: an ASCII magic header followed by NUL bytes. The upload route accepted it as
    // `text/plain` because the client said so.
    const payload = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64, 0x00)]);

    expect(looksLikeBinary(payload)).toBe(true);
    expect(extractAttachmentContent({ mimeType: 'text/plain', bytes: payload })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
    });
  });

  it('refuses a control-heavy payload that contains no NUL at all', () => {
    const controlHeavy = Buffer.from([0x47, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x0e]);

    expect(looksLikeBinary(controlHeavy)).toBe(true);
    expect(decodeAttachmentBytes(controlHeavy)).toEqual({
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
    });
  });

  it('refuses bytes that are neither UTF-8 nor UTF-16, and never indexes replacement characters', () => {
    // 0xFF is not a legal UTF-8 lead byte, and a cp1256 Persian export is full of such bytes. Decoding it "best
    // effort" would put mojibake into the index; refusing is the honest answer.
    const cp1256 = Buffer.from([0x2f, 0xed, 0xe1, 0xed, 0x20, 0xff]);

    expect(looksLikeBinary(cp1256)).toBe(false);
    expect(decodeAttachmentBytes(cp1256)).toEqual({
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.malformed_document,
    });
  });

  it('treats a truncated multi-byte sequence as malformed rather than as a shorter document', () => {
    const full = Buffer.from('نامه', 'utf8');
    const truncated = full.subarray(0, full.length - 1);

    expect(decodeAttachmentBytes(truncated)).toEqual({
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.malformed_document,
    });
  });

  it('treats an empty buffer as an EMPTY DOCUMENT, which is a state and not a failure', () => {
    expect(decodeAttachmentBytes(Buffer.alloc(0))).toEqual({ text: '' });
    expect(extractAttachmentContent({ mimeType: 'text/plain', bytes: Buffer.alloc(0) })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.empty_document,
    });
  });
});
describe('attachment-text-extraction — structure, meaning and the limits', () => {
  it('keeps line boundaries: paragraphs and CSV rows never run together', () => {
    const text = normalizeExtractedAttachmentText('بند یک\r\nبند دو\n\nبند سه');

    expect(text).toBe('بند یک\nبند دو\nبند سه');
  });

  it('reads a CSV as its own cells and rows, with no delimiter interpretation and no formula evaluation', () => {
    // The delimiters ARE the document's own data. Nothing here evaluates `=SUM(...)`, parses quotes or infers a
    // schema: the file is text, the cells are separated by commas, and the search normalizer turns punctuation
    // into token boundaries — so `حمل` is findable inside the third cell without this module pretending to be a
    // spreadsheet reader.
    const csv = 'کد,شرح,مبلغ\n۱,کرایه حمل,۲۵۰۰۰۰\n۲,تجهیزات آزمایشگاه,۹۰۰۰۰۰\n';
    const result = extractAttachmentContent({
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

  it('collapses non-breaking whitespace and DROPS control characters and BOMs', () => {
    const messy = `الف\u00a0\u00a0\u2009ب\u0007\u0000ج\uFEFFد`;

    // The runs of non-breaking space become ONE space; the control characters and the BOM are removed rather
    // than turned into spaces, which is the same rule `letter-attachment-name.ts` applies to a file name — a
    // control character is not a word boundary, it is not part of the text at all.
    expect(normalizeExtractedAttachmentText(messy)).toBe('الف بجد');
  });

  it('is DETERMINISTIC: the same bytes yield byte-identical text on every call', () => {
    const bytes = Buffer.from(`${PERSIAN_SENTENCE}\n${PERSIAN_SENTENCE}`, 'utf8');
    const first = extractAttachmentContent({ mimeType: 'text/plain', bytes });
    const second = extractAttachmentContent({ mimeType: 'text/plain', bytes });

    expect(second).toEqual(first);
  });

  it('proves COMPLETE COVERAGE: the phrase in the LAST line is inside the planned passage set', () => {
    const last = 'بند پایانی درباره تجهیزات آزمایشگاه مرکزی';
    const text = Array.from({ length: 300 }, (_, index) => `ردیف ${index + 1} صورتجلسه`).join('\n');
    const result = extractAttachmentContent({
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

  it('refuses a document over the CHARACTER ceiling instead of truncating it and claiming success', () => {
    const tooLong = Buffer.from('ا'.repeat(MAX_ATTACHMENT_CONTENT_CHARS + 1), 'utf8');
    expect(tooLong.length).toBeLessThanOrEqual(MAX_ATTACHMENT_CONTENT_BYTES);

    expect(extractAttachmentContent({ mimeType: 'text/plain', bytes: tooLong })).toEqual({
      extracted: false,
      reason: ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded,
    });
  });

  it('accepts a document exactly at the character ceiling', () => {
    const exact = Buffer.from('ا'.repeat(MAX_ATTACHMENT_CONTENT_CHARS), 'utf8');
    const result = extractAttachmentContent({ mimeType: 'text/plain', bytes: exact });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;
    expect(result.text.length).toBe(MAX_ATTACHMENT_CONTENT_CHARS);
  });

  it('pins the three bounds together, so a drift between them is a test failure', () => {
    // The character ceiling is what the passage ceiling can actually hold. If one moves without the other, a
    // document that passes extraction could still need more windows than the family can name — and the claim
    // of complete coverage would be false in a way nothing else would catch.
    expect(MAX_ATTACHMENT_CONTENT_CHARS).toBe(
      MAX_ATTACHMENT_CONTENT_CHUNKS * LETTER_SEARCH_CHUNK_CHARS
    );
  });

  it('decodes the largest document it accepts fast enough to run inside a request', () => {
    // The measurement the design rests on: a full-ceiling decode is milliseconds, not seconds, which is what
    // makes a bounded post-commit extraction defensible on the upload path. The bound asserted here is
    // deliberately loose (CI machines vary); the measured value is recorded in the phase report.
    const bytes = Buffer.from('ا'.repeat(MAX_ATTACHMENT_CONTENT_CHARS), 'utf8');

    const started = process.hrtime.bigint();
    const result = extractAttachmentContent({ mimeType: 'text/plain', bytes });
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

    expect(result.extracted).toBe(true);
    expect(elapsedMs).toBeLessThan(250);
  });
});
