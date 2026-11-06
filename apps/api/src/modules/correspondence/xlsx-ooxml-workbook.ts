/**
 * PHASE SEARCH-CORRESPONDENCE-8: THE XLSX READER — a bounded, deterministic walk of a spreadsheet's own XML.
 *
 * WHERE IT SITS. This module runs INSIDE the worker thread that `xlsx-text-extraction.ts` spawns. It owns three
 * decisions and nothing else:
 *
 *   1. WHICH PARTS ARE ELIGIBLE — resolved through the package's OWN relationships, never by guessing a path;
 *   2. WHAT A CELL SAYS — a closed table of cell types, with the value the producer stored and never a computed one;
 *   3. WHEN TO REFUSE — every ceiling in `XLSX_EXTRACTION_LIMITS`, as a code, never as a truncation.
 *
 * WHAT IT REUSES AND WHAT IT REFUSES TO REUSE. The ZIP/OPC layer, the XML engine and the part-name rule are
 * `docx-ooxml-package.ts`'s, unchanged: a ZIP record does not know which format it carries, and two ZIP readers in one
 * repository would be two policies that could disagree about the same hostile bytes. Everything ABOVE that line is
 * XLSX's own: a spreadsheet's workbook/worksheet/shared-string resolution, its cell typing and its ceilings have no
 * counterpart in WordprocessingML, and reusing a DOCX-only decision — the main-part content type, the single-document
 * relationship, the paragraph/table model — would not be reuse, it would be a wrong answer with a familiar name.
 *
 * WHY THE FAILURES ARE TRANSLATED AT THE BOUNDARY. `walkXml`, `readZipDirectory` and their siblings speak
 * `DocxExtractionFailure`, a closed vocabulary of their own. Everything they produce crosses ONE mapping function on the
 * way out of this module (`toXlsxFailure`), so the XLSX vocabulary stays closed and an operator never sees a `docx_` code
 * in an XLSX counter — while a handler that needs a MORE SPECIFIC refusal than the engine can express records it in a
 * local `refusal` before returning the engine's generic abort code. That is the whole translation discipline: one
 * mapper, one recorded refinement, no string arithmetic anywhere.
 *
 * DETERMINISM IS THE CONTRACT. Worksheets in workbook order, cells in the order their bytes appear, cell text exactly as
 * the producer stored it (no locale, no date conversion, no formula evaluation, no numeric reformatting), and one fixed
 * separator. The same bytes produce the same string on any machine, which is what makes this phase's assertions
 * meaningful rather than incidental.
 */
import {
  hasOleSignature,
  hasZipSignature,
  isAcceptablePartName,
  readContentTypes,
  readRelationships,
  readZipDirectory,
  readZipEntry,
  walkXml,
} from './docx-ooxml-package';
import type {
  DocxContentTypes,
  DocxPackageLimits,
  DocxRelationship,
  DocxZipDirectory,
  DocxZipEntry,
} from './docx-ooxml-package';
import type { DocxExtractionFailure } from './docx-extraction-contract';
import {
  MAX_XLSX_CONTENT_BYTES,
  XLSX_EXTRACTION_FAILURES,
  XLSX_EXTRACTION_LIMITS,
  XLSX_PACKAGE_LIMITS,
} from './xlsx-extraction-contract';
import type { XlsxExtractionFailure, XlsxTextExtractionResult } from './xlsx-extraction-contract';

/** The two package-level parts, by the LOWER-CASE spelling the ZIP reader keys entries with. */
const CONTENT_TYPES_PART = '[content_types].xml';
const PACKAGE_RELATIONSHIPS_PART = '_rels/.rels';

/** The ONE content type a workbook part may declare. A macro-enabled main type is not it, and is refused as such. */
const SPREADSHEET_MAIN_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';

/** The content type a worksheet part declares. */
const WORKSHEET_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';

/** The content type a shared-string table declares. */
const SHARED_STRINGS_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml';

/** The relationship type that names the workbook part. */
const OFFICE_DOCUMENT_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** The relationship type of a sheet that carries a cell grid. The only sheet kind this phase reads. */
const WORKSHEET_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet';

/** Sheets carrying a chart or a legacy dialog: real parts, no cell grid, and therefore no text for this phase. */
const CHARTSHEET_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet';
const DIALOGSHEET_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/dialogsheet';

/** The relationship type that names the shared-string table. */
const SHARED_STRINGS_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings';

/** A fragment, matched in lower case, that marks an Excel 4.0 macro sheet. */
const MACROSHEET_FRAGMENT = 'macrosheet';

/** The part that carries a VBA project. */
const VBA_PROJECT_SUFFIX = 'vbaproject.bin';

/**
 * The separator between two cells of one row — the SAME string the DOCX table reader uses.
 *
 * ONE SEPARATOR FOR BOTH FORMATS, deliberately. A reader searching for a value inside a table should not have to know
 * which format the letter carried, and the passage family tokenizes the two identically today; a second separator would
 * be a second rule with no consumer that needs it.
 */
const CELL_SEPARATOR = ' | ';

/** Every limit this reader enforces: the package's, plus the content's. */
export interface XlsxReaderLimits extends DocxPackageLimits {
  /** Worksheets walked. Visible worksheets only, in workbook order. */
  readonly maxWorksheets: number;
  /** Cells across every walked worksheet. */
  readonly maxCells: number;
  /** Shared-string items. */
  readonly maxSharedStrings: number;
  /** One cell's text, which is also one shared-string item's text. */
  readonly maxCellTextChars: number;
  /** XML nesting depth, tracked across one part. */
  readonly maxXmlDepth: number;
  /** The characters this reader will return. */
  readonly maxTextChars: number;
}

/**
 * THE ONE TRANSLATION from the contract's declarations to this reader's argument names — the same design, and the same
 * reason, as `standardDocxPackageLimits`: a default value inside the type would be a second copy of a security constant,
 * while a factory with an override map keeps exactly one copy and lets a spec tighten a single bound.
 */
