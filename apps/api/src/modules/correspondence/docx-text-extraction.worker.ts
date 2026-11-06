/**
 * PHASE SEARCH-CORRESPONDENCE-6: THE PACKAGE READER AND THE TEXT READER, INSIDE THE THREAD ALLOWED TO RUN THEM.
 *
 * THIS FILE IS THE ISOLATED EXECUTION CONTEXT. `docx-text-extraction.ts` spawns it as a `node:worker_threads` worker
 * with declared `resourceLimits` and a wall-clock budget, and terminates it when that budget expires. Everything
 * expensive, everything that touches attacker-supplied structure — a ZIP central directory, an XML part, an inflated
 * buffer — happens HERE, never in the application's event loop, and never in a thread that cannot be killed.
 *
 * WHAT IT IS ALLOWED TO SEE. `workerData` carries one in-memory byte buffer and nine integers. No storage key, no
 * bucket, no credential, no database row, no logger, no callback, no configuration object, no path from the document. If
 * this thread were fully compromised it could not address any object in this system, because it is not given the means
 * to name one.
 *
 * WHY THE MODULES ARE LOADED WITH `require` RATHER THAN `import`. A static `import` would make this file ESM-classified,
 * and Node loads a worker entry through the CommonJS loader. The repository compiles with `module: commonjs`, so in a
 * deployed `dist` build a plain `require` resolves the sibling modules and nothing else is needed. In a TEST run the
 * entry is this TypeScript source, and the sibling modules are TypeScript sources with extensionless imports that Node's
 * own loader cannot resolve as ESM — so `ts-node` is registered for exactly that case, with an explicit
 * `compilerOptions` and `skipProject` so the outcome cannot depend on the process's working directory. The branch is
 * decided by this file's own extension, which is the only thing that differs between the two layouts.
 */
import type { DocxExtractionFailure } from './docx-extraction-contract';
import type { DocxParserWorkerReply, DocxParserWorkerRequest } from './docx-text-extraction';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const workerThreads = require('node:worker_threads') as typeof import('node:worker_threads');

/** One document's text and its structural counts, as the readers report them. */
interface DocumentText {
  readonly text: string;
  readonly paragraphCount: number;
  readonly tableCount: number;
  readonly tableCellCount: number;
  readonly textChars: number;
}

/** The two readers, as this file uses them: two functions and two result shapes, nothing else. */
interface ReaderModules {
  readonly readDocxPackage: (
    bytes: Buffer,
    limits: DocxParserWorkerRequest['limits']
  ) =>
    | { readonly ok: true; readonly contents: { readonly documentXml: Buffer } }
    | { readonly ok: false; readonly failure: DocxExtractionFailure };
  readonly extractWordprocessingmlText: (
    xml: Buffer,
    limits: DocxParserWorkerRequest['limits']
  ) =>
    | { readonly ok: true; readonly document: DocumentText }
    | { readonly ok: false; readonly failure: DocxExtractionFailure };
}
/** Posts one reply. A thread with no port is a thread nobody is waiting on, so there is nothing to do. */
function post(reply: DocxParserWorkerReply): void {
  const port = workerThreads.parentPort;
  if (port) port.postMessage(reply);
}

/**
 * Loads a sibling module, registering `ts-node` first when this file is TypeScript SOURCE.
 *
 * THE TWO LAYOUTS ARE THE SAME PROGRAM. In `dist`, `__filename` ends in `.js` and the repository's own `require`
 * resolution applies. In a test run it ends in `.ts`, and the hook below is what makes the module graph loadable without
 * a build step. `skipProject` and an explicit `compilerOptions` are deliberate: reading a `tsconfig.json` discovered
 * from the working directory would make this thread's behaviour depend on where it was started.
 */
function loadModule<T>(name: string): T {
  if (__filename.endsWith('.ts')) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const tsNode = require('ts-node') as { register(options: Record<string, unknown>): unknown };

    tsNode.register({
      transpileOnly: true,
      skipProject: true,
      compilerOptions: { module: 'commonjs', target: 'ES2021', esModuleInterop: true },
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(name) as T;
}

/**
 * Reads the package, then the document, then answers ONCE.
 *
 * THE TWO READERS ARE LOADED TOGETHER AND THE FAILURES ARE NOT FLATTENED. A package the reader refuses and a document
 * with no readable text are different operator facts, so the contract's vocabulary is passed through untouched — and
 * anything this thread cannot even load is `docx_parser_internal_error`, the one code that means "not the file's fault".
 */
function run(): void {
  const request = workerThreads.workerData as DocxParserWorkerRequest;

  try {
    const packages = loadModule<ReaderModules>('./docx-ooxml-package');
    const words = loadModule<ReaderModules>('./docx-wordprocessingml');

    const read = packages.readDocxPackage(Buffer.from(request.bytes), request.limits);

    if (!read.ok) {
      post({ ok: false, failure: read.failure });
      return;
    }

    const extracted = words.extractWordprocessingmlText(read.contents.documentXml, request.limits);

    if (!extracted.ok) {
      post({ ok: false, failure: extracted.failure });
      return;
    }

    post({
      ok: true,
      text: extracted.document.text,
      paragraphCount: extracted.document.paragraphCount,
      tableCount: extracted.document.tableCount,
      tableCellCount: extracted.document.tableCellCount,
      textChars: extracted.document.textChars,
    });
  } catch {
    // NOTHING IS PRINTED. A stack trace here would be attacker-influenced text, and the only channel out of this thread
    // is one message carrying a code from a closed vocabulary. The parent's budget and its `exit` handler cover every
    // path this file cannot reach.
    post({ ok: false, failure: 'docx_parser_internal_error' });
  }
}

run();
