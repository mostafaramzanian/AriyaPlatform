/**
 * PHASE SEARCH-CORRESPONDENCE-8: THE XLSX CONTRACT, THE READER, AND THE REAL WORKER.
 *
 * WHAT THESE SPECS PROVE. That a `.xlsx` this repository is handed becomes text in the SAME shape the PDF, TEXT and DOCX
 * families produce — deterministically, with every declared ceiling enforced as a REFUSAL rather than a truncation — and
 * that the transformation happens in a separate, killable thread when it goes through the entry point, because those
 * cases call `new Worker` exactly as production does.
 *
 * TWO LEVELS, ON PURPOSE. The contract and the reader are asserted DIRECTLY (they are pure functions of the bytes, and a
 * failure there should name the reader rather than a thread), while the entry point is asserted through the worker, where
 * a broken isolation boundary would show up. The DOCX phase made the same split for the same reason.
 *
 * THE NEGATIVE CASES ARE THE ONES THAT MATTER. A hidden sheet, a chart part and a phonetic hint all exist in the fixture
 * WITH their text, and every one of them must be absent from what the pipeline returns. The last cell of the last visible
 * sheet must be present — and it must be the LAST line, because "we indexed a prefix of the workbook" is exactly the
 * failure this phase exists to prevent.
 */
import {
  CANONICAL_CELL_COUNT,
  MACRO_ENABLED_MAIN_CONTENT_TYPE,
  SHARED_STRINGS_RELATIONSHIP,
  WORKSHEET_RELATIONSHIP,
  WORKBOOK_PART,
  WORKBOOK_RELATIONSHIPS_PART,
  SHEET_ONE_PART,
  XLSX_PERSIAN_TEXT,
  XLSX_SENTINELS,
  buildCanonicalSheetList,
  buildCanonicalXlsx,
  buildContentTypesXml,
  buildRelationshipsXml,
  buildWorkbookXml,
  expectedCanonicalXlsxText,
  inlineCell,
  rowXml,
  worksheetXml,
} from '../../../test/xlsx-fixtures';
import {
  MAX_XLSX_CONTENT_BYTES,
  XLSX_EXTRACTION_FAILURES,
  XLSX_EXTRACTION_LIMITS,
  XLSX_MAX_PASSAGES,
  XLSX_MIME_TYPE,
  XLSX_PACKAGE_LIMITS,
  isXlsxExtractionFailure,
  isXlsxMimeType,
} from './xlsx-extraction-contract';
import {
  extractXlsxWorkbookText,
  readXlsxWorkbook,
  standardXlsxReaderLimits,
} from './xlsx-ooxml-workbook';
import type { XlsxReaderLimits } from './xlsx-ooxml-workbook';
import { extractXlsxText } from './xlsx-text-extraction';
import {
  MAX_ATTACHMENT_CONTENT_BYTES,
  MAX_ATTACHMENT_CONTENT_CHARS,
} from './attachment-text-extraction';
import { MAX_PDF_CONTENT_BYTES } from './pdf-text-extraction';
import { LETTER_SEARCH_CHUNK_CHARS } from './letter-body-text';

/** A reader call with one or more declared bounds tightened, for the ceiling cases. */
function limitsWith(overrides: Partial<XlsxReaderLimits>): XlsxReaderLimits {
  return standardXlsxReaderLimits(overrides);
}

/** The text of a workbook this reader accepted, asserted as such. */
function textOf(bytes: Buffer, limits: XlsxReaderLimits = standardXlsxReaderLimits()): string {
  const result = extractXlsxWorkbookText(bytes, limits);

  expect(result.extracted).toBe(true);
  if (!result.extracted) throw new Error(`expected text, got ${result.failure}`);

  return result.text;
}

