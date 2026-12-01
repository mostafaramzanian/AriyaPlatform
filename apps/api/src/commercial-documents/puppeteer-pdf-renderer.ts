import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { PDF_PAGE } from './commercial-document.constants';
import { CommercialDocumentError } from './commercial-document.errors';
import type { PdfRenderRequest, PdfRenderer } from './pdf-renderer.port';

/**
 * PHASE 8.4 §7: the Puppeteer implementation of the renderer port.
 *
 * WHY PUPPETEER AND NOT A PDF LIBRARY. The document is a Persian, right-to-left, multi-page,
 * table-bearing print layout with repeating headers. A PDF library makes the AUTHOR responsible for
 * every glyph position, every line break and every RTL run; a browser already has the layout engine
 * that got those right, and `printBackground`/`@page`/`thead` are exactly the features this document
 * needs. §7's acceptance test — "Persian text is readable, tables do not overflow, no amount is cut
 * off" — is a layout question, and layout is what the browser is for.
 *
 * THE SECURITY MODEL IS ONE LINE OF CODE, AND IT IS THE IMPORTANT ONE:
 *
 *   `setRequestInterception(true)` → **every** request that is not a `data:` URI is ABORTED.
 *
 * Everything a customer typed is escaped into the template (`commercial-document.pdf.ts`), but
 * escaping is a promise about the template's correctness; the interception is a promise about the
 * RENDERER's capability. With it, a customer-supplied string that somehow became a `<img src>` or a
 * `url()` in CSS cannot reach the network, cannot reach object storage, cannot probe the cluster's
 * metadata service and cannot phone an attacker's host — the request is aborted before it leaves the
 * process, whatever the template did. That is why the font arrives as a `data:` URI rather than as a
 * `file://` path: the renderer needs NO exception to the rule, so there is no exception to weaken
 * later.
 *
 * JAVASCRIPT IS DISABLED ENTIRELY (`setJavaScriptEnabled(false)`). The template contains no script
 * and needs none. An injected `<script>` — the payload an escaping bug would aim for — is inert,
 * because this browser cannot execute it. Again: a capability removed beats a check performed.
 *
 * IT FAILS CLOSED IN THREE DISTINCT WAYS, and the distinction is the operator's diagnosis:
 *
 *   `PDF_FONT_NOT_CONFIGURED` — no Persian font was found. Rendering anyway would produce mojibake
 *     that LOOKS like a document, which is worse than an error: §7/§9 forbid shipping one.
 *   `PDF_RENDERER_UNAVAILABLE` — no browser executable at all (a `node:20-alpine` image without
 *     Chromium). See §18.1 of the report: this is the packaging requirement, and the API answers
 *     503 with this code instead of 500 until the image satisfies it.
 *   `PDF_RENDER_FAILED` — the browser ran and did not produce a PDF (timeout, crash, OOM).
 */

/** The `--no-sandbox` case, named, because it is a security-relevant decision rather than a flag. */
const CONTAINER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--no-first-run',
  '--no-zygote',
  '--single-process',
];

/**
 * The environment variables that can name a browser executable, in PRECEDENCE ORDER.
 *
 * R2.4 (DEF-R241-1) — CROSS-PLATFORM DISCOVERY.
 *
 * THE DEFECT THIS FIXES, STATED PLAINLY. Until R2.4 `browserCandidatePaths()` returned three
 * HARD-CODED LINUX PATHS and nothing else. On Windows — this repository's actual development
 * platform — none of them exists, so automatic discovery always failed and a PDF could only be
 * produced after an operator set `COMMERCIAL_PDF_BROWSER_PATH` by hand. R2.3.1 proved that by
 * running the real browser acceptance suite with the variable set; it could not fix the discovery
 * itself. This does.
 *
 * `COMMERCIAL_PDF_BROWSER_PATH` STAYS FIRST AND KEEPS ITS MEANING: it is the knob an operator
 * controls directly, it is documented in `.env.example`, and every existing deployment that sets it
 * must behave exactly as before. `PDF_BROWSER_PATH` is the GENERIC alias R2.4 adds for the same
 * renderer, because this renderer is shared by commercial documents, accounting statements and the
 * project dossier, and a name that says "commercial" is a name every new consumer has to explain.
 * The legacy variable WINS when both are set, so introducing the alias cannot change the meaning of
 * an existing configuration.
 */
