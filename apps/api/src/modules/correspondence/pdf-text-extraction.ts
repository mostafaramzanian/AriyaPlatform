/**
 * PHASE SEARCH-CORRESPONDENCE-5: THE TEXT LAYER OF A REAL PDF, READ BY A REAL PARSER IN A REAL
 * ISOLATED EXECUTION CONTEXT.
 *
 * THE ONE SENTENCE THIS FILE EXISTS TO MAKE TRUE: a PDF that carries a selectable text layer contributes that
 * text to Correspondence search, and a PDF that does not — a scan, an image-only export, a protected file —
 * contributes nothing while SAYING SO in a bounded vocabulary.
 *
 * WHY THIS IS A SEPARATE MODULE FROM `attachment-text-extraction`. Everything in that file is a pure function
 * of a byte buffer: decode, normalize, refuse. A PDF cannot be that. Its structure is a graph of
 * cross-referenced objects, its content streams are compressed, and a parser that walks them is the most
 * hostile-input-shaped code this repository would own. Three consequences follow, and each is implemented here
 * rather than promised:
 *
 *   * THE PARSER DOES NOT RUN IN THE APPLICATION'S EVENT LOOP. This module spawns a `node:worker_threads`
 *     worker, hands it the bytes, and gives it a wall-clock budget. A parser that loops, allocates without
 *     bound, or disagrees with its own resource limit is TERMINATED — a threat a `Promise.race` around an
 *     in-process parser cannot address, because a synchronous loop never yields to the timer that would
 *     reject it. The caller of this module sees a value, never a hung process.
 *   * NOTHING IN THE PARSER CAN EXECUTE CODE. The build this module loads
 *     (`pdfjs-dist/legacy/build/pdf.mjs`) was measured, not assumed: it contains ZERO occurrences of
 *     `eval(`, ZERO of `new Function(` and ZERO of the v4/v5 `isEvalSupported` option that used to guard
 *     them — the option is gone from v6 because the eval-based path it guarded was removed. `enableXfa` is
 *     passed as `false`, so form-scripting structures are not interpreted. No `cMapUrl` and no
 *     `standardFontDataUrl` are configured: those are fetched over the network layer, and a document cannot be
 *     allowed to steer this process towards a URL. The parser also cannot reach the filesystem through us: it
 *     is handed one in-memory buffer and nothing else — no path, no key, no bucket, no credential.
 *   * NO DOCUMENT IS EVER PARTIALLY INDEXED. Everything a PDF can cost is a declared constant with a test
 *     against it: bytes, pages, text items per page, extracted characters, worker heap, and wall-clock. The
 *     FIRST ceiling that is crossed produces an explicit failure and ZERO text — never a prefix presented as a
 *     document. That is the same contract `attachment-text-extraction` keeps for text files, applied to a
 *     format whose cost is not proportional to its size.
 *
 * THE PARSER CHOICE, AGAINST THE REPOSITORY RATHER THAN AGAINST CONVENTION
 * ----------------------------------------------------------------------
 * `pdfjs-dist` 6.5.438 — Apache-2.0, ZERO runtime dependencies, no `exports` map (so the legacy build is
 * addressable by path), and no native addon: earlier versions reached for an optional `@napi-rs/canvas`, and
 * the path actually loaded here was checked rather than assumed — the legacy build does not load it, so this
 * repository gains a parser without gaining a native binary. The alternative already present in this
 * repository, the Puppeteer/Chrome renderer that PRODUCES commercial-document PDFs, was rejected on purpose:
 * it is a document writer and a whole browser, and repurposing it to read untrusted uploads would trade a
 * parser for a browser engine. Its presence in this repository is not evidence that it is safe to point at
 * attacker-supplied bytes.
 *
 * WHAT THIS FILE DELIBERATELY DOES NOT DO
 *   * NO OCR. An image-only PDF has no text layer, and this module reports `pdf_no_text_layer`. It never
 *     invents text nobody authored — the one outcome a search index built on correspondence must not produce.
 *   * NO RENDERING. `disableFontFace: true`, `useSystemFonts: false`,
 *     `isOffscreenCanvasSupported: false`: glyphs are never rasterized, so no canvas implementation is
 *     required at runtime and no embedded image is ever decoded.
 *   * NO READING-ORDER PROMISES. Text is taken in the order the parser yields it, page by page. Where a
 *     document's own layout does not encode a single reading order, neither does this module — see ORDER below.
 *
 * ORDER, HONESTLY. `getTextContent()` returns items in the order the page's content stream presents them, and
 * the parser applies the Unicode bidirectional algorithm to each run, so a right-to-left run that the producer
 * stored in visual order comes back in logical order — which is what a Persian query needs. That is a property
 * of the parser, and the specs in this phase pin it with a generated PDF rather than trusting it. What is NOT
 * claimed: that a page whose runs are split differently by its producer, or a multi-column layout, yields one
 * canonical reading order. Neither this module nor the search index rewrites byte order; the pipeline indexes
 * the characters the parser reports, and the phase report states that limit explicitly.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

/** The one MIME type this module serves. Compared by the shared eligibility rule, never inferred from a name. */
export const PDF_MIME_TYPE = 'application/pdf';

