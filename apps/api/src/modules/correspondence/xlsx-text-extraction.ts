/**
 * PHASE SEARCH-CORRESPONDENCE-8: THE XLSX EXTRACTION ENTRY POINT.
 *
 * WHAT THIS FILE IS, AND WHAT IT IS NOT. It is the POLICY boundary: the cheap checks that decide whether a thread should
 * exist at all, the spawn itself, the wall-clock budget that TERMINATES that thread, and the validation of what came
 * back. It is NOT a parser: it never looks inside a ZIP, never sees an XML tag, and never holds a decompressed buffer.
 * Those live in `xlsx-ooxml-workbook.ts` (running on the shared ZIP/OPC and XML engine of `docx-ooxml-package.ts`) and
 * in `xlsx-text-extraction.worker.ts`, which is the thread that hosts them.
 *
 * WHY THIS IS A SECOND ENTRY POINT RATHER THAN A BRANCH IN THE DOCX ONE. The thread model, the budget and the reply
 * validation are the same argument one format later, but the CHECKS are not: this one compares `XLSX_MIME_TYPE`, this one
 * measures against `MAX_XLSX_CONTENT_BYTES`, and this one carries the spreadsheet reader's own limits into the thread. A
 * shared entry point with two formats inside it would be a function whose every line is a conditional on which format is
 * being read — and the one thing that must never be conditional is which bounds apply. The dispatcher,
 * `attachment-text-extraction.ts`, is where the two formats meet.
 *
 * THE ORDER OF THE CHECKS IS THE ORDER OF THEIR COSTS, cheapest first:
 *
 *   1. a MIME comparison, which costs nothing;
 *   2. the MEASURED byte length against `MAX_XLSX_CONTENT_BYTES`, before anything is looked at;
 *   3. a container sanity check that reads at most eight bytes — an OLE signature is a legacy `.xls` or a password, and
 *      reporting it as "not a ZIP" would send an operator looking for the wrong problem;
 *   4. only then is a worker spawned.
 *
 * WHAT IT NEVER DOES. It never throws, never returns a partial workbook, and never returns a text that failed a bound.
 * Every outcome is a state from `XLSX_EXTRACTION_FAILURES`, which is what lets the projection decide — separately — which
 * failures withdraw an existing projection and which do not.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  MAX_XLSX_CONTENT_BYTES,
  XLSX_EXTRACTION_FAILURES,
  XLSX_EXTRACTION_LIMITS,
  XLSX_PACKAGE_LIMITS,
  isXlsxExtractionFailure,
  isXlsxMimeType,
} from './xlsx-extraction-contract';
import type { XlsxExtractionFailure, XlsxTextExtractionResult } from './xlsx-extraction-contract';

export { MAX_XLSX_CONTENT_BYTES, XLSX_MIME_TYPE, isXlsxMimeType } from './xlsx-extraction-contract';

/** The OLE/Compound File Binary signature: a legacy `.xls`, or an encrypted Office package. */
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** The ZIP local-file-header signature, the first four bytes of every package this phase reads. */
const ZIP_SIGNATURE = 0x04034b50;

/**
 * What a caller asks for.
 *
 * THE BUDGET IS AN OPTIONAL, NARROWER VALUE. It can only lower `PARSE_TIMEOUT_MS`, never raise it, so no caller can widen
 * the ceiling this module declares; it exists so a spec can prove the timeout path in milliseconds instead of seconds.
 */
export interface XlsxTextExtractionRequest {
  readonly bytes: Buffer;
  /** The attachment's stored MIME type, as the route has it. Checked, never trusted. */
  readonly mimeType: string | null | undefined;
  /** A TIGHTER wall-clock budget in milliseconds, clamped into `[1, PARSE_TIMEOUT_MS]`. */
  readonly budgetMs?: number;
}

/** The budget this call will actually use, clamped into `[1, PARSE_TIMEOUT_MS]`. */
function resolveBudgetMs(budgetMs: number | undefined): number {
  if (typeof budgetMs !== 'number' || !Number.isFinite(budgetMs)) {
    return XLSX_EXTRACTION_LIMITS.PARSE_TIMEOUT_MS;
  }

  return Math.min(Math.max(Math.floor(budgetMs), 1), XLSX_EXTRACTION_LIMITS.PARSE_TIMEOUT_MS);
}