export const BROWSER_PATH_ENV_VARS = ['COMMERCIAL_PDF_BROWSER_PATH', 'PDF_BROWSER_PATH'] as const;

/** Reads an environment value, tolerating the case-insensitivity Windows actually has. */
function readEnv(env: NodeJS.ProcessEnv, name: string): string {
  const direct = env[name];
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name.toUpperCase());
  const value = key ? env[key] : undefined;
  return typeof value === 'string' ? value : '';
}

/**
 * Expands `%NAME%` (Windows), `${NAME}` and `$NAME` (POSIX) references against the SUPPLIED
 * environment — never against the live one, so a test can assert a Windows layout on Linux CI.
 *
 * AN UNRESOLVED VARIABLE YIELDS `null`, NOT AN EMPTY PATH. `%PROGRAMFILES%\Google\...` with
 * `PROGRAMFILES` unset would otherwise become the literal, unopenable path `\Google\...`;
 * returning `null` says "this candidate does not exist on this host" instead of pretending it was
 * checked.
 */
export function expandEnvPath(value: string, env: NodeJS.ProcessEnv): string | null {
  let unresolved = false;
  const expanded = value.replace(
    /%([A-Za-z_][A-Za-z0-9_()]*)%|\$\{([A-Za-z_][A-Za-z0-9_()]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (_match, win: string | undefined, braced: string | undefined, bare: string | undefined) => {
      const name = win ?? braced ?? bare ?? '';
      const replacement = readEnv(env, name);
      if (replacement.length === 0) {
        unresolved = true;
        return '';
      }
      return replacement;
    }
  );
  return unresolved || expanded.trim().length === 0 ? null : expanded;
}

/**
 * The browser locations SUPPORTED ON ONE PLATFORM, most-preferred first.
 *
 * WHY EACH ENTRY IS HERE. A dossier or a commercial document is rendered by whatever Chromium build
 * the host happens to carry, and the three desktop platforms put it in three different places. The
 * list is NOT a filesystem search: each entry is either the documented install location of a browser
 * this renderer supports (Chrome, Chromium, Edge — all Chromium-based, so all honour the same
 * `pdf()` options) or a package-manager path. Nothing is guessed from a glob.
 */
function platformBrowserCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    /*
     * WINDOWS. `%PROGRAMFILES%` is the 64-bit tree, `%PROGRAMFILES(X86)%` the 32-bit one, and
     * `%LOCALAPPDATA%` is where a PER-USER Chrome install lands — the layout a developer machine
     * without administrator rights actually has. `msedge.exe` is included because Edge is Chromium
     * and ships on every supported Windows version, which makes it the fallback that exists when
     * Chrome does not.
     */
    const templates = [
      '%PROGRAMFILES%\\Google\\Chrome\\Application\\chrome.exe',
      '%PROGRAMFILES(X86)%\\Google\\Chrome\\Application\\chrome.exe',
      '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe',
      '%PROGRAMFILES%\\Microsoft\\Edge\\Application\\msedge.exe',
      '%PROGRAMFILES(X86)%\\Microsoft\\Edge\\Application\\msedge.exe',
      '%LOCALAPPDATA%\\Microsoft\\Edge\\Application\\msedge.exe',
      '%PROGRAMFILES%\\Chromium\\Application\\chrome.exe',
    ];
    return templates
      .map((template) => expandEnvPath(template, env))
      .filter((path): path is string => path !== null);
  }

  if (platform === 'darwin') {
    /* macOS: the bundle's INNER binary is the executable; the `.app` directory is not launchable. */
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/opt/homebrew/bin/chromium',
      '/usr/local/bin/chromium',
    ];
  }

  /*
   * LINUX, unchanged in substance and kept in the same order: the paths `apk add chromium` /
   * `apt install chromium` produce, then the Google packages. `google-chrome-stable` and the snap
   * path are added because they are how Chrome is actually installed on Debian derivatives and
   * Ubuntu without Google's own repository.
   */
  return [
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
  ];
}

