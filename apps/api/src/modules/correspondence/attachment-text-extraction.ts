/**
 * PHASE SEARCH-CORRESPONDENCE-4: THE FIRST REAL ATTACHMENT-CONTENT EXTRACTOR.
 *
 * WHAT THIS FILE IS. The previous phase made an attachment's DISPLAY NAME searchable and said, explicitly,
 * that it read no byte of any file. This file is the other end of that boundary: it turns the actual bytes of
 * a stored attachment — bytes that came from outside this process — into bounded, deterministic plain text.
 * Three things follow from "the input is untrusted", and each is enforced here rather than promised:
 *
 *   * THE DECLARED TYPE IS NOT EVIDENCE. The upload route takes `file.mimetype` STRAIGHT FROM THE MULTIPART
 *     HEADER (`correspondence-attachment.service.ts` checks only that it is in an allowlist), so a client can
 *     label anything `text/plain`. The declared type therefore decides only whether extraction is ATTEMPTED;
 *     the bytes decide whether it SUCCEEDS, and a binary payload wearing a text label is refused with
 *     `invalid_signature` instead of being indexed as mojibake.
 *   * NOTHING IS EXECUTED AND NOTHING IS CONTAINER-WALKED. No formula evaluation, no macro, no script, no
 *     archive traversal, no embedded-object extraction — none is implemented, because the formats accepted
 *     here are read as a DECODED BYTE STREAM. The family that would need a container reader (the
 *     `application/zip`-based Office formats) is deliberately not among them: what cannot be reached cannot
 *     be exploited, which is a stronger statement than "the parser is configured safely".
 *   * EVERY RESOURCE IS BOUNDED BY A DECLARED, TESTED CONSTANT: a byte ceiling, a character ceiling, a
 *     passage ceiling and a wall-clock budget. Exceeding any of them produces an explicit non-extracted
 *     STATUS with zero passages — never a truncated document claimed as complete.
 *
 * THE SELECTED FORMATS, AND WHY THEY ARE THE EVIDENCE-BASED FIRST CHOICE
 * ---------------------------------------------------------------------
 * `text/plain` and `text/csv`, chosen against the repository rather than against convention:
 *
 *   * BOTH ARE GENUINELY ACCEPTED — `ALLOWED_ATTACHMENT_MIME_TYPES` (the route's own allowlist) contains
 *     both, and both are stored through the module's existing MinIO path unchanged.
 *   * NO NEW DEPENDENCY IS NEEDED, AND NONE WAS ADDED. `package.json` declares `docx` (a WRITER) and
 *     `exceljs`, and NOT ONE PDF, DOCX, XLSX or legacy-Office EXTRACTOR. The previous phase's matrix rates
 *     these two EASY and every other accepted type MEDIUM to HARD, each requiring a parser this repository
 *     does not have. Selecting PDF or DOCX would mean introducing an unvetted parser, which this phase's own
 *     dependency policy forbids doing for convenience.
 *   * ONE ARCHITECTURE COVERS BOTH, so they are one family rather than two features: one decoder, one window
 *     planner, one identity rule. Each accepted MIME is nevertheless validated and tested INDEPENDENTLY.
 *   * THEY ARE TEXT LAYERS BY CONSTRUCTION: no OCR gap, no embedded content, and no divergence between what a
 *     reader sees and what the bytes contain.
 *
 * WHAT IS DELIBERATELY NOT EXTRACTED, AND WHY
 *   * `application/pdf` — EXTRACTED, since PHASE SEARCH-CORRESPONDENCE-5, by a real parser (`pdfjs-dist`) running in
 *     a terminable worker thread with a declared byte, page, item, character, heap and wall-clock ceiling. Its text
 *     layer only: a SCANNED PDF has none, and is reported as `pdf_no_text_layer` rather than OCR'd. The parser
 *     lives in `pdf-text-extraction.ts`; this file dispatches to it and keeps the shared normalizer, so text from a
 *     PDF and text from a `.txt` file are prepared identically.
 *   * `.docx` / `.xlsx` — both need a ZIP container reader plus XML parsing with entity hardening. `exceljs`
 *     exists here as a WRITER; reading untrusted uploads with a writer stack is a new security surface taken
 *     on for convenience, and neither is required to prove the vertical slice.
 *   * `application/msword` (legacy OLE) and `application/zip` — no parser, and archives are out of scope.
 *   * Images — OCR is out of scope, and inventing text nobody authored is the one outcome an index built for
 *     search must not produce.
 *
 * For every one of those the FILENAME family keeps working exactly as before: an unsupported attachment is
 * still findable by its name and simply contributes no content passage. That is what the status/`reason` pair
 * below is for — a non-extracted file is a STATE the system reports, not an error it hides.
 *
 * WHAT IS NOT NORMALIZED HERE. Yeh/kaf folding, digit folding and ZWNJ removal belong to the SEARCH pipeline
 * (`buildSearchText`/`normalizeForQuery`); doing any of it here would create a second, drifting answer to
 * "what is a word". The output is the document's own characters — de-control-charactered and
 * whitespace-collapsed, nothing more — so the index and the query path agree by construction. ZWNJ (U+200C)
 * in particular is KEPT: it is meaningful Persian orthography, and the normalizer decides its fate.
 *
 * DETERMINISTIC BY CONSTRUCTION: a pure function of the bytes. No clock, no locale, no configuration, no
 * randomness, no network. Identical bytes always produce identical text — which is what lets the projection
 * be compared, the index be rebuilt idempotently, and reconciliation detect drift.
 */
import {
  MAX_PDF_CONTENT_BYTES,
  PDF_EXTRACTION_FAILURES,
  PDF_MIME_TYPE,
  extractPdfTextLayer,
  isPdfMimeType,
  type PdfExtractionFailure,
} from './pdf-text-extraction';
import {
  DOCX_EXTRACTION_FAILURES,
  DOCX_MIME_TYPE,
  MAX_DOCX_CONTENT_BYTES,
  isDocxMimeType,
  type DocxExtractionFailure,
} from './docx-extraction-contract';
import { extractDocxText } from './docx-text-extraction';
import {
  MAX_XLSX_CONTENT_BYTES,
  XLSX_EXTRACTION_FAILURES,
  XLSX_MIME_TYPE,
  isXlsxMimeType,
  type XlsxExtractionFailure,
} from './xlsx-extraction-contract';
import { extractXlsxText } from './xlsx-text-extraction';

/**
 * The accepted MIME types, and they are the ROUTE'S OWN strings.
 *
 * A set rather than a branch inside the extractor, so that the two facts the pipeline must agree on — "may
 * this be attempted" (here) and "is this still eligible right now" (the adapter, at authorization time) — are
 * answered by ONE function, `attachmentContentEligibility`.
 */
