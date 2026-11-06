/**
 * PHASE SEARCH-CORRESPONDENCE-8: THE SPREADSHEET FIXTURES.
 *
 * WHY A SECOND FIXTURE FILE RATHER THAN MORE FUNCTIONS IN `docx-fixtures.ts`. The ZIP writer, the CRC and the XML escaper
 * are genuinely format-neutral and are IMPORTED from there rather than copied — a second ZIP writer would be a second
 * thing to keep correct, and the phases would eventually disagree about the same hostile bytes. Everything ABOVE the ZIP
 * is WordprocessingML- or SpreadsheetML-specific, and mixing the two vocabularies in one file is how a fixture grows a
 * helical `w:body` inside a worksheet.
 *
 * THE CORPUS IS SYNTHETIC THROUGHOUT. No confidential correspondence is used anywhere in this file. The tokens below are
 * deliberately improbable single words so that "this cell is searchable" and "this cell is not" are statements about ONE
 * location rather than about a sentence that might appear twice.
 */
import { buildZip, escapeXml } from './docx-fixtures';
import type { DocxPackagePart } from './docx-fixtures';

/** The content type a workbook part declares. */
const MAIN_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';

/** The content type a worksheet part declares. */
const WORKSHEET_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';

/** The content type a shared-string table declares. */
const SHARED_STRINGS_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml';

/** The content type a workbook declares INSTEAD when it carries macros. */
export const MACRO_ENABLED_MAIN_CONTENT_TYPE =
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml';

/** The relationship type that names the workbook part. */
export const OFFICE_DOCUMENT_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** The relationship type that names a worksheet. */
export const WORKSHEET_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';

/** The relationship type that names a chart sheet, which carries no cell grid. */
export const CHARTSHEET_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet';

/** The relationship type that names the shared-string table. */
export const SHARED_STRINGS_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings';

/**
 * THE TOKENS A SPEC SEARCHES FOR, each in exactly one cell.
 *
 * `HIDDEN_SHEET` and `CHART_SHEET` are the decisive negatives: their parts exist, carry text, and must be absent from what
 * the pipeline returns. `LAST_CELL` is the decisive positive: it sits in the last row of the last visible sheet, because
 * "we indexed a prefix of the workbook" is the failure this phase exists to prevent.
 */
export const XLSX_SENTINELS = {
  /** A shared-string cell on the first sheet: the positive control. */
  SHARED_FIRST: 'VazirmatnSharedFirst4471',
  /** An inline string, which never touches the shared-string table. */
  INLINE: 'BahramiInline6624',
  /** The cached string result of a formula, which is read without evaluating anything. */
  FORMULA_RESULT: 'KarimanFormula7735',
  /** The last cell of the last row of the last visible sheet. */
  LAST_CELL: 'MoshtariLastCell8891',
  /** A cell on sheet two, which proves the sheets are read in workbook order. */
  SECOND_SHEET: 'TabrizSecondSheet9917',
  /** A cell on a HIDDEN sheet. It must never appear. */
  HIDDEN_SHEET: 'NokhbeHiddenCell1023',
  /** A cell inside a chart sheet's part. It must never appear. */
  CHART_SHEET: 'AryaChartSheet1148',
  /** A value inside `<rPh>`, the phonetic hint. It must never appear. */
  PHONETIC: 'NihonPhonetic2257',
} as const;

/** A Persian sentence with a ZWNJ, Persian digits and a Latin identifier — three things that must survive intact. */
export const XLSX_PERSIAN_TEXT = 'صورت‌جلسه شماره ۱۴۰۲/۱۵ MAINT-1405 و مبلغ ۲۵۰۰۰۰ ریال است';

/** Escapes a value for XML text content, through the neutral helper the DOCX fixtures already own. */
export { escapeXml };

/* ---------------------------------------------------------------------------------------------------------
 * CELLS AND ROWS
 * ------------------------------------------------------------------------------------------------------ */