export function standardXlsxReaderLimits(
  overrides: Partial<XlsxReaderLimits> = {}
): XlsxReaderLimits {
  return {
    maxPackageBytes: MAX_XLSX_CONTENT_BYTES,
    maxEntries: XLSX_PACKAGE_LIMITS.MAX_ENTRIES,
    maxEntryUncompressedBytes: XLSX_PACKAGE_LIMITS.MAX_ENTRY_UNCOMPRESSED_BYTES,
    maxInflatedBytes: XLSX_PACKAGE_LIMITS.MAX_INFLATED_BYTES,
    maxCompressionRatio: XLSX_PACKAGE_LIMITS.MAX_COMPRESSION_RATIO,
    maxPartNameLength: XLSX_PACKAGE_LIMITS.MAX_PART_NAME_LENGTH,
    maxRelationships: XLSX_PACKAGE_LIMITS.MAX_RELATIONSHIPS,
    maxXmlElements: XLSX_PACKAGE_LIMITS.MAX_XML_ELEMENTS,
    maxWorksheets: XLSX_EXTRACTION_LIMITS.MAX_WORKSHEETS,
    maxCells: XLSX_EXTRACTION_LIMITS.MAX_CELLS,
    maxSharedStrings: XLSX_EXTRACTION_LIMITS.MAX_SHARED_STRINGS,
    maxCellTextChars: XLSX_EXTRACTION_LIMITS.MAX_CELL_TEXT_CHARS,
    maxXmlDepth: XLSX_EXTRACTION_LIMITS.MAX_XML_DEPTH,
    maxTextChars: XLSX_EXTRACTION_LIMITS.MAX_TEXT_CHARS,
    ...overrides,
  };
}

/** A refusal, in this module's own vocabulary. */
export interface XlsxReaderFailure {
  readonly ok: false;
  readonly failure: XlsxExtractionFailure;
}

/** The one engine code this module uses as a shorthand for "this part contradicts itself". */
const { xlsx_xml_invalid } = XLSX_EXTRACTION_FAILURES;

/** One worksheet: its tab name, and its rows of cell text. */
export interface XlsxWorksheet {
  readonly name: string;
  /** One array per row, in document order, with trailing empty cells removed. A row with no text is absent. */
  readonly rows: readonly (readonly string[])[];
}

/** Everything this reader reports about a workbook it fully interpreted. */
export interface XlsxWorkbook {
  readonly worksheets: readonly XlsxWorksheet[];
  readonly cellsRead: number;
  readonly sharedStringsRead: number;
  /** Hidden and very-hidden sheets, which are never read (see the policy in `readXlsxWorkbook`). */
  readonly skippedHiddenSheets: number;
  /** Chart and dialog sheets, which carry no cell grid and therefore no text. */
  readonly skippedOtherSheets: number;
}

export type XlsxWorkbookResult =
  { readonly ok: true; readonly workbook: XlsxWorkbook } | XlsxReaderFailure;

/**
 * THE ONE MAPPING from the shared engine's vocabulary into this phase's.
 *
 * IT IS TOTAL OVER `DocxExtractionFailure` BY CONSTRUCTION — a `Record`, so a code added to the engine's vocabulary is a
 * compile error here rather than a silent `undefined` — and it is deliberately lossy in exactly one direction that
 * matters: `docx_limit_exceeded`, the engine's "a declared budget was crossed", becomes `xlsx_limit_exceeded` when it
 * arrives from the ZIP layer, while `readXmlPart` maps the SAME code from an XML walk to `xlsx_xml_complexity_exceeded`
 * because a part's shape and a package's size are different operator answers.
 *
 * THE THREE PARSER CODES CANNOT ARRIVE HERE. They are produced by the supervising thread in
 * `xlsx-text-extraction.ts`. Mapping them to `xlsx_parser_internal_error` says exactly what their arrival would mean: the
 * engine answered a state this module has no reader for.
 */
const ENGINE_FAILURE_MAP: Readonly<Record<DocxExtractionFailure, XlsxExtractionFailure>> = {
  docx_encrypted: XLSX_EXTRACTION_FAILURES.xlsx_encrypted,
  docx_ole_container: XLSX_EXTRACTION_FAILURES.xlsx_ole_container,
  docx_macro_enabled: XLSX_EXTRACTION_FAILURES.xlsx_macro_enabled,
  docx_type_conflict: XLSX_EXTRACTION_FAILURES.xlsx_type_conflict,
  docx_signature_missing: XLSX_EXTRACTION_FAILURES.xlsx_signature_missing,
  docx_size_limit_exceeded: XLSX_EXTRACTION_FAILURES.xlsx_size_limit_exceeded,
  docx_package_invalid: XLSX_EXTRACTION_FAILURES.xlsx_package_invalid,
  docx_entry_rejected: XLSX_EXTRACTION_FAILURES.xlsx_entry_rejected,
  docx_unsupported_feature: XLSX_EXTRACTION_FAILURES.xlsx_unsupported_feature,
  docx_part_missing: XLSX_EXTRACTION_FAILURES.xlsx_part_missing,
  docx_content_type_invalid: XLSX_EXTRACTION_FAILURES.xlsx_content_type_invalid,
  docx_xml_invalid: XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid,
  docx_limit_exceeded: XLSX_EXTRACTION_FAILURES.xlsx_limit_exceeded,
  docx_no_text: XLSX_EXTRACTION_FAILURES.xlsx_no_text,
  docx_parser_timeout: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error,
  docx_parser_resource_limit: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error,
  docx_parser_internal_error: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error,
};

/** One engine failure, as this phase reports it. */
function toXlsxFailure(failure: DocxExtractionFailure): XlsxExtractionFailure {
  return ENGINE_FAILURE_MAP[failure] ?? XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error;
}

/**
 * The mapping for a failure that came out of an XML PART rather than out of the ZIP layer.
 *
 * `docx_limit_exceeded` MEANS TWO DIFFERENT THINGS depending on where it was raised, and this is the function that
 * separates them. In `walkXml`, `readContentTypes` and `readRelationships` it can only come from a COUNT — elements or
 * relationship declarations — so it is a statement about a part's SHAPE, and an operator reading
 * `xlsx_xml_complexity_exceeded` knows to look at the producer. Everywhere else it comes from the package's own budgets,
 * where it means the file is too big, and `xlsx_limit_exceeded` says so.
 *
 * USING ONE FUNCTION FOR BOTH THE ENGINE'S READERS AND THIS MODULE'S WALKS is what keeps that rule from drifting: there is
 * no second place that could decide differently about the same code.
 */
function toXmlFailure(failure: DocxExtractionFailure): XlsxExtractionFailure {
  return failure === 'docx_limit_exceeded'
    ? XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded
    : toXlsxFailure(failure);
}

/**
 * One XML part, inflated and validated — or the reason it was not.
 *
 * NOTHING HERE TRUSTS A DECLARED LENGTH. `readZipEntry` has already compared the inflated length against the directory's
 * claim and the CRC against the bytes, so what arrives here is the part the producer wrote; the only check left is the
 * one this module owns, and it is enforced by the allowance it hands the engine.
 */