/**
 * The byte ceiling for a PDF's content extraction — DELIBERATELY LARGER than the text-family ceiling.
 *
 * MEASURED RATIONALE, NOT SYMMETRY. `MAX_ATTACHMENT_CONTENT_BYTES` (512 KiB) was derived for text: the passage
 * ceiling implies at most ~160 KB of UTF-8 Persian, so 512 KiB refuses nothing that ceiling would have
 * accepted. A PDF carrying the SAME characters is bigger by construction — object tables, compressed content
 * streams, an embedded font subset for the script it renders. Applying the text ceiling to PDFs would refuse
 * ordinary correspondence the passage ceiling could happily index, which is a silent product failure dressed as
 * a safety rule.
 *
 * 2 MiB is therefore chosen as "a text-layer PDF that fits inside the character and passage ceilings", and it is
 * bounded on both sides: FOUR TIMES the text ceiling and still HALF of `MAX_OBJECT_READ_BYTES` — the storage
 * abstraction's own hard ceiling for any single server-side read — so this number can never be the value that
 * makes a process hold an object the storage contract forbids.
 *
 * It is a DECLARED PARTIAL LIMIT and is reported as one: a PDF above it produces `size_limit_exceeded`, is never
 * read, and is never indexed. The file remains findable by its NAME, exactly as before.
 */
export const MAX_PDF_CONTENT_BYTES = 2 * 1024 * 1024;

/**
 * Where a PDF's own marker may legitimately sit.
 *
 * THE SPEC IS THE REASON, NOT GENEROSITY. ISO 32000 permits bytes before the header, and real producers do write
 * them, so a signature check demanding `%PDF-` at byte zero would refuse valid files. 1024 bytes is the bound
 * the reader itself uses for the same purpose.
 */
const PDF_HEADER_SEARCH_BYTES = 1024;

/**
 * EVERY BOUND A PDF PARSER IS GIVEN. Six numbers, each with a test against it, and each chosen against a
 * measured fixture rather than a round number.
 */
export const PDF_TEXT_EXTRACTION_LIMITS = {
  /**
   * Pages are parsed in order and every one is walked, so this bounds parsing WORK, not the result. A 100-page
   * administrative bundle is the realistic upper end of a letter's attachment; a PDF that claims more is refused
   * whole rather than silently truncated — the passage family could not represent a partial document honestly.
   */
  MAX_PAGES: 100,
  /**
   * Text items per page. A page is a stream of `Tj`/`TJ` operators and a pathological one can hold millions: this
   * is the bound that stops "one page" from meaning "unbounded work". Real pages — including generated reports
   * with per-line positioning — stay far below it.
   */
  MAX_TEXT_ITEMS_PER_PAGE: 5_000,
  /**
   * The characters this module will hand back, applied to the parser's OWN output (before the shared normalizer,
   * which can only shorten it). Pinned to `MAX_ATTACHMENT_CONTENT_CHARS` so the two families agree on what "one
   * document" can mean; exceeding it is a refusal, never a truncation.
   */
  MAX_TEXT_CHARS: 80_000,
  /**
   * The wall-clock budget for the whole parse, MEASURED: a worker's own start-up costs a few hundred milliseconds
   * on this machine and a 100-page text-layer PDF parses in well under a second, so this budget sits an order of
   * magnitude above the measured cost of the work it bounds. When it expires the worker is TERMINATED — the
   * process is never left holding a parser thread.
   */
  PARSE_TIMEOUT_MS: 8_000,
  /**
   * The worker's old-generation heap. A parser reading an untrusted object graph must fail at a DECLARED ceiling
   * instead of following the machine's. Crossing it terminates the thread and is reported as
   * `pdf_parser_resource_limit`.
   */
  WORKER_HEAP_MB: 256,
  /** The worker's young-generation heap: small, because nothing durable is allocated in it. */
  WORKER_YOUNG_HEAP_MB: 32,
} as const;