/** The failure code of a workbook this reader refused, asserted as such. */
function failureOf(bytes: Buffer, limits: XlsxReaderLimits = standardXlsxReaderLimits()): string {
  const result = extractXlsxWorkbookText(bytes, limits);

  expect(result.extracted).toBe(false);
  if (result.extracted) throw new Error('expected a refusal, got text');

  return result.failure;
}

describe('the XLSX contract', () => {
  it('restates the shared character ceiling rather than inventing one', () => {
    expect(XLSX_EXTRACTION_LIMITS.MAX_TEXT_CHARS).toBe(MAX_ATTACHMENT_CONTENT_CHARS);
  });

  it('keeps its byte ceiling between the text one and the storage read bound', () => {
    expect(MAX_XLSX_CONTENT_BYTES).toBeGreaterThan(MAX_ATTACHMENT_CONTENT_BYTES);
    expect(MAX_XLSX_CONTENT_BYTES).toBeGreaterThanOrEqual(MAX_PDF_CONTENT_BYTES);
    // `MAX_OBJECT_READ_BYTES` is 4 MiB; a ceiling that reached it would make this phase the reason a process held an
    // object the storage contract forbids.
    expect(MAX_XLSX_CONTENT_BYTES).toBeLessThan(4 * 1024 * 1024);
  });

  it('covers the character ceiling with its passage ceiling', () => {
    expect(XLSX_MAX_PASSAGES * LETTER_SEARCH_CHUNK_CHARS).toBeGreaterThanOrEqual(
      XLSX_EXTRACTION_LIMITS.MAX_TEXT_CHARS
    );
  });

  it('declares enough entries for a real workbook and few enough to refuse an expansion', () => {
    expect(XLSX_PACKAGE_LIMITS.MAX_ENTRIES).toBeGreaterThan(32);
    expect(XLSX_PACKAGE_LIMITS.MAX_ENTRIES).toBeLessThan(4096);
    // The aggregate budget must be able to hold the worksheets a real workbook has, or the entry ceiling would be the
    // only limit that ever fired.
    expect(XLSX_PACKAGE_LIMITS.MAX_INFLATED_BYTES).toBeGreaterThan(
      XLSX_PACKAGE_LIMITS.MAX_ENTRY_UNCOMPRESSED_BYTES
    );
  });

  it('has a closed failure vocabulary that the guard agrees with', () => {
    const codes = Object.values(XLSX_EXTRACTION_FAILURES);

    expect(new Set(codes).size).toBe(codes.length);

    for (const code of codes) {
      expect(isXlsxExtractionFailure(code)).toBe(true);
    }

    expect(isXlsxExtractionFailure('xlsx_something_else')).toBe(false);
    expect(isXlsxExtractionFailure('docx_no_text')).toBe(false);
    expect(isXlsxExtractionFailure(null)).toBe(false);
  });

  it('recognises its own MIME type and nothing else', () => {
    expect(isXlsxMimeType(XLSX_MIME_TYPE)).toBe(true);
    expect(isXlsxMimeType(`  ${XLSX_MIME_TYPE.toUpperCase()}  `)).toBe(true);
    expect(isXlsxMimeType('application/vnd.ms-excel')).toBe(false);
    expect(isXlsxMimeType(MACRO_ENABLED_MAIN_CONTENT_TYPE)).toBe(false);
    expect(isXlsxMimeType(null)).toBe(false);
  });
});

