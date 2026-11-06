/**
 * PHASE SEARCH-CORRESPONDENCE-6: WHAT IS READABLE IN A WORD DOCUMENT, EXTRACTED IN DOCUMENT ORDER.
 *
 * WHAT THIS FILE IS. It walks the main document part of a validated OPC package and produces the document's readable
 * text: paragraphs in order, tables with their rows and cells kept apart, list and heading text in place, Persian and
 * Arabic characters untouched, and a deterministic layout that the existing Search normalizer and passage planner
 * already understand. It is a PURE FUNCTION of one XML buffer: no clock, no locale, no configuration, no randomness,
 * no network, no filesystem, and no second normalizer.
 *
 * WHAT IT EXTRACTS, NAMED EXACTLY, because "we extract Word documents" is not a claim anyone can test:
 *
 *   INCLUDED
 *     `w:p`             a paragraph       -> one line
 *     `w:t`             literal text      -> the characters themselves, in run order
 *     `w:tbl`           a table           -> its rows, in order
 *     `w:tr`            a table row       -> one line: cells joined by ` | `
 *     `w:tc`            a table cell      -> its paragraphs, joined by a space
 *     `w:tab`           a tab             -> one space
 *     `w:br` / `w:cr`   a line break      -> a newline inside the paragraph
 *     `w:noBreakHyphen` a non-breaking hyphen -> `-`
 *     `w:ins` `w:moveTo` `w:hyperlink` `w:sdt` `w:smartTag` `w:customXml`
 *                       ordinary wrappers: their `w:t` children ARE readable text
 *     `w:hyperlink`     DISPLAY TEXT ONLY. The relationship id and the anchor are attributes, never text, and the
 *                       relationship part is never opened — so a URL that exists only as a target cannot be indexed.
 *     `w:fldSimple`     its CACHED RESULT (the `w:t` children). Its `w:instr` ATTRIBUTE is an instruction, not text.
 *
 *   EXCLUDED, AND WHY EACH ONE IS EXCLUDED RATHER THAN MERELY ABSENT
 *     `w:t` inside `w:del` `w:delText` `w:moveFrom` `w:cellDel`
 *                       DELETED revision text. It is in the package, it is not in the document a reader sees, and
 *                       indexing it would make a retracted sentence findable.
 *     `w:instrText` `w:delInstrText` `w:fldData`
 *                       field INSTRUCTIONS and field data. `MERGEFIELD`/`REF` codes are not prose, and an instruction
 *                       is machine state rather than something an author wrote.
 *     `w:drawing` `w:pict` `w:txbxContent` `w:object`
 *                       text boxes, shapes and embedded objects. A text box IS visible, and excluding it is a DECLARED
 *                       LIMITATION: reaching its text reliably means descending into drawing markup this phase does
 *                       not otherwise model, and half-reading it would be worse than saying so. No OLE payload, no
 *                       image and no embedded document is ever parsed, which is the property that matters most.
 *     `mc:AlternateContent`
 *                       one branch is the visible one and the other is a FALLBACK. Reading either alone silently drops
 *                       text a reader sees; reading both duplicates it. Refusing to choose is the honest option.
 *     `w:altChunk`      an embedded or external part this phase never opens.
 *     `w:rPrChange` `w:pPrChange`
 *                       revision HISTORY: the OLD properties of a run or paragraph. This is precisely where a past
 *                       `w:vanish` would otherwise hide text that is visible today.
 *     `w:rt`            phonetic ruby annotations: a duplicate of the base text, and not the text itself.
 *     `w:commentReference` `w:commentRangeStart` `w:commentRangeEnd` `w:annotationRef`
 *                       comments. They live in a separate part this phase never opens, and their markers carry no text.
 *     `w:footnoteReference` `w:endnoteReference`
 *                       the reference MARK in the body. The notes themselves are `word/footnotes.xml` and
 *                       `word/endnotes.xml` — separate parts this phase does not read (a declared limitation).
 *
 * HEADERS AND FOOTERS ARE NOT READ EITHER, and that is a decision rather than an omission: they are separate parts
 * reached through `w:headerReference`/`w:footerReference`, and including them would mean following relationships,
 * resolving them per section, and de-duplicating a part several sections may share — a second package read this phase
 * does not perform. The limitation is stated in the report.
 *
 * HIDDEN CONTENT, AND WHY THE RULE IS THE ONE IT IS. A `w:vanish` in a RUN's `w:rPr` means that run's text is hidden in
 * every normal view, so it contributes nothing. A `w:vanish` in the PARAGRAPH MARK's `w:rPr` (inside `w:pPr`) means the
 * paragraph mark is hidden — and Word writes BOTH when a whole paragraph is hidden. This phase therefore treats a
 * hidden paragraph mark as a hidden paragraph, because a false exclusion loses one search result while a false
 * inclusion makes retracted or internal text findable, and the phase's instruction is to exclude the ambiguous case
 * rather than guess. That a run's `w:rPr` must PRECEDE its text is not a wish: it is what the WordprocessingML
 * schema's element order requires, so the decision is always made before the characters arrive.
 *
 * THE LAYOUT, STATED AS A CONTRACT, because the tests assert it exactly:
 *
 *   a paragraph                   -> `text\n`
 *   a row of two cells            -> `left | right\n`
 *   a cell with two paragraphs    -> `first second | next`
 *   a nested table inside a cell  -> flattened into that cell, in place, its rows joined like any other content
 *
 * ` | ` AND NOTHING AMBIGUOUS is the separator because the alternative — concatenating cells — turns `Cell A` and
 * `Cell B` into `CellACellB`: one word nobody wrote, and a false positive nothing can explain. ` | ` survives the
 * shared normalizer as a separator, so `A` and `B` stay two tokens.
 *
 * WHAT IS NOT DONE HERE, ON PURPOSE. No ZWNJ removal, no yeh/kaf folding, no digit mapping, no bidi reordering, no
 * whitespace collapsing: those belong to the extractor's shared normalizer and then to the Search pipeline, applied
 * once to both the indexed text and the query. A second implementation here would be a second answer to "what is a
 * word". WordprocessingML stores text in LOGICAL order — unlike a PDF's content stream — so there is nothing to
 * reverse either, and this phase performs no directional correction at all.
 */
