/**
 * PHASE SEARCH-CORRESPONDENCE-6: THE DOCX EXTRACTION ENTRY POINT, THROUGH ITS REAL WORKER.
 *
 * WHAT THESE SPECS PROVE. That a `.docx` this repository is handed becomes text in the SAME shape the PDF and TEXT
 * families produce — and that the transformation happens in a separate, killable thread, because every case below goes
 * through `new Worker` exactly as production does. Nothing here calls the readers directly: if the isolation boundary
 * broke, these specs would fail, which is the point of testing at this level rather than at the one below it.
 *
 * THE NEGATIVE CASES ARE THE ONES THAT MATTER. A hidden run, a tracked deletion, a comment, a header, a footnote, a text
 * box and an embedded object all exist in the fixture WITH their text, and every one of them must be absent from what
 * the pipeline returns. The last cell of the last table must be present — and it must be present in the LAST line,
 * because "we indexed a prefix" is exactly the failure this phase exists to prevent.
 */
import {
  DOCX_SENTINELS,
  buildCanonicalDocx,
  expectedCanonicalText,
  wmlHiddenRun,
  wmlParagraph,
} from '../../../test/docx-fixtures';
import {
  DOCX_EXTRACTION_FAILURES,
  DOCX_EXTRACTION_LIMITS,
  DOCX_MAX_PASSAGES,
  DOCX_MIME_TYPE,
  DOCX_PACKAGE_LIMITS,
  MAX_DOCX_CONTENT_BYTES,
  isDocxExtractionFailure,
} from './docx-extraction-contract';
import { hasOleSignature, hasZipSignature, extractDocxText } from './docx-text-extraction';
import {
  MAX_ATTACHMENT_CONTENT_BYTES,
  MAX_ATTACHMENT_CONTENT_CHARS,
} from './attachment-text-extraction';
import { MAX_PDF_CONTENT_BYTES } from './pdf-text-extraction';
import { LETTER_SEARCH_CHUNK_CHARS } from './letter-body-text';

/** A request that will be accepted, with the canonical document's bytes. */
function requestFor(
  bytes: Buffer,
  overrides: Partial<{ mimeType: string; budgetMs: number }> = {}
) {
  return {
    bytes,
    mimeType: overrides.mimeType ?? DOCX_MIME_TYPE,
    budgetMs: overrides.budgetMs,
  };
}

describe('the DOCX contract', () => {
  it('restates the shared character ceiling rather than inventing one', () => {
    expect(DOCX_EXTRACTION_LIMITS.MAX_TEXT_CHARS).toBe(MAX_ATTACHMENT_CONTENT_CHARS);
  });

  it('keeps its byte ceiling between the PDF one and the storage read bound', () => {
    expect(MAX_DOCX_CONTENT_BYTES).toBeGreaterThan(MAX_PDF_CONTENT_BYTES);
    expect(MAX_DOCX_CONTENT_BYTES).toBeGreaterThan(MAX_ATTACHMENT_CONTENT_BYTES);
    // `MAX_OBJECT_READ_BYTES` is 4 MiB; a ceiling that reached it would make this phase the reason a process held an
    // object the storage contract forbids.
    expect(MAX_DOCX_CONTENT_BYTES).toBeLessThan(4 * 1024 * 1024);
  });

  it('covers the character ceiling with its passage ceiling', () => {
    expect(DOCX_MAX_PASSAGES * LETTER_SEARCH_CHUNK_CHARS).toBeGreaterThanOrEqual(
      DOCX_EXTRACTION_LIMITS.MAX_TEXT_CHARS
    );
  });

  it('declares enough entries for a real letter and few enough to refuse an expansion', () => {
    expect(DOCX_PACKAGE_LIMITS.MAX_ENTRIES).toBeGreaterThan(32);
    expect(DOCX_PACKAGE_LIMITS.MAX_ENTRIES).toBeLessThan(4096);
  });

  it('has a closed failure vocabulary that the guard agrees with', () => {
    const codes = Object.values(DOCX_EXTRACTION_FAILURES);

    expect(new Set(codes).size).toBe(codes.length);

    for (const code of codes) {
      expect(isDocxExtractionFailure(code)).toBe(true);
    }

    expect(isDocxExtractionFailure('docx_something_else')).toBe(false);
    expect(isDocxExtractionFailure(null)).toBe(false);
  });
});