describe('the XLSX reader', () => {
  it('reads the canonical workbook into the exact expected text, in workbook order', () => {
    expect(textOf(buildCanonicalXlsx())).toBe(expectedCanonicalXlsxText());
  });

  it('counts what it read and what it skipped, as counts only', () => {
    const result = readXlsxWorkbook(buildCanonicalXlsx());

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.workbook.worksheets).toHaveLength(2);
    expect(result.workbook.cellsRead).toBe(CANONICAL_CELL_COUNT);
    expect(result.workbook.sharedStringsRead).toBe(7);
    // The hidden tab is counted rather than silently forgotten, which is what makes the policy auditable.
    expect(result.workbook.skippedHiddenSheets).toBe(1);
    expect(result.workbook.skippedOtherSheets).toBe(0);
  });

  it('is DETERMINISTIC: the same bytes yield byte-identical text on every call', () => {
    const bytes = buildCanonicalXlsx();

    expect(textOf(bytes)).toBe(textOf(bytes));
  });

  it('keeps Persian text, the ZWNJ and Persian digits INTACT', () => {
    const text = textOf(buildCanonicalXlsx());

    expect(text).toContain(XLSX_PERSIAN_TEXT);
    expect(text).toContain('\u200c');
    expect(text).toContain('۱۴۰۲');
  });

  it('concatenates runs and DROPS the phonetic hint rather than indexing it', () => {
    const text = textOf(buildCanonicalXlsx());

    expect(text).toContain('قرارداد شماره ۱۴۰۲');
    expect(text).toContain('یادداشت');
    expect(text).not.toContain(XLSX_SENTINELS.PHONETIC);
  });

  it('excludes the hidden sheet and the chart part, though both carry text', () => {
    const text = textOf(buildCanonicalXlsx());

    expect(text).not.toContain(XLSX_SENTINELS.HIDDEN_SHEET);
    expect(text).not.toContain(XLSX_SENTINELS.CHART_SHEET);
    // The decisive positive sits at the END of the workbook, so "a prefix was indexed" fails here.
    expect(text.split('\n').at(-1)).toBe(XLSX_SENTINELS.LAST_CELL);
  });

  it('reads an error cell as NO TEXT while keeping its column', () => {
    const text = textOf(buildCanonicalXlsx());

    expect(text).not.toContain('#REF!');
    expect(text).toContain(`${XLSX_SENTINELS.SHARED_FIRST} |  | ${XLSX_SENTINELS.FORMULA_RESULT}`);
  });

  it('preserves the STORED lexical value of a number, with no locale and no reformatting', () => {
    const text = textOf(buildCanonicalXlsx());

    expect(text).toContain('1402 | ');
    expect(text).toContain('250000');
    expect(text).toContain('1402.15');
    // A serial number stays a number: this phase never converts one to a date in the reader's own locale.
    expect(text).not.toContain('1402/01');
  });

  it('refuses a cell type it does not recognise instead of guessing at it', () => {
    const bytes = buildCanonicalXlsx({
      worksheetParts: [
        {
          name: SHEET_ONE_PART,
          data: Buffer.from(
            worksheetXml([`<row r="1"><c r="A1" t="zz"><v>x</v></c></row>`]),
            'utf8'
          ),
        },
      ],
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_unsupported_feature);
  });

  it('refuses a shared-string index that is not a plain integer, or is beyond the table', () => {
    const notAnInteger = buildCanonicalXlsx({
      worksheetParts: [
        {
          name: SHEET_ONE_PART,
          data: Buffer.from(
            worksheetXml([`<row r="1"><c r="A1" t="s"><v>1.5</v></c></row>`]),
            'utf8'
          ),
        },
      ],
    });

    const beyondTheTable = buildCanonicalXlsx({
      worksheetParts: [
        {
          name: SHEET_ONE_PART,
          data: Buffer.from(
            worksheetXml([`<row r="1"><c r="A1" t="s"><v>99</v></c></row>`]),
            'utf8'
          ),
        },
      ],
    });

    expect(failureOf(notAnInteger)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid);
    expect(failureOf(beyondTheTable)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid);
  });

  it('refuses a cell that is not inside a row, rather than dropping its text', () => {
    const bytes = buildCanonicalXlsx({
      worksheetParts: [
        {
          name: SHEET_ONE_PART,
          data: Buffer.from(
            worksheetXml([`<c r="A1" t="inlineStr"><is><t>x</t></is></c>`]),
            'utf8'
          ),
        },
      ],
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid);
  });

  it('replaces a line break inside a cell, so a value cannot forge a row of its own', () => {
    const bytes = buildCanonicalXlsx({
      worksheetParts: [
        {
          name: SHEET_ONE_PART,
          data: Buffer.from(
            worksheetXml([rowXml(1, [inlineCell('A1', 'first line\nsecond line')])]),
            'utf8'
          ),
        },
        {
          name: 'xl/worksheets/sheet2.xml',
          data: Buffer.from(worksheetXml([]), 'utf8'),
        },
        {
          name: 'xl/worksheets/sheet3.xml',
          data: Buffer.from(worksheetXml([]), 'utf8'),
        },
      ],
    });

    const text = textOf(bytes);

    expect(text.split('\n')).toEqual(['نامه‌ها', 'first line second line']);
  });

  it('reports a workbook whose every sheet is hidden as having no text at all', () => {
    const bytes = buildCanonicalXlsx({
      workbookXml: buildWorkbookXml([
        { name: 'پنهان', sheetId: 1, relationshipId: 'rId1', state: 'veryHidden' },
      ]),
    });

    const result = readXlsxWorkbook(bytes);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.workbook.worksheets).toHaveLength(0);
    expect(result.workbook.skippedHiddenSheets).toBe(1);
    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_no_text);
  });
});