/**
 * The candidate browser paths, in the order they are tried.
 *
 * THE ORDER IS THE POLICY: an explicitly configured path first (the deployment knows where it put
 * the browser, and R2.3.1 proved a wrong automatic answer must never override it), then this
 * platform's supported locations.
 *
 * `platform` IS A PARAMETER rather than `process.platform` read inside, so the selection logic is
 * deterministic and testable on any host: a Windows layout can be asserted from Linux CI without
 * pretending the test machine is Windows.
 */
export function browserCandidatePaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const configured = BROWSER_PATH_ENV_VARS.map((name) =>
    expandEnvPath(String(readEnv(env, name)).trim(), env)
  ).filter((path): path is string => path !== null);

  /* ONE ENTRY PER PATH, IN THE ORIGINAL ORDER: an operator who points the variable at a path that is
   * also a platform default must not make the resolver check it twice. */
  return [...new Set([...configured, ...platformBrowserCandidates(platform, env)])];
}

/**
 * WHAT ACTUALLY HAPPENED, AS A SAFE STRUCTURED RECORD.
 *
 * R2.4 (DEF-R241-1). R2.3.1 could not explain WHY the in-process Puppeteer fallback answered `null`
 * on the Windows runtime, because nothing recorded the answer: the resolver returned `null` and the
 * renderer threw `PDF_RENDERER_UNAVAILABLE` with a single field naming an environment variable.
 * That is an unexplained refusal, and "we could not prove it" is not a diagnosis.
 *
 * This is the record the launch path logs. IT CONTAINS NO PATH VALUES AND NO SECRETS: counts,
 * booleans and enumerated outcomes only, because a diagnostic that can leak a filesystem layout
 * into a log aggregator is a new problem rather than a fix for the old one. The one near-exception
 * is `configuredVariables`, which names WHICH variables were set — a name, never a value.
 */
export interface BrowserResolutionDiagnostics {
  platform: NodeJS.Platform;
  /** For every recognised variable: was it configured, and did the configured path exist? */
  configuredVariables: Array<{ variable: string; configured: boolean; exists: boolean | null }>;
  /** How many candidate paths this platform produced, and how many of them were absent. */
  candidatesChecked: number;
  candidatesMissing: number;
  /** What Puppeteer's own `executablePath()` answered, categorised — never the value. */
  puppeteerReport: 'SYNC_STRING' | 'ASYNC_PATH' | 'NO_PATH' | 'ERROR' | 'NOT_INSTALLED';
  puppeteerPathExists: boolean;
  /** Which source won, so a reader knows whether an operator override is in force. */
  outcome: 'CONFIGURED' | 'PLATFORM_CANDIDATE' | 'PUPPETEER' | 'NONE';
}
/**
 * The executable to launch, or `null` — WITH the reason recorded either way.
 *
 * The ORDER is the same policy `browserCandidatePaths` states: operator configuration first, this
 * platform's supported locations second, Puppeteer's own answer last and only after it has been
 * CHECKED rather than trusted (`PUPPETEER_SKIP_DOWNLOAD=true` is exactly how a reported path that
 * does not exist is produced).
 */