export const SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES: ReadonlySet<string> = new Set([
  'text/plain',
  'text/csv',
  // PHASE SEARCH-CORRESPONDENCE-5. The route already accepts it; what changed is that this phase can now READ it —
  // its text layer, through the isolated parser in `pdf-text-extraction.ts`. It is in the SAME set rather than in a
  // second one because the pipeline must agree with itself: "may this be attempted" and "is this still eligible at
  // authorization time" are one question with one answer.
  PDF_MIME_TYPE,
  // PHASE SEARCH-CORRESPONDENCE-6. The same reasoning, one format later: the route already accepts `.docx`, and what
  // changed is that this phase can READ it — its document text, through the isolated package and XML readers in
  // `docx-text-extraction.ts`. It joins the SAME set for the SAME reason: "may this be attempted" and "is this still
  // eligible at authorization time" must remain one question with one answer.
  DOCX_MIME_TYPE,
  // PHASE SEARCH-CORRESPONDENCE-8. The same reasoning a third time: the route already accepts `.xlsx`, and what
  // changed is that this phase can READ it — its cell text, through the isolated workbook reader in
  // `xlsx-text-extraction.ts`. It joins the SAME set for the SAME reason, so "may this be attempted" and "is this
  // still eligible at authorization time" remain one question with one answer.
  XLSX_MIME_TYPE,
]);

/**
 * The largest number of BYTES this phase will decode.
 *
 * MEASURED RATIONALE, not a taste for round numbers. The character ceiling below is 80 000, and UTF-8 Persian
 * costs two bytes per character, so a document that could still fit inside the passage ceiling is at most
 * ~160 KB. 512 KB is comfortably above that — it refuses nothing the passage ceiling would have accepted —
 * while staying small enough to decode synchronously inside a request: the spec measures a full 512 KB decode
 * well under 50 ms, and that measurement is what makes a post-commit extraction safe on the upload path.
 *
 * It is ALSO the byte bound handed to `IStorageProvider.readObject`, so an oversized object is refused while
 * it is still a stream and never becomes a buffer in this process.
 */
export const MAX_ATTACHMENT_CONTENT_BYTES = 512 * 1024;

/**
 * The byte ceiling that applies to ONE attachment, decided by its declared type.
 *
 * WHY THE CEILING IS PER FORMAT AND NOT ONE NUMBER. The 512 KiB above is measured for TEXT: UTF-8 Persian costs two
 * bytes a character, the character ceiling implies at most ~160 KB, and 512 KiB therefore refuses nothing the
 * passage ceiling would have accepted. A PDF carrying the same characters is bigger by construction — object
 * tables, compressed content streams, an embedded font subset — so applying the text ceiling to PDFs would refuse
 * ordinary correspondence for a reason that has nothing to do with its content.
 *
 * THE RULE IS STILL ONE RULE, evaluated the same way at projection time and at authorization time: `mimeType`
 * decides the ceiling and `size` is compared against it, and both are columns that never change for a row. That is
 * what keeps the two answers identical months apart. And both ceilings stay below `MAX_OBJECT_READ_BYTES` (4 MiB),
 * the storage abstraction's own hard bound on any single server-side read, so neither can be the value that makes a
 * process hold an object the storage contract forbids.
 */
export function attachmentContentByteCeiling(mimeType: string | null | undefined): number {
  if (isPdfMimeType(mimeType)) return MAX_PDF_CONTENT_BYTES;
  // PHASE SEARCH-CORRESPONDENCE-6: a DOCX is a compressed package whose XML repeats every element name around every
  // run of text, so the same letter costs more bytes than a PDF and far more than a `.txt`. Its ceiling is 3 MiB —
  // derived in `docx-extraction-contract.ts` from the storage read bound rather than from taste — and it is applied by
  // THIS function so that projection time and authorization time cannot disagree.
  if (isDocxMimeType(mimeType)) return MAX_DOCX_CONTENT_BYTES;
  // PHASE SEARCH-CORRESPONDENCE-8: an XLSX is the same kind of object — a ZIP of XML — and its ceiling is derived the
  // same way in `xlsx-extraction-contract.ts`. It is applied HERE, by the one function both the projection and the
  // adapter call, so the two answers cannot disagree about how large a spreadsheet may be.
  if (isXlsxMimeType(mimeType)) return MAX_XLSX_CONTENT_BYTES;

  return MAX_ATTACHMENT_CONTENT_BYTES;
}

/**
 * The largest number of CHARACTERS this phase will extract — `MAX_ATTACHMENT_CONTENT_CHUNKS` windows of
 * `LETTER_SEARCH_CHUNK_CHARS`. The three constants are pinned against each other by the spec, because a drift
 * between them is exactly how a claim of "complete coverage" becomes false.
 */
export const MAX_ATTACHMENT_CONTENT_CHARS = 80_000;

/** The wall-clock budget for reading one attachment's bytes. */
export const ATTACHMENT_CONTENT_READ_TIMEOUT_MS = 5_000;

/**
 * The safe, bounded failure vocabulary.
 *
 * Every member is a STATE rather than a crash: each is reported through `AttachmentContentExtraction.reason`,
 * logged sanitized, and used verbatim by reconciliation and the backfill's counters — so an operator can say
 * *why* a file contributed nothing without ever seeing its content.
 */
