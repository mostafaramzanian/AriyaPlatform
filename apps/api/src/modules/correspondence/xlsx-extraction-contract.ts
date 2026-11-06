/**
 * PHASE SEARCH-CORRESPONDENCE-8: THE XLSX CONTRACT — one MIME type, one closed failure vocabulary, and every ceiling a
 * spreadsheet reader is given.
 *
 * WHY THIS FILE EXISTS, AND WHY IT HAS NO IMPORTS AT ALL. Exactly the reason `docx-extraction-contract.ts` states for
 * itself, one format later: four components have to agree on the same two decisions — "what did this attempt fail at"
 * and "how much of it is allowed" — and they run in three different places:
 *
 *   * `xlsx-text-extraction.ts`        the entry point on the application's own thread: the cheap checks, the worker's
 *                                      spawn, and the timer that decides whether to keep waiting;
 *   * `xlsx-ooxml-workbook.ts`         the workbook reader, which runs INSIDE the worker thread and consumes the ZIP,
 *                                      OPC and XML primitives of `docx-ooxml-package.ts`;
 *   * `xlsx-text-extraction.worker.ts` the thread that hosts the reader.
 *
 * The worker must be able to load the vocabulary and the limits WITHOUT loading the entry point, because the entry point
 * pulls in `node:worker_threads`, the storage-independent request plumbing and the worker's own path resolution — none
 * of which belongs in a thread that is only allowed to read one buffer. A dependency-free module is what makes the
 * isolation boundary cheap.
 *
 * WHICH BOUND OWNS WHICH NUMBER, and why none of them is a round number chosen for comfort:
 *
 *   4 MiB     `MAX_OBJECT_READ_BYTES` — the storage abstraction's own hard bound for any single server-side read. No
 *             ceiling here may reach it; 3 MiB leaves a mebibyte of headroom, exactly as the DOCX ceiling does.
 *   80 000    the extractor's character ceiling, restated in `MAX_TEXT_CHARS` below and PINNED to
 *             `MAX_ATTACHMENT_CONTENT_CHARS` by `xlsx-text-extraction.spec.ts`, because a copy that could drift
 *             silently is a copy that would one day claim coverage it did not have.
 *   2 000     `LETTER_SEARCH_CHUNK_CHARS` — one passage's bound, which turns the character ceiling into a passage count.
 *             Nothing here changes it.
 *   12 MiB    the aggregate inflated budget. IT IS LARGER THAN THE COMPRESSED CEILING ON PURPOSE, and that is not
 *             generosity: a worksheet of repeated administrative values compresses at roughly 8–12×, so a 1.5 MiB
 *             workbook legitimately inflates past 12 MiB. The budget bounds the WORK the reader may do; the per-part
 *             and per-entry ceilings bound any single allocation.
 *
 * DETERMINISTIC BY CONSTRUCTION. No clock, no locale, no configuration, no randomness, no network, no filesystem. Every
 * consumer of these values is a pure function of the bytes it is handed.
 */

/** The one MIME type this phase adds. Matched against the row's stored type, never inferred from a name. */
export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** True when the route's stored type is the one this phase reads. Case- and space-tolerant, like the route. */
export function isXlsxMimeType(mimeType: string | null | undefined): boolean {
  return typeof mimeType === 'string' && mimeType.trim().toLowerCase() === XLSX_MIME_TYPE;
}

/**
 * The byte ceiling for an XLSX's content extraction.
 *
 * THE SAME 3 MiB AS THE DOCX CEILING, from the same derivation rather than by imitation: the character ceiling implies
 * at most ~160 KB of UTF-8 Persian, the XML that carries those characters repeats an element name around every cell,
 * and the outer bound is the storage read. A spreadsheet is the format where the headroom matters LEAST — a 20 000-cell
 * workbook of Persian text is a few hundred kilobytes — so a larger ceiling would only admit files whose content the
 * passage family could not carry anyway.
 *
 * It is a DECLARED PARTIAL LIMIT: a spreadsheet above it produces `size_limit_exceeded`, is never read, and is never
 * content-indexed — while its file NAME keeps working exactly as it did before this phase.
 */
export const MAX_XLSX_CONTENT_BYTES = 3 * 1024 * 1024;