interface InflatedPart {
  readonly ok: true;
  readonly entry: DocxZipEntry;
  readonly xml: Buffer;
}

/**
 * The inflated-byte budget the parts of ONE package share.
 *
 * THE SUBTRACTION IS THE WHOLE CLASS. A package may declare any number of individually acceptable parts; the budget is
 * what makes their SUM bounded, and it is spent as it goes, so a workbook cannot inflate its way past the aggregate
 * ceiling one legitimate part at a time.
 */
class PartBudget {
  private remaining: number;

  constructor(private readonly limits: XlsxReaderLimits) {
    this.remaining = limits.maxInflatedBytes;
  }

  /** Inflates one part under the smaller of the per-part ceiling and what is left of the aggregate budget. */
  read(bytes: Buffer, entry: DocxZipEntry): InflatedPart | XlsxReaderFailure {
    const allowance = Math.min(this.limits.maxEntryUncompressedBytes, this.remaining);
    const part = readZipEntry(bytes, entry, allowance);

    if (!part.ok) return refuse(toXlsxFailure(part.failure));

    this.remaining -= part.data.length;

    return { ok: true, entry, xml: part.data };
  }
}

/**
 * Walks one XML part and translates what comes back, ONCE, for every part this module reads.
 *
 * A `docx_limit_exceeded` HERE IS A SHAPE, NOT A SIZE. `walkXml` produces it when a part carries more elements than
 * `maxXmlElements`, which for an XML part is a statement about the part's structure — and therefore
 * `xlsx_xml_complexity_exceeded`, while the same code arriving from the ZIP layer is a package that is too big and
 * becomes `xlsx_limit_exceeded`. The mapper handles the second; this function handles the first.
 *
 * Returns `null` when the walk completed, otherwise the failure to refuse with. A caller that recorded a MORE SPECIFIC
 * refusal of its own prefers it over this generic code — which is how a handler inside the walk can name
 * `xlsx_external_relationship` while still returning the engine's single abort signal.
 */
function readXmlPart(
  xml: Buffer,
  limits: XlsxReaderLimits,
  handlers: Parameters<typeof walkXml>[2]
): XlsxExtractionFailure | null {
  const problem = walkXml(xml, limits, handlers);

  if (problem === null) return null;

  return toXmlFailure(problem.failure);
}

/** The content type a part declares: its `Override` first, then the `Default` for its extension. */
function declaredContentType(contentTypes: DocxContentTypes, partName: string): string | undefined {
  const override = contentTypes.overrides.get(partName);

  if (override !== undefined) return override;

  const dot = partName.lastIndexOf('.');
  const extension = dot === -1 ? '' : partName.slice(dot + 1).toLowerCase();

  return contentTypes.defaults.get(extension);
}

/**
 * Replaces the characters that would forge STRUCTURE with a space — the one sanitization this reader applies to text.
 *
 * WHY IT IS NECESSARY AND NOT COSMETIC. A worksheet's text is rendered as one line per row and one line per sheet name.
 * A cell value that contains a line break (a wrapped note, a pasted multi-line block) would otherwise INSERT a row
 * boundary that the file does not have, and a sheet name that contains one could insert a whole phantom sheet header.
 * Replacing them with a space keeps every word, keeps the reading order, and removes the only way a cell's content could
 * be mistaken for the file's own layout. The shared normalizer then collapses the runs of spaces this can create.
 */
function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

/** True for a string that is a plain non-negative integer, which is the ONLY shape a shared-string index may have. */
function isIndexText(value: string): boolean {
  return /^[0-9]+$/.test(value);
}

/** Removes ONE leading slash, which is how OPC writes an absolute part name inside a relationship target. */
function stripLeadingSlash(value: string): string {
  return value.startsWith('/') ? value.slice(1) : value;
}

/** The directory part of a part name, without its trailing slash. `xl/workbook.xml` becomes `xl`. */
function directoryOf(partName: string): string {
  const at = partName.lastIndexOf('/');

  return at === -1 ? '' : partName.slice(0, at);
}

/**
 * The relationships part that belongs to one part: `xl/workbook.xml` becomes `xl/_rels/workbook.xml.rels`.
 *
 * DERIVED, NEVER GUESSED. This is the OPC rule for the part's own relationships, and deriving it means the workbook's
 * sheet list is read from the file the standards say describes it — the same discipline that makes the DOCX reader
 * resolve its main part from the `officeDocument` relationship rather than assuming `word/document.xml`.
 */
function relationshipPartNameFor(partName: string): string {
  const directory = directoryOf(partName);
  const at = partName.lastIndexOf('/');
  const base = at === -1 ? partName : partName.slice(at + 1);

  return directory.length === 0 ? `_rels/${base}.rels` : `${directory}/_rels/${base}.rels`;
}

/**
 * Resolves one relationship target against the part that declared it.
 *
 * A LEADING SLASH MAKES IT PACKAGE-ABSOLUTE; anything else is relative to the declaring part's directory. The result is
 * then required to pass `isAcceptablePartName`, so `../` — legal as a URI, and rare enough in a workbook that its
 * presence is a fact about the producer rather than about the data — is refused instead of being normalised. The same
 * predicate guards ZIP entry names, which is what makes "no name in this package can address anything outside it" a
 * property of the code rather than of two functions that happen to agree.
 */
function resolveRelationshipTarget(partName: string, target: string): string | null {
  const directory = directoryOf(partName);

  const resolved = target.startsWith('/')
    ? stripLeadingSlash(target)
    : directory.length === 0
      ? target
      : `${directory}/${target}`;

  return isAcceptablePartName(resolved, Number.MAX_SAFE_INTEGER) ? resolved : null;
}

/** A refusal value, from this module's vocabulary. */
function refuse(failure: XlsxExtractionFailure): XlsxReaderFailure {
  return { ok: false, failure };
}

/**
 * The running totals the worksheets of ONE package share.
 *
 * THE CELL CEILING IS A PACKAGE CEILING, not a per-sheet one: a workbook with thirty-two sheets of a thousand cells each
 * is the same amount of work as one sheet of thirty-two thousand, and the bound is about the work. `textChars` is the
 * second half of the same argument — it is an upper bound on what the renderer will emit (one separator per non-empty
 * cell, which is at least as many as the gaps between them), so a workbook is refused EARLIER here than the renderer
 * would refuse it, never later. The renderer's own comparison against `maxTextChars` stays authoritative for the string
 * that is actually returned, because a sheet NAME also becomes a line and this counter does not price those characters.
 */