/** One cell of a fixture row: the reference a producer would write, and the XML for it. */
export interface XlsxCellFixture {
  readonly reference: string;
  readonly xml: string;
}

/** A numeric cell, with its lexical value written verbatim — the reader must not reformat it. */
export function numberCell(reference: string, lexical: string): XlsxCellFixture {
  return { reference, xml: `<c r="${reference}"><v>${escapeXml(lexical)}</v></c>` };
}

/** A shared-string cell: an INDEX into the table, which is where the text actually lives. */
export function sharedCell(reference: string, index: number): XlsxCellFixture {
  return { reference, xml: `<c r="${reference}" t="s"><v>${index}</v></c>` };
}

/** An inline-string cell, whose text is in the cell itself and never in the shared table. */
export function inlineCell(reference: string, text: string): XlsxCellFixture {
  return {
    reference,
    xml: `<c r="${reference}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`,
  };
}

/** A boolean cell: `1`/`0` on the wire, `TRUE`/`FALSE` in the text. */
export function booleanCell(reference: string, value: 0 | 1): XlsxCellFixture {
  return { reference, xml: `<c r="${reference}" t="b"><v>${value}</v></c>` };
}

/** A formula cell with a CACHED STRING RESULT: the formula is never evaluated, the cache is what the file means. */
export function formulaStringCell(
  reference: string,
  formula: string,
  cached: string
): XlsxCellFixture {
  return {
    reference,
    xml: `<c r="${reference}" t="str"><f>${escapeXml(formula)}</f><v>${escapeXml(cached)}</v></c>`,
  };
}

/** An error cell — `#REF!`, `#N/A` — which carries no text of the document and must not become one. */
export function errorCell(reference: string, code: string): XlsxCellFixture {
  return { reference, xml: `<c r="${reference}" t="e"><v>${escapeXml(code)}</v></c>` };
}

/** A cell present in the file with no value, used to prove that an empty cell keeps its COLUMN. */
export function emptyCell(reference: string): XlsxCellFixture {
  return { reference, xml: `<c r="${reference}"/>` };
}

/** Rows are written in the order given, which is the order the reader must report. */
export function rowXml(index: number, cells: readonly XlsxCellFixture[]): string {
  return `<row r="${index}">${cells.map((cell) => cell.xml).join('')}</row>`;
}

