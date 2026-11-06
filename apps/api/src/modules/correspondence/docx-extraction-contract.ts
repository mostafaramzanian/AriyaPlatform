/**
 * PHASE SEARCH-CORRESPONDENCE-6: THE CONTRACT FOUR COMPONENTS HAVE TO AGREE ON.
 *
 * WHY THIS FILE EXISTS, AND WHY IT HAS NO IMPORTS AT ALL. Four things read the same two decisions — "what did this
 * attempt fail at" and "how much of it is allowed" — and they run in three different places:
 *
 *   * `docx-text-extraction.ts`        the entry point on the application's own thread: the cheap checks, the
 *                                      worker's spawn, and the ceiling that decides whether spawning one is worth it;
 *   * `docx-ooxml-package.ts`          the ZIP/OOXML package reader, which runs INSIDE the worker thread;
 *   * `docx-wordprocessingml.ts`       the WordprocessingML text reader, which also runs inside the worker;
 *   * `docx-text-extraction.worker.ts` the thread that runs the two readers above.
 *
 * The worker must be able to load the vocabulary and the limits WITHOUT loading the entry point: the entry point
 * pulls in `node:worker_threads`, `node:fs` and the worker-resolution logic, none of which a worker should need. A
 * dependency-free module is therefore not tidiness — it is what makes the isolation boundary cheap, and what keeps
 * `require('node:worker_threads')` out of a thread that is only allowed to read one buffer.
 *
 * WHICH BOUND OWNS WHICH NUMBER. Everything here is a DECLARED CEILING with a test against it, and every one was
 * chosen from a measurement or from a bound that already exists in this repository rather than from taste:
 *
 *   4 MiB   `MAX_OBJECT_READ_BYTES` — the storage abstraction's own hard bound for any single server-side read.
 *           No ceiling here may reach it, or this phase could become the reason a process holds an object the
 *           storage contract forbids.
 *   2 MiB   `MAX_PDF_CONTENT_BYTES` — the PDF ceiling, the floor a DOCX ceiling is argued against below.
 *   512 KiB `MAX_ATTACHMENT_CONTENT_BYTES` — the TEXT family's ceiling, derived from the passage ceiling for UTF-8
 *           Persian. A floor to exceed, not a value to reuse: a DOCX carrying the same characters is larger.
 *   80 000  `MAX_ATTACHMENT_CONTENT_CHARS` — the extractor's character ceiling, restated in `MAX_TEXT_CHARS` below
 *           and pinned against the original by a spec, exactly as `pdf-text-extraction.ts` restates it. A copy that
 *           could drift silently is a copy that would one day claim complete coverage it did not have.
 *   2 000   `LETTER_SEARCH_CHUNK_CHARS` — one passage's bound, which is what turns the character ceiling into a
 *           passage count. Nothing here changes it.
 *
 * DETERMINISTIC BY CONSTRUCTION. No clock, no locale, no configuration, no randomness, no network, no filesystem.
 * Every function that consumes these values is a pure function of the bytes it is handed.
 */

/** The one MIME type this phase adds. Compared by the shared eligibility rule, never inferred from a name. */
export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** True when the route's stored type is the one this phase reads. Case- and space-tolerant, like the route. */
export function isDocxMimeType(mimeType: string | null | undefined): boolean {
  return typeof mimeType === 'string' && mimeType.trim().toLowerCase() === DOCX_MIME_TYPE;
}

/**
 * The byte ceiling for a DOCX's content extraction.
 *
 * WHY IT IS THREE MEBIBYTES, AND WHY THAT IS NOT AN ARBITRARY MIDDLE VALUE.
 *
 * The extracted-text ceiling implies at most ~160 KB of UTF-8 Persian, and the XML that carries those characters
 * inflates the visible text by a small constant factor (element names, run properties, style references) — so a DOCX
 * whose TEXT this phase could index is comfortably under one mebibyte. The rest of a real letter's file size is the
 * parts this phase deliberately never reads: `word/media/*` images, an embedded font subset, a scanned signature.
 * Those are exactly the bytes that make an ordinary Word letter several megabytes, and refusing such a letter
 * because of a picture nobody searches would be a silent product failure dressed as a safety rule — the same mistake
 * `MAX_PDF_CONTENT_BYTES` was written to avoid for object tables and compressed content streams.
 *
 * So the ceiling is set by the OUTER bound rather than by the text: `MAX_OBJECT_READ_BYTES` (4 MiB) less a quarter,
 * which leaves a mebibyte of headroom under the storage contract's own hard limit. It is deliberately LARGER than
 * the PDF ceiling, and it is still a DECLARED PARTIAL LIMIT: a DOCX above it produces `size_limit_exceeded`, is never
 * read, and is never content-indexed — while its file NAME keeps working exactly as it did before this phase.
 *
 * The three relations are pinned by `docx-text-extraction.spec.ts`: above the text ceiling, above the PDF ceiling,
 * and below the storage read bound. A future edit that breaks any of them is a test failure, not a review question.
 */