interface ReadProgress {
  cellsRead: number;
  textChars: number;
}

/** One shared-string lookup, in the shape a cell reader wants it. */
interface SharedStringsLookup {
  readonly read: (
    indexText: string
  ) => { readonly ok: true; readonly value: string } | XlsxReaderFailure;
  /** How many items the table holds, or `0` when it was never needed. Only ever a COUNT. */
  readonly size: () => number;
}

/**
 * Reads a shared-string table.
 *
 * THE TABLE IS THE ONLY INDIRECTION IN THIS FORMAT, and it is where a naive reader loses text: a cell of type `s` carries
 * an INDEX into this part, so text that is not read here does not exist anywhere else. Three consequences, all policy:
 *
 *   * `<rPh>` content is SKIPPED. It holds the phonetic (furigana-style) reading a producer stored ALONGSIDE the value,
 *     and indexing it would duplicate every affected cell in a script the author did not write as the value;
 *   * `<r>` runs are CONCATENATED in document order, because a mixed-format cell ("bold prefix — normal remainder") is
 *     one string and splitting it would break the words that span the boundary;
 *   * an item longer than `maxCellTextChars` is refused rather than truncated, because a truncated cell is a cell whose
 *     tail is unsearchable while the extraction still reports success.
 */
function readSharedStringsTable(
  xml: Buffer,
  limits: XlsxReaderLimits
): { readonly ok: true; readonly items: readonly string[] } | XlsxReaderFailure {
  const items: string[] = [];
  let current: string | null = null;
  let inText = false;
  let inPhonetic = false;
  let depth = 0;
  let refusal: XlsxExtractionFailure | null = null;

  const problem = readXmlPart(xml, limits, {
    onElement: (element) => {
      if (refusal !== null) return 'docx_xml_invalid';

      depth += 1;

      if (depth > limits.maxXmlDepth) {
        refusal = XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded;

        return 'docx_xml_invalid';
      }

      if (element.name === 'si') {
        if (items.length >= limits.maxSharedStrings) {
          refusal = XLSX_EXTRACTION_FAILURES.xlsx_shared_string_limit_exceeded;

          return 'docx_xml_invalid';
        }

        current = '';

        return null;
      }

      if (element.name === 'rPh') inPhonetic = true;
      if (element.name === 't') inText = true;

      return null;
    },
    onClose: (name) => {
      depth -= 1;

      if (name === 't') inText = false;
      if (name === 'rPh') inPhonetic = false;

      if (name === 'si') {
        items.push(singleLine(current ?? ''));
        current = null;
      }
    },
    onText: (text) => {
      // A text node is only a CELL VALUE inside `<t>`, and only outside `<rPh>` — see the policy above.
      if (current === null || !inText || inPhonetic) return;

      current += text;

      if (current.length > limits.maxCellTextChars) {
        refusal = XLSX_EXTRACTION_FAILURES.xlsx_cell_text_limit_exceeded;
      }
    },
  });

  if (problem !== null) return refuse(refusal ?? problem);
  if (refusal !== null) return refuse(refusal);

  return { ok: true, items };
}

/**
 * The LAZY shared-string lookup: one part read at most once, on the first cell that needs it.
 *
 * WHY LAZY IS A SECURITY PROPERTY AND NOT AN OPTIMISATION. A workbook with no cell of type `s` — every string written
 * inline, every value numeric — has no shared-string table at all, and many do exactly that. Reading it unconditionally
 * would make an ABSENT table a failure for workbooks that never needed one, and inflating a part nobody references is
 * work an attacker gets for free. Loading it on demand means the reader inflates exactly the parts whose content it
 * actually uses.
 *
 * THE RELATIONSHIP IS THE ONLY DOOR, and it must be unique. Two shared-string relationships are two candidate tables for
 * the same indices, and a reader that picked one would be a reader that could disagree with another reader about the
 * same file; the ambiguity is refused as `xlsx_relationship_invalid`. An EXTERNAL one is refused as
 * `xlsx_external_relationship` for the reason stated in the contract: a table this phase cannot read is content it
 * cannot see, and reporting success while missing it would break the completeness claim the whole pipeline rests on.
 */
function createSharedStringsLookup(
  bytes: Buffer,
  directory: DocxZipDirectory,
  contentTypes: DocxContentTypes,
  workbookPartName: string,
  relationships: readonly DocxRelationship[],
  budget: PartBudget,
  limits: XlsxReaderLimits
): SharedStringsLookup {
  let table: readonly string[] | null = null;
  let failure: XlsxReaderFailure | null = null;

  const load = (): readonly string[] | XlsxReaderFailure => {
    if (table !== null) return table;
    if (failure !== null) return failure;

    const declared = relationships.filter(
      (relationship) => relationship.type === SHARED_STRINGS_RELATIONSHIP
    );

    if (declared.length === 0) {
      failure = refuse(XLSX_EXTRACTION_FAILURES.xlsx_part_missing);

      return failure;
    }

    if (declared.length > 1) {
      failure = refuse(XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid);

      return failure;
    }

    const relationship = declared[0];

    if (relationship.targetMode.toLowerCase() === 'external') {
      failure = refuse(XLSX_EXTRACTION_FAILURES.xlsx_external_relationship);

      return failure;
    }

    const partName = resolveRelationshipTarget(workbookPartName, relationship.target);

    if (partName === null) {
      failure = refuse(XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid);

      return failure;
    }

    if (declaredContentType(contentTypes, partName.toLowerCase()) !== SHARED_STRINGS_CONTENT_TYPE) {
      failure = refuse(XLSX_EXTRACTION_FAILURES.xlsx_content_type_invalid);

      return failure;
    }

    const entry = directory.byKey.get(partName.toLowerCase());

    if (!entry) {
      failure = refuse(XLSX_EXTRACTION_FAILURES.xlsx_part_missing);

      return failure;
    }

    const part = budget.read(bytes, entry);

    if (part.ok === false) {
      failure = part;

      return failure;
    }

    const read = readSharedStringsTable(part.xml, limits);

    if (!read.ok) {
      failure = read;

      return failure;
    }

    table = read.items;

    return table;
  };

  return {
    read: (indexText) => {
      const index = indexText.trim();

      // AN INDEX THAT IS NOT A NON-NEGATIVE INTEGER IS NOT A CELL VALUE. `<v>1.0</v>` or `<v>two</v>` under `t="s"` is a
      // part contradicting itself, and guessing which item was meant is exactly the kind of repair this phase refuses.
      if (!isIndexText(index)) return refuse(xlsx_xml_invalid);

      const loaded = load();

      if (!Array.isArray(loaded)) return loaded as XlsxReaderFailure;

      const items = loaded as readonly string[];
      const value = items[Number(index)];

      // AN INDEX BEYOND THE TABLE is the same defect: the part names an item it does not carry.
      if (value === undefined) return refuse(xlsx_xml_invalid);

      return { ok: true, value };
    },
    size: () => (table === null ? 0 : table.length),
  };
}