/**
 * THE FAILURE VOCABULARY OF THIS MODULE — a CLOSED set of machine states, one per distinguishable cause.
 *
 * WHY IT IS ITS OWN SET RATHER THAN THE SHARED `ATTACHMENT_CONTENT_SKIP_REASONS`. These are facts about a PARSER
 * RUN, and several of them (`timeout`, `resource_limit`) describe the ATTEMPT rather than the file, so they must
 * map onto shared reasons carrying the right transient/definitive verdict. Keeping that mapping in one place —
 * `PDF_FAILURE_SKIP_REASONS` in `attachment-text-extraction.ts` — means the operator-facing vocabulary and the
 * projection's prune decision cannot drift apart. This module therefore depends on nothing from that file, so
 * the dependency runs one way only: no import cycle, and no constant read before it is initialized.
 */
export const PDF_EXTRACTION_FAILURES = {
  /** The document is encrypted and its text layer cannot be read without a key this phase does not hold. */
  pdf_encrypted: 'pdf_encrypted',
  /** The bytes are not a PDF this parser can open: broken xref, truncated body, malformed object graph. */
  pdf_structural_invalid: 'pdf_structural_invalid',
  /**
   * The row's own stored NAME and its declared PDF type contradict each other.
   *
   * NOT A PARSER OUTCOME AT ALL: this is decided from two stored fields before a byte is parsed, and it exists as
   * its own member so that the shared vocabulary can report the conflict the operator actually has to fix rather
   * than a generic parse failure.
   */
  pdf_type_conflict: 'pdf_type_conflict',
  /** The row is declared `application/pdf` and its bytes do not even carry a PDF header. */
  pdf_signature_missing: 'pdf_signature_missing',
  /** The object is larger than `MAX_PDF_CONTENT_BYTES`, measured on the object rather than trusted from a column. */
  pdf_size_limit_exceeded: 'pdf_size_limit_exceeded',
  /** The document opened and carries NO selectable text: a scan, an image-only export, an empty page set. */
  pdf_no_text_layer: 'pdf_no_text_layer',
  /** More pages than `MAX_PAGES`. */
  pdf_page_limit_exceeded: 'pdf_page_limit_exceeded',
  /** More text items on one page than `MAX_TEXT_ITEMS_PER_PAGE`. */
  pdf_text_item_limit_exceeded: 'pdf_text_item_limit_exceeded',
  /** More extracted characters than `MAX_TEXT_CHARS`. */
  pdf_text_limit_exceeded: 'pdf_text_limit_exceeded',
  /** The parse did not finish inside `PARSE_TIMEOUT_MS`; the thread was terminated. */
  pdf_parser_timeout: 'pdf_parser_timeout',
  /** The parser thread died — its heap, its stack, or the machine's — before it answered. */
  pdf_parser_resource_limit: 'pdf_parser_resource_limit',
  /** A feature this phase does not read: a CMap the parser cannot resolve, an unsupported filter stream. */
  pdf_unsupported_feature: 'pdf_unsupported_feature',
  /** Nothing else fits: the parser could not be started, or answered with a shape this module does not accept. */
  pdf_parser_internal_error: 'pdf_parser_internal_error',
} as const;

export type PdfExtractionFailure =
  (typeof PDF_EXTRACTION_FAILURES)[keyof typeof PDF_EXTRACTION_FAILURES];