export const MAX_DOCX_CONTENT_BYTES = 3 * 1024 * 1024;

/**
 * EVERY BOUND A DOCX READER IS GIVEN. Each one has a test against it, and each is justified where it is declared.
 *
 * TWO KINDS OF LIMIT LIVE HERE, AND THEY ARE NOT THE SAME KIND OF THING:
 *
 *   * the PACKAGE limits bound what the ZIP layer will even look at — how many entries exist, how large one may
 *     claim to be, how far one may be expanded, and how many relationships a package may declare. They are checked
 *     against the ZIP CENTRAL DIRECTORY, which is a table the package itself carries, so a refusal costs a table
 *     read rather than an allocation;
 *   * the PARSER limits bound what the XML layer will build — how many elements it will walk and how many
 *     characters it will accumulate. They are checked as the document is walked, so an oversized document stops at
 *     a declared ceiling instead of after the memory has already been taken.
 *
 * WHAT IS DELIBERATELY ABSENT: any limit on the number of PAGES, and any notion of a page at all. WordprocessingML
 * is a flow format; page breaks are a rendering decision the producer may or may not have recorded. This phase reads
 * document ORDER, which is what the format actually holds, and its report says so.
 */
export const DOCX_PACKAGE_LIMITS = {
  /**
   * Package entries, counting every part and every relationship file.
   *
   * A Word letter's package holds roughly a dozen parts. 512 is therefore two orders of magnitude of headroom for a
   * document with many styles, headers and media parts — while staying far below the tens of thousands an
   * expansion-shaped package would declare, and low enough that the central directory itself (46 bytes plus a name
   * per entry) can be walked without allocating anything proportional to the file.
   */
  MAX_ENTRIES: 512,
  /**
   * One entry's DECLARED uncompressed size, read from the central directory before the entry is touched.
   *
   * The bound that makes a decompression bomb cost a table read. It is also the per-part XML bound, because the only
   * parts this phase inflates are XML parts: a `word/document.xml` above this could not be indexed by the character
   * ceiling anyway.
   */
  MAX_ENTRY_UNCOMPRESSED_BYTES: 2 * 1024 * 1024,
  /**
   * The total of the DECLARED uncompressed sizes of the parts this phase actually inflates.
   *
   * NOT the whole package: entries the phase never reads are never expanded, so their declarations must not be able
   * to refuse a legitimate document. This budget covers the three parts that ARE read — the content-type map, the
   * package relationships and the main document — and is deliberately close to their sum rather than generous.
   */
  MAX_INFLATED_BYTES: 4 * 1024 * 1024,
  /**
   * How far one entry may expand: declared uncompressed bytes divided by compressed bytes.
   *
   * MEASURED, not assumed. `[Content_Types].xml` — the most repetitive part of a real package — compresses to a
   * ratio near 20. 200 therefore refuses nothing a real producer writes while refusing the four-orders-of-magnitude
   * shapes a bomb is built from. It is a SECOND line of defence behind the declared sizes above, because a header
   * can lie about its sizes and only the inflate call itself can be trusted to stop.
   */
  MAX_COMPRESSION_RATIO: 200,
  /**
   * The longest part name accepted. The longest name in a real package is well under 80 characters
   * (`word/theme/theme1.xml` is 21); 200 leaves room for a producer's generated media names.
   */
  MAX_PART_NAME_LENGTH: 200,
  /**
   * Relationships a single relationship part may declare. `_rels/.rels` of a Word document holds two or three;
   * `word/_rels/document.xml.rels` holds one per hyperlink, image and header. 256 is generous for a real letter and
   * bounded enough that the relationship walk cannot become the expensive part of a parse.
   */
  MAX_RELATIONSHIPS: 256,
  /**
   * XML elements this phase will walk in one part.
   *
   * A paragraph is roughly six elements (p, r, rPr, rFonts, sz, t), so 400 000 elements is on the order of 60 000
   * paragraphs — and the character ceiling stops the walk long before that for any document that has text. The limit
   * exists for the document that has NO text and an enormous number of empty elements: without it, "walk the tree"
   * would be unbounded work on a tiny compressed input.
   */
  MAX_XML_ELEMENTS: 400_000,
} as const;