/** One `<c>` while its element is open: the type it declares, and the text its children carry. */
interface CellState {
  readonly type: string;
  text: string;
  inValue: boolean;
  inInline: boolean;
  inText: boolean;
  inPhonetic: boolean;
}

/**
 * WHAT A CELL SAYS — the closed type table, in one function.
 *
 * THE VALUE IS THE STORED LEXICAL FORM, NEVER A COMPUTED ONE, and that is the single most important decision here:
 *
 *   * `n` and no type at all — the digits exactly as the producer wrote them. No formatting, so a date typed as text
 *     stays text and a serial date stays the number the file actually stores; a locale-aware reformat would make the
 *     SAME file produce DIFFERENT search text on two machines;
 *   * `s` — the shared-string item the index names. The text lives in exactly one place and this is it;
 *   * `inlineStr` — the `<is>` runs of the cell itself;
 *   * `b` — `TRUE`/`FALSE`, from `1`/`0`. A boolean rendered as its digits would be indistinguishable from a number;
 *   * `str` — the cached STRING RESULT of a formula. The formula is not evaluated: the producer's own cached result is
 *     what the file means by that cell, and evaluating a formula would mean running attacker-supplied expressions;
 *   * `d` — an ISO date literal, as written;
 *   * `e` — an ERROR cell (`#REF!`, `#N/A`), which carries no text of the document. It becomes an empty cell, and an
 *     empty cell keeps its POSITION so the row's columns still line up;
 *   * anything else — `xlsx_unsupported_feature`. A type this phase has never seen is not guessed at: guessing would put
 *     text into Search that the file may not mean.
 *
 * `t="e"` IS THE ONE PLACE THIS READER RETURNS AN EMPTY STRING rather than refusing, and the distinction is principled:
 * an error cell is not a cell this reader cannot read, it is a cell the spreadsheet itself resolved to an error — there
 * is no document text in it to index, on any reading.
 */
function resolveCellText(
  cell: CellState,
  sharedStrings: SharedStringsLookup
): { readonly ok: true; readonly value: string } | XlsxReaderFailure {
  switch (cell.type) {
    case '':
    case 'n':
      return { ok: true, value: singleLine(cell.text.trim()) };
    case 's': {
      const shared = sharedStrings.read(cell.text);

      return shared.ok ? { ok: true, value: shared.value } : shared;
    }
    case 'inlineStr':
      return { ok: true, value: singleLine(cell.text) };
    case 'str':
      return { ok: true, value: singleLine(cell.text) };
    case 'b': {
      const flag = cell.text.trim();

      if (flag === '1') return { ok: true, value: 'TRUE' };
      if (flag === '0') return { ok: true, value: 'FALSE' };

      return refuse(xlsx_xml_invalid);
    }
    case 'd':
      return { ok: true, value: singleLine(cell.text.trim()) };
    case 'e':
      return { ok: true, value: '' };
    default:
      return refuse(XLSX_EXTRACTION_FAILURES.xlsx_unsupported_feature);
  }
}

/**
 * Reads ONE worksheet part.
 *
 * THE ORDER OF THE BYTES IS THE ORDER OF THE TEXT. Cells are taken in document order and rows in document order, with no
 * sorting on the `r` references: a conforming producer writes them row by row and column by column, so document order IS
 * reading order, and it is the only order reproducible from the bytes alone. Sorting by a parsed reference would have to
 * invent a position for a cell that carries none, which is a second, silent reading of the same file.
 *
 * A ROW WITH NO TEXT IS NOT A LINE, and trailing empty cells are not separators. That keeps a small table from producing
 * hundreds of blank passages while preserving column alignment INSIDE a row, which is what a reader comparing two rows
 * needs. Interior empty cells are kept for exactly that reason.
 */
function readWorksheetPart(
  xml: Buffer,
  name: string,
  limits: XlsxReaderLimits,
  sharedStrings: SharedStringsLookup,
  progress: ReadProgress
): { readonly ok: true; readonly worksheet: XlsxWorksheet } | XlsxReaderFailure {
  const rows: string[][] = [];
  let row: string[] | null = null;
  let cell: CellState | null = null;
  let depth = 0;
  let refusal: XlsxExtractionFailure | null = null;

  const finishRow = (cells: readonly string[]): void => {
    let last = cells.length;

    while (last > 0 && cells[last - 1].trim() === '') last -= 1;

    if (last > 0) rows.push(cells.slice(0, last));
  };

  const problem = readXmlPart(xml, limits, {
    onElement: (element) => {
      if (refusal !== null) return 'docx_xml_invalid';

      depth += 1;

      if (depth > limits.maxXmlDepth) {
        refusal = XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded;

        return 'docx_xml_invalid';
      }

      if (element.name === 'row') {
        row = [];

        return null;
      }

      if (element.name === 'c') {
        // A CELL OUTSIDE A ROW IS NOT DROPPED. Dropping it would be silent text loss in a part whose whole purpose is
        // cells, so it is refused as a part that contradicts itself.
        if (row === null) {
          refusal = xlsx_xml_invalid;

          return 'docx_xml_invalid';
        }

        cell = {
          type: (element.attributes['t'] ?? '').trim(),
          text: '',
          inValue: false,
          inInline: false,
          inText: false,
          inPhonetic: false,
        };

        progress.cellsRead += 1;

        if (progress.cellsRead > limits.maxCells) {
          refusal = XLSX_EXTRACTION_FAILURES.xlsx_cell_limit_exceeded;

          return 'docx_xml_invalid';
        }

        return null;
      }

      if (cell === null) return null;

      if (element.name === 'v') cell.inValue = true;
      if (element.name === 'is') cell.inInline = true;
      if (element.name === 't') cell.inText = true;
      if (element.name === 'rPh') cell.inPhonetic = true;

      return null;
    },
    onClose: (elementName) => {
      depth -= 1;

      if (cell !== null) {
        if (elementName === 'v') cell.inValue = false;
        if (elementName === 'is') cell.inInline = false;
        if (elementName === 't') cell.inText = false;
        if (elementName === 'rPh') cell.inPhonetic = false;
      }

      if (elementName === 'c') {
        const finished = cell;
        cell = null;

        if (finished === null || row === null) return;

        const resolved = resolveCellText(finished, sharedStrings);

        if (resolved.ok === false) {
          refusal = resolved.failure;

          return;
        }

        row.push(resolved.value);

        // The running bound: cell text plus one separator for every non-empty cell, which is never fewer characters
        // than the renderer emits between them. See `ReadProgress`.
        progress.textChars +=
          resolved.value.length + (resolved.value.length === 0 ? 0 : CELL_SEPARATOR.length);

        if (progress.textChars > limits.maxTextChars) {
          refusal = XLSX_EXTRACTION_FAILURES.xlsx_text_limit_exceeded;
        }

        return;
      }

      if (elementName === 'row') {
        const finished = row;
        row = null;

        if (finished !== null) finishRow(finished);
      }
    },
    onText: (text) => {
      if (cell === null || cell.inPhonetic) return;

      // `<v>` is the value; `<is><t>` is an inline string. Nothing else in a worksheet part is cell text — in particular
      // a `<f>` formula is not read here and is never evaluated.
      if (cell.inValue && !cell.inInline) cell.text += text;
      else if (cell.inInline && cell.inText) cell.text += text;
    },
  });

  if (problem !== null) return refuse(refusal ?? problem);
  if (refusal !== null) return refuse(refusal);

  return { ok: true, worksheet: { name: singleLine(name).trim(), rows } };
}