/**
 * What one PDF extraction concluded.
 *
 * THE SAME DISCRIMINATED UNION SHAPE THE TEXT FAMILY USES, for the same reason: "here is the document's text"
 * and "this document contributed nothing, and this is why" must not be representable as one nullable string.
 * `pageCount` and `pagesWithText` ride along ONLY as counts — never as text, never as page identities — so a
 * sanitized log line can say how much of a document was text-bearing without revealing a word of it.
 */
export type PdfTextExtractionResult =
  | {
      readonly extracted: true;
      /** The parser's own text, page by page, joined by a newline. Normalization belongs to the caller. */
      readonly text: string;
      /** How many pages the document declared. */
      readonly pageCount: number;
      /** How many of them yielded at least one character. */
      readonly pagesWithText: number;
    }
  | { readonly extracted: false; readonly failure: PdfExtractionFailure };

/** What this module is handed: the bytes, and the row's own stored display name for the extension check. */
export interface PdfTextExtractionRequest {
  readonly bytes: Buffer;
  /** The stored `fileName`, used for exactly one comparison — never as a path and never as a hint. */
  readonly declaredFileName?: string | null;
  /**
   * A TIGHTER wall-clock budget than `PARSE_TIMEOUT_MS`, in milliseconds.
   *
   * IT CAN ONLY SHORTEN THE BOUND. A caller with a stricter latency budget than this phase's own (an upload route
   * that must answer within a second, say) may ask for less time; the value is clamped to at least 1 ms and at most
   * `PARSE_TIMEOUT_MS`, so no caller can widen the ceiling this module declares. It also lets the specs exercise
   * the termination path in milliseconds instead of waiting out a budget that exists for real documents.
   */
  readonly budgetMs?: number;
}

/** The budget this call will actually use, clamped into `[1, PARSE_TIMEOUT_MS]`. */
function resolveBudgetMs(budgetMs: number | undefined): number {
  if (typeof budgetMs !== 'number' || !Number.isFinite(budgetMs)) {
    return PDF_TEXT_EXTRACTION_LIMITS.PARSE_TIMEOUT_MS;
  }

  return Math.min(Math.max(Math.floor(budgetMs), 1), PDF_TEXT_EXTRACTION_LIMITS.PARSE_TIMEOUT_MS);
}

/**
 * True when the route's stored type is the one type this module reads. Case- and space-tolerant, like the route.
 */
export function isPdfMimeType(mimeType: string | null | undefined): boolean {
  return typeof mimeType === 'string' && mimeType.trim().toLowerCase() === PDF_MIME_TYPE;
}

/**
 * True when the bytes carry a PDF header, within the offset the PDF specification allows.
 *
 * THIS IS A CHEAP PRE-CHECK, NOT A VALIDATION. It exists so that a file DECLARED as a PDF whose bytes are not
 * one is reported as a type conflict instead of being handed to a parser at all — the parser stays ignorant of
 * anything that cannot possibly be its input. It never decides SUCCESS: only the parser can do that, and it is
 * the parser's verdict that reaches the index.
 */
export function hasPdfSignature(bytes: Buffer): boolean {
  if (bytes.length < 5) return false;

  return bytes.subarray(0, Math.min(bytes.length, PDF_HEADER_SEARCH_BYTES)).includes('%PDF-');
}

/**
 * True when the stored display NAME contradicts the declared PDF type.
 *
 * THE POLICY, STATED: a contradictory declaration is REFUSED, not resolved. A name ending in `.docx` on a row
 * declared `application/pdf` is a file whose provenance nobody can vouch for, and the failure mode of guessing
 * would be indexing bytes under a format they do not have. What is deliberately NOT a conflict: a name with NO
 * extension, and a name whose extension is `.pdf` in any letter case. A missing extension is not evidence of a
 * different format, and treating it as one would refuse legitimate uploads.
 */
export function hasConflictingPdfExtension(fileName: string | null | undefined): boolean {
  if (typeof fileName !== 'string') return false;

  const name = fileName.trim();
  const dot = name.lastIndexOf('.');

  // No extension at all (`annual-report`) or a trailing dot (`annual-report.`): nothing to contradict.
  if (dot <= 0 || dot === name.length - 1) return false;

  return name.slice(dot + 1).toLowerCase() !== 'pdf';
}