import { DOCX_EXTRACTION_LIMITS, DOCX_PACKAGE_LIMITS } from './docx-extraction-contract';
import type { DocxExtractionFailure } from './docx-extraction-contract';
import { walkXml } from './docx-ooxml-package';
import type { DocxXmlElement } from './docx-ooxml-package';

/**
 * The bounds the text reader is handed. An INPUT, like the package reader's, so a spec can lower either one and prove
 * the refusal without building an 80 001-character document.
 */
export interface DocxTextLimits {
  readonly maxXmlElements: number;
  readonly maxTextChars: number;
}

/** What a successful walk produced. Counts only — never a fragment of the text. */
export interface DocxDocumentText {
  /** The document's text, in document order, with the layout described above. */
  readonly text: string;
  /** Paragraphs that produced text. A hidden or empty paragraph is not one. */
  readonly paragraphCount: number;
  /** `w:tbl` elements walked, including nested ones. */
  readonly tableCount: number;
  /** `w:tc` elements walked, including nested ones. */
  readonly tableCellCount: number;
  readonly textChars: number;
}

export type DocxDocumentTextResult =
  | { readonly ok: true; readonly document: DocxDocumentText }
  | { readonly ok: false; readonly failure: DocxExtractionFailure };

/**
 * The production bounds, assembled from the contract's constants.
 *
 * THE ONE TRANSLATION between this reader's argument names and the contract's declarations. A default parameter would
 * be a second copy of a security constant; a factory with an override map is a single copy plus a way for a spec to
 * tighten it.
 */