/**
 * True when the buffer begins with the OLE signature.
 *
 * DEFINED HERE RATHER THAN IMPORTED, and that is deliberate: `docx-ooxml-package.ts` exports the same predicate, but
 * importing it would pull the XML engine onto the application's main thread purely to compare eight bytes. The worker is
 * where the engine belongs, and this thread's only job is to decide whether to spawn one.
 */
function hasOleSignature(bytes: Buffer): boolean {
  return bytes.length >= OLE_SIGNATURE.length && bytes.subarray(0, 8).equals(OLE_SIGNATURE);
}

/** True when the buffer begins with a ZIP local file header. Cheap, and not a proof of anything on its own. */
function hasZipSignature(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === ZIP_SIGNATURE;
}

/* ---------------------------------------------------------------------------------------------------------
 * THE ISOLATED PARSER
 *
 * The worker's contract is declared here and implemented in `xlsx-text-extraction.worker.ts`. It is a small, positional,
 * JSON-shaped protocol on purpose: the parser thread never sees a database row, a storage key, a logger, a configuration
 * value or a callback.
 * ------------------------------------------------------------------------------------------------------ */

/** The worker's input. Bytes are the ONLY workbook-derived field, and every limit is a plain integer. */
export interface XlsxParserWorkerRequest {
  readonly bytes: Uint8Array;
  readonly limits: {
    readonly maxPackageBytes: number;
    readonly maxEntries: number;
    readonly maxEntryUncompressedBytes: number;
    readonly maxInflatedBytes: number;
    readonly maxCompressionRatio: number;
    readonly maxPartNameLength: number;
    readonly maxRelationships: number;
    readonly maxXmlElements: number;
    readonly maxWorksheets: number;
    readonly maxCells: number;
    readonly maxSharedStrings: number;
    readonly maxCellTextChars: number;
    readonly maxXmlDepth: number;
    readonly maxTextChars: number;
  };
}

/** What the worker answers. Unknown shapes are refused by the receiver rather than trusted. */
export type XlsxParserWorkerReply =
  | {
      readonly ok: true;
      readonly text: string;
      readonly worksheetCount: number;
      readonly cellsRead: number;
      readonly sharedStringsRead: number;
      readonly textChars: number;
    }
  | { readonly ok: false; readonly failure: XlsxExtractionFailure };

/**
 * The worker entry, resolved for BOTH the compiled and the in-repository layout.
 *
 * `nest build` compiles `src/**` to `dist/**`, so a deployed process loads `<dist>/.../xlsx-text-extraction.worker.js`. A
 * test run executes the TypeScript sources directly, where only `xlsx-text-extraction.worker.ts` exists. Both are the same
 * program; the compiled one is preferred, and the source one is used only when it is the only one present. Anything else —
 * the `null` branch — becomes `xlsx_parser_internal_error`, never a crash and never silence.
 */
function resolveWorkerEntry(): string | null {
  const compiled = path.join(__dirname, 'xlsx-text-extraction.worker.js');
  if (existsSync(compiled)) return compiled;

  const source = path.join(__dirname, 'xlsx-text-extraction.worker.ts');
  if (existsSync(source)) return source;

  return null;
}

/**
 * A worker failure, as this module's vocabulary sees it.
 *
 * `ERR_WORKER_OUT_OF_MEMORY` is the declared resource limit being ENFORCED — the worker's heap was exhausted and the
 * runtime killed it, which is designed behaviour and is reported as such. Every other error crosses the boundary as an
 * internal state: the message is deliberately NOT carried, because a parser message is attacker-influenced text and
 * nothing in this phase may print it.
 */
function classifyWorkerError(error: unknown): XlsxExtractionFailure {
  const code = (error as { code?: unknown } | null)?.code;

  return code === 'ERR_WORKER_OUT_OF_MEMORY'
    ? XLSX_EXTRACTION_FAILURES.xlsx_parser_resource_limit
    : XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error;
}