export async function resolveExecutableDetailed(
  puppeteer: { executablePath?: () => string | Promise<string> },
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): Promise<ExecutableResolution> {
  const configuredVariables = BROWSER_PATH_ENV_VARS.map((variable) => {
    const raw = String(readEnv(env, variable)).trim();
    const configured = raw.length > 0;
    /* Only a path that COULD be opened is probed. A variable holding a `%NAME%` placeholder this host
     * cannot expand is reported as `exists: null` — "configured but unresolvable here" — rather than
     * as a missing file, which would be a different and misleading diagnosis. */
    const expanded = configured ? expandEnvPath(raw, env) : null;
    return { variable, configured, exists: expanded === null ? null : existsSync(expanded) };
  });

  const diagnostics: BrowserResolutionDiagnostics = {
    platform,
    configuredVariables,
    candidatesChecked: 0,
    candidatesMissing: 0,
    puppeteerReport: puppeteer.executablePath ? 'NO_PATH' : 'NOT_INSTALLED',
    puppeteerPathExists: false,
    outcome: 'NONE',
  };

  /* THE OUTCOME NAMES THE SOURCE. An operator override and a discovered default are different
   * operational facts: one means the deployment is pinned, the other means discovery works. */
  const configuredCount = configuredVariables.filter((entry) => entry.configured).length;
  let index = 0;
  for (const candidate of browserCandidatePaths(env, platform)) {
    diagnostics.candidatesChecked += 1;
    if (existsSync(candidate)) {
      diagnostics.outcome = index < configuredCount ? 'CONFIGURED' : 'PLATFORM_CANDIDATE';
      return { path: candidate, diagnostics };
    }
    diagnostics.candidatesMissing += 1;
    index += 1;
  }

  if (puppeteer.executablePath) {
    try {
      const answer = puppeteer.executablePath();
      const thenable = answer !== null && typeof (answer as Promise<string>)?.then === 'function';
      const reported = (await answer) as unknown;

      /*
       * THE CATEGORY DESCRIBES THE ANSWER, NOT OUR PREFERENCE. `ASYNC_PATH` and `SYNC_STRING` say how
       * the path arrived (which is the Puppeteer-version fact DEF-1b is about), `NO_PATH` says it
       * answered with nothing usable, and `ERROR` says the call threw — the two states R2.3.1 could
       * not tell apart.
       */
      if (typeof reported === 'string' && reported.length > 0) {
        diagnostics.puppeteerReport = thenable ? 'ASYNC_PATH' : 'SYNC_STRING';
        if (existsSync(reported)) {
          diagnostics.puppeteerPathExists = true;
          diagnostics.outcome = 'PUPPETEER';
          return { path: reported, diagnostics };
        }
      } else {
        diagnostics.puppeteerReport = 'NO_PATH';
      }
    } catch {
      /* `executablePath()` throws when no browser was downloaded. That is an ANSWER, not a failure:
       * it means this deployment has no browser, which is `PDF_RENDERER_UNAVAILABLE` at the call
       * site. It is RECORDED, because "the fallback threw" and "the fallback returned nothing" are
       * different operational facts. */
      diagnostics.puppeteerReport = 'ERROR';
    }
  }

  return { path: null, diagnostics };
}

export interface ExecutableResolution {
  path: string | null;
  diagnostics: BrowserResolutionDiagnostics;
}
/**
 * The executable to launch, or `null`.
 *
 * `puppeteer.executablePath()` is asked LAST of the Puppeteer sources and its answer is CHECKED
 * rather than trusted: on an image built with `PUPPETEER_SKIP_DOWNLOAD=true` the path it reports
 * does not exist, and launching a non-existent binary is an error rather than a fallback.
 *
 * WHY THIS FUNCTION IS `async` (R2.1, DEF-1b). Puppeteer 24 made `executablePath()` ASYNCHRONOUS —
 * it resolves its configuration before answering. This function used to call it synchronously and
 * then `existsSync()` the result, which for a Promise is `false`: on every host whose browser is
 * Puppeteer's own download (i.e. `COMMERCIAL_PDF_BROWSER_PATH` empty and no `/usr/bin/chromium`, which
 * is exactly a developer machine and a plain `npm ci` image) the renderer answered
 * `PDF_RENDERER_UNAVAILABLE` even though a browser was installed and launchable. The permanent 503
 * that DEF-1 is about therefore had TWO causes: an unbound provider token, and this. Both are fixed;
 * `puppeteer-pdf-renderer.executable.spec.ts` pins the second with a thenable, which is what the
 * installed Puppeteer actually returns.
 *
 * EXACTLY A STRING IS ACCEPTED. A deployment pinned to an older Puppeteer still answers with a string
 * and keeps working; a thenable is awaited; anything else is "no browser reported" rather than a
 * crash.
 */