export const ATTACHMENT_CONTENT_SKIP_REASONS = {
  /** The declared MIME type is not one this phase reads. The file's NAME is still indexed. */
  unsupported_format: 'unsupported_format',
  /** The declared type is supported, but the bytes are not text: NUL bytes, control-heavy, or undecodable. */
  invalid_signature: 'invalid_signature',
  /** The declared type is one this phase reads, but the bytes are text of a DIFFERENT accepted kind. */
  mime_mismatch: 'mime_mismatch',
  /** The object is larger than `MAX_ATTACHMENT_CONTENT_BYTES`. */
  size_limit_exceeded: 'size_limit_exceeded',
  /** The extracted text needs more than `MAX_ATTACHMENT_CONTENT_CHARS` allows. */
  passage_limit_exceeded: 'passage_limit_exceeded',
  /** The document could not be decoded as any text encoding this phase accepts. */
  malformed_document: 'malformed_document',
  /** The bytes announce an encoding or a protected container this phase does not read. */
  encrypted_or_password_protected: 'encrypted_or_password_protected',
  /** The object is not in the store any more, or the store could not be reached. */
  storage_unavailable: 'storage_unavailable',
  /** The read did not finish inside its budget. */
  parser_timeout: 'parser_timeout',
  /** An unexpected failure while extracting. Never carries a parser message. */
  extractor_internal_error: 'extractor_internal_error',
  /**
   * The document decoded correctly and contains no text at all.
   *
   * ITS OWN REASON ON PURPOSE. An empty file is a valid document, not a malformed one and certainly not an
   * unsupported one, and an operator reading the counters must be able to tell "nobody wrote anything in it"
   * apart from "we could not read it".
   */
  empty_document: 'empty_document',
  /*
   * PHASE SEARCH-CORRESPONDENCE-5: the PDF family's own states.
   *
   * THEY ARE MEMBERS OF THIS VOCABULARY RATHER THAN A PRIVATE ONE, because an operator reading the backfill's
   * counters and a maintainer reading reconciliation must not have to learn two vocabularies for one attachment. The
   * parser reports these as machine codes (`PDF_EXTRACTION_FAILURES`) and `PDF_FAILURE_SKIP_REASONS` below is the
   * single place they are translated — so the operator's reason and the projection's prune decision cannot drift
   * apart.
   */
  /** The document is encrypted; its text cannot be read without a key this phase does not hold. */
  pdf_encrypted: 'pdf_encrypted',
  /** The bytes announce a PDF and are not one: broken cross-reference table, no object graph, malformed body. */
  pdf_structural_invalid: 'pdf_structural_invalid',
  /** The document opened and carries NO selectable text — a scan, an image-only export, an empty page set. */
  pdf_no_text_layer: 'pdf_no_text_layer',
  /** More pages than the parser is allowed to walk. */
  pdf_page_limit_exceeded: 'pdf_page_limit_exceeded',
  /** One page with more text items than the parser is allowed to read. */
  pdf_text_item_limit_exceeded: 'pdf_text_item_limit_exceeded',
  /** More characters than `MAX_ATTACHMENT_CONTENT_CHARS`. */
  pdf_text_limit_exceeded: 'pdf_text_limit_exceeded',
  /** The parse did not finish inside its budget; the thread was terminated. */
  pdf_parser_timeout: 'pdf_parser_timeout',
  /** The parser thread died under its declared heap or stack before it answered. */
  pdf_parser_resource_limit: 'pdf_parser_resource_limit',
  /** A feature of the document's own content that this parser cannot process. */
  pdf_unsupported_feature: 'pdf_unsupported_feature',
  /** The parser could not be started, or answered with a shape the extractor does not accept. */
  pdf_parser_internal_error: 'pdf_parser_internal_error',
  /** The row's own NAME contradicts its declared PDF type. */
  pdf_type_conflict: 'pdf_type_conflict',
  /** The row is declared `application/pdf` and the bytes carry no PDF header at all. */
  pdf_signature_missing: 'pdf_signature_missing',
  /** The object is larger than the ceiling that applies to its type. */
  pdf_size_limit_exceeded: 'pdf_size_limit_exceeded',
  /*
   * PHASE SEARCH-CORRESPONDENCE-6: the DOCX family's own states, in the SAME vocabulary for the same reason.
   *
   * Each name is the fact an operator has to act on, and several exist precisely because MERGING them would hide that
   * fact: `docx_macro_enabled` is a policy refusal, `docx_ole_container` is a format this repository never claimed to
   * read, `docx_encrypted` is a password, `docx_package_invalid` is a corrupt or hostile container, and
   * `docx_entry_rejected` is an entry the package policy refused. "It did not work" is not an operator message.
   */
  /** The package declares executable content, or carries a VBA project. A policy refusal, not a parse failure. */
  docx_macro_enabled: 'docx_macro_enabled',
  /**
   * An OLE compound file — a legacy `.doc`, or an encrypted Office package.
   *
   * Reported through `encrypted_or_password_protected` rather than as its own reason, because the two are the same
   * bytes and this phase cannot tell them apart without a key it does not hold. `DOCX_FAILURE_SKIP_REASONS` below is
   * where that decision lives.
   */
  docx_ole_container: 'docx_ole_container',
  /** An OPC package whose entries are encrypted. */
  docx_encrypted: 'docx_encrypted',
  /** The ZIP container is broken or hostile: no end record, a truncated directory, a CRC that does not match. */
  docx_package_invalid: 'docx_package_invalid',
  /** An entry violates the package policy: a traversal, a duplicate, an oversized or an over-expanding entry. */
  docx_entry_rejected: 'docx_entry_rejected',
  /** A structure this phase deliberately does not read: ZIP64, an unknown compression method, a CDATA section. */
  docx_unsupported_feature: 'docx_unsupported_feature',
  /** A required OOXML part is absent: the content-type map, the package relationships, or the main document. */
  docx_part_missing: 'docx_part_missing',
  /** The main document part is not declared as the wordprocessingml main type. */
  docx_content_type_invalid: 'docx_content_type_invalid',
  /** A part that had to be read is not well-formed XML, or carries a DTD. */
  docx_xml_invalid: 'docx_xml_invalid',
  /** The document was read completely and carries no readable text: every paragraph hidden, deleted or empty. */
  docx_no_text: 'docx_no_text',
  /** The parse did not finish inside its budget; the thread was terminated. */
  docx_parser_timeout: 'docx_parser_timeout',
  /** The parser thread died under its declared heap or stack before it answered. */
  docx_parser_resource_limit: 'docx_parser_resource_limit',
  /** The parser could not be started, or answered with a shape the extractor does not accept. */
  docx_parser_internal_error: 'docx_parser_internal_error',
  /*
   * PHASE SEARCH-CORRESPONDENCE-8: the XLSX family's own states, in the SAME vocabulary for the same reason.
   *
   * THE SET IS DELIBERATELY SMALLER THAN THE READER'S. The reader has twenty-five codes because an operator debugging a
   * workbook needs to know whether a cell exceeded its own bound or the workbook exceeded the sum of them; an OPERATOR
   * reading a skip reason needs the fact that changes what they do next. So `xlsx_cell_limit_exceeded`,
   * `xlsx_worksheet_limit_exceeded`, `xlsx_shared_string_limit_exceeded`, `xlsx_cell_text_limit_exceeded` and
   * `xlsx_xml_complexity_exceeded` all become the ONE reason `xlsx_limit_exceeded` — "this workbook is larger than this
   * phase will read" — while the reasons that call for different actions keep their own names:
   *
   *   * `xlsx_external_relationship` is its own name because it is the one refusal caused by something OUTSIDE the file:
   *     the workbook depends on another workbook, and no retry of THIS file will ever index it;
   *   * `xlsx_relationship_invalid` is its own name because it is the one refusal caused by the package contradicting
   *     itself about its own contents — a different repair, and a different producer bug, from a corrupt ZIP.
   */
  /** A macro-enabled package: a policy refusal, not a parse failure. */
  xlsx_macro_enabled: 'xlsx_macro_enabled',
  /** An OPC package whose entries are encrypted. */
  xlsx_encrypted: 'xlsx_encrypted',
  /** The ZIP container is broken or hostile: no end record, a truncated directory, a CRC that does not match. */
  xlsx_package_invalid: 'xlsx_package_invalid',
  /** An entry violates the package policy: a traversal, a duplicate, an oversized or an over-expanding entry. */
  xlsx_entry_rejected: 'xlsx_entry_rejected',
  /** The workbook crossed a declared bound: entries, cells, sheets, shared strings, XML shape, or characters. */
  xlsx_limit_exceeded: 'xlsx_limit_exceeded',
  /** A structure this phase deliberately does not read, or a cell type it does not recognise. */
  xlsx_unsupported_feature: 'xlsx_unsupported_feature',
  /** A required OOXML part is absent: the content-type map, a relationship file, the workbook, or a shared-string table. */
  xlsx_part_missing: 'xlsx_part_missing',
  /** A part's declared content type is not the one the format requires for it. */
  xlsx_content_type_invalid: 'xlsx_content_type_invalid',
  /** A relationship is missing, ambiguous, or points at a name the package policy refuses. */
  xlsx_relationship_invalid: 'xlsx_relationship_invalid',
  /** The workbook depends on a part OUTSIDE the package — an external workbook link. */
  xlsx_external_relationship: 'xlsx_external_relationship',
  /** A part that had to be read is not well-formed XML, or contradicts its own declarations. */
  xlsx_xml_invalid: 'xlsx_xml_invalid',
  /** The workbook was read completely and carries no readable cell text: every sheet hidden, or every cell empty. */
  xlsx_no_text: 'xlsx_no_text',
  /** The parse did not finish inside its budget; the thread was terminated. */
  xlsx_parser_timeout: 'xlsx_parser_timeout',
  /** The parser thread died under its declared heap or stack before it answered. */
  xlsx_parser_resource_limit: 'xlsx_parser_resource_limit',
  /** The parser could not be started, or answered with a shape the extractor does not accept. */
  xlsx_parser_internal_error: 'xlsx_parser_internal_error',
} as const;