/**
 * A runtime guard for the failure vocabulary, so a message from another thread cannot invent a reason.
 *
 * `Object.values` over the frozen record above IS the membership test: there is no second list to keep in step,
 * so a new failure cannot be added to one place and forgotten in the other.
 */
export function isPdfExtractionFailure(value: unknown): value is PdfExtractionFailure {
  return (
    typeof value === 'string' &&
    (Object.values(PDF_EXTRACTION_FAILURES) as readonly string[]).includes(value)
  );
}

/* ---------------------------------------------------------------------------------------------------------
 * THE ISOLATED PARSER
 *
 * The worker's contract — the shape of `workerData` and of the message it answers with — is declared here and
 * implemented in `pdf-text-extraction.worker.ts`. It is a small, positional, JSON-shaped protocol on purpose:
 * the parser thread never sees a database row, a storage key, a logger, a configuration value or a callback.
 * ------------------------------------------------------------------------------------------------------ */

/** The worker's input. Bytes are the ONLY document-derived field. */
export interface PdfParserWorkerRequest {
  readonly parserUrl: string;
  readonly bytes: Uint8Array;
  readonly limits: {
    readonly maxPages: number;
    readonly maxTextItemsPerPage: number;
    readonly maxTextChars: number;
  };
}

/** What the worker answers. Unknown shapes are refused by the receiver rather than trusted. */
export type PdfParserWorkerReply =
  | {
      readonly ok: true;
      readonly pages: readonly string[];
      readonly pageCount: number;
      readonly textItemCount: number;
    }
  | { readonly ok: false; readonly failure: PdfExtractionFailure };

/**
 * The worker entry, resolved for BOTH the compiled and the in-repository layout.
 *
 * WHY TWO CANDIDATES AND NOT ONE. `nest build` compiles `src/**` to `dist/**`, so a deployed process loads
 * `<dist>/…/pdf-text-extraction.worker.js`. A test run executes the TypeScript sources directly, where only
 * `pdf-text-extraction.worker.ts` exists. Both are the same program; the compiled one is preferred, and the
 * source one is used only when it is the only one present. Anything else — the `null` branch — becomes
 * `pdf_parser_internal_error`, never a crash and never silence.
 *
 * The source fallback relies on Node's own TypeScript support (on by default from Node 22.18; this repository's
 * CI and toolchain run Node 24). It requires no transpiler at runtime, and a deployment never exercises it.
 */
function resolveParserWorkerEntry(): string | null {
  const compiled = path.join(__dirname, 'pdf-text-extraction.worker.js');
  if (existsSync(compiled)) return compiled;

  const source = path.join(__dirname, 'pdf-text-extraction.worker.ts');
  if (existsSync(source)) return source;

  return null;
}

/**
 * The absolute file URL of the parser build this module loads.
 *
 * `require.resolve` respects the installed layout (`pdfjs-dist` is a real dependency of this workspace) and
 * produces a URL built from THIS module's own path — never from a stored value, and never from a document.
 */
function resolveParserUrl(): string {
  return pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href;
}

/**
 * A worker failure, as this module's vocabulary sees it.
 *
 * `ERR_WORKER_OUT_OF_MEMORY` is the resource limit being ENFORCED — the worker's declared heap was exhausted and
 * the runtime killed it, which is designed behaviour and is reported as such. Every other error crosses the
 * worker boundary as a parser-internal state: the message is deliberately NOT carried, because a parser message
 * is attacker-influenced text and nothing in this phase may print it.
 */
function classifyWorkerError(error: unknown): PdfExtractionFailure {
  const code = (error as { code?: unknown } | null)?.code;

  return code === 'ERR_WORKER_OUT_OF_MEMORY'
    ? PDF_EXTRACTION_FAILURES.pdf_parser_resource_limit
    : PDF_EXTRACTION_FAILURES.pdf_parser_internal_error;
}