export function standardDocxTextLimits(overrides: Partial<DocxTextLimits> = {}): DocxTextLimits {
  return {
    maxXmlElements: DOCX_PACKAGE_LIMITS.MAX_XML_ELEMENTS,
    maxTextChars: DOCX_EXTRACTION_LIMITS.MAX_TEXT_CHARS,
    ...overrides,
  };
}

/**
 * SUBTREES THAT CONTRIBUTE NO TEXT, by name.
 *
 * EVERY MEMBER IS A DECISION WITH A REASON IN THE HEADER, and the set is a set rather than a chain of `if`s so that the
 * question "is this element excluded?" has exactly one answer that a spec can enumerate. Exclusion is implemented as a
 * DEPTH COUNTER rather than a boolean: entering a suppressed subtree opens one, and only its own closing tag closes it,
 * so a `w:drawing` nested inside another `w:drawing` cannot un-suppress itself halfway through.
 */
const SUPPRESSED_SUBTREES: ReadonlySet<string> = new Set([
  // deleted and moved-away revisions
  'w:del',
  'w:delText',
  'w:delInstrText',
  'w:moveFrom',
  'w:cellDel',
  // field instructions and field data
  'w:instrText',
  'w:fldData',
  // drawings, text boxes and embedded objects
  'w:drawing',
  'w:pict',
  'w:txbxContent',
  'w:object',
  'mc:AlternateContent',
  'w:altChunk',
  // revision history
  'w:rPrChange',
  'w:pPrChange',
  // phonetic annotations
  'w:rt',
  // comment markers and note reference marks
  'w:commentReference',
  'w:commentRangeStart',
  'w:commentRangeEnd',
  'w:annotationRef',
  'w:footnoteReference',
  'w:endnoteReference',
  // separator and continuation-separator marks
  'w:separator',
  'w:continuationSeparator',
]);

/** The cell separator, constant so the documented contract and the assertions cannot drift apart. */
const CELL_SEPARATOR = ' | ';

/** One open `w:tc`: the paragraphs it has produced so far, in order. */
interface CellFrame {
  readonly paragraphs: string[];
}

/** One open `w:tr`: the rendered text of its cells, in order. */
interface RowFrame {
  readonly cells: string[];
}

/** `w:val` values WordprocessingML uses for an OFF toggle. Anything else — including an absent attribute — is ON. */
const OFF_VALUES: ReadonlySet<string> = new Set(['0', 'false', 'off']);

/** True when a property element (`w:vanish`, `w:specVanish`, ...) is switched ON. */
function isToggleOn(element: DocxXmlElement): boolean {
  const value = element.attributes['w:val'];
  if (typeof value !== 'string') return true;

  return !OFF_VALUES.has(value.trim().toLowerCase());
}

/**
 * THE WALK — and the only place in this phase where a Word document becomes text.
 *
 * IT IS ONE PASS, FORWARD, WITH THREE STACKS: open element names (for parent-sensitive decisions), open cells, and open
 * rows. Nothing is re-read, nothing is sorted, and nothing is buffered except the current paragraph, so the memory this
 * uses is proportional to the deepest table nesting rather than to the document.
 *
 * THE ORDER OF THE CHECKS IN `onElement` IS THE ORDER OF THE POLICIES, and it is why the suppression counter comes
 * before the switch: once inside a suppressed subtree, the only thing that matters is where that subtree ends.
 *
 * A REFUSAL STOPS THE WALK. `onElement` returns the failure, which `walkXml` turns into an abort — so a document that
 * crosses the character ceiling is never walked to the end of its text.
 */