/**
 * THE ONE TRANSLATION FROM PARSER CODES TO OPERATOR REASONS — a total map, so adding a failure code without deciding
 * what an operator should see is a compile error rather than a silent `undefined` in a log line.
 *
 * THE MAPPINGS THAT ARE NOT ONE-TO-ONE ARE THE INTERESTING ONES, and each is deliberate:
 *
 *   * `pdf_parser_timeout` and `pdf_parser_resource_limit` describe the ATTEMPT, not the file, so they map onto
 *     reasons the projection treats as TRANSIENT — see `DEFINITIVE_EXTRACTION_FAILURES` in
 *     `letter-search-source.service.ts`. A budget that expired on a loaded machine must not delete a projection that
 *     is still correct.
 *   * `pdf_type_conflict` maps onto `mime_mismatch` and `pdf_signature_missing` onto `invalid_signature`, because
 *     those are the two facts the existing vocabulary already names: the declaration and the bytes disagree.
 *   * `pdf_size_limit_exceeded` maps onto the shared `size_limit_exceeded`, so an operator sees ONE reason for "too
 *     big", whatever the format.
 */
export const PDF_FAILURE_SKIP_REASONS: Readonly<
  Record<PdfExtractionFailure, AttachmentContentSkipReason>
> = {
  [PDF_EXTRACTION_FAILURES.pdf_encrypted]: ATTACHMENT_CONTENT_SKIP_REASONS.pdf_encrypted,
  [PDF_EXTRACTION_FAILURES.pdf_structural_invalid]:
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_structural_invalid,
  [PDF_EXTRACTION_FAILURES.pdf_no_text_layer]: ATTACHMENT_CONTENT_SKIP_REASONS.pdf_no_text_layer,
  [PDF_EXTRACTION_FAILURES.pdf_page_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_page_limit_exceeded,
  [PDF_EXTRACTION_FAILURES.pdf_text_item_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_text_item_limit_exceeded,
  [PDF_EXTRACTION_FAILURES.pdf_text_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_text_limit_exceeded,
  [PDF_EXTRACTION_FAILURES.pdf_parser_timeout]: ATTACHMENT_CONTENT_SKIP_REASONS.pdf_parser_timeout,
  [PDF_EXTRACTION_FAILURES.pdf_parser_resource_limit]:
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_parser_resource_limit,
  [PDF_EXTRACTION_FAILURES.pdf_unsupported_feature]:
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_unsupported_feature,
  [PDF_EXTRACTION_FAILURES.pdf_parser_internal_error]:
    ATTACHMENT_CONTENT_SKIP_REASONS.pdf_parser_internal_error,
  [PDF_EXTRACTION_FAILURES.pdf_type_conflict]: ATTACHMENT_CONTENT_SKIP_REASONS.mime_mismatch,
  [PDF_EXTRACTION_FAILURES.pdf_signature_missing]:
    ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
  [PDF_EXTRACTION_FAILURES.pdf_size_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded,
};

/**
 * THE ONE TRANSLATION FROM DOCX CODES TO OPERATOR REASONS — a total map, so adding a code without deciding what an
 * operator should see is a compile error rather than a silent `undefined` in a log line.
 *
 * FOUR MAPPINGS ARE NOT ONE-TO-ONE, and each is deliberate:
 *
 *   * `docx_parser_timeout` and `docx_parser_resource_limit` describe the ATTEMPT, not the file, and keep their own
 *     reasons so the projection can treat them as TRANSIENT — a budget that expired on a loaded machine must not
 *     withdraw a projection that is still correct.
 *   * `docx_type_conflict` maps onto `mime_mismatch` and `docx_signature_missing` onto `invalid_signature`, because
 *     those are the two facts the existing vocabulary already names: the declaration and the bytes disagree.
 *   * `docx_ole_container` maps onto `encrypted_or_password_protected`, because a legacy `.doc` and a password-protected
 *     package are the SAME BYTES. Reporting them as one reason is honest: this phase can tell the file is one of the
 *     two and cannot tell which without a key it does not hold.
 *   * `docx_size_limit_exceeded` maps onto the shared `size_limit_exceeded` and `docx_limit_exceeded` onto
 *     `passage_limit_exceeded`, so an operator sees ONE reason for "too big" and one for "too much text", whatever the
 *     format. A document over the character ceiling is one the passage family cannot represent — the same product fact
 *     the text path reports.
 */
export const DOCX_FAILURE_SKIP_REASONS: Readonly<
  Record<DocxExtractionFailure, AttachmentContentSkipReason>
> = {
  [DOCX_EXTRACTION_FAILURES.docx_macro_enabled]: ATTACHMENT_CONTENT_SKIP_REASONS.docx_macro_enabled,
  [DOCX_EXTRACTION_FAILURES.docx_ole_container]:
    ATTACHMENT_CONTENT_SKIP_REASONS.encrypted_or_password_protected,
  [DOCX_EXTRACTION_FAILURES.docx_encrypted]: ATTACHMENT_CONTENT_SKIP_REASONS.docx_encrypted,
  [DOCX_EXTRACTION_FAILURES.docx_type_conflict]: ATTACHMENT_CONTENT_SKIP_REASONS.mime_mismatch,
  [DOCX_EXTRACTION_FAILURES.docx_signature_missing]:
    ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
  [DOCX_EXTRACTION_FAILURES.docx_size_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded,
  [DOCX_EXTRACTION_FAILURES.docx_package_invalid]:
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_package_invalid,
  [DOCX_EXTRACTION_FAILURES.docx_entry_rejected]:
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_entry_rejected,
  [DOCX_EXTRACTION_FAILURES.docx_unsupported_feature]:
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_unsupported_feature,
  [DOCX_EXTRACTION_FAILURES.docx_part_missing]: ATTACHMENT_CONTENT_SKIP_REASONS.docx_part_missing,
  [DOCX_EXTRACTION_FAILURES.docx_content_type_invalid]:
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_content_type_invalid,
  [DOCX_EXTRACTION_FAILURES.docx_xml_invalid]: ATTACHMENT_CONTENT_SKIP_REASONS.docx_xml_invalid,
  [DOCX_EXTRACTION_FAILURES.docx_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded,
  [DOCX_EXTRACTION_FAILURES.docx_no_text]: ATTACHMENT_CONTENT_SKIP_REASONS.docx_no_text,
  [DOCX_EXTRACTION_FAILURES.docx_parser_timeout]:
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_parser_timeout,
  [DOCX_EXTRACTION_FAILURES.docx_parser_resource_limit]:
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_parser_resource_limit,
  [DOCX_EXTRACTION_FAILURES.docx_parser_internal_error]:
    ATTACHMENT_CONTENT_SKIP_REASONS.docx_parser_internal_error,
};

/**
 * THE ONE TRANSLATION FROM XLSX CODES TO OPERATOR REASONS — a total map, for the same reason the two above are total:
 * adding a failure code without deciding what an operator should see must be a compile error, not a silent `undefined`
 * in a log line.
 *
 * THE MAPPINGS THAT ARE NOT ONE-TO-ONE ARE THE INTERESTING ONES, and each is a decision about what a person does next:
 *
 *   * `xlsx_parser_timeout` and `xlsx_parser_resource_limit` describe the ATTEMPT, not the file, and keep their own
 *     reasons so the projection can treat them as TRANSIENT — a budget that expired on a loaded machine must not
 *     withdraw a projection that is still correct. `xlsx_parser_internal_error` is with them for the same reason.
 *   * `xlsx_type_conflict` maps onto `mime_mismatch` and `xlsx_signature_missing` onto `invalid_signature`, because
 *     those are the two facts the existing vocabulary already names: the declaration and the bytes disagree.
 *   * `xlsx_ole_container` maps onto `encrypted_or_password_protected`, exactly as the DOCX one does — a legacy `.xls`
 *     and a password-protected package are the SAME BYTES, and this phase can tell it is one of the two and cannot tell
 *     which without a key it does not hold.
 *   * `xlsx_size_limit_exceeded` maps onto the shared `size_limit_exceeded`, so an operator sees ONE reason for "too
 *     big", whatever the format.
 *   * `xlsx_text_limit_exceeded` maps onto `passage_limit_exceeded`, because a workbook whose text does not fit the
 *     character ceiling is one the passage family cannot represent — the same product fact the text and DOCX paths
 *     report, and the reason no passage is minted for it.
 *   * the five STRUCTURAL capacities — cells, worksheets, shared strings, one cell's text, XML shape — map onto
 *     `xlsx_limit_exceeded`, which says the one thing that is true of all of them: this workbook is larger than this
 *     phase will read.
 */
export const XLSX_FAILURE_SKIP_REASONS: Readonly<
  Record<XlsxExtractionFailure, AttachmentContentSkipReason>
> = {
  [XLSX_EXTRACTION_FAILURES.xlsx_macro_enabled]: ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_macro_enabled,
  [XLSX_EXTRACTION_FAILURES.xlsx_encrypted]: ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_encrypted,
  [XLSX_EXTRACTION_FAILURES.xlsx_ole_container]:
    ATTACHMENT_CONTENT_SKIP_REASONS.encrypted_or_password_protected,
  [XLSX_EXTRACTION_FAILURES.xlsx_type_conflict]: ATTACHMENT_CONTENT_SKIP_REASONS.mime_mismatch,
  [XLSX_EXTRACTION_FAILURES.xlsx_signature_missing]:
    ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature,
  [XLSX_EXTRACTION_FAILURES.xlsx_size_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_package_invalid]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_package_invalid,
  [XLSX_EXTRACTION_FAILURES.xlsx_entry_rejected]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_entry_rejected,
  [XLSX_EXTRACTION_FAILURES.xlsx_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_unsupported_feature]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_unsupported_feature,
  [XLSX_EXTRACTION_FAILURES.xlsx_part_missing]: ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_part_missing,
  [XLSX_EXTRACTION_FAILURES.xlsx_content_type_invalid]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_content_type_invalid,
  [XLSX_EXTRACTION_FAILURES.xlsx_relationship_invalid]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_relationship_invalid,
  [XLSX_EXTRACTION_FAILURES.xlsx_external_relationship]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_external_relationship,
  [XLSX_EXTRACTION_FAILURES.xlsx_xml_invalid]: ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_xml_invalid,
  [XLSX_EXTRACTION_FAILURES.xlsx_xml_complexity_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_worksheet_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_cell_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_cell_text_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_shared_string_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_text_limit_exceeded]:
    ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded,
  [XLSX_EXTRACTION_FAILURES.xlsx_no_text]: ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_no_text,
  [XLSX_EXTRACTION_FAILURES.xlsx_parser_timeout]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_parser_timeout,
  [XLSX_EXTRACTION_FAILURES.xlsx_parser_resource_limit]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_parser_resource_limit,
  [XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error]:
    ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_parser_internal_error,
};

export type AttachmentContentSkipReason =
  (typeof ATTACHMENT_CONTENT_SKIP_REASONS)[keyof typeof ATTACHMENT_CONTENT_SKIP_REASONS];

/**
 * What one extraction attempt concluded.
 *
 * A DISCRIMINATED UNION, NOT A BOOLEAN AND NOT `null`. The distinction this phase must never lose is between
 * "this file has extractable text and here it is" and "this file contributed nothing, and this is why". A
 * single `text: string | null` would make those two states indistinguishable at every call site, and the
 * first casualty would be the log line an operator needs.
 */
export type AttachmentContentExtraction =
  | { readonly extracted: true; readonly text: string }
  | {
      readonly extracted: false;
      readonly reason: AttachmentContentSkipReason;
    };

/**
 * The eligibility rule — the SINGLE answer to "may this attachment's bytes be read at all".
 *
 * WHY IT IS A FUNCTION OF TWO STORED COLUMNS AND NOTHING ELSE. Both callers need it, and they need the SAME
 * answer:
 *
 *   * the extractor, before it reads a byte, so an unsupported or oversized file costs no storage round trip;
 *   * the ADAPTER AT AUTHORIZATION TIME, on every search, where reading bytes is forbidden — a query must
 *     never become an extraction. There, the only facts available are the authoritative row's own `mimeType`
 *     and `size`, so those are what the rule is written in terms of. Because eligibility is decided by
 *     exactly the two columns that never change for a row, the answer derived at projection time and the
 *     answer derived months later during a search are the same answer.
 *
 * WHAT THIS RULE DELIBERATELY DOES NOT CLAIM. It says nothing about what the bytes CONTAIN — that is decided
 * by the decoder, which needs the bytes. A file whose declared type and size are eligible can still turn out
 * to be binary or undecodable, in which case it simply produces no content passage; a stale passage for such
 * a file could not exist in the first place, because the projection never minted one.
 */
export interface AttachmentContentEligibilityRequest {
  mimeType: string | null | undefined;
  size: number | null | undefined;
}

export type AttachmentContentEligibility =
  | { readonly eligible: true; readonly mimeType: string }
  | { readonly eligible: false; readonly reason: AttachmentContentSkipReason };

export function attachmentContentEligibility(
  request: AttachmentContentEligibilityRequest
): AttachmentContentEligibility {
  // A MIME type is compared case-insensitively and trimmed, because the header is client-supplied text. What
  // is NOT done is any guessing: `text/plain; charset=utf-8` — a legal and common parameterised form — is
  // refused here rather than parsed into an assumption, since the upload route stores the raw header value and
  // this phase does not own that contract.
  const mimeType =
    typeof request.mimeType === 'string' ? request.mimeType.trim().toLowerCase() : '';

  if (!SUPPORTED_ATTACHMENT_CONTENT_MIME_TYPES.has(mimeType)) {
    return { eligible: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.unsupported_format };
  }

  const size =
    typeof request.size === 'number' && Number.isFinite(request.size) && request.size >= 0
      ? request.size
      : null;

  // AN UNKNOWN SIZE IS NOT A REFUSAL: the extractor is handed the bytes and measures them itself, so the
  // ceiling is enforced again on the real length. Refusing here would make a row whose `size` column was
  // never written permanently unindexable for a reason that has nothing to do with the file.
  // PHASE SEARCH-CORRESPONDENCE-5: the ceiling is the one that applies to THIS declared type, resolved by the same
  // function the extraction path uses for its storage read. One rule, two callers, one answer.
  if (size !== null && size > attachmentContentByteCeiling(mimeType)) {
    return { eligible: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.size_limit_exceeded };
  }

  return { eligible: true, mimeType };
}

/* ---------------------------------------------------------------------------------------------------------
 * DECODING
 *
 * Three encodings are accepted, and the list is closed: UTF-8 (with or without a BOM) and UTF-16 in both byte
 * orders WHEN a byte-order mark announces it. Everything else is refused BY NAME rather than guessed at.
 *
 * WHY NOTHING ELSE. Windows-1256 is the one plausible gap — a legacy Persian export — and it is deliberately
 * NOT read here: cp1256 Arabic letters sit in a byte range where a "best effort" decode would put MOJIBAKE
 * into the index, where it would be searchable and wrong. Refusing is the honest answer, reported as
 * `malformed_document` rather than hidden, and detection by frequency analysis (the usual trick) would be
 * exactly the kind of heuristic this phase must not introduce into an authorization-adjacent path.
 * ------------------------------------------------------------------------------------------------------ */

/** A UTF-8 byte-order mark. Decoded text must not carry it: it is not part of what anyone wrote. */
export const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** `FF FE` — UTF-16 little-endian. */
export const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);

/** `FE FF` — UTF-16 big-endian. */
export const UTF16BE_BOM = Buffer.from([0xfe, 0xff]);

/** How many bytes of a document are inspected to decide whether it is text at all. */
export const BINARY_SNIFF_BYTES = 8_192;

/**
 * The share of control characters above which a document is treated as binary rather than as text.
 *
 * 2 % is more than two orders of magnitude above what real prose contains — and the control characters a text
 * document legitimately carries (TAB, LF, VT, FF, CR) are excluded from the count entirely — while staying far
 * below the control density of any binary format. A file that lands between the two populations is refused,
 * which is the safe direction: refusing text loses one search result, while indexing binary invents thousands
 * of wrong ones.
 */
export const CONTROL_CHARACTER_RATIO_LIMIT = 0.02;

/** A byte this phase treats as a legitimate part of text: TAB, LF, VT, FF, CR. */
function isLegitimateTextWhitespaceByte(byte: number): boolean {
  return byte === 0x09 || byte === 0x0a || byte === 0x0b || byte === 0x0c || byte === 0x0d;
}

/**
 * The same rule for DECODED code points, where the control range is the C0 set plus DEL.
 *
 * NAMED FOR WHAT IT ANSWERS. An earlier draft called this `isTextControlCharacter` and then counted its result
 * as a CONTROL character — which made a perfectly ordinary document with a few line breaks look binary, since
 * every `\n` scored against the ratio. The name is now the test: this function is true when the code point is
 * legal whitespace, and the callers count `control && !legitimate`.
 */
function isLegitimateTextWhitespaceCode(code: number): boolean {
  if (code < 0x20) {
    return code === 0x09 || code === 0x0a || code === 0x0b || code === 0x0c || code === 0x0d;
  }

  return false;
}

/**
 * Does this look like a binary payload rather than a text document?
 *
 * A NUL BYTE IS CONCLUSIVE ON ITS OWN, and it is checked first: no text encoding this phase accepts contains
 * one — OUTSIDE a UTF-16 document, which is detected by its byte-order mark before this ever runs. The ratio
 * test then catches the formats that are NUL-free and still not prose: most legacy Office and image families
 * begin with plain-ASCII magic bytes followed by control-heavy binary.
 */
export function looksLikeBinary(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, BINARY_SNIFF_BYTES);
  if (sample.length === 0) return false;

  let control = 0;

  for (const byte of sample) {
    if (byte === 0x00) return true;
    if (isLegitimateTextWhitespaceByte(byte)) continue;
    if (byte < 0x20 || byte === 0x7f) control += 1;
  }

  return control / sample.length > CONTROL_CHARACTER_RATIO_LIMIT;
}

/** Whether a decoded text sample is control-heavy enough to be a binary payload rather than prose. */
export function looksLikeBinaryText(text: string): boolean {
  const sample = text.slice(0, BINARY_SNIFF_BYTES);
  if (sample.length === 0) return false;

  let control = 0;
  let counted = 0;

  for (const char of sample) {
    counted += 1;
    const code = char.codePointAt(0) ?? 0;

    // A NUL is never prose, wherever it appears — and it is also the one character a PostgreSQL `text` column
    // cannot store, so letting it through would turn a projection into a database error.
    if (code === 0) return true;
    if (!isLegitimateTextWhitespaceCode(code) && (code < 0x20 || code === 0x7f)) control += 1;
  }

  return counted > 0 && control / counted > CONTROL_CHARACTER_RATIO_LIMIT;
}

/** True when `bytes` begins with `prefix`. A slice-compare, so no string conversion and no regex. */
function startsWith(bytes: Buffer, prefix: Buffer): boolean {
  return bytes.length >= prefix.length && bytes.subarray(0, prefix.length).equals(prefix);
}

/**
 * The bytes as text, or the reason they are not text.
 *
 * THE ORDER OF THE FOUR CHECKS IS THE DESIGN, not an accident:
 *   1. an EMPTY buffer is an empty document (a valid file with nothing in it), not a failure;
 *   2. a UTF-16 byte-order mark is honoured FIRST, because a UTF-16 document is full of NUL bytes and the
 *      binary sniff below would otherwise reject every one of them;
 *   3. the binary sniff then decides "text at all?" without any decoder being involved, so a payload wearing a
 *      text label is refused as `invalid_signature` rather than as a decode error;
 *   4. and only then is UTF-8 attempted with `fatal: true`, so a byte sequence that is not valid UTF-8 is a
 *      refusal (`malformed_document`) instead of a string full of U+FFFD replacement characters that would be
 *      indexed as if somebody had typed them.
 */
export function decodeAttachmentBytes(
  bytes: Buffer
): { readonly text: string } | { readonly reason: AttachmentContentSkipReason } {
  if (bytes.length === 0) return { text: '' };

  if (startsWith(bytes, UTF16LE_BOM))
    return decodeWith('utf-16le', bytes.subarray(UTF16LE_BOM.length));
  if (startsWith(bytes, UTF16BE_BOM))
    return decodeWith('utf-16be', bytes.subarray(UTF16BE_BOM.length));

  if (looksLikeBinary(bytes)) {
    return { reason: ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature };
  }

  return decodeWith('utf-8', bytes);
}

/** One decode, with the two ways it can fail mapped onto the vocabulary. */
function decodeWith(
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be',
  bytes: Buffer
): { readonly text: string } | { readonly reason: AttachmentContentSkipReason } {
  let text: string;

  try {
    // A NEW decoder per call, deliberately: `TextDecoder` carries streaming state, and a shared instance would
    // make this function depend on what ran before it.
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return { reason: ATTACHMENT_CONTENT_SKIP_REASONS.malformed_document };
  }

  // Valid text, and still not prose: a payload can be decodable and control-heavy beyond the sniff window.
  if (looksLikeBinaryText(text)) {
    return { reason: ATTACHMENT_CONTENT_SKIP_REASONS.invalid_signature };
  }

  return { text };
}

/* ---------------------------------------------------------------------------------------------------------
 * NORMALIZATION
 * ------------------------------------------------------------------------------------------------------ */

/**
 * Whitespace that becomes a single space inside a line.
 *
 * The C0 whitespace (`\t\v\f`), the whole NO-BREAK family that renders as a space but is not `\s` for every
 * consumer, and the two Unicode line/paragraph separators — which a CSV or a text export from a Windows editor
 * can genuinely contain and which would otherwise survive INTO the indexed text as invisible characters.
 * ZWNJ (U+200C) is deliberately NOT here: it is meaningful Persian orthography, and the search normalizer is
 * the one component that decides its fate.
 */
const COLLAPSIBLE_WHITESPACE = /[\t\v\f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

/**
 * Characters that are removed wherever they appear, after the whitespace pass: the remaining C0 controls, DEL
 * and the C1 block, and the byte-order mark.
 *
 * THE LINE SEPARATOR IS DELIBERATELY OUTSIDE THIS CLASS. `\u000a` is the character that makes a paragraph, a
 * CSV row and a record separate lines, and an earlier draft's `\u0000-\u001f` range silently removed it —
 * turning every document into one long line and every structure this file exists to preserve into a space. The
 * range below is therefore written as two intervals around it, and the spec pins the line-preservation case.
 *
 * Written as an explicit code-point class rather than `\p{Cc}` so that it is reviewable, and identical in
 * substance to the rule `letter-attachment-name.ts` applies to a file name — one rule, two inputs. The BOM is
 * included because a document's encoding marker is not something its author typed.
 */
// eslint-disable-next-line no-control-regex
const DROPPED_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufeff]/g;

/**
 * The readable text of one decoded document.
 *
 * WHAT IT DOES, AND WHAT IT REFUSES TO DO. Line boundaries are preserved (a line is a paragraph, a CSV row, or
 * a record — the three things that must never run together), runs of collapsible whitespace inside a line
 * become one space, leading and trailing space is trimmed, empty lines disappear, and the result is normalized
 * to NFKC exactly as the letter body's extractor does — so text that came from a file and text that came from
 * the composer are prepared the same way before the SEARCH pipeline takes over.
 *
 * It does NOT fold Persian yeh/kaf, does NOT map Persian digits and does NOT remove ZWNJ: those are the query
 * pipeline's own normalizer, applied once, to both sides. A second implementation here would be a second
 * answer to "what is a word", and the symptom would be indexed text that nobody can find.
 *
 * DETERMINISTIC: no clock, no locale, no configuration.
 */
export function normalizeExtractedAttachmentText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(COLLAPSIBLE_WHITESPACE, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .replace(DROPPED_CHARACTERS, '')
    .normalize('NFKC');
}

/* ---------------------------------------------------------------------------------------------------------
 * THE EXTRACTION ENTRY POINT
 * ------------------------------------------------------------------------------------------------------ */

/** What the extractor is handed: the declared type, the stored name, and the bytes. */
export interface AttachmentContentExtractionRequest {
  /** The type the upload route stored — client-supplied, and therefore an INPUT, never a conclusion. */
  mimeType: string | null | undefined;
  /** The bytes, already bounded by the caller's own storage read. */
  bytes: Buffer;
  /**
   * PHASE SEARCH-CORRESPONDENCE-5: the row's own stored display name.
   *
   * READ FOR EXACTLY ONE COMPARISON, on the PDF path: a name whose extension contradicts the declared PDF type is a
   * file whose provenance nobody can vouch for, and it is refused (`mime_mismatch`) rather than guessed at. It is
   * never a path, never a hint about content, and it is optional so that a caller which has only bytes and a type —
   * reconciliation's deep check, for one — keeps the behaviour it had.
   */
  fileName?: string | null;
}

/**
 * One document, as text — or the bounded reason it contributed none.
 *
 * THE CONTRACT, IN ONE SENTENCE: it returns `{ extracted: true, text }` ONLY when every byte of the document
 * has been decoded, nothing was dropped by a limit, and the result is searchable; in every other case it
 * returns `{ extracted: false, reason }` and NO text at all.
 *
 * WHAT IT NEVER DOES: truncate. There is no path in this function that returns a prefix of a document along
 * with a claim of success — exceeding the character ceiling is `passage_limit_exceeded` (or, for a PDF,
 * `pdf_text_limit_exceeded`), and the caller mints no passage for such a file. That is the difference between
 * "we could not index this" (visible, reportable, retryable) and "we indexed the first part of this"
 * (invisible, and wrong for exactly the query that mattered).
 *
 * THE SIZE IT APPLIES IS THE MEASURED ONE. `attachmentContentEligibility` is called with `bytes.length`, not
 * with whatever the `size` column claims: by the time this runs, the authoritative byte count is in hand, so a
 * row whose metadata and object disagreed is judged on the object.
 *
 * WHY IT IS `async` SINCE PHASE SEARCH-CORRESPONDENCE-5. A text file is decoded synchronously and always was; a PDF
 * cannot be, because its parser runs in a separate thread that has to be awaited and can be terminated. One entry
 * point that returns a promise covers both, so no caller can pick the "cheap" branch and silently lose the other —
 * and the text path is still synchronous inside, with no behaviour change at all.
 */
export async function extractAttachmentContent(
  request: AttachmentContentExtractionRequest
): Promise<AttachmentContentExtraction> {
  const eligibility = attachmentContentEligibility({
    mimeType: request.mimeType,
    size: request.bytes.length,
  });

  if (!eligibility.eligible) return { extracted: false, reason: eligibility.reason };

  // THE DECLARED TYPE PICKS THE PIPELINE, AND IT PICKS EXACTLY ONE. `eligibility.mimeType` is the normalized
  // lowercase type the set above accepted, so this is a comparison of two constants and not a second classification
  // of client input.
  if (eligibility.mimeType === PDF_MIME_TYPE) {
    return extractPdfAttachmentContent(request);
  }

  if (eligibility.mimeType === DOCX_MIME_TYPE) {
    return extractDocxAttachmentContent(request);
  }

  if (eligibility.mimeType === XLSX_MIME_TYPE) {
    return extractXlsxAttachmentContent(request);
  }

  return extractTextAttachmentContent(request.bytes);
}

/**
 * The text family, unchanged in behaviour by this phase.
 *
 * Extracted into its own function so that the dispatch above reads as one decision rather than a branch in the middle
 * of a decode, and so that "what a text file does" is still reviewable as the single straight line it was.
 */
function extractTextAttachmentContent(bytes: Buffer): AttachmentContentExtraction {
  const decoded = decodeAttachmentBytes(bytes);
  if ('reason' in decoded) return { extracted: false, reason: decoded.reason };

  const text = normalizeExtractedAttachmentText(decoded.text);

  if (text.length === 0) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.empty_document };
  }

  if (text.length > MAX_ATTACHMENT_CONTENT_CHARS) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded };
  }

  return { extracted: true, text };
}