/** The production bounds, assembled from the contract — the ONE translation into the worker's flat shape. */
function workerLimits(): XlsxParserWorkerRequest['limits'] {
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
  };
}

/**
 * Validates what the worker answered, because a message that crossed a thread boundary is INPUT.
 *
 * THE COUNTS ARE RE-CHECKED AS WELL AS THE TEXT. This side stops trusting the worker at exactly the same line the
 * contract declares: a text longer than `MAX_TEXT_CHARS`, a non-string field, a count that is not a number, or a failure
 * code outside the closed vocabulary each become `xlsx_parser_internal_error`. The worker checks the same bounds while it
 * BUILDS the result (so a refusal there costs bounded memory); neither check depends on the other, which is the point of
 * doing both.
 */
function interpretWorkerReply(reply: unknown): XlsxTextExtractionResult {
  if (typeof reply !== 'object' || reply === null) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error };
  }

  const candidate = reply as {
    ok?: unknown;
    text?: unknown;
    worksheetCount?: unknown;
    cellsRead?: unknown;
    sharedStringsRead?: unknown;
    textChars?: unknown;
    failure?: unknown;
  };

  if (candidate.ok === false) {
    return {
      extracted: false,
      failure: isXlsxExtractionFailure(candidate.failure)
        ? candidate.failure
        : XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error,
    };
  }

  if (candidate.ok !== true || typeof candidate.text !== 'string') {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error };
  }

  const counts = [
    candidate.worksheetCount,
    candidate.cellsRead,
    candidate.sharedStringsRead,
    candidate.textChars,
  ];

  if (counts.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error };
  }

  if (candidate.text.length > XLSX_EXTRACTION_LIMITS.MAX_TEXT_CHARS) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_text_limit_exceeded };
  }

  // A BLANK TEXT IS `xlsx_no_text` HERE TOO, not only in the worker: "extracted zero characters" must never reach the
  // projection as a success, because that is the state that would silently withdraw a letter from Search.
  if (candidate.text.trim().length === 0) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_no_text };
  }

  return {
    extracted: true,
    text: candidate.text,
    worksheetCount: candidate.worksheetCount as number,
    cellsRead: candidate.cellsRead as number,
    sharedStringsRead: candidate.sharedStringsRead as number,
    textChars: candidate.textChars as number,
  };
}

/**
 * Runs the reader in a worker thread and returns what it answered — ALWAYS a value, never a rejection, and never a thread
 * left behind.
 *
 * THE FOUR WAYS THIS ENDS, and all four are terminal for the worker:
 *   * it answers           — the reply is validated above and the thread is terminated;
 *   * it throws            — the failure is mapped, and the runtime ends the thread;
 *   * the budget expires   — the thread is TERMINATED and `xlsx_parser_timeout` is returned;
 *   * it dies under limits — `ERR_WORKER_OUT_OF_MEMORY`, or a non-zero exit, becomes `xlsx_parser_resource_limit`.
 *
 * A promise that could REJECT would push a parser failure into whatever call stack happened to be extracting, which is
 * exactly the shape this phase forbids: every outcome has to be a state the operator can count.
 */