describe('the XLSX bounds, each refused as a CODE and never as a truncation', () => {
  it('refuses a workbook with more cells than the ceiling', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxCells: 10 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_cell_limit_exceeded
    );
  });

  it('refuses more visible worksheets than the ceiling', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxWorksheets: 1 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_worksheet_limit_exceeded
    );
  });

  it('refuses more shared strings than the ceiling', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxSharedStrings: 3 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_shared_string_limit_exceeded
    );
  });

  it('refuses one cell longer than the ceiling', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxCellTextChars: 5 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_cell_text_limit_exceeded
    );
  });

  it('refuses text longer than the character ceiling instead of truncating it', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxTextChars: 20 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_text_limit_exceeded
    );
  });

  it('refuses a package whose aggregate inflated budget is spent', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxInflatedBytes: 200 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_limit_exceeded
    );
  });

  it('refuses more package entries than the ceiling', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxEntries: 4 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_limit_exceeded
    );
  });

  it('refuses an entry above the per-part ceiling', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxEntryUncompressedBytes: 64 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_entry_rejected
    );
  });

  it('refuses a part with more elements than the ceiling, as a SHAPE rather than a size', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxXmlElements: 5 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded
    );
  });

  it('refuses a part nested deeper than the ceiling', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxXmlDepth: 3 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded
    );
  });

  it('refuses an object above the byte ceiling, measured on the object', () => {
    expect(failureOf(buildCanonicalXlsx(), limitsWith({ maxPackageBytes: 100 }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_size_limit_exceeded
    );
  });
});