/** One `<sheet>` as the workbook part declares it: what it is called, and which relationship points at it. */
interface SheetDeclaration {
  readonly name: string;
  readonly relationshipId: string;
  /** `hidden` or `veryHidden`, which this phase reports as "not read" rather than as "empty". */
  readonly hidden: boolean;
}

/**
 * Reads the workbook part's sheet list — the ORDER and the NAMES, which exist nowhere else.
 *
 * THE ORDER IS THE FILE'S. `<sheet>` elements appear in tab order, and that is the order a reader sees; the same order is
 * what this phase renders, so two workbooks that differ only by tab order produce different text, correctly.
 *
 * THREE THINGS THIS PART CAN SAY THAT ARE NOT A SHEET LIST, and all three are refused:
 *
 *   * `<externalReference>` — a link to a workbook outside the package. Its data is part of what the file means and this
 *     phase cannot read it, so the whole workbook is refused rather than indexed without it;
 *   * a `<sheet>` with no name, or a blank one. The name becomes a header line in the rendered text, so inventing one
 *     would put words into the index that the document does not contain;
 *   * a `<sheet>` with no `r:id`. There would be no way to find its part, and guessing `sheet1.xml` is exactly the kind of
 *     assumption the relationship-first rule exists to avoid.
 */
function readWorkbookSheets(
  xml: Buffer,
  limits: XlsxReaderLimits
): { readonly ok: true; readonly sheets: readonly SheetDeclaration[] } | XlsxReaderFailure {
  const sheets: SheetDeclaration[] = [];
  let depth = 0;
  let refusal: XlsxExtractionFailure | null = null;

  const problem = readXmlPart(xml, limits, {
    onElement: (element) => {
      if (refusal !== null) return 'docx_xml_invalid';

      depth += 1;

      if (depth > limits.maxXmlDepth) {
        refusal = XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded;

        return 'docx_xml_invalid';
      }

      if (element.name === 'externalReference') {
        refusal = XLSX_EXTRACTION_FAILURES.xlsx_external_relationship;

        return 'docx_xml_invalid';
      }

      if (element.name !== 'sheet') return null;

      const name = element.attributes['name'];
      const relationshipId = element.attributes['r:id'];
      const state = (element.attributes['state'] ?? '').trim().toLowerCase();

      if (typeof name !== 'string' || name.trim().length === 0) {
        refusal = xlsx_xml_invalid;

        return 'docx_xml_invalid';
      }

      if (typeof relationshipId !== 'string' || relationshipId.trim().length === 0) {
        refusal = XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid;

        return 'docx_xml_invalid';
      }

      sheets.push({
        name,
        relationshipId: relationshipId.trim(),
        hidden: state === 'hidden' || state === 'veryhidden',
      });

      return null;
    },
  });

  if (problem !== null) return refuse(refusal ?? problem);
  if (refusal !== null) return refuse(refusal);

  return { ok: true, sheets };
}

/**
 * THE WHOLE WORKBOOK READ, IN THE ORDER OF ITS COSTS — and in the order of its refusals.
 *
 * THE SEQUENCE IS THE DESIGN, and it is the DOCX package read's sequence, because the facts a package has to prove before
 * anything is parsed are the same facts:
 *
 *   1. SIZE, on the measured length. Nothing is read from an object this phase will never open.
 *   2. OLE, before ZIP: a Compound File is a legacy `.xls` or an encrypted workbook, and calling it "not a ZIP" would
 *      send an operator looking for the wrong problem.
 *   3. ZIP SIGNATURE, then the CENTRAL DIRECTORY — the only part of a ZIP that can be judged without inflating.
 *   4. MACRO, from the entry NAMES, before any XML is parsed: a `vbaProject.bin` is decisive on its own.
 *   5. `[Content_Types].xml`, then `_rels/.rels`, each inflated under the remaining budget and parsed with the engine's
 *      DTD, entity, CDATA and encoding refusals.
 *   6. THE WORKBOOK PART, resolved from the `officeDocument` relationship rather than assumed to be `xl/workbook.xml`,
 *      then its declared content type, then its bytes.
 *   7. THE WORKBOOK'S OWN RELATIONSHIPS, from the part name by the OPC rule — the file that says where every sheet lives.
 *   8. EACH SHEET, in workbook order, under the shared cell, text and byte budgets.
 *
 * HIDDEN SHEETS ARE SKIPPED, DELIBERATELY AND VISIBLY. A hidden sheet is where a workbook keeps its scratch columns, its
 * lookup tables and its leftover drafts; indexing them would put values into Search that the author did not send, and the
 * count of sheets skipped this way is reported so the decision is never invisible. The same reasoning does NOT apply to a
 * hidden COLUMN or ROW, which this reader does read: those are folds in the visible sheet, not separate documents.
 *
 * A workbook with no visible worksheet that carries text is `xlsx_no_text` at the entry point — a refusal, never an empty
 * success, because an empty success is the state that would silently withdraw a letter from Search.
 */