/**
 * The PDF family, through the isolated parser — and through the SAME normalizer and the SAME ceilings.
 *
 * THE ORDER OF OPERATIONS IS THE POINT. The parser returns the document's own characters; this function then hands
 * them to `normalizeExtractedAttachmentText`, exactly as the text path does, so a phrase reads the same way whether
 * it came from a `.txt` upload, a letter body or a PDF. A second normalizer on the PDF path would be a second answer
 * to "what is a word", and the symptom would be indexed text nobody can find.
 *
 * THE EMPTY AND OVERSIZED CASES ARE RE-CHECKED HERE AND NOT ASSUMED FROM THE PARSER. The parser already refuses a
 * document with no text and one over the character ceiling, so these two branches are defence in depth: they exist
 * so that a change to the parser cannot make this function return `extracted: true` with nothing, or with more than
 * the passage family can represent. The reasons differ from the text path on purpose — `pdf_no_text_layer` tells an
 * operator "this is a scan", which `empty_document` would not.
 */
async function extractPdfAttachmentContent(
  request: AttachmentContentExtractionRequest
): Promise<AttachmentContentExtraction> {
  const result = await extractPdfTextLayer({
    bytes: request.bytes,
    declaredFileName: request.fileName,
  });

  if (!result.extracted) {
    return { extracted: false, reason: PDF_FAILURE_SKIP_REASONS[result.failure] };
  }

  const text = normalizeExtractedAttachmentText(result.text);

  if (text.length === 0) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.pdf_no_text_layer };
  }

  if (text.length > MAX_ATTACHMENT_CONTENT_CHARS) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.pdf_text_limit_exceeded };
  }

  return { extracted: true, text };
}