/**
 * EVERY PACKAGE BOUND. Each has a test against it, and each bounds the ZIP/OPC layer rather than the content.
 *
 * THE ENTRY COUNT IS LOWER THAN THE DOCX ONE (256 against 512) because a workbook with 32 worksheets, one shared-string
 * table and one relationship file per sheet needs well under a hundred parts, and because a spreadsheet's natural
 * expansion shape is "many parts", not "one long document". The per-entry and aggregate inflated budgets are this
 * phase's declared ceilings; the compression-ratio and part-name bounds are the DOCX reader's own numbers, kept
 * IDENTICAL so that one ZIP policy governs both formats instead of two that could drift apart.
 */
export const XLSX_PACKAGE_LIMITS = {
  /** Package entries, counting every part and every relationship file. */
  MAX_ENTRIES: 256,
  /**
   * One entry's DECLARED uncompressed size, read from the central directory before the entry is touched — and the
   * per-part bound for the parts this reader inflates.
   */
  MAX_ENTRY_UNCOMPRESSED_BYTES: 4 * 1024 * 1024,
  /** The total of the DECLARED uncompressed sizes of the parts this reader actually inflates. */
  MAX_INFLATED_BYTES: 12 * 1024 * 1024,
  /** How far one entry may expand: declared uncompressed bytes divided by compressed bytes. */
  MAX_COMPRESSION_RATIO: 200,
  /** OPC part names are short; this refuses a name long enough to be a payload. */
  MAX_PART_NAME_LENGTH: 200,
  /** Relationships across every relationship part this reader opens. */
  MAX_RELATIONSHIPS: 512,
  /** Elements per XML part, which bounds one part's parse without bounding the whole workbook's. */
  MAX_XML_ELEMENTS: 200_000,
} as const;

/**
 * EVERY CONTENT BOUND — the limits that are about what a workbook CONTAINS rather than about how it is packaged.
 *
 * TWO KINDS LIVE HERE, AND THE DIFFERENCE MATTERS AT THE PROJECTION. The structural limits (worksheets, cells, shared
 * strings, XML depth) describe a workbook this phase declines to interpret; the text limits describe one whose text
 * would not fit the passage family. Both are REFUSALS WITH A CODE, never truncations: the phase's central promise is
 * that a successful result means every eligible cell was read, and a limit that silently dropped the twentieth
 * worksheet would break exactly that promise for exactly the query nobody tested.
 */
export const XLSX_EXTRACTION_LIMITS = {
  /**
   * The characters this phase will return. Pinned to `MAX_ATTACHMENT_CONTENT_CHARS` by
   * `xlsx-text-extraction.spec.ts`, NOT imported from it: this module must stay dependency-free (see the header), and
   * the spec asserts the equality against both constants so the copy cannot drift unnoticed.
   */
  MAX_TEXT_CHARS: 80_000,
  /**
   * Worksheets this reader will walk. A real workbook has one to a dozen; 32 leaves room for a year of monthly sheets
   * while keeping the per-workbook work linear and small.
   */
  MAX_WORKSHEETS: 32,
  /** Cells across every INCLUDED worksheet. 20 000 is roughly a 200×100 table — more than any letter carries. */
  MAX_CELLS: 20_000,
  /** Shared-string items. A table's distinct values; the same order of magnitude as the cell ceiling, deliberately. */
  MAX_SHARED_STRINGS: 20_000,
  /**
   * One cell's text. Longer than any cell a person writes, and short enough that the aggregate ceiling is reachable in
   * a bounded number of cells rather than only through the aggregate check.
   */
  MAX_CELL_TEXT_CHARS: 8_000,
  /**
   * XML nesting depth. OOXML's own schemas nest a handful of levels; 64 is two orders of magnitude of headroom and far
   * below the depth at which a recursive walk becomes a stack question.
   */
  MAX_XML_DEPTH: 64,
  /** The wall-clock budget for one parse. On expiry the thread is TERMINATED, which is the only real bound in Node. */
  PARSE_TIMEOUT_MS: 8_000,
  /** The worker's old-generation heap: a reader walking untrusted structure must fail at a ceiling, not the machine's. */
  WORKER_HEAP_MB: 256,
  /** The worker's young-generation heap: small, because nothing durable is allocated in it. */
  WORKER_YOUNG_HEAP_MB: 32,
} as const;

/**
 * The `#c` passage family's ceiling, restated so the arithmetic that connects the two ceilings is visible in one place.
 *
 * Character ceiling divided by `LETTER_SEARCH_CHUNK_CHARS` (2 000) is this number, and
 * `xlsx-text-extraction.spec.ts` pins it against the real passage constants. Nothing here changes either bound; this is
 * the statement that a spreadsheet cannot produce more attachment-content passages than the family was sized for.
 */