/** The executable path alone — the shape every existing caller and test already imports. */
export async function resolveExecutable(
  puppeteer: { executablePath?: () => string | Promise<string> },
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  const { path } = await resolveExecutableDetailed(puppeteer, env, platform);
  return path;
}

/** The subset of the Puppeteer API this file uses. Declared locally so the file compiles on an
 *  image where `puppeteer` was not installed at all — its absence is a runtime fact (§18.1), not a
 *  build error. */
interface PuppeteerPage {
  setJavaScriptEnabled(enabled: boolean): Promise<void>;
  setRequestInterception(enabled: boolean): Promise<void>;
  on(event: 'request', handler: (request: InterceptedRequest) => void): void;
  setContent(html: string, options: { waitUntil: 'load'; timeout: number }): Promise<void>;
  pdf(options: Record<string, unknown>): Promise<Uint8Array>;
  close(): Promise<void>;
}

interface InterceptedRequest {
  url(): string;
  resourceType(): string;
  continue(): Promise<void>;
  abort(reason?: string): Promise<void>;
}

/**
 * PHASE 8.4 §7: the Puppeteer renderer. One browser per process, reused, with renders serialised.
 *
 * WHY ONE BROWSER AND NOT ONE PER REQUEST. Launching Chromium costs ~300 ms and ~80 MB. A document
 * issuance is not a hot path, but a burst of issuances must not start a process each: the container's
 * memory limit is the failure mode, and it fails as an OOM kill rather than as an error code.
 *
 * WHY RENDERS ARE SERIALISED. A single page at a time bounds the peak memory of the whole renderer
 * (the print of a 20-page Persian table is the expensive object, not the browser), and it keeps the
 * "what is this container doing" question answerable: one document, or one document's re-render.
 * A queue, not a lock: the second caller waits instead of failing.
 */
@Injectable()
export class PuppeteerPdfRenderer implements PdfRenderer, OnModuleDestroy {
  readonly version = '8.4.0';
  private readonly logger = new Logger(PuppeteerPdfRenderer.name);

  private browser: PuppeteerBrowser | null = null;
  private launching: Promise<PuppeteerBrowser> | null = null;
  /** The tail of the render queue. Each render links itself onto it and awaits the previous one. */
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  async render(request: PdfRenderRequest): Promise<Buffer> {
    if (this.closed) {
      throw new CommercialDocumentError(
        'PDF_RENDERER_UNAVAILABLE',
        'The PDF renderer is shutting down.'
      );
    }

    const fontDataUri = this.readFontDataUri(request.fontWoff2Path);
    const run = this.queue.then(
      () => this.renderOnce(request, fontDataUri),
      () => this.renderOnce(request, fontDataUri)
    );
    // The queue must survive a failed render: a rejection that stayed in the chain would fail every
    // later render with the FIRST document's error, which is the worst kind of stale state.
    this.queue = run.catch(() => undefined);
    return run;
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    const browser = this.browser;
    this.browser = null;
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }

  /**
   * The font, as a `data:` URI — or a refusal.
   *
   * WHAT IS NOT DONE HERE: no fallback to a system font, no "render it and let the reader see boxes",
   * no attempt to substitute a Latin font for Persian. A Persian commercial document rendered without
   * an Arabic-script font is not a worse document, it is an unreadable one, and issuing it would put
   * the platform's name on a page the customer cannot read. `null` in, error out.
   */
  private readFontDataUri(fontPath: string | null): string {
    if (fontPath === null) {
      throw new CommercialDocumentError(
        'PDF_FONT_NOT_CONFIGURED',
        'No Persian (Arabic-script) font is available, so a readable document cannot be rendered.',
        { configuredPaths: 'COMMERCIAL_PDF_FONT_PATH' }
      );
    }

    try {
      const bytes = readFileSync(fontPath);
      if (bytes.byteLength === 0) {
        throw new Error('the font file is empty');
      }
      return `data:font/woff2;base64,${bytes.toString('base64')}`;
    } catch (error) {
      // The message names the CONFIGURATION, never a filesystem path a caller could use as a probe.
      throw new CommercialDocumentError(
        'PDF_FONT_NOT_CONFIGURED',
        'The configured Persian font could not be read.',
        { reason: error instanceof Error ? error.message : 'unknown' }
      );
    }
  }