/** A worksheet part around a set of rows. */
export function worksheetXml(rows: readonly string[]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rows.join('')}</sheetData>` +
    '</worksheet>'
  );
}

/* ---------------------------------------------------------------------------------------------------------
 * THE PACKAGE'S OWN PARTS
 * ------------------------------------------------------------------------------------------------------ */

/** One sheet as the workbook part declares it. */
export interface XlsxSheetFixture {
  readonly name: string;
  readonly sheetId: number;
  readonly relationshipId: string;
  readonly state?: 'hidden' | 'veryHidden';
}

/** One relationship as a `.rels` part declares it. */
export interface XlsxRelationshipFixture {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly targetMode?: 'External';
}

/** The workbook part: the sheet list, in tab order, plus anything a spec wants appended. */
export function buildWorkbookXml(sheets: readonly XlsxSheetFixture[], extra = ''): string {
  const declared = sheets
    .map(
      (sheet) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${sheet.sheetId}" r:id="${sheet.relationshipId}"` +
        `${sheet.state ? ` state="${sheet.state}"` : ''}/>`
    )
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${declared}</sheets>` +
    `${extra}</workbook>`
  );
}

/** A relationships part. */
export function buildRelationshipsXml(relationships: readonly XlsxRelationshipFixture[]): string {
  const declared = relationships
    .map(
      (relationship) =>
        `<Relationship Id="${relationship.id}" Type="${relationship.type}" ` +
        `Target="${escapeXml(relationship.target)}"` +
        `${relationship.targetMode ? ` TargetMode="${relationship.targetMode}"` : ''}/>`
    )
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `${declared}</Relationships>`
  );
}

/** The package relationships, which point at the workbook part. */
export function buildPackageRelationshipsXml(target = 'xl/workbook.xml'): string {
  return buildRelationshipsXml([{ id: 'rId1', type: OFFICE_DOCUMENT_RELATIONSHIP, target }]);
}

/** The canonical part names, so a spec can move one without spelling it twice. */
export const WORKBOOK_PART = 'xl/workbook.xml';
export const WORKBOOK_RELATIONSHIPS_PART = 'xl/_rels/workbook.xml.rels';
export const SHEET_ONE_PART = 'xl/worksheets/sheet1.xml';
export const SHEET_TWO_PART = 'xl/worksheets/sheet2.xml';
export const SHEET_THREE_PART = 'xl/worksheets/sheet3.xml';
export const SHARED_STRINGS_PART = 'xl/sharedStrings.xml';

/** Options a spec uses to build a content-type map that is wrong in exactly one way. */
export interface XlsxContentTypesOptions {
  /** The workbook's declared type. Defaults to the standard spreadsheet main type. */
  readonly workbookType?: string;
  /** The worksheet parts that get an `Override`. */
  readonly worksheetParts?: readonly string[];
  /** The shared-string part that gets an `Override`, or `null` for none. */
  readonly sharedStringsPart?: string | null;
  /** Extra `Override` elements, for a chart sheet or a deliberately mislabelled part. */
  readonly extraOverrides?: readonly { readonly partName: string; readonly contentType: string }[];
}

/** The content-type map a valid workbook declares. */
export function buildContentTypesXml(options: XlsxContentTypesOptions = {}): string {
  const workbookType = options.workbookType ?? MAIN_CONTENT_TYPE;
  const worksheetParts = options.worksheetParts ?? [
    SHEET_ONE_PART,
    SHEET_TWO_PART,
    SHEET_THREE_PART,
  ];
  const sharedStringsPart =
    options.sharedStringsPart === undefined ? SHARED_STRINGS_PART : options.sharedStringsPart;

  const overrides = [
    `<Override PartName="/xl/workbook.xml" ContentType="${workbookType}"/>`,
    ...worksheetParts.map(
      (partName) => `<Override PartName="/${partName}" ContentType="${WORKSHEET_CONTENT_TYPE}"/>`
    ),
    ...(sharedStringsPart === null
      ? []
      : [
          `<Override PartName="/${sharedStringsPart}" ContentType="${SHARED_STRINGS_CONTENT_TYPE}"/>`,
        ]),
    ...(options.extraOverrides ?? []).map(
      (override) =>
        `<Override PartName="${override.partName}" ContentType="${override.contentType}"/>`
    ),
  ];

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `${overrides.join('')}</Types>`
  );
}

/** One shared-string item, in whichever of the three shapes a spec needs to write. */
export type XlsxSharedStringFixture =
  | string
  | { readonly runs: readonly string[] }
  | { readonly text: string; readonly phonetic: string };

/**
 * A shared-string table.
 *
 * THE THREE SHAPES ARE ALL REAL. A plain `<t>` is what a producer writes for ordinary text; `<r>` runs are a
 * mixed-format cell ("bold prefix — normal remainder"), which is ONE string; and `<rPh>` is the phonetic hint written
 * ALONGSIDE a value, which must NOT be read as part of it.
 */
export function buildSharedStringsXml(items: readonly XlsxSharedStringFixture[]): string {
  const rendered = items
    .map((item) => {
      if (typeof item === 'string') {
        return `<si><t xml:space="preserve">${escapeXml(item)}</t></si>`;
      }

      if ('runs' in item) {
        const runs = item.runs.map((run) => `<r><t>${escapeXml(run)}</t></r>`).join('');

        return `<si>${runs}</si>`;
      }

      return (
        `<si><t>${escapeXml(item.text)}</t>` +
        `<rPh sb="0" eb="1"><t>${escapeXml(item.phonetic)}</t></rPh>` +
        '<phoneticPr fontId="1"/></si>'
      );
    })
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    `count="${items.length}" uniqueCount="${items.length}">` +
    `${rendered}</sst>`
  );
}

/** The workbook's OWN relationships: the sheet list's targets, and the shared-string table. */
export function buildWorkbookRelationshipsXml(): string {
  return buildRelationshipsXml([
    { id: 'rId1', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet1.xml' },
    { id: 'rId2', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet2.xml' },
    { id: 'rId3', type: WORKSHEET_RELATIONSHIP, target: 'worksheets/sheet3.xml' },
    { id: 'rIdSst', type: SHARED_STRINGS_RELATIONSHIP, target: 'sharedStrings.xml' },
  ]);
}

/** The canonical sheet list: two visible sheets and one hidden one, in that order. */
export function buildCanonicalSheetList(): readonly XlsxSheetFixture[] {
  return [
    { name: 'نامه‌ها', sheetId: 1, relationshipId: 'rId1' },
    { name: 'دوم', sheetId: 2, relationshipId: 'rId2' },
    { name: 'پنهان', sheetId: 3, relationshipId: 'rId3', state: 'hidden' },
  ];
}

/** The canonical shared-string table: a plain value, the Persian sentence, runs, and a phonetic hint. */
export function buildCanonicalSharedStrings(): readonly XlsxSharedStringFixture[] {
  return [
    'ردیف',
    'شرح',
    'مبلغ',
    XLSX_PERSIAN_TEXT,
    XLSX_SENTINELS.SHARED_FIRST,
    { runs: ['قرارداد ', 'شماره ', '۱۴۰۲'] },
    { text: 'یادداشت', phonetic: XLSX_SENTINELS.PHONETIC },
  ];
}

/** The canonical first worksheet: every cell type this phase reads, in one grid. */
export function buildCanonicalSheetOneRows(): readonly string[] {
  return [
    rowXml(1, [sharedCell('A1', 0), sharedCell('B1', 1), sharedCell('C1', 2), sharedCell('D1', 5)]),
    rowXml(2, [
      numberCell('A2', '1402'),
      sharedCell('B2', 3),
      numberCell('C2', '250000'),
      booleanCell('D2', 1),
    ]),
    // THE INTERIOR EMPTY CELL AND THE ERROR CELL ARE HERE TOGETHER: B3 keeps its column, D3 carries no text of the
    // document and is trimmed as a trailing cell, and neither may shift the formula result out of its place.
    rowXml(3, [
      sharedCell('A3', 4),
      emptyCell('B3'),
      formulaStringCell('C3', 'CONCAT("Kari","man")', XLSX_SENTINELS.FORMULA_RESULT),
      errorCell('D3', '#REF!'),
    ]),
    rowXml(4, [
      inlineCell('A4', XLSX_SENTINELS.INLINE),
      numberCell('B4', '0.5'),
      sharedCell('C4', 6),
      numberCell('D4', '1402.15'),
    ]),
  ];
}

/** Options a spec uses to build a package that is wrong in exactly one way. */
export interface XlsxPackageOptions {
  /** Replace the whole workbook part. */
  readonly workbookXml?: string;
  /** Replace the whole workbook relationships part. */
  readonly workbookRelationshipsXml?: string;
  /** Replace the whole content-type map. */
  readonly contentTypesXml?: string;
  /** Replace the whole package relationships part. */
  readonly packageRelationshipsXml?: string;
  /** Replace the worksheet parts entirely. */
  readonly worksheetParts?: readonly DocxPackagePart[];
  /** Replace the whole shared-string table. */
  readonly sharedStringsXml?: string;
  /** Replace the whole shared-string table with BYTES, for a part that is not UTF-8 at all. */
  readonly sharedStringsBytes?: Buffer;
  /** Extra parts, written after the ones the phase reads. */
  readonly extraParts?: readonly DocxPackagePart[];
  /** Deflate the entries. On by default, because that is what a producer does. */
  readonly deflate?: boolean;
  /** Entry names written verbatim, for the hostile-name cases. */
  readonly hostileNames?: readonly string[];
}

/**
 * THE PARTS OF THE CANONICAL PACKAGE, in a fixed order.
 *
 * THE CHART PART AND THE HIDDEN SHEET ARE REAL PARTS WITH REAL TEXT, not comments claiming they exist: if this reader ever
 * followed a chart sheet's part, or walked a hidden tab, these are the two strings that would leak into the index.
 */
export function buildCanonicalParts(options: XlsxPackageOptions = {}): DocxPackagePart[] {
  return [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(options.contentTypesXml ?? buildContentTypesXml(), 'utf8'),
    },
    {
      name: '_rels/.rels',
      data: Buffer.from(options.packageRelationshipsXml ?? buildPackageRelationshipsXml(), 'utf8'),
    },
    {
      name: WORKBOOK_PART,
      data: Buffer.from(options.workbookXml ?? buildWorkbookXml(buildCanonicalSheetList()), 'utf8'),
    },
    {
      name: WORKBOOK_RELATIONSHIPS_PART,
      data: Buffer.from(
        options.workbookRelationshipsXml ?? buildWorkbookRelationshipsXml(),
        'utf8'
      ),
    },
    ...(options.worksheetParts ?? [
      {
        name: SHEET_ONE_PART,
        data: Buffer.from(worksheetXml(buildCanonicalSheetOneRows()), 'utf8'),
      },
      {
        name: SHEET_TWO_PART,
        data: Buffer.from(
          worksheetXml([rowXml(1, [inlineCell('A1', XLSX_SENTINELS.LAST_CELL)])]),
          'utf8'
        ),
      },
      {
        name: SHEET_THREE_PART,
        data: Buffer.from(
          worksheetXml([rowXml(1, [inlineCell('A1', XLSX_SENTINELS.HIDDEN_SHEET)])]),
          'utf8'
        ),
      },
    ]),
    {
      name: SHARED_STRINGS_PART,
      data:
        options.sharedStringsBytes ??
        Buffer.from(
          options.sharedStringsXml ?? buildSharedStringsXml(buildCanonicalSharedStrings()),
          'utf8'
        ),
    },
    {
      name: 'xl/charts/chart1.xml',
      data: Buffer.from(
        `<chartSpace><c:v>${XLSX_SENTINELS.CHART_SHEET}</c:v></chartSpace>`,
        'utf8'
      ),
    },
    ...(options.extraParts ?? []),
  ];
}

/** The canonical workbook, as bytes. */
export function buildCanonicalXlsx(options: XlsxPackageOptions = {}): Buffer {
  return buildZip(buildCanonicalParts(options), {
    deflate: options.deflate ?? true,
    hostileNames: options.hostileNames,
  });
}

/**
 * The text the canonical fixture MUST produce, asserted literally by the specs.
 *
 * EVERY LINE HERE IS A DECISION: a sheet name is a line, a row is its cells joined by the DOCX separator, an interior
 * empty cell keeps its place, a trailing error cell and a trailing empty cell disappear, and the hidden sheet and the
 * chart part contribute nothing at all.
 */
export function expectedCanonicalXlsxText(): string {
  return [
    'نامه‌ها',
    'ردیف | شرح | مبلغ | قرارداد شماره ۱۴۰۲',
    `1402 | ${XLSX_PERSIAN_TEXT} | 250000 | TRUE`,
    `${XLSX_SENTINELS.SHARED_FIRST} |  | ${XLSX_SENTINELS.FORMULA_RESULT}`,
    `${XLSX_SENTINELS.INLINE} | 0.5 | یادداشت | 1402.15`,
    'دوم',
    XLSX_SENTINELS.LAST_CELL,
  ].join('\n');
}

/** How many cells the canonical workbook carries: four rows of four on sheet one, plus one on sheet two. */
export const CANONICAL_CELL_COUNT = 17;