describe('extractDocxText', () => {
  it('extracts the canonical document through the real worker', async () => {
    const result = await extractDocxText(requestFor(buildCanonicalDocx()));

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    expect(result.text).toBe(expectedCanonicalText());
    expect(result.paragraphCount).toBe(16);
    expect(result.tableCount).toBe(3);
    expect(result.tableCellCount).toBe(11);
    expect(result.textChars).toBeGreaterThan(0);
  });

  it('returns the phrase from the LAST cell of the LAST table', async () => {
    const result = await extractDocxText(requestFor(buildCanonicalDocx()));

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    expect(result.text).toContain(DOCX_SENTINELS.LAST_TABLE_CELL);
    expect(result.text.split('\n').at(-1)).toContain(DOCX_SENTINELS.LAST_TABLE_CELL);
  });

  it.each([
    ['a hidden run', DOCX_SENTINELS.HIDDEN_RUN],
    ['a whole hidden paragraph', DOCX_SENTINELS.HIDDEN_PARAGRAPH],
    ['a tracked deletion', DOCX_SENTINELS.DELETED_REVISION],
    ['a comment', DOCX_SENTINELS.COMMENT],
    ['a field instruction', DOCX_SENTINELS.FIELD_INSTRUCTION],
    ['a hyperlink target', DOCX_SENTINELS.HYPERLINK_TARGET],
    ['a header', DOCX_SENTINELS.HEADER],
    ['a footnote', DOCX_SENTINELS.FOOTNOTE],
    ['a text box', DOCX_SENTINELS.TEXT_BOX],
    ['an embedded object', DOCX_SENTINELS.EMBEDDED],
  ])('never returns %s', async (_label, token) => {
    const result = await extractDocxText(requestFor(buildCanonicalDocx()));

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    expect(result.text).not.toContain(token);
  });
});
describe('the cheap refusals, which happen before a thread exists', () => {
  it('refuses a stored MIME type that is not the one this phase reads', async () => {
    const result = await extractDocxText(
      requestFor(buildCanonicalDocx(), { mimeType: 'application/pdf' })
    );

    expect(result).toEqual({ extracted: false, failure: 'docx_type_conflict' });
  });

  it('refuses a legacy .doc, and says so rather than calling it a broken ZIP', async () => {
    const ole = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(512),
    ]);

    expect(hasOleSignature(ole)).toBe(true);
    expect(await extractDocxText(requestFor(ole))).toEqual({
      extracted: false,
      failure: 'docx_ole_container',
    });
  });

  it('refuses bytes that are not a package at all', async () => {
    const notAZip = Buffer.from('Dear Sir, this is a letter, not a package.', 'utf8');

    expect(hasZipSignature(notAZip)).toBe(false);
    expect(await extractDocxText(requestFor(notAZip))).toEqual({
      extracted: false,
      failure: 'docx_signature_missing',
    });
  });

  it('refuses an object above the byte ceiling, measured on the object', async () => {
    const oversized = Buffer.alloc(MAX_DOCX_CONTENT_BYTES + 1);

    expect(await extractDocxText(requestFor(oversized))).toEqual({
      extracted: false,
      failure: 'docx_size_limit_exceeded',
    });
  });
});

describe('the bounded thread', () => {
  it('terminates the worker when the budget expires, and reports the timeout', async () => {
    const result = await extractDocxText(requestFor(buildCanonicalDocx(), { budgetMs: 1 }));

    expect(result).toEqual({ extracted: false, failure: 'docx_parser_timeout' });
  }, 20_000);

  it('still works after a terminated parse, because the thread was really gone', async () => {
    await extractDocxText(requestFor(buildCanonicalDocx(), { budgetMs: 1 }));

    const after = await extractDocxText(requestFor(buildCanonicalDocx()));

    expect(after.extracted).toBe(true);
  }, 30_000);

  it('reports a macro-enabled package as a policy refusal', async () => {
    const withMacro = buildCanonicalDocx({
      extraParts: [{ name: 'word/vbaProject.bin', data: Buffer.from('macro', 'utf8') }],
    });

    expect(await extractDocxText(requestFor(withMacro))).toEqual({
      extracted: false,
      failure: 'docx_macro_enabled',
    });
  });

  it('reports a document whose every paragraph is hidden as having no text', async () => {
    const hiddenOnly = buildCanonicalDocx({
      body: wmlParagraph(wmlHiddenRun('nothing a reader sees')),
    });

    expect(await extractDocxText(requestFor(hiddenOnly))).toEqual({
      extracted: false,
      failure: 'docx_no_text',
    });
  });

  it('never returns a partial document alongside a failure', async () => {
    const result = await extractDocxText(
      requestFor(buildCanonicalDocx({ body: wmlParagraph(wmlHiddenRun('nothing')) }))
    );

    expect(result.extracted).toBe(false);
    expect(Object.keys(result).sort()).toEqual(['extracted', 'failure']);
  });

  it('is deterministic across two runs of the same bytes', async () => {
    const bytes = buildCanonicalDocx();
    const first = await extractDocxText(requestFor(bytes));
    const second = await extractDocxText(requestFor(bytes));

    expect(first).toEqual(second);
  }, 30_000);
});