function runParserWorker(
  request: XlsxParserWorkerRequest,
  budgetMs: number
): Promise<XlsxTextExtractionResult> {
  const entry = resolveWorkerEntry();

  if (entry === null) {
    return Promise.resolve({
      extracted: false,
      failure: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error,
    });
  }

  return new Promise<XlsxTextExtractionResult>((resolve) => {
    let settled = false;
    // The budget handle lives in a holder so `settle` can clear it without the variable ever being reassigned — the
    // timer necessarily exists only after the worker does, and `settle` must be usable from the first handler.
    const budget: { timer?: NodeJS.Timeout } = {};
    let worker: Worker;

    const settle = (result: XlsxTextExtractionResult): void => {
      if (settled) return;
      settled = true;
      if (budget.timer) clearTimeout(budget.timer);
      resolve(result);
    };

    try {
      worker = new Worker(entry, {
        workerData: request,
        // THE DECLARED HEAP IS THE POINT: the thread fails at a bound this repository chose instead of growing until the
        // machine notices.
        resourceLimits: {
          maxOldGenerationSizeMb: XLSX_EXTRACTION_LIMITS.WORKER_HEAP_MB,
          maxYoungGenerationSizeMb: XLSX_EXTRACTION_LIMITS.WORKER_YOUNG_HEAP_MB,
          stackSizeMb: 4,
        },
        // STDIO IS KEPT OFF THIS PROCESS'S STREAMS: a parser that printed would be printing attacker-influenced text
        // into this process's logs, and nothing in this phase may do that.
        stdout: true,
        stderr: true,
      });
    } catch {
      // Spawning failed: no thread exists, so there is nothing to terminate.
      settle({ extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error });

      return;
    }

    budget.timer = setTimeout(() => {
      // TERMINATE FIRST, THEN RESOLVE. Resolving before the thread is gone would return while the resource was still
      // held, which is the difference between a timeout and a queue of abandoned parser threads.
      void worker.terminate();
      settle({ extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_parser_timeout });
    }, budgetMs);

    worker.on('message', (reply: unknown) => {
      void worker.terminate();
      settle(interpretWorkerReply(reply));
    });

    worker.on('error', (error: unknown) => {
      settle({ extracted: false, failure: classifyWorkerError(error) });
    });

    worker.on('exit', (code: number) => {
      settle({
        extracted: false,
        failure:
          code === 0
            ? XLSX_EXTRACTION_FAILURES.xlsx_parser_internal_error
            : XLSX_EXTRACTION_FAILURES.xlsx_parser_resource_limit,
      });
    });
  });
}

/**
 * THE ENTRY POINT: an XLSX's bytes in, the workbook's own text out — or a bounded reason it contributed none.
 *
 * WHAT IT NEVER DOES. It never throws, never returns a partial workbook, and never reads anything except the buffer it was
 * handed. A route that stored a different MIME type is refused; a file that is really an OLE container is refused with
 * the code that says so; an oversized file is refused before a thread exists.
 *
 * THE BYTES DECIDE, NEVER THE FILE NAME. A `.zip` renamed to `.xlsx`, a `.xlsm`, a legacy `.xls` and a plain `.xml` all
 * fail one of the checks above, and each is refused with the code that names the real problem rather than with a generic
 * parse failure — which is the difference between an operator retrying a corrupt upload and an operator looking for a
 * policy that does not exist.
 *
 * THE RETURNED TEXT IS NOT NORMALIZED HERE, deliberately. Normalization belongs to the shared extractor, so text from a
 * `.txt` file, from a letter body, from a PDF, from a DOCX and from an XLSX all pass through ONE implementation — a second
 * normalizer here would be a second answer to "what is a word", and the symptom would be indexed text nobody can find.
 */
export async function extractXlsxText(
  request: XlsxTextExtractionRequest
): Promise<XlsxTextExtractionResult> {
  const { bytes } = request;

  if (!isXlsxMimeType(request.mimeType)) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_type_conflict };
  }

  // MEASURED, NEVER DECLARED. The length of the buffer in hand is the only size this phase trusts; a column can say
  // anything, and a workbook is read from storage by a route that has already bounded the READ.
  if (bytes.length > MAX_XLSX_CONTENT_BYTES) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_size_limit_exceeded };
  }

  // THE CONTAINER'S FIRST EIGHT BYTES, in the order that gives the operator the right answer: an OLE signature is a
  // legacy `.xls` or an encrypted package, and calling it "not a ZIP" would send someone looking for the wrong problem.
  if (hasOleSignature(bytes)) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_ole_container };
  }

  if (!hasZipSignature(bytes)) {
    return { extracted: false, failure: XLSX_EXTRACTION_FAILURES.xlsx_signature_missing };
  }

  // A COPY, DELIBERATELY. The worker is handed its own bytes so the caller's buffer is never detached and the thread's
  // memory is accounted for separately from this process's.
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);

  return runParserWorker(
    { bytes: copy, limits: workerLimits() },
    resolveBudgetMs(request.budgetMs)
  );
}
