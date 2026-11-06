/**
 * PHASE SEARCH-CORRESPONDENCE-5: THE PDF PARSER, INSIDE THE THREAD THAT IS ALLOWED TO RUN IT.
 *
 * THIS FILE IS THE ISOLATED EXECUTION CONTEXT. `pdf-text-extraction.ts` spawns it as a `node:worker_threads`
 * worker with `resourceLimits` and a wall-clock budget, and terminates it when that budget expires. Everything
 * expensive, everything that reads attacker-supplied structure, and everything that could loop or allocate
 * without bound therefore happens HERE — and never in the application's event loop, and never in a thread that
 * cannot be killed.
 *
 * WHAT IT IS ALLOWED TO SEE. `workerData` carries exactly three things: the parser build's own file URL, one
 * in-memory byte buffer, and three integers. No storage key, no bucket, no credential, no database row, no
 * logger, no callback, no configuration object, no path from the document. If this thread were fully compromised
 * it could not address any object in this system, because it is not given the means to name one.
 *
 * WHY THE PARSE RUNS IN THIS THREAD RATHER THAN A NESTED WORKER. Node has no global `Worker`, so the parser's own
 * worker bootstrap takes its in-thread path — verified, not assumed — which means the ONLY thread involved is
 * this one. That is what makes `terminate()` a real bound: no child thread is left parsing after the parent
 * returns.
 *
 * THE LIMITS ARE ENFORCED HERE AS WELL AS AT THE RECEIVING END, on purpose. This side stops BUILDING an oversized
 * result (so a refusal costs bounded memory); the receiving side re-checks what arrived (so a modified worker
 * cannot smuggle a document past the contract). Neither check depends on the other.
 *
 * NOTHING IS PRINTED. No warning, no progress, no error text: the only channel out of this thread is one
 * `postMessage` carrying page strings the caller will normalize, or a failure code from the closed vocabulary.
 */
import type {
  PdfExtractionFailure,
  PdfParserWorkerRequest,
  PdfParserWorkerReply,
} from './pdf-text-extraction';

/*
 * CommonJS-compatible by construction. The `import type` above is ERASED, so this file compiles to plain
 * `require` calls — which is what lets the SAME source run in a deployed `dist` build (compiled by `nest build`)
 * and in a test run (executed directly by Node's own TypeScript support), with no transpiler present at runtime.
 * A static `import` cannot do that: it would make this file ESM-classified, and Node's type stripping would refuse
 * it in a CommonJS package. The lint rule is disabled for exactly this one line, with this note as the reason.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const workerThreads = require('node:worker_threads') as typeof import('node:worker_threads');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { fileURLToPath } = require('node:url') as typeof import('node:url');

/** The three faces of the parser this file uses, and nothing else. Structural types, so no `@types` entry is needed. */
interface ParserPage {
  getTextContent(): Promise<{ items: readonly unknown[] }>;
  cleanup(): void;
}

interface ParserDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<ParserPage>;
}

interface ParserTask {
  promise: Promise<ParserDocument>;
  destroy(): Promise<void>;
}

interface ParserModule {
  getDocument(options: Record<string, unknown>): ParserTask;
}

/** Posts one reply. A thread with no port is a thread nobody is waiting on, so there is nothing to do. */
function post(reply: PdfParserWorkerReply): void {
  const port = workerThreads.parentPort;
  if (port) port.postMessage(reply);
}

/**
 * A parser failure, translated into the closed vocabulary of this phase.
 *
 * THE SPLIT IS BY PHASE, NOT BY MESSAGE, because a parser message is attacker-influenced text:
 *
 *   * a failure OPENING the document means the file is not a readable PDF — or is protected;
 *   * a failure reading a PAGE means the document opened but a feature of its content cannot be processed, which
 *     is a limitation of this phase rather than proof of corruption.
 *
 * No message string is inspected, carried or logged anywhere in this path.
 */
function failureFor(error: unknown, opened: boolean): PdfExtractionFailure {
  const name = (error as { name?: unknown } | null)?.name;

  if (name === 'PasswordException') return 'pdf_encrypted';

  return opened ? 'pdf_unsupported_feature' : 'pdf_structural_invalid';
}