export function readXlsxWorkbook(
  bytes: Buffer,
  limits: XlsxReaderLimits = standardXlsxReaderLimits()
): XlsxWorkbookResult {
  if (bytes.length > limits.maxPackageBytes) {
    return refuse(XLSX_EXTRACTION_FAILURES.xlsx_size_limit_exceeded);
  }

  if (hasOleSignature(bytes)) return refuse(XLSX_EXTRACTION_FAILURES.xlsx_ole_container);
  if (!hasZipSignature(bytes)) return refuse(XLSX_EXTRACTION_FAILURES.xlsx_signature_missing);

  const directory = readZipDirectory(bytes, limits);

  if (!directory.ok) return refuse(toXlsxFailure(directory.failure));

  for (const entry of directory.entries) {
    if (entry.key.endsWith(VBA_PROJECT_SUFFIX)) {
      return refuse(XLSX_EXTRACTION_FAILURES.xlsx_macro_enabled);
    }
  }

  const budget = new PartBudget(limits);

  const contentTypesPart = inflateNamed(bytes, directory, budget, CONTENT_TYPES_PART);

  if (contentTypesPart.ok === false) return contentTypesPart;

  const contentTypes = readContentTypes(contentTypesPart.xml, limits);

  if (!contentTypes.ok) return refuse(toXmlFailure(contentTypes.failure));

  // A workbook that DECLARES a macro-enabled type is macro-enabled even if its project part is named something else.
  if (contentTypes.contentTypes.declaresMacroEnabled) {
    return refuse(XLSX_EXTRACTION_FAILURES.xlsx_macro_enabled);
  }

  const packageRelationshipsPart = inflateNamed(
    bytes,
    directory,
    budget,
    PACKAGE_RELATIONSHIPS_PART
  );

  if (packageRelationshipsPart.ok === false) return packageRelationshipsPart;

  const packageRelationships = readRelationships(packageRelationshipsPart.xml, limits);

  if (!packageRelationships.ok) return refuse(toXmlFailure(packageRelationships.failure));

  const workbookRelationshipsDeclared = packageRelationships.relationships.filter(
    (relationship) => relationship.type === OFFICE_DOCUMENT_RELATIONSHIP
  );

  if (workbookRelationshipsDeclared.length === 0) {
    return refuse(XLSX_EXTRACTION_FAILURES.xlsx_part_missing);
  }

  // TWO WORKBOOK PARTS ARE TWO DIFFERENT DOCUMENTS, and a reader that picked one would be a reader that could disagree
  // with another reader about the same file.
  if (workbookRelationshipsDeclared.length > 1) {
    return refuse(XLSX_EXTRACTION_FAILURES.xlsx_package_invalid);
  }

  const workbookRelationship = workbookRelationshipsDeclared[0];

  if (workbookRelationship.targetMode.toLowerCase() === 'external') {
    return refuse(XLSX_EXTRACTION_FAILURES.xlsx_external_relationship);
  }

  const workbookPartName = stripLeadingSlash(workbookRelationship.target);

  if (!isAcceptablePartName(workbookPartName, limits.maxPartNameLength)) {
    return refuse(XLSX_EXTRACTION_FAILURES.xlsx_package_invalid);
  }

  const workbookType = declaredContentType(
    contentTypes.contentTypes,
    workbookPartName.toLowerCase()
  );

  if (workbookType !== SPREADSHEET_MAIN_CONTENT_TYPE) {
    return refuse(XLSX_EXTRACTION_FAILURES.xlsx_content_type_invalid);
  }

  const workbookPart = inflateNamed(bytes, directory, budget, workbookPartName.toLowerCase());

  if (workbookPart.ok === false) return workbookPart;

  const workbookRelationshipPart = inflateNamed(
    bytes,
    directory,
    budget,
    relationshipPartNameFor(workbookPartName).toLowerCase()
  );

  if (workbookRelationshipPart.ok === false) return workbookRelationshipPart;

  const workbookRelationships = readRelationships(workbookRelationshipPart.xml, limits);

  if (!workbookRelationships.ok) return refuse(toXmlFailure(workbookRelationships.failure));

  const declaredSheets = readWorkbookSheets(workbookPart.xml, limits);

  if (!declaredSheets.ok) return declaredSheets;

  return readDeclaredSheets(
    {
      bytes,
      directory,
      contentTypes: contentTypes.contentTypes,
      workbookPartName,
      relationships: workbookRelationships.relationships,
      budget,
      limits,
    },
    declaredSheets.sheets
  );
}

/**
 * One part, by its LOWER-CASE name in the directory, inflated under the shared budget.
 *
 * A MISSING PART IS `xlsx_part_missing` AND NOT A CRASH. Every caller of this function is asking for a part the format
 * requires, so the absence is a fact about the file rather than a defect in the reader — and it is reported as one.
 */
function inflateNamed(
  bytes: Buffer,
  directory: DocxZipDirectory,
  budget: PartBudget,
  key: string
): InflatedPart | XlsxReaderFailure {
  const entry = directory.byKey.get(key);

  if (!entry) return refuse(XLSX_EXTRACTION_FAILURES.xlsx_part_missing);

  return budget.read(bytes, entry);
}

/** Everything the sheet loop needs that does not change between sheets. */
interface SheetReadContext {
  readonly bytes: Buffer;
  readonly directory: DocxZipDirectory;
  readonly contentTypes: DocxContentTypes;
  readonly workbookPartName: string;
  readonly relationships: readonly DocxRelationship[];
  readonly budget: PartBudget;
  readonly limits: XlsxReaderLimits;
}

/**
 * The sheet loop: workbook order, one part per sheet, under every budget at once.
 *
 * THE THREE OUTCOMES FOR A DECLARED SHEET, and each is a decision rather than a fallthrough:
 *
 *   * A WORKSHEET IN A VISIBLE TAB IS READ. Its part is resolved from its relationship, its declared content type must be
 *     the worksheet type, and its bytes are inflated under what is left of the budget;
 *   * A HIDDEN WORKSHEET IS COUNTED AND SKIPPED — see the policy on `readXlsxWorkbook`;
 *   * A CHART OR DIALOG SHEET IS COUNTED AND SKIPPED, because neither carries a `<c>` grid: their content is a drawing or
 *     a legacy dialog, and the data a chart plots lives in a worksheet this loop already reads.
 *
 * A MACRO SHEET IS REFUSED, though: an Excel 4.0 macro sheet is executable content, and a package that carries one is a
 * package this phase declines by policy rather than one it cannot parse.
 *
 * `maxWorksheets` COUNTS WHAT IS READ, not what is declared: a workbook with forty hidden sheets and two visible ones is
 * two worksheets of work. The declared list is bounded anyway by the element ceiling on the workbook part.
 */