export const XLSX_MAX_PASSAGES = 40;

/**
 * THE FAILURE VOCABULARY OF THIS PHASE — a CLOSED set of machine states, one per distinguishable cause.
 *
 * WHY IT IS ITS OWN SET rather than the shared `ATTACHMENT_CONTENT_SKIP_REASONS`: the same reason
 * `DOCX_EXTRACTION_FAILURES` is its own. Several of these describe the ATTEMPT (`timeout`, `resource_limit`,
 * `parser_internal_error`) rather than the file, and the projection must treat those OPPOSITELY to the rest — a loaded
 * machine must never withdraw a projection that is still correct. Keeping the machine codes separate means there is ONE
 * place, `XLSX_FAILURE_SKIP_REASONS` in `attachment-text-extraction.ts`, where a code becomes an operator-facing reason
 * and, with it, a decision about whether an existing projection is withdrawn. The dependency therefore runs one way.
 *
 * THE PAIRS THAT LOOK REDUNDANT AND ARE NOT. `xlsx_entry_rejected` (an entry the PACKAGE policy refused) is distinct
 * from `xlsx_limit_exceeded` (the package as a whole crossed a declared budget), and both are distinct from
 * `xlsx_cell_limit_exceeded` (a workbook whose CONTENT is too large to interpret). An operator reading a count of these
 * needs to know which of the three happened: the first is a hostile file, the second is a large one, and the third is a
 * shape this phase declines to interpret rather than a file that failed.
 */
export const XLSX_EXTRACTION_FAILURES = {
  /**
   * The bytes are an OLE/Compound File: a legacy binary `.xls`, or an encrypted Office package.
   *
   * The two share a container and this phase holds no key, so they are reported together — and both are refused BY NAME
   * rather than as "a broken ZIP", which would send an operator looking for the wrong problem.
   */
  xlsx_ole_container: 'xlsx_ole_container',
  /** An entry of the package is encrypted. */
  xlsx_encrypted: 'xlsx_encrypted',
  /** A macro-enabled content type is declared, or a VBA project is present: a POLICY refusal, not a parse failure. */
  xlsx_macro_enabled: 'xlsx_macro_enabled',
  /** The row's own stored NAME and its declared XLSX type contradict each other. */
  xlsx_type_conflict: 'xlsx_type_conflict',
  /** The row is declared XLSX and the bytes carry no ZIP local header at all. */
  xlsx_signature_missing: 'xlsx_signature_missing',
  /** The object is larger than `MAX_XLSX_CONTENT_BYTES`, measured on the object, never trusted from a column. */
  xlsx_size_limit_exceeded: 'xlsx_size_limit_exceeded',
  /** The ZIP container is broken or hostile: no end record, a truncated directory, an inflated length that disagrees. */
  xlsx_package_invalid: 'xlsx_package_invalid',
  /** An entry violates the package policy: a traversal, a duplicate name, or an over-expanding entry. */
  xlsx_entry_rejected: 'xlsx_entry_rejected',
  /**
   * THE PACKAGE crossed a declared budget: too many entries, an entry's declared size beyond the per-part ceiling, or
   * an allowance already spent when the next part asked for its bytes.
   *
   * DISTINCT FROM `xlsx_entry_rejected` on purpose. Both come out of the same reader, and they mean different things to
   * whoever reads the counters: `entry_rejected` is a NAME or a SHAPE that no legitimate producer emits, while this one
   * is a package that is simply larger than this phase is willing to inflate. The second is a capacity answer, and an
   * operator who cannot tell them apart will spend a day looking for an attack in a big file.
   */
  xlsx_limit_exceeded: 'xlsx_limit_exceeded',
  /** A structure this phase deliberately does not read: ZIP64, an unknown compression method, a CDATA section. */
  xlsx_unsupported_feature: 'xlsx_unsupported_feature',
  /** A required OOXML part is absent: the content-type map, the package relationships, or the workbook part itself. */
  xlsx_part_missing: 'xlsx_part_missing',
  /** The workbook part's declared content type is not a spreadsheet main type. */
  xlsx_content_type_invalid: 'xlsx_content_type_invalid',
  /** A relationship required to interpret the workbook is missing, malformed, or of the wrong type. */
  xlsx_relationship_invalid: 'xlsx_relationship_invalid',
  /**
   * A relationship points OUTSIDE the package — an external workbook link, for instance.
   *
   * REFUSED RATHER THAN FOLLOWED, and refused rather than ignored: an external link is part of the document whose
   * content this phase cannot see, so reading everything else and reporting success would break the one claim the
   * contract is built on. A workbook that depends on a file we cannot read is a workbook we do not read.
   */
  xlsx_external_relationship: 'xlsx_external_relationship',
  /** A part that had to be read is not well-formed XML, or carries a DTD, an entity reference, or a mismatched tag. */
  xlsx_xml_invalid: 'xlsx_xml_invalid',
  /** A part exceeded `MAX_XML_ELEMENTS`, `MAX_RELATIONSHIPS` or `MAX_XML_DEPTH`: a shape no real workbook has. */
  xlsx_xml_complexity_exceeded: 'xlsx_xml_complexity_exceeded',
  /** More worksheets than `MAX_WORKSHEETS`. */
  xlsx_worksheet_limit_exceeded: 'xlsx_worksheet_limit_exceeded',
  /** More cells than `MAX_CELLS` across the included worksheets. */
  xlsx_cell_limit_exceeded: 'xlsx_cell_limit_exceeded',
  /** One cell's text is longer than `MAX_CELL_TEXT_CHARS`. */
  xlsx_cell_text_limit_exceeded: 'xlsx_cell_text_limit_exceeded',
  /** More shared-string items than `MAX_SHARED_STRINGS`. */
  xlsx_shared_string_limit_exceeded: 'xlsx_shared_string_limit_exceeded',
  /** The rendered text is longer than `MAX_TEXT_CHARS`, so the passage family could not carry it. */
  xlsx_text_limit_exceeded: 'xlsx_text_limit_exceeded',
  /** The workbook was read completely and carries no readable cell text at all. */
  xlsx_no_text: 'xlsx_no_text',
  /** The parse did not finish inside `PARSE_TIMEOUT_MS`; the thread was terminated. */
  xlsx_parser_timeout: 'xlsx_parser_timeout',
  /** The parser thread died — its heap, its stack, or the machine's — before it answered. */
  xlsx_parser_resource_limit: 'xlsx_parser_resource_limit',
  /** Nothing else fits: the worker could not be started, or answered with a shape this module does not accept. */
  xlsx_parser_internal_error: 'xlsx_parser_internal_error',
} as const;