/**
 * The characters this phase will hand back, and the wall-clock and heap the worker that produces them is allowed.
 *
 * THE CHARACTER CEILING IS A RESTATEMENT, NOT A NEW POLICY. It is `MAX_ATTACHMENT_CONTENT_CHARS` — the SAME number
 * the text and PDF families obey — because "one document" must mean one thing to the passage planner whichever
 * format it came from. The spec pins the two together, so a change to one that the other missed is a test failure.
 */
export const DOCX_EXTRACTION_LIMITS = {
  /** The characters this phase will return. Pinned to `MAX_ATTACHMENT_CONTENT_CHARS` by spec. */
  MAX_TEXT_CHARS: 80_000,
  /**
   * The wall-clock budget for the whole parse, MEASURED. A worker's start-up costs a few hundred milliseconds on this
   * machine, and walking a text-bearing `word/document.xml` costs well under a tenth of a second. The PDF parser's
   * budget is eight seconds because a PDF's cost is not proportional to its size; a package read plus one XML walk
   * has no such property, so this budget sits an order of magnitude above the measured cost of the work it bounds.
   * When it expires the worker is TERMINATED — the process is never left holding a parser thread.
   */
  PARSE_TIMEOUT_MS: 8_000,
  /**
   * The worker's old-generation heap. A reader walking untrusted structure must fail at a DECLARED ceiling instead of
   * following the machine's. Crossing it terminates the thread and is reported as `docx_parser_resource_limit`.
   */
  WORKER_HEAP_MB: 256,
  /** The worker's young-generation heap: small, because nothing durable is allocated in it. */
  WORKER_YOUNG_HEAP_MB: 32,
} as const;

/**
 * The `#c` passage family's ceiling, restated so this file's own specs can pin the arithmetic.
 *
 * IT IS NOT IMPORTED FROM `letter-search-passages.ts` because this module must stay dependency-free (see the header).
 * The relationship that matters — the character ceiling divided by the passage field bound equals the passage ceiling
 * — is asserted by `docx-text-extraction.spec.ts` against BOTH constants, so the copy cannot drift unnoticed.
 */
export const DOCX_MAX_PASSAGES = 40;

/**
 * THE FAILURE VOCABULARY OF THIS PHASE — a CLOSED set of machine states, one per distinguishable cause.
 *
 * WHY IT IS ITS OWN SET RATHER THAN THE SHARED `ATTACHMENT_CONTENT_SKIP_REASONS`. Exactly the reason
 * `PDF_EXTRACTION_FAILURES` is: several of these describe the ATTEMPT (`timeout`, `resource_limit`,
 * `parser_internal_error`) rather than the file, and the projection must treat those OPPOSITELY to the rest. Keeping
 * the machine codes separate means there is ONE place — `DOCX_FAILURE_SKIP_REASONS` in
 * `attachment-text-extraction.ts` — where a code becomes an operator-facing reason and, with it, a decision about
 * whether an existing projection is withdrawn. This module therefore knows nothing about the projection, and the
 * dependency runs one way only.
 *
 * EVERY MEMBER IS REACHABLE, and each names the fact an operator has to act on. Several exist precisely because
 * MERGING them would hide that fact: `docx_macro_enabled` is a policy refusal, `docx_ole_container` is a format this
 * repository never claimed to read, `docx_encrypted` is a password, and `docx_package_invalid` is a corrupt or
 * hostile container. "It did not work" is not an operator message.
 */