/**
 * The DOCX family, through the isolated package and XML readers — and through the SAME normalizer and the SAME ceilings.
 *
 * THE ORDER OF OPERATIONS IS THE POINT, exactly as on the PDF path. The readers return the document's own characters;
 * this function then hands them to `normalizeExtractedAttachmentText`, so a phrase reads the same way whether it came
 * from a `.txt` upload, a letter body, a PDF or a `.docx`. A second normalizer here would be a second answer to "what is
 * a word", and the symptom would be indexed text nobody can find.
 *
 * WHAT THE READERS ALREADY DECIDED, AND WHY IT IS RE-CHECKED. `docx_text_extraction` refuses a document with no readable
 * text and one over the character ceiling, so the two branches below are defence in depth: they exist so that a change
 * to the reader cannot make this function return `extracted: true` with nothing, or with more text than the passage
 * family can represent. The reasons differ from the text path on purpose — `docx_no_text` tells an operator "this letter
 * is empty, or everything in it is hidden or deleted", which `empty_document` would not.
 *
 * OVER THE CHARACTER CEILING IS A REFUSAL, NOT A TRUNCATION. There is no path here that returns a prefix of a document
 * along with a claim of success: a `.docx` whose text does not fit is reported as `passage_limit_exceeded` and mints no
 * passage, which is the difference between "we could not index this" and "we indexed the first part of this".
 */