/**
 * The worker's answer, validated before it is believed.
 *
 * WHY THIS IS NOT PARANOIA. The value crossed a thread boundary and was produced by a parser reading
 * attacker-supplied bytes. Every field is therefore checked for TYPE and for its DECLARED CEILING a second time
 * here: the number of pages, the total number of characters, and that each page really is a string. A reply
 * failing any check becomes `pdf_parser_internal_error`, which produces no passage.
 *
 * THE SECOND CHECK IS NOT REDUNDANT WITH THE WORKER'S OWN. The worker enforces the ceilings so that it never
 * builds an unbounded result; this side re-checks so that a bug, a version mismatch or a modified worker cannot
 * smuggle an oversized or wrongly-shaped value into the index. Neither check can be removed by editing the other.
 */
function interpretWorkerReply(reply: unknown): PdfTextExtractionResult {
  if (typeof reply !== 'object' || reply === null) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_parser_internal_error };
  }

  const candidate = reply as { ok?: unknown; pages?: unknown; failure?: unknown };

  if (candidate.ok === false) {
    return {
      extracted: false,
      failure: isPdfExtractionFailure(candidate.failure)
        ? candidate.failure
        : PDF_EXTRACTION_FAILURES.pdf_parser_internal_error,
    };
  }

  if (candidate.ok !== true || !Array.isArray(candidate.pages)) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_parser_internal_error };
  }

  if (candidate.pages.length > PDF_TEXT_EXTRACTION_LIMITS.MAX_PAGES) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_page_limit_exceeded };
  }

  let total = 0;
  let pagesWithText = 0;

  for (const page of candidate.pages as readonly unknown[]) {
    if (typeof page !== 'string') {
      return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_parser_internal_error };
    }

    total += page.length;
    if (page.trim().length > 0) pagesWithText += 1;
  }

  if (total > PDF_TEXT_EXTRACTION_LIMITS.MAX_TEXT_CHARS) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_text_limit_exceeded };
  }

  // NO PAGE, OR NOT ONE CHARACTER ON ANY OF THEM. Both are the same product fact — there is no selectable text
  // to index — and both must be a REPORTED state rather than a document with an empty projection.
  if (pagesWithText === 0) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_no_text_layer };
  }

  return {
    extracted: true,
    // Pages are joined by ONE newline, exactly as the parser marks end-of-line, so a passage boundary may fall
    // between two pages. No marker is inserted: a marker would be characters nobody wrote, indexed as vocabulary.
    text: (candidate.pages as readonly string[]).join('\n'),
    pageCount: candidate.pages.length,
    pagesWithText,
  };
}

/**
 * Runs the parser in a worker thread and returns what it answered — ALWAYS a value, never a rejection, and never
 * a thread left behind.
 *
 * THE FOUR WAYS THIS ENDS, and all four are terminal for the worker:
 *   * it answers                 — the reply is validated above and the thread is terminated;
 *   * it throws                  — the failure is mapped, and the runtime ends the thread;
 *   * the budget expires         — the thread is TERMINATED and `pdf_parser_timeout` is returned;
 *   * it dies under its limits    — `ERR_WORKER_OUT_OF_MEMORY` or a non-zero exit becomes
 *                                 `pdf_parser_resource_limit`.
 *
 * A promise that could REJECT would push a parser failure into whatever call stack happened to be extracting,
 * which is exactly the shape this phase forbids: every outcome has to be a state the operator can count.
 */
