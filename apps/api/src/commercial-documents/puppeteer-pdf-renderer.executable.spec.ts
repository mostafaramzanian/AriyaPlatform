import { existsSync } from 'node:fs';
import { browserCandidatePaths, resolveExecutable } from './puppeteer-pdf-renderer';

/**
 * DEF-1b — THE RENDERER'S LAST BROWSER SOURCE IS ASYNCHRONOUS, AND WAS BEING READ AS IF IT WERE NOT.
 *
 * THE DEFECT, REPRODUCIBLY. `puppeteer` 25.16.0 answers `executablePath()` with a Promise (the API
 * became async in Puppeteer 24). The resolver called it synchronously and then `existsSync()`-ed the
 * result — and `existsSync(aPromise)` is `false`, not an exception. The consequence was a permanent
 * `PDF_RENDERER_UNAVAILABLE` on every host whose browser is Puppeteer's OWN download: a developer
 * machine, and any image that runs a plain `npm ci` with `COMMERCIAL_PDF_BROWSER_PATH` unset and no
 * `/usr/bin/chromium`. With `ProjectModule` binding the port (DEF-1) that 503 would still have been
 * permanent, which is why the dossier's live artifact suite could not pass before this fix.
 *
 * WHAT IS PINNED HERE:
 *   1. a THENABLE answer is awaited and honoured — the shape the installed Puppeteer actually returns;
 *   2. a STRING answer still works, so a deployment pinned to an older Puppeteer is not broken by the
 *      fix (the resolver must not trade one regression for another);
 *   3. a reported path that does not EXIST is still refused, because "checked rather than trusted" is
 *      the original rule and `PUPPETEER_SKIP_DOWNLOAD=true` is exactly how it is violated;
 *   4. a throwing `executablePath()` is an ANSWER (no browser), not a crash;
 *   5. the configured `COMMERCIAL_PDF_BROWSER_PATH` still wins, which is the documented deployment
 *      knob and the only source an operator controls directly.
 *
 * `process.execPath` (this Node binary) stands in for "a path that exists": the rule under test is
 * about the ORDER and the CHECK, not about which file is a browser.
 */
const MISSING = '/definitely/not/a/browser/on/this/machine/chrome';

describe('the PDF renderer resolves its browser (DEF-1b)', () => {
  it('awaits a thenable answer — the shape Puppeteer 24+ returns', async () => {
    const resolved = await resolveExecutable(
      { executablePath: () => Promise.resolve(process.execPath) },
      {}
    );
    /* The bug returned `null` here. That is the whole regression this test exists for. */
    expect(resolved).toBe(process.execPath);
  });

  it('still accepts a synchronous string answer, so an older Puppeteer is not broken', async () => {
    const resolved = await resolveExecutable({ executablePath: () => process.execPath }, {});
    expect(resolved).toBe(process.execPath);
  });

  it('refuses a reported path that does not exist (checked, not trusted)', async () => {
    await expect(
      resolveExecutable({ executablePath: () => Promise.resolve(MISSING) }, {})
    ).resolves.toBeNull();
    await expect(resolveExecutable({ executablePath: () => MISSING }, {})).resolves.toBeNull();
  });

  it('treats a throwing answer as "no browser", not as a failure', async () => {
    const throwing = {
      executablePath: () => {
        throw new Error('no browser was downloaded');
      },
    };
    await expect(resolveExecutable(throwing, {})).resolves.toBeNull();
  });

  it('refuses an empty or non-string answer instead of launching something', async () => {
    await expect(
      resolveExecutable({ executablePath: () => Promise.resolve('') }, {})
    ).resolves.toBeNull();
    await expect(
      resolveExecutable(
        { executablePath: () => Promise.resolve(undefined as unknown as string) },
        {}
      )
    ).resolves.toBeNull();
  });

  it('prefers the configured COMMERCIAL_PDF_BROWSER_PATH over everything else', async () => {
    const env = { COMMERCIAL_PDF_BROWSER_PATH: process.execPath };
    expect(browserCandidatePaths(env)[0]).toBe(process.execPath);

    const resolved = await resolveExecutable(
      { executablePath: () => Promise.resolve(MISSING) },
      env
    );
    expect(resolved).toBe(process.execPath);
  });

  it('finds whatever the INSTALLED puppeteer reports, if that path exists', async () => {
    const puppeteer = (await import('puppeteer')) as {
      executablePath?: () => string | Promise<string>;
    };
    const reported = await puppeteer.executablePath?.();
    const resolved = await resolveExecutable(puppeteer, {});

    if (typeof reported === 'string' && existsSync(reported)) {
      /* A browser IS installed, so the resolver must find one — this is the DEF-1b claim against the
       * real dependency rather than against a fake. */
      expect(resolved).not.toBeNull();
      expect(existsSync(resolved as string)).toBe(true);
    } else {
      /* No browser on this machine: the honest answer is `null`, which the renderer turns into
       * `PDF_RENDERER_UNAVAILABLE` rather than a crash. */
      expect(resolved).toBeNull();
    }
  });
});