export const DOCX_EXTRACTION_FAILURES = {
  /** An entry is encrypted, or the package is one this phase cannot read without a key. */
  docx_encrypted: 'docx_encrypted',
  /**
   * The bytes are not a ZIP package at all: they are an OLE/Compound File.
   *
   * THE TWO REAL-FILE CASES THIS COVERS, stated because the folder is where they differ: a LEGACY `.doc` (whose
   * content stream is named `WordDocument`) and an ENCRYPTED Office package (whose streams are `EncryptionInfo` and
   * `EncryptedPackage`) are both OLE containers. Telling them apart needs a Compound File reader — a format this
   * phase does not implement and whose scope the mission excludes. Reporting them together is therefore the honest
   * answer rather than a conflation: neither is readable here, neither produces a passage, and BOTH keep their
   * file-name passage. The report says so explicitly.
   */
  docx_ole_container: 'docx_ole_container',
  /** The package is macro-enabled: a `.docm` content type, or a VBA project part. Out of scope by policy. */
  docx_macro_enabled: 'docx_macro_enabled',
  /** The row's own stored NAME and its declared DOCX type contradict each other. */
  docx_type_conflict: 'docx_type_conflict',
  /** The row is declared DOCX and the bytes carry no ZIP local header at all. */
  docx_signature_missing: 'docx_signature_missing',
  /** The object is larger than `MAX_DOCX_CONTENT_BYTES`, measured on the object, never trusted from a column. */
  docx_size_limit_exceeded: 'docx_size_limit_exceeded',
  /**
   * The ZIP container itself is broken: no end-of-central-directory record, a truncated directory, a local header
   * that disagrees with the directory, or a CRC that does not match the inflated bytes.
   */
  docx_package_invalid: 'docx_package_invalid',
  /**
   * An entry violates the package policy: a traversal or absolute name, a duplicate part, an oversized entry, or one
   * whose declared expansion ratio is beyond `MAX_COMPRESSION_RATIO`.
   */
  docx_entry_rejected: 'docx_entry_rejected',
  /**
   * A structure this phase deliberately does not read: a ZIP64 container, an unknown compression method, or a CDATA
   * section inside a part it must read.
   */
  docx_unsupported_feature: 'docx_unsupported_feature',
  /** A required OOXML part is absent: the content-type map, the package relationships, or the main document. */
  docx_part_missing: 'docx_part_missing',
  /** The main document part's declared content type is not the wordprocessingml main type. */
  docx_content_type_invalid: 'docx_content_type_invalid',
  /** A part that had to be read is not well-formed XML, or carries a DTD, an entity reference or a mismatch. */
  docx_xml_invalid: 'docx_xml_invalid',
  /** The package, its inflated total, its relationship count, its element count or its text crossed a ceiling. */
  docx_limit_exceeded: 'docx_limit_exceeded',
  /** The document was read completely and carries no readable text at all. */
  docx_no_text: 'docx_no_text',
  /** The parse did not finish inside `PARSE_TIMEOUT_MS`; the thread was terminated. */
  docx_parser_timeout: 'docx_parser_timeout',
  /** The parser thread died — its heap, its stack, or the machine's — before it answered. */
  docx_parser_resource_limit: 'docx_parser_resource_limit',
  /** Nothing else fits: the worker could not be started, or answered with a shape this module does not accept. */
  docx_parser_internal_error: 'docx_parser_internal_error',
} as const;

export type DocxExtractionFailure =
  (typeof DOCX_EXTRACTION_FAILURES)[keyof typeof DOCX_EXTRACTION_FAILURES];

/**
 * A runtime guard, so a message that crossed a thread boundary cannot invent a reason.
 *
 * `Object.values` over the record above IS the membership test: there is no second list to keep in step, so a new
 * failure cannot be added to one place and forgotten in the other.
 */
export function isDocxExtractionFailure(value: unknown): value is DocxExtractionFailure {
  return (
    typeof value === 'string' &&
    (Object.values(DOCX_EXTRACTION_FAILURES) as readonly string[]).includes(value)
  );
}

/**
 * What one DOCX extraction concluded — the SAME discriminated-union shape the text and PDF families use, for the same
 * reason: "here is the document's text" and "this document contributed nothing, and this is why" must not be
 * representable as one nullable string.
 *
 * THE COUNTS RIDE ALONG ONLY AS COUNTS. `paragraphCount`, `tableCount`, `tableCellCount` and `textChars` let a
 * sanitized log line and this phase's own E2E evidence say how much STRUCTURE a document carried without revealing a
 * word of it. No page count, because a flow format has no pages.
 */
export type DocxTextExtractionResult =
  | {
      readonly extracted: true;
      /** The document's own text, in document order. Normalization belongs to the callers' shared normalizer. */
      readonly text: string;
      readonly paragraphCount: number;
      readonly tableCount: number;
      readonly tableCellCount: number;
      readonly textChars: number;
    }
  | { readonly extracted: false; readonly failure: DocxExtractionFailure };
