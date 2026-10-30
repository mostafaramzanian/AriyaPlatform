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
 * The candidate browser paths, in the order they are tried.
 *
 * `COMMERCIAL_PDF_BROWSER_PATH` FIRST, because the deployment that adds Chromium to the image knows
 * where it put it. The Puppeteer default second (it is right on a glibc host with a downloaded
 * browser). The two Alpine paths last, because they are what `apk add chromium` produces — and
 * `node:20-alpine` is this repository's backend base image (§18.1).
 */
export function browserCandidatePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = String(env.COMMERCIAL_PDF_BROWSER_PATH ?? '').trim();
  const defaults = ['/usr/bin/chromium-browser', '/usr/bin/chromium', '/usr/bin/google-chrome'];
  return configured.length > 0 ? [configured, ...defaults] : defaults;
}

/**
 * The executable to launch, or `null`.
 *
 * `puppeteer.executablePath()` is asked LAST of the Puppeteer sources and its answer is CHECKED
 * rather than trusted: on an image built with `PUPPETEER_SKIP_DOWNLOAD=true` the path it reports
 * does not exist, and launching a non-existent binary is an error rather than a fallback.
 */
function resolveExecutable(
  puppeteer: { executablePath?: () => string },
  env: NodeJS.ProcessEnv,
): string | null {
  for (const candidate of browserCandidatePaths(env)) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const reported = puppeteer.executablePath?.();
    if (reported && existsSync(reported)) return reported;
  } catch {
    // `executablePath()` throws when no browser was downloaded. That is an ANSWER, not a failure:
    // it means this deployment has no browser, which is `PDF_RENDERER_UNAVAILABLE` below.
  }
  return null;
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
        'The PDF renderer is shutting down.',
      );
    }

    const fontDataUri = this.readFontDataUri(request.fontWoff2Path);
    const run = this.queue.then(
      () => this.renderOnce(request, fontDataUri),
      () => this.renderOnce(request, fontDataUri),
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
        { configuredPaths: 'COMMERCIAL_PDF_FONT_PATH' },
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
        { reason: error instanceof Error ? error.message : 'unknown' },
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
          'The renderer produced an empty artifact.',
        );
      }
      return buffer;
    } catch (error) {
      if (error instanceof CommercialDocumentError) throw error;
      this.logger.error(
        { stage: 'pdf.render.failed', reason: error instanceof Error ? error.message : 'unknown' },
        'PDF rendering failed',
      );
      throw new CommercialDocumentError('PDF_RENDER_FAILED', 'The document could not be rendered.', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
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
      executablePath?: () => string;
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
        { dependency: 'puppeteer' },
      );
    }

    const executablePath = resolveExecutable(puppeteer, process.env);
    if (executablePath === null) {
      throw new CommercialDocumentError(
        'PDF_RENDERER_UNAVAILABLE',
        'No browser executable was found for the PDF renderer.',
        { configuredPaths: 'COMMERCIAL_PDF_BROWSER_PATH' },
      );
    }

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
        'PDF browser launch failed',
      );
      throw new CommercialDocumentError(
        'PDF_RENDERER_UNAVAILABLE',
        'The PDF renderer could not start a browser process.',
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