function readDeclaredSheets(
  context: SheetReadContext,
  sheets: readonly SheetDeclaration[]
): XlsxWorkbookResult {
  const { bytes, directory, contentTypes, workbookPartName, relationships, budget, limits } =
    context;

  const byId = new Map(
    relationships.map((relationship) => [relationship.id, relationship] as const)
  );
  const sharedStrings = createSharedStringsLookup(
    bytes,
    directory,
    contentTypes,
    workbookPartName,
    relationships,
    budget,
    limits
  );

  const progress: ReadProgress = { cellsRead: 0, textChars: 0 };
  const worksheets: XlsxWorksheet[] = [];
  let skippedHiddenSheets = 0;
  let skippedOtherSheets = 0;

  for (const sheet of sheets) {
    const relationship = byId.get(sheet.relationshipId);

    if (!relationship) return refuse(XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid);

    if (relationship.targetMode.toLowerCase() === 'external') {
      return refuse(XLSX_EXTRACTION_FAILURES.xlsx_external_relationship);
    }

    if (relationship.type !== WORKSHEET_RELATIONSHIP) {
      if (relationship.type.toLowerCase().includes(MACROSHEET_FRAGMENT)) {
        return refuse(XLSX_EXTRACTION_FAILURES.xlsx_macro_enabled);
      }

      if (
        relationship.type === CHARTSHEET_RELATIONSHIP ||
        relationship.type === DIALOGSHEET_RELATIONSHIP
      ) {
        skippedOtherSheets += 1;

        continue;
      }

      return refuse(XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid);
    }

    if (sheet.hidden) {
      skippedHiddenSheets += 1;

      continue;
    }

    if (worksheets.length >= limits.maxWorksheets) {
      return refuse(XLSX_EXTRACTION_FAILURES.xlsx_worksheet_limit_exceeded);
    }

    const partName = resolveRelationshipTarget(workbookPartName, relationship.target);

    if (partName === null) return refuse(XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid);

    if (declaredContentType(contentTypes, partName.toLowerCase()) !== WORKSHEET_CONTENT_TYPE) {
      return refuse(XLSX_EXTRACTION_FAILURES.xlsx_content_type_invalid);
    }

    const part = inflateNamed(bytes, directory, budget, partName.toLowerCase());

    if (part.ok === false) return part;

    const read = readWorksheetPart(part.xml, sheet.name, limits, sharedStrings, progress);

    if (!read.ok) return read;

    worksheets.push(read.worksheet);
  }

  return {
    ok: true,
    workbook: {
      worksheets,
      cellsRead: progress.cellsRead,
      sharedStringsRead: sharedStrings.size(),
      skippedHiddenSheets,
      skippedOtherSheets,
    },
  };
}

/**
 * Renders a read workbook into the text this phase indexes — ONE DETERMINISTIC STRING, bounded as it is built.
 *
 * THE LAYOUT, and why each line exists:
 *
 *   * a SHEET NAME on its own line, because a value's meaning often depends on which tab it was on, and a reader
 *     searching for a column header needs to see the sheet it belongs to;
 *   * one line per ROW, cells joined by `CELL_SEPARATOR`. Column alignment is preserved INSIDE a row — an interior empty
 *     cell keeps its place — which is what a reader comparing two rows needs in order to line the columns up;
 *   * NO LINE FOR A ROW WITH NO TEXT, and no line for a sheet with no rows. A workbook of mostly empty grid produces no
 *     passages at all rather than hundreds of blank ones.
 *
 * THE CHARACTER CEILING IS ENFORCED WHILE BUILDING, not after. Checking `text.length` on a finished string would mean
 * holding a string far larger than the ceiling in memory before refusing it; `pushLine` refuses the moment the total
 * would cross `maxChars`, so the largest text this function ever holds is the ceiling itself. The refusal is returned as
 * `xlsx_text_limit_exceeded`, never as a truncation: a truncated workbook in Search would answer some queries with a
 * confidence the file cannot support.
 */
export function renderXlsxWorkbookText(
  workbook: XlsxWorkbook,
  maxChars: number = XLSX_EXTRACTION_LIMITS.MAX_TEXT_CHARS
): { readonly ok: true; readonly text: string } | XlsxReaderFailure {
  const lines: string[] = [];
  let total = 0;

  const push = (line: string): boolean => {
    const next = total + line.length + (lines.length === 0 ? 0 : 1);

    if (next > maxChars) return false;

    total = next;
    lines.push(line);

    return true;
  };

  for (const worksheet of workbook.worksheets) {
    if (worksheet.rows.length === 0) continue;

    if (!push(worksheet.name)) {
      return refuse(XLSX_EXTRACTION_FAILURES.xlsx_text_limit_exceeded);
    }

    for (const row of worksheet.rows) {
      if (!push(row.join(CELL_SEPARATOR))) {
        return refuse(XLSX_EXTRACTION_FAILURES.xlsx_text_limit_exceeded);
      }
    }
  }

  return { ok: true, text: lines.join('\n') };
}

/**
 * One workbook's bytes in, its text out — or the bounded reason it contributed none.
 *
 * THIS IS THE FUNCTION THE WORKER CALLS, and the whole reason it exists as one call is that the thread must not be able to
 * compose the steps differently: read, render, refuse when there is nothing to index. In particular the LAST check is not
 * an optimisation. `xlsx_no_text` for a workbook that was read completely and says nothing is what keeps an empty
 * extraction from reaching the projection as a success — an empty success is the one state that would silently withdraw a
 * letter from Search, and it is exactly the state a "did it throw?" API cannot distinguish from a good answer.
 */
export function extractXlsxWorkbookText(
  bytes: Buffer,
  limits: XlsxReaderLimits = standardXlsxReaderLimits()
): XlsxTextExtractionResult {
  const read = readXlsxWorkbook(bytes, limits);

  if (!read.ok) return { extracted: false, failure: read.failure };

  const rendered = renderXlsxWorkbookText(read.workbook, limits.maxTextChars);

  if (!rendered.ok) return { extracted: false, failure: rendered.failure };

  if (rendered.text.trim().length === 0) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_no_text };
  }

  return {
    extracted: true,
    text: rendered.text,
    worksheetCount: read.workbook.worksheets.length,
    cellsRead: read.workbook.cellsRead,
    sharedStringsRead: read.workbook.sharedStringsRead,
    textChars: rendered.text.length,
  };
}