export type XlsxExtractionFailure =
  (typeof XLSX_EXTRACTION_FAILURES)[keyof typeof XLSX_EXTRACTION_FAILURES];

/**
 * A runtime guard, so a message that crossed a thread boundary cannot invent a reason.
 *
 * `Object.values` over the record above IS the membership test: there is no second list to keep in step, so a failure
 * cannot be added in one place and forgotten in the other — the same technique `docx-extraction-contract.ts` uses, and
 * the same one `attachment-text-extraction.spec.ts` exercises. Without it, a string arriving from a thread would become
 * an operator-facing reason nobody declared, and the projection would have no rule for it.
 */
export function isXlsxExtractionFailure(value: unknown): value is XlsxExtractionFailure {
  return (
    typeof value === 'string' &&
    (Object.values(XLSX_EXTRACTION_FAILURES) as readonly string[]).includes(value)
  );
}

/**
 * What one XLSX extraction concluded — the SAME discriminated-union shape every other attachment family uses, for the
 * same reason: "here is the workbook's text" and "this workbook contributed nothing, and this is why" must not be
 * representable as one nullable string, because the caller's next decision (index it, or record why not) is different
 * in the two cases and a `null` cannot say which one happened.
 *
 * `extracted: true` DOES NOT MEAN "the file is fine": it means every eligible cell of a workbook this reader fully
 * interpreted was rendered, in workbook order, and the result is at most `MAX_TEXT_CHARS` long. A workbook that crossed
 * a declared ceiling is `extracted: false` with the code that names the ceiling.
 *
 * THE COUNTS RIDE ALONG ONLY AS COUNTS. `worksheetCount`, `cellsRead`, `sharedStringsRead` and `textChars` let a
 * sanitized log line and this phase's own evidence say how much STRUCTURE a workbook carried without revealing a single
 * cell of it — the same privacy rule `docx`'s result obeys.
 */
export type XlsxTextExtractionResult =
  | {
      readonly extracted: true;
      /** The workbook's text, in workbook order. Normalization belongs to the callers' shared normalizer. */
      readonly text: string;
      readonly worksheetCount: number;
      readonly cellsRead: number;
      readonly sharedStringsRead: number;
      readonly textChars: number;
    }
  | { readonly extracted: false; readonly failure: XlsxExtractionFailure };