/**
 * The parser options — and every one of them is a refusal to do something.
 *
 * `disableFontFace` / `useSystemFonts`: no font program is ever loaded, from the document or from the machine,
 * and no glyph is shaped for display. Extraction needs the document's own encoding and `ToUnicode` maps, which
 * are read from the bytes.
 * `isOffscreenCanvasSupported` / `isImageDecoderSupported`: no canvas and no image decoder is required, so a
 * scanned page is never rasterized — which is precisely why an image-only page yields no text instead of OCR'd
 * guesswork.
 * `enableXfa: false`: XFA form structures are not interpreted.
 * `verbosity: 0`: the parser has no output channel except this file's single reply.
 * Deliberately ABSENT: `cMapUrl` and `standardFontDataUrl`. Both are fetched through the network layer, and this
 * phase will not hand a document-influenced parse the ability to name a URL. The cost is stated rather than
 * hidden: a PDF that depends on a predefined CMap file this build does not embed yields no text layer here, and
 * is reported as such rather than guessed at.
 */
const PARSER_OPTIONS = {
  verbosity: 0,
  disableFontFace: true,
  useSystemFonts: false,
  isOffscreenCanvasSupported: false,
  isImageDecoderSupported: false,
  enableXfa: false,
  useWorkerFetch: false,
  stopAtErrors: false,
  disableAutoFetch: true,
  disableStream: true,
} as const;

/**
 * Parses the document and answers ONCE.
 *
 * The page walk is sequential and single-pass on purpose: pages are the unit the text is built from, the ceilings
 * are per page and cumulative, and no page is ever revisited — so the work is linear in the document's own page
 * count, bounded by `maxPages`.
 */
async function run(): Promise<void> {
  const request = workerThreads.workerData as PdfParserWorkerRequest;
  const limits = request.limits;

  let task: ParserTask | undefined;
  let opened = false;

  try {
    /*
     * THE PARSER IS LOADED BY PATH, NOT BY ITS `file://` URL — AND THAT IS LOAD-BEARING.
     * `nest build` compiles this repository with `module: commonjs`, which rewrites a dynamic
     * `await import(x)` into `require(x)`. `require()` cannot resolve a `file://` URL, so importing
     * `request.parserUrl` directly made the parser unreachable in the deployed build and refused
     * EVERY PDF as `pdf_structural_invalid` (measured in the compiled image, not assumed).
     * `require()` of the PATH — which Node loads through its ESM-in-`require` support — names the
     * SAME file in both the compiled build and a source run, so the parser is loaded one way here.
     */
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pdfjs = require(fileURLToPath(request.parserUrl)) as ParserModule;

    task = pdfjs.getDocument({ ...PARSER_OPTIONS, data: request.bytes });

    const document = await task.promise;
    opened = true;

    if (document.numPages > limits.maxPages) {
      post({ ok: false, failure: 'pdf_page_limit_exceeded' });
      return;
    }

    const pages: string[] = [];
    let textItemCount = 0;
    let characters = 0;

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();

      let pageText = '';
      let pageItems = 0;

      for (const rawItem of content.items) {
        const item = rawItem as { str?: unknown; hasEOL?: unknown };

        // Marked-content and other non-text items carry no string; they are skipped rather than coerced, because
        // `String(undefined)` would index the word "undefined".
        if (typeof item.str !== 'string') continue;

        pageItems += 1;
        if (pageItems > limits.maxTextItemsPerPage) {
          page.cleanup();
          post({ ok: false, failure: 'pdf_text_item_limit_exceeded' });
          return;
        }

        pageText += item.str + (item.hasEOL === true ? '\n' : '');
        characters += item.str.length;

        // THE CUMULATIVE CEILING, CHECKED AS THE TEXT IS BUILT. Waiting until the end would mean this thread had
        // already held the whole oversized document — exactly the memory the limit exists to prevent.
        if (characters > limits.maxTextChars) {
          page.cleanup();
          post({ ok: false, failure: 'pdf_text_limit_exceeded' });
          return;
        }
      }

      textItemCount += pageItems;
      pages.push(pageText);
      page.cleanup();
    }

    post({ ok: true, pages, pageCount: pages.length, textItemCount });
  } catch (error) {
    post({ ok: false, failure: failureFor(error, opened) });
  } finally {
    try {
      await task?.destroy();
    } catch {
      // A parser that cannot release its own state is a state this thread is about to discard with the thread
      // itself. Nothing to report, and nothing to print.
    }
  }
}

/*
 * The entry point. The trailing catch exists so that a failure to POST cannot become an unhandled rejection
 * inside this thread; the parent's wall-clock budget and its `exit` handler cover every path this file cannot.
 */
void run().catch(() => undefined);