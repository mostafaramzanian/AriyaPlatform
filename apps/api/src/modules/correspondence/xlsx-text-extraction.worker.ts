/**
 * PHASE SEARCH-CORRESPONDENCE-8: THE WORKBOOK READER, INSIDE THE THREAD ALLOWED TO RUN IT.
 *
 * THIS FILE IS THE ISOLATED EXECUTION CONTEXT. `xlsx-text-extraction.ts` spawns it as a `node:worker_threads` worker with
 * declared `resourceLimits` and a wall-clock budget, and terminates it when that budget expires. Everything expensive,
 * everything that touches attacker-supplied structure — a ZIP central directory, an inflated part, an XML element stream,
 * a shared-string table — happens HERE, never in the application's event loop, and never in a thread that cannot be
 * killed.
 *
 * WHAT IT IS ALLOWED TO SEE. `workerData` carries one in-memory byte buffer and fourteen integers. No storage key, no
 * bucket, no credential, no database row, no logger, no callback, no configuration object, no path from the workbook. If
 * this thread were fully compromised it could not address any object in this system, because it is not given the means to
 * name one.
 *
 * WHY THE MODULE IS LOADED WITH `require` RATHER THAN `import`. A static `import` would make this file ESM-classified, and
 * Node loads a worker entry through the CommonJS loader. The repository compiles with `module: commonjs`, so in a deployed
 * `dist` build a plain `require` resolves the sibling modules and nothing else is needed. In a TEST run the entry is this
 * TypeScript source, and the sibling modules are TypeScript sources with extensionless imports that Node's own loader
 * cannot resolve as ESM — so `ts-node` is registered for exactly that case, with an explicit `compilerOptions` and
 * `skipProject` so the outcome cannot depend on the process's working directory. The branch is decided by this file's own
 * extension, which is the only thing that differs between the two layouts.
 */
import type { XlsxExtractionFailure, XlsxTextExtractionResult } from './xlsx-extraction-contract';
import type { XlsxParserWorkerReply, XlsxParserWorkerRequest } from './xlsx-text-extraction';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const workerThreads = require('node:worker_threads') as typeof import('node:worker_threads');

/** The reader, as this file uses it: one function and one result shape, nothing else. */
interface ReaderModule {
  readonly extractXlsxWorkbookText: (
    bytes: Buffer,
    limits: XlsxParserWorkerRequest['limits']
  ) => XlsxTextExtractionResult;
}

/** Posts one reply. A thread with no port is a thread nobody is waiting on, so there is nothing to do. */
function post(reply: XlsxParserWorkerReply): void {
  const port = workerThreads.parentPort;
  if (port) port.postMessage(reply);
}

/**
 * Loads a sibling module, registering `ts-node` first when this file is TypeScript SOURCE.
 *
 * THE TWO LAYOUTS ARE THE SAME PROGRAM. In `dist`, `__filename` ends in `.js` and the repository's own `require`
 * resolution applies. In a test run it ends in `.ts`, and the hook below is what makes the module graph loadable without a
 * build step. `skipProject` and an explicit `compilerOptions` are deliberate: reading a `tsconfig.json` discovered from the
 * working directory would make this thread's behaviour depend on where it was started.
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
 * Reads the workbook and answers ONCE.
 *
 * THE FAILURES ARE NOT FLATTENED. A package the reader refuses and a workbook with no readable cell are different operator
 * facts, so the contract's vocabulary is passed through untouched — and anything this thread cannot even load is
 * `xlsx_parser_internal_error`, the one code that means "not the file's fault".
 */
function run(): void {
  const request = workerThreads.workerData as XlsxParserWorkerRequest;

  try {
    const workbook = loadModule<ReaderModule>('./xlsx-ooxml-workbook');
    const result = workbook.extractXlsxWorkbookText(Buffer.from(request.bytes), request.limits);

    if (!result.extracted) {
      post({ ok: false, failure: result.failure });

      return;
    }

    post({
      ok: true,
      text: result.text,
      worksheetCount: result.worksheetCount,
      cellsRead: result.cellsRead,
      sharedStringsRead: result.sharedStringsRead,
      textChars: result.textChars,
    });
  } catch {
    // NOTHING IS PRINTED. A stack trace here would be attacker-influenced text, and the only channel out of this thread is
    // one message carrying a code from a closed vocabulary. The parent's budget and its `exit` handler cover every path
    // this file cannot reach.
    const failure: XlsxExtractionFailure = 'xlsx_parser_internal_error';

    post({ ok: false, failure });
  }
}

run();