export function extractWordprocessingmlText(
  xml: Buffer,
  limits: DocxTextLimits
): DocxDocumentTextResult {
  const lines: string[] = [];
  const cellStack: CellFrame[] = [];
  const rowStack: RowFrame[] = [];
  /** One flag per open `w:r`: true when that run's `w:rPr` carried `w:vanish`. */
  const hiddenRuns: boolean[] = [];
  /** Open element names, innermost last. Names only, because every decision here is written in terms of names. */
  const open: string[] = [];

  let paragraphText = '';
  let paragraphDepth = 0;
  let paragraphMarkHidden = false;
  let suppressionDepth = 0;
  let inRunProperties = false;
  let inParagraphMarkProperties = false;
  let textChars = 0;
  let paragraphCount = 0;
  let tableCount = 0;
  let tableCellCount = 0;

  /** Set once a bound is crossed; `onElement` reports it, which is what stops the walk. */
  let failure: DocxExtractionFailure | null = null;

  /** The character ceiling, checked on every append so it is crossed by at most one text node. */
  const checkTextBudget = (): void => {
    if (failure === null && textChars > limits.maxTextChars) failure = 'docx_limit_exceeded';
  };

  /** Appends inline content to the CURRENT paragraph. Text with no open paragraph has no line to belong to, so it is
   * dropped: WordprocessingML does not allow it, and inventing a line would invent a passage. */
  const appendInline = (value: string): void => {
    if (paragraphDepth === 0 || failure !== null) return;

    paragraphText += value;
    textChars += value.length;
    checkTextBudget();
  };

  /** Where a finished line goes: into the open cell when there is one, into the document otherwise. */
  const emitLine = (value: string): void => {
    if (value.length === 0) return;

    if (cellStack.length > 0) cellStack[cellStack.length - 1].paragraphs.push(value);
    else lines.push(value);
  };

  /**
   * THE OPENING OF AN ELEMENT: the only opportunity to decide that something visible has begun.
   *
   * `open` IS PUSHED FIRST, even for a suppressed element, so that the closing tags stay balanced. Suppression is a
   * DEPTH, not a flag: entering a suppressed subtree in a suppressed subtree adds one, and every closing tag removes
   * one, so the walk cannot resume early.
   */
  const onElement = (element: DocxXmlElement): DocxExtractionFailure | null => {
    if (failure !== null) return failure;

    const name = element.name;
    open.push(name);

    if (suppressionDepth > 0) {
      suppressionDepth += 1;
      return null;
    }

    if (SUPPRESSED_SUBTREES.has(name)) {
      suppressionDepth = 1;
      return null;
    }

    const parent = open.length >= 2 ? open[open.length - 2] : '';

    switch (name) {
      case 'w:p':
        paragraphDepth += 1;
        paragraphText = '';
        paragraphMarkHidden = false;
        return null;

      case 'w:r':
        hiddenRuns.push(false);
        return null;

      case 'w:rPr':
        // TWO DIFFERENT `w:rPr` ELEMENTS SHARE ONE NAME: a run's own properties, and the PARAGRAPH MARK's properties
        // inside `w:pPr`. Which one this is has to be decided from the parent, because that is the only difference
        // WordprocessingML gives.
        if (parent === 'w:r') inRunProperties = true;
        else if (parent === 'w:pPr') inParagraphMarkProperties = true;
        return null;

      case 'w:vanish':
        // THE DECISION IS MADE HERE, BEFORE ANY TEXT ARRIVES, and that is a property of the format rather than a
        // hope: `w:rPr` precedes the runs' `w:t` children, so a hidden run is known to be hidden before its
        // characters are offered.
        if (inRunProperties && hiddenRuns.length > 0) {
          hiddenRuns[hiddenRuns.length - 1] = isToggleOn(element);
        } else if (inParagraphMarkProperties) {
          paragraphMarkHidden = isToggleOn(element);
        }
        return null;

      case 'w:tbl':
        tableCount += 1;
        return null;

      case 'w:tr':
        rowStack.push({ cells: [] });
        return null;

      case 'w:tc':
        tableCellCount += 1;
        cellStack.push({ paragraphs: [] });
        return null;

      case 'w:tab':
        // `w:tab` IS TWO DIFFERENT THINGS: a tab character in a run, and a TAB STOP DEFINITION inside `w:pPr/w:tabs`.
        // Only the first is content, and only the first is inside a run.
        if (parent !== 'w:tabs') appendInline(' ');
        return null;

      case 'w:br':
      case 'w:cr':
        appendInline('\n');
        return null;

      case 'w:noBreakHyphen':
        appendInline('-');
        return null;

      case 'w:softHyphen':
        // A soft hyphen is a discretionary break, not a character: it is invisible until its line is justified, and
        // writing it here would put a hyphen in the middle of a word that a reader never sees hyphenated.
        return null;

      default:
        return null;
    }
  };

  /**
   * THE CLOSING OF AN ELEMENT: the only opportunity to decide that something visible has ENDED.
   *
   * THE PARAGRAPH IS FINALISED HERE, and hidden-ness is decided at this moment for both halves: the run flags are
   * already applied character by character, and the paragraph mark's flag is finally known. A hidden paragraph mark
   * means the whole paragraph is hidden — Word writes both `w:vanish`es when a user hides a paragraph — so its text is
   * dropped whole rather than half-indexed.
   */
  const onClose = (name: string): void => {
    open.pop();

    if (suppressionDepth > 0) {
      suppressionDepth -= 1;
      return;
    }

    switch (name) {
      case 'w:p': {
        paragraphDepth -= 1;

        const text = paragraphText.trim();
        paragraphText = '';

        if (!paragraphMarkHidden && text.length > 0) {
          paragraphCount += 1;
          emitLine(text);
        }

        paragraphMarkHidden = false;
        return;
      }

      case 'w:tc': {
        const cell = cellStack.pop();
        const text = (cell?.paragraphs ?? [])
          .filter((part) => part.length > 0)
          .join(' ')
          .trim();
        const row = rowStack[rowStack.length - 1];

        // A CELL OUTSIDE A ROW is not a shape WordprocessingML allows, and the text is kept rather than lost: a
        // malformed wrapper is not a reason to drop a sentence a reader can see.
        if (row) row.cells.push(text);
        else emitLine(text);

        return;
      }

      case 'w:tr': {
        const row = rowStack.pop();
        const text = (row?.cells ?? [])
          .filter((part) => part.length > 0)
          .join(CELL_SEPARATOR)
          .trim();

        // A ROW INSIDE A CELL IS A NESTED TABLE, and `emitLine` puts its rendered row into the enclosing cell's
        // paragraphs — so nesting flattens in place, in document order, without a second code path.
        emitLine(text);
        return;
      }

      case 'w:r':
        hiddenRuns.pop();
        return;

      case 'w:rPr':
        inRunProperties = false;
        inParagraphMarkProperties = false;
        return;

      default:
        return;
    }
  };

  /**
   * A TEXT NODE. Exactly one element carries readable text, and it is `w:t`.
   *
   * THE `w:t` TEST IS ON THE INNERMOST OPEN ELEMENT, not on the text's position in a run, because that is the only way
   * to tell `w:t` from `w:instrText` — a legitimate `w:r` child whose text is a field INSTRUCTION. Both are text nodes
   * inside a run; only one of them is prose.
   */
  const onText = (raw: string): void => {
    if (suppressionDepth > 0 || failure !== null) return;
    if (open[open.length - 1] !== 'w:t') return;
    if (hiddenRuns.length > 0 && hiddenRuns[hiddenRuns.length - 1]) return;

    appendInline(raw);
  };

  const problem = walkXml(xml, limits, { onElement, onClose, onText });

  if (problem) return { ok: false, failure: problem.failure };
  if (failure !== null) return { ok: false, failure };

  const text = lines.join('\n').trim();

  // AN EMPTY DOCUMENT IS A REFUSAL, NOT A SUCCESS WITH NOTHING IN IT: "extracted zero characters" and "extracted the
  // characters zero" have to be told apart by the pipeline that decides whether to withdraw a projection.
  if (text.length === 0) return { ok: false, failure: 'docx_no_text' };

  return {
    ok: true,
    document: { text, paragraphCount, tableCount, tableCellCount, textChars },
  };
}