  /**
   * The one request handler, and the whole network policy.
   *
   * `data:` IS ALLOWED because that is how the font travels. EVERYTHING ELSE IS ABORTED — including
   * `file:`, `http:`, `https:` and object-storage URLs. There is no allow-list and no origin
   * exception, so a template change cannot silently open one.
   */
  private applyNetworkPolicy(page: PuppeteerPage): void {
    page.on('request', (request) => {
      const url = request.url();
      if (url.startsWith('data:') || url === 'about:blank') {
        void request.continue().catch(() => undefined);
        return;
      }
      void request.abort('blockedbyclient').catch(() => undefined);
    });
  }

  private async renderOnce(request: PdfRenderRequest, fontDataUri: string): Promise<Buffer> {
    const page = await this.withPage();
    try {
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      this.applyNetworkPolicy(page);

      await page.setContent(withInlinedFont(request.html, fontDataUri), {
        waitUntil: 'load',
        timeout: this.timeoutMs(),
      });

      const bytes = await page.pdf({
        format: PDF_PAGE.format,
        printBackground: true,
        // The margins are the PRINT stylesheet's, declared once in
        // `commercial-document.constants.ts` so the template's `@page` rules and the browser's own
        // margins cannot disagree about where the text area is.
        margin: {
          top: `${PDF_PAGE.marginMm.top}mm`,
          right: `${PDF_PAGE.marginMm.right}mm`,
          bottom: `${PDF_PAGE.marginMm.bottom}mm`,
          left: `${PDF_PAGE.marginMm.left}mm`,
        },
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: withInlinedFont(request.footerHtml, fontDataUri),
      });

      const buffer = Buffer.from(bytes);
      if (buffer.byteLength === 0) {
        // A ZERO-BYTE PDF IS NOT A DOCUMENT. Chrome returns one when the page failed to commit, and
        // storing it would leave a document whose artifact is a valid row and an unopenable file.
        throw new CommercialDocumentError(
          'PDF_RENDER_FAILED',
          'The renderer produced an empty artifact.'
        );
      }
      return buffer;
    } catch (error) {
      if (error instanceof CommercialDocumentError) throw error;
      this.logger.error(
        { stage: 'pdf.render.failed', reason: error instanceof Error ? error.message : 'unknown' },
        'PDF rendering failed'
      );
      throw new CommercialDocumentError(
        'PDF_RENDER_FAILED',
        'The document could not be rendered.',
        {
          reason: error instanceof Error ? error.name : 'unknown',
        }
      );
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  /**
   * One page per render, closed when the render finishes — this is the bound on peak memory (§7).
   * The page is not reused: a page carries the previous document's layout state, and the queue means
   * there is never more than one page alive at a time.
   */
  private async withPage(): Promise<PuppeteerPage> {
    const browser = await this.ensureBrowser();
    return browser.newPage();
  }

  private timeoutMs(): number {
    const raw = Number(String(process.env.COMMERCIAL_PDF_TIMEOUT_MS ?? '').trim());
    // AN UNSET VARIABLE IS NOT ZERO: `Number('')` is 0 rather than NaN, and a zero timeout means "no
    // timeout at all" — the opposite of what an operator who left the variable empty intended. The
    // ceiling exists for the same reason: a 10-minute render holds the queue for 10 minutes.
    return Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, 120_000) : 30_000;
  }

  /**
   * The one browser, launched lazily and relaunched after a crash.
   *
   * `launching` IS THE PROMISE, NOT A FLAG: two concurrent first calls must not launch two browsers,
   * and they do not — the second awaits the first's promise. `disconnected` clears the handle so the
   * next render launches a fresh one instead of failing forever with "Target closed".
   */
  private async ensureBrowser(): Promise<PuppeteerBrowser> {
    if (this.browser) return this.browser;
    if (this.launching) return this.launching;

    const launching = this.launch();
    this.launching = launching;
    try {
      const browser = await launching;
      this.browser = browser;
      return browser;
    } finally {
      this.launching = null;
    }
  }

  private async launch(): Promise<PuppeteerBrowser> {
    interface PuppeteerModule {
      launch(options: Record<string, unknown>): Promise<PuppeteerBrowser>;
      executablePath?: () => string | Promise<string>;
    }

    let puppeteer: PuppeteerModule;

    try {
      // A DYNAMIC IMPORT, and the reason is the deployment rather than the code: §18.1 records that
      // `puppeteer` is not declared in this workspace's package.json, so a static import would make
      // `nest build` fail on a checkout that has not installed it — while this file only needs it AT
      // RUNTIME, where its absence is a 503 with a code rather than a crash on boot.
      puppeteer = (await import('puppeteer')) as unknown as PuppeteerModule;
    } catch {
      throw new CommercialDocumentError(
        'PDF_RENDERER_UNAVAILABLE',
        'No PDF rendering engine is installed in this deployment.',
        { dependency: 'puppeteer' }
      );
    }

    const resolution = await resolveExecutableDetailed(puppeteer, process.env);
    const executablePath = resolution.path;

    /*
     * THE DIAGNOSTIC IS EMITTED ON EVERY LAUNCH, not only on failure — a resolution that only speaks
     * when it fails cannot answer "which browser is this deployment actually using", and that is the
     * question an operator asks when two hosts print different documents. `debug` for the success
     * path, `warn` for the refusal, so a missing browser is visible without turning on debug logging.
     */
    if (executablePath === null) {
      this.logger.warn(
        { stage: 'pdf.browser.unresolved', ...resolution.diagnostics },
        'No browser executable was found for the PDF renderer'
      );
      throw new CommercialDocumentError(
        'PDF_RENDERER_UNAVAILABLE',
        'No browser executable was found for the PDF renderer.',
        {
          /* NAMES, COUNTS AND ENUMERATED OUTCOMES — no path values, so the operator gets a
           * diagnosable refusal and a caller cannot use the error as a filesystem probe. */
          configuredPaths: BROWSER_PATH_ENV_VARS.join('|'),
          platform: resolution.diagnostics.platform,
          candidatesChecked: resolution.diagnostics.candidatesChecked,
          puppeteerReport: resolution.diagnostics.puppeteerReport,
        }
      );
    }

    this.logger.debug(
      { stage: 'pdf.browser.resolved', ...resolution.diagnostics },
      'PDF renderer resolved a browser executable'
    );

    try {
      const browser = await puppeteer.launch({
        executablePath,
        headless: true,
        args: CONTAINER_ARGS,
      });
      // A browser that dies takes its pages with it. Clearing the handle here is what turns
      // "every later render fails with Target closed" into "the next render launches a new one".
      browser.on('disconnected', () => {
        if (this.browser === browser) this.browser = null;
      });
      return browser;
    } catch (error) {
      this.logger.error(
        {
          stage: 'pdf.browser.launch.failed',
          reason: error instanceof Error ? error.message : 'unknown',
        },
        'PDF browser launch failed'
      );
      throw new CommercialDocumentError(
        'PDF_RENDERER_UNAVAILABLE',
        'The PDF renderer could not start a browser process.'
      );
    }
  }
}

/**
 * The font, inlined — for the document AND for the footer.
 *
 * Chrome renders the footer as a separate document with its own style scope, so a `@font-face` in the
 * document does not reach it. Rather than accept mojibake in the one place the page number lives, the
 * same `data:` URI is injected into both.
 */
export function withInlinedFont(html: string, fontDataUri: string): string {
  const style = `<style>@font-face{font-family:'Vazirmatn';src:url('${fontDataUri}') format('woff2');font-weight:100 900;font-display:block;}</style>`;
  return /<head[^>]*>/i.test(html)
    ? html.replace(/<head([^>]*)>/i, `<head$1>${style}`)
    : `${style}${html}`;
}

interface PuppeteerBrowser {
  newPage(): Promise<PuppeteerPage>;
  close(): Promise<void>;
  connected?: boolean;
  on(event: 'disconnected', handler: () => void): void;
}