describe('the XLSX package policy', () => {
  it('refuses an OLE container BY NAME, not as a broken ZIP', () => {
    const ole = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(128),
    ]);

    expect(failureOf(ole)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_ole_container);
  });

  it('refuses bytes that carry no ZIP signature at all', () => {
    const xml = Buffer.from('<?xml version="1.0"?><workbook/>', 'utf8');

    expect(failureOf(xml)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_signature_missing);
  });

  it('refuses a truncated container', () => {
    expect(failureOf(buildCanonicalXlsx().subarray(0, 128))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_package_invalid
    );
  });

  it('refuses an entry named like a traversal, and a duplicated entry name', () => {
    const traversal = buildCanonicalXlsx({ hostileNames: ['../evil.xml'] });
    const duplicateWorkbook = buildCanonicalXlsx({ hostileNames: [WORKBOOK_PART] });
    const duplicateRels = buildCanonicalXlsx({ hostileNames: [WORKBOOK_RELATIONSHIPS_PART] });

    expect(failureOf(traversal)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_entry_rejected);
    expect(failureOf(duplicateWorkbook)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_entry_rejected);
    expect(failureOf(duplicateRels)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_entry_rejected);
  });

  it('refuses a package that carries a VBA project', () => {
    const bytes = buildCanonicalXlsx({
      extraParts: [{ name: 'xl/vbaProject.bin', data: Buffer.from('macro', 'utf8') }],
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_macro_enabled);
  });

  it('refuses a macro-enabled main content type, which is a POLICY refusal', () => {
    const bytes = buildCanonicalXlsx({
      contentTypesXml: buildContentTypesXml({ workbookType: MACRO_ENABLED_MAIN_CONTENT_TYPE }),
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_macro_enabled);
  });

  it('refuses a workbook part declared as something other than a workbook', () => {
    const bytes = buildCanonicalXlsx({
      contentTypesXml: buildContentTypesXml({ workbookType: 'application/xml' }),
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_content_type_invalid);
  });

  it('refuses a worksheet part with no worksheet content type', () => {
    const bytes = buildCanonicalXlsx({
      contentTypesXml: buildContentTypesXml({
        worksheetParts: ['xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml'],
      }),
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_content_type_invalid);
  });

  it('refuses a worksheet part the package does not carry', () => {
    expect(failureOf(buildCanonicalXlsx({ worksheetParts: [] }))).toBe(
      XLSX_EXTRACTION_FAILURES.xlsx_part_missing
    );
  });

  it('refuses a shared-string table it needs and cannot find', () => {
    const bytes = buildCanonicalXlsx({
      contentTypesXml: buildContentTypesXml({ sharedStringsPart: 'xl/missingStrings.xml' }),
      workbookRelationshipsXml: buildRelationshipsXml([
        { id: 'rId1', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet1.xml' },
        { id: 'rId2', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet2.xml' },
        { id: 'rId3', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet3.xml' },
        { id: 'rIdSst', type: SHARED_STRINGS_RELATIONSHIP, target: 'missingStrings.xml' },
      ]),
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_part_missing);
  });

  it('refuses a sheet whose relationship points OUTSIDE the package', () => {
    const bytes = buildCanonicalXlsx({
      workbookRelationshipsXml: buildRelationshipsXml([
        {
          id: 'rId1',
          type: WORKSHEET_RELATIONSHIP,
          target: 'worksheets/sheet1.xml',
          targetMode: 'External',
        },
        { id: 'rId2', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet2.xml' },
        { id: 'rId3', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet3.xml' },
        { id: 'rIdSst', type: SHARED_STRINGS_RELATIONSHIP, target: 'sharedStrings.xml' },
      ]),
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_external_relationship);
  });

  it('refuses a workbook that links an external workbook', () => {
    const bytes = buildCanonicalXlsx({
      workbookXml: buildWorkbookXml(buildCanonicalSheetList(), '<externalReference r:id="rId9"/>'),
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_external_relationship);
  });

  it('refuses a sheet with no name, and one whose r:id names no relationship', () => {
    const nameless = buildCanonicalXlsx({
      workbookXml:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet sheetId="1" r:id="rId1"/></sheets></workbook>',
    });

    const unlinked = buildCanonicalXlsx({
      workbookXml:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Yek" sheetId="1" r:id="rId99"/></sheets></workbook>',
    });

    expect(failureOf(nameless)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid);
    expect(failureOf(unlinked)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid);
  });
});

describe('the XLSX XML policy, inherited from the one hardened engine', () => {
  it('refuses a DTD in a part rather than expanding it', () => {
    const bytes = buildCanonicalXlsx({
      sharedStringsXml:
        '<?xml version="1.0"?><!DOCTYPE sst [<!ENTITY boom "expanded">]>' +
        '<sst><si><t>&boom;</t></si></sst>',
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid);
  });

  it('refuses an undeclared entity reference', () => {
    const bytes = buildCanonicalXlsx({
      sharedStringsXml: '<sst><si><t>&boom;</t></si></sst>',
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid);
  });

  it('refuses a CDATA section rather than dropping the text inside it', () => {
    const bytes = buildCanonicalXlsx({
      sharedStringsXml: '<sst><si><t><![CDATA[hidden]]></t></si></sst>',
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_unsupported_feature);
  });

  it('refuses a malformed part', () => {
    const bytes = buildCanonicalXlsx({
      sharedStringsXml: '<sst><si><t>unclosed</sst>',
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid);
  });

  it('refuses a UTF-16 part rather than decoding it as UTF-8', () => {
    const bytes = buildCanonicalXlsx({
      sharedStringsBytes: Buffer.from('\ufeff<sst><si><t>x</t></si></sst>', 'utf16le'),
    });

    expect(failureOf(bytes)).toBe(XLSX_EXTRACTION_FAILURES.xlsx_unsupported_feature);
  });
});

describe('extractXlsxText — through the real worker', () => {
  it('extracts the canonical workbook through the worker', async () => {
    const result = await extractXlsxText({
      bytes: buildCanonicalXlsx(),
      mimeType: XLSX_MIME_TYPE,
    });

    expect(result.extracted).toBe(true);
    if (!result.extracted) return;

    expect(result.text).toBe(expectedCanonicalXlsxText());
    expect(result.worksheetCount).toBe(2);
    expect(result.cellsRead).toBe(CANONICAL_CELL_COUNT);
    expect(result.sharedStringsRead).toBe(7);
    expect(result.textChars).toBe(result.text.length);
  }, 30_000);

  it('refuses a workbook the route labelled as something else', async () => {
    expect(
      await extractXlsxText({ bytes: buildCanonicalXlsx(), mimeType: 'application/pdf' })
    ).toEqual({ extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_type_conflict });
  });

  it('refuses an object above the byte ceiling, measured on the object', async () => {
    const oversized = Buffer.alloc(MAX_XLSX_CONTENT_BYTES + 1);

    expect(await extractXlsxText({ bytes: oversized, mimeType: XLSX_MIME_TYPE })).toEqual({
      extracted: false,
      failure: XLSX_EXTRACTION_FAILURES.xlsx_size_limit_exceeded,
    });
  });

  it('refuses an OLE container by name, before a thread exists', async () => {
    const ole = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(128),
    ]);

    expect(await extractXlsxText({ bytes: ole, mimeType: XLSX_MIME_TYPE })).toEqual({
      extracted: false,
      failure: XLSX_EXTRACTION_FAILURES.xlsx_ole_container,
    });
  });

  it('terminates the worker when the budget expires, and reports the timeout', async () => {
    const result = await extractXlsxText({
      bytes: buildCanonicalXlsx(),
      mimeType: XLSX_MIME_TYPE,
      budgetMs: 1,
    });

    expect(result).toEqual({
      extracted: false,
      failure: XLSX_EXTRACTION_FAILURES.xlsx_parser_timeout,
    });
  }, 20_000);

  it('still works after a terminated parse, because the thread was really gone', async () => {
    await extractXlsxText({
      bytes: buildCanonicalXlsx(),
      mimeType: XLSX_MIME_TYPE,
      budgetMs: 1,
    });

    const after = await extractXlsxText({
      bytes: buildCanonicalXlsx(),
      mimeType: XLSX_MIME_TYPE,
    });

    expect(after.extracted).toBe(true);
  }, 30_000);

  it('reports a workbook with no readable cell text as xlsx_no_text, never as an empty success', async () => {
    const bytes = buildCanonicalXlsx({
      workbookXml: buildWorkbookXml([
        { name: 'پنهان', sheetId: 1, relationshipId: 'rId1', state: 'hidden' },
      ]),
    });

    expect(await extractXlsxText({ bytes, mimeType: XLSX_MIME_TYPE })).toEqual({
      extracted: false,
      failure: XLSX_EXTRACTION_FAILURES.xlsx_no_text,
    });
  }, 30_000);
});