async function extractDocxAttachmentContent(
  request: AttachmentContentExtractionRequest
): Promise<AttachmentContentExtraction> {
  const result = await extractDocxText({
    bytes: request.bytes,
    mimeType: request.mimeType,
  });

  if (!result.extracted) {
    return { extracted: false, reason: DOCX_FAILURE_SKIP_REASONS[result.failure] };
  }

  const text = normalizeExtractedAttachmentText(result.text);

  if (text.length === 0) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.docx_no_text };
  }

  if (text.length > MAX_ATTACHMENT_CONTENT_CHARS) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded };
  }

  return { extracted: true, text };
}

/**
 * The XLSX family, through the isolated workbook reader — and through the SAME normalizer and the SAME ceilings.
 *
 * THE ORDER OF OPERATIONS IS THE POINT, exactly as on the PDF and DOCX paths. The reader returns the workbook's own cell
 * text; this function then hands it to `normalizeExtractedAttachmentText`, so a phrase reads the same way whether it came
 * from a `.txt` upload, a letter body, a PDF, a `.docx` or a `.xlsx`. A second normalizer here would be a second answer to
 * "what is a word", and the symptom would be indexed text nobody can find.
 *
 * WHAT THE READER ALREADY DECIDED, AND WHY IT IS RE-CHECKED. `xlsx-text-extraction` refuses a workbook with no readable
 * cell text and one over the character ceiling, so the two branches below are defence in depth: they exist so that a
 * change to the reader cannot make this function return `extracted: true` with nothing, or with more text than the
 * passage family can represent. The reasons differ from the text path on purpose — `xlsx_no_text` tells an operator "this
 * workbook is empty, or every sheet in it is hidden", which `empty_document` would not.
 *
 * OVER THE CHARACTER CEILING IS A REFUSAL, NOT A TRUNCATION. There is no path here that returns a prefix of a workbook
 * along with a claim of success: an `.xlsx` whose text does not fit is reported as `passage_limit_exceeded` and mints no
 * passage, which is the difference between "we could not index this" and "we indexed the first part of this".
 */
async function extractXlsxAttachmentContent(
  request: AttachmentContentExtractionRequest
): Promise<AttachmentContentExtraction> {
  const result = await extractXlsxText({
    bytes: request.bytes,
    mimeType: request.mimeType,
  });

  if (!result.extracted) {
    return { extracted: false, reason: XLSX_FAILURE_SKIP_REASONS[result.failure] };
  }

  const text = normalizeExtractedAttachmentText(result.text);

  if (text.length === 0) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.xlsx_no_text };
  }

  if (text.length > MAX_ATTACHMENT_CONTENT_CHARS) {
    return { extracted: false, reason: ATTACHMENT_CONTENT_SKIP_REASONS.passage_limit_exceeded };
  }

  return { extracted: true, text };
}