function runParserWorker(
  request: PdfParserWorkerRequest,
  budgetMs: number
): Promise<PdfTextExtractionResult> {
  const entry = resolveParserWorkerEntry();

  if (entry === null) {
    return Promise.resolve({
      extracted: false,
      failure: PDF_EXTRACTION_FAILURES.pdf_parser_internal_error,
    });
  }

  return new Promise<PdfTextExtractionResult>((resolve) => {
    let settled = false;
    // The budget handle lives in a holder so `settle` can clear it without the variable ever being reassigned —
    // the timer necessarily exists only after the worker does, and `settle` must be usable from the very first
    // event handler.
    const budget: { timer?: NodeJS.Timeout } = {};
    let worker: Worker;

    const settle = (result: PdfTextExtractionResult): void => {
      if (settled) return;
      settled = true;
      if (budget.timer) clearTimeout(budget.timer);
      resolve(result);
    };

    try {
      worker = new Worker(entry, {
        workerData: request,
        // THE DECLARED HEAP IS THE POINT: the thread fails at a bound this repository chose instead of growing
        // until the machine notices.
        resourceLimits: {
          maxOldGenerationSizeMb: PDF_TEXT_EXTRACTION_LIMITS.WORKER_HEAP_MB,
          maxYoungGenerationSizeMb: PDF_TEXT_EXTRACTION_LIMITS.WORKER_YOUNG_HEAP_MB,
          stackSizeMb: 4,
        },
        // The worker's own streams are CAPTURED here and never read, so a parser warning can neither reach this
        // process's stdout nor become a log line.
        stdout: true,
        stderr: true,
      });
    } catch {
      // Spawning failed: no thread exists, so there is nothing to terminate.
      settle({ extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_parser_internal_error });
      return;
    }

    budget.timer = setTimeout(() => {
      // TERMINATE FIRST, THEN RESOLVE. Resolving before the thread is gone would return while the resource was
      // still held, which is the difference between a timeout and a queue of abandoned parser threads.
      void worker.terminate();
      settle({ extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_parser_timeout });
    }, budgetMs);

    worker.on('message', (reply: unknown) => {
      const result = interpretWorkerReply(reply);
      void worker.terminate();
      settle(result);
    });

    worker.on('error', (error: unknown) => {
      settle({ extracted: false, failure: classifyWorkerError(error) });
    });

    worker.on('exit', (code: number) => {
      settle({
        extracted: false,
        failure:
          code === 0
            ? PDF_EXTRACTION_FAILURES.pdf_parser_internal_error
            : PDF_EXTRACTION_FAILURES.pdf_parser_resource_limit,
      });
    });
  });
}

/**
 * THE ENTRY POINT: a PDF's bytes in, the document's own text out — or a bounded reason it contributed none.
 *
 * WHAT IT NEVER DOES. It never throws, never returns a partial document, and never reads anything except the
 * buffer it was handed. A file whose name contradicts its declared type is refused; bytes that are not a PDF are
 * refused; an oversized file is refused before a thread exists; an encrypted one is `pdf_encrypted`; a scan is
 * `pdf_no_text_layer`.
 *
 * THE ORDER OF THE CHECKS IS THE ORDER OF THE COSTS, cheapest first: a name comparison costs nothing, a
 * signature scan reads at most 1 KiB, and only then is a thread spawned.
 *
 * THE RETURNED TEXT IS NOT NORMALIZED HERE, deliberately. Normalization belongs to the shared extractor so that
 * text from a `.txt` file, from a letter body and from a PDF all pass through ONE implementation — a second
 * normalizer here would be a second answer to "what is a word", and the symptom would be indexed text nobody can
 * find.
 */
export async function extractPdfTextLayer(
  request: PdfTextExtractionRequest
): Promise<PdfTextExtractionResult> {
  const { bytes } = request;

  if (hasConflictingPdfExtension(request.declaredFileName)) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_type_conflict };
  }

  if (!hasPdfSignature(bytes)) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_signature_missing };
  }

  if (bytes.length > MAX_PDF_CONTENT_BYTES) {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_size_limit_exceeded };
  }

  let parserUrl: string;
  try {
    parserUrl = resolveParserUrl();
  } catch {
    return { extracted: false, failure: PDF_EXTRACTION_FAILURES.pdf_parser_internal_error };
  }

  // A COPY, DELIBERATELY. The worker is handed its own bytes so that the caller's buffer is never detached and
  // the thread's memory is accounted for separately from this process's.
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);

  return runParserWorker(
    {
      parserUrl,
      bytes: copy,
      limits: {
        maxPages: PDF_TEXT_EXTRACTION_LIMITS.MAX_PAGES,
        maxTextItemsPerPage: PDF_TEXT_EXTRACTION_LIMITS.MAX_TEXT_ITEMS_PER_PAGE,
        maxTextChars: PDF_TEXT_EXTRACTION_LIMITS.MAX_TEXT_CHARS,
      },
    },
    resolveBudgetMs(request.budgetMs)
  );
}
