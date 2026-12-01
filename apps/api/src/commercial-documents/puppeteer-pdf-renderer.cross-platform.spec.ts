import {
  BROWSER_PATH_ENV_VARS,
  browserCandidatePaths,
  expandEnvPath,
  resolveExecutable,
  resolveExecutableDetailed,
} from './puppeteer-pdf-renderer';

/**
 * R2.4 (DEF-R241-1) — THE RENDERER'S BROWSER DISCOVERY WAS LINUX-ONLY, AND SAID NOTHING WHEN IT FAILED.
 *
 * THE DEFECT, REPRODUCIBLY. Until this mission `browserCandidatePaths()` returned exactly
 * `['/usr/bin/chromium-browser', '/usr/bin/chromium', '/usr/bin/google-chrome']` — three paths that
 * do not exist on Windows, which is where R2.1…R2.3.1's live PDF acceptance actually ran. There the
 * only way to obtain a PDF was to set `COMMERCIAL_PDF_BROWSER_PATH` by hand before starting the API;
 * R2.3.1 did exactly that and recorded the workaround in its environment report. The second half of
 * the defect is that nothing recorded WHY the automatic path failed, so "Puppeteer's fallback
 * returned null" could not be explained from the logs.
 *
 * WHAT IS PINNED HERE, AND WHAT IS NOT.
 *
 *   1. THE CANDIDATE SET IS NOW PLATFORM-CORRECT — Windows, macOS and Linux each produce their own
 *      locations, and a Windows set never contains a Linux path.
 *   2. THE OPERATOR OVERRIDE STILL WINS, in the order `COMMERCIAL_PDF_BROWSER_PATH` (legacy) then
 *      `PDF_BROWSER_PATH` (the R2.4 generic alias), so no existing deployment changes meaning.
 *   3. A CANDIDATE BUILT FROM AN UNSET VARIABLE IS DROPPED, not turned into an unopenable literal —
 *      `%PROGRAMFILES%\Google\…` with `PROGRAMFILES` unset is `null`, and `null` is not a candidate.
 *   4. THE DIAGNOSTIC NAMES THE TRUTH: which variables were configured, how many candidates were
 *      checked, what Puppeteer answered (string / promise / null / error / not installed) and which
 *      source won.
 *
 * THE TESTS ARE HOST-INDEPENDENT BY CONSTRUCTION. `platform` is a parameter of the functions under
 * test, so a Windows layout is asserted from any CI host without pretending the machine is Windows,
 * and `process.execPath` (this Node binary) stands in for "an executable that exists" — the rules
 * under test are about SELECTION, not about which file happens to be a browser.
 */
const WINDOWS_ENV: NodeJS.ProcessEnv = {
  PROGRAMFILES: 'C:\\Program Files',
  'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\operator\\AppData\\Local',
};

const MISSING = '/definitely/not/a/browser/on/this/machine/chrome';

describe('browserCandidatePaths — one browser layout per platform (DEF-R241-1)', () => {
  it('produces the Windows locations, expanded from PROGRAMFILES / PROGRAMFILES(X86) / LOCALAPPDATA', () => {
    const paths = browserCandidatePaths(WINDOWS_ENV, 'win32');

    expect(paths).toEqual([
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Users\\operator\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Users\\operator\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Chromium\\Application\\chrome.exe',
    ]);
  });

  it('never offers a POSIX path on Windows — the regression this test exists for', () => {
    const paths = browserCandidatePaths(WINDOWS_ENV, 'win32');
    expect(paths.some((path) => path.startsWith('/usr/bin/'))).toBe(false);
    expect(paths.some((path) => path.startsWith('/Applications/'))).toBe(false);
  });

  it('drops a Windows candidate whose variable is not set, instead of an unopenable literal', () => {
    /* Only the 64-bit tree exists on this hypothetical host: the other templates must vanish. */
    const paths = browserCandidatePaths({ PROGRAMFILES: 'C:\\Program Files' }, 'win32');

    expect(paths).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    expect(paths.every((path) => !path.includes('%'))).toBe(true);
    expect(paths.some((path) => path.includes('(x86)'))).toBe(false);
    expect(paths.some((path) => path.includes('AppData'))).toBe(false);
  });

  it('keeps the Linux locations, in their historical order', () => {
    const paths = browserCandidatePaths({}, 'linux');
    expect(paths.slice(0, 3)).toEqual([
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      '/usr/bin/google-chrome',
    ]);
  });

  it('offers the macOS bundle binaries, not the .app directories', () => {
    const paths = browserCandidatePaths({}, 'darwin');
    expect(paths[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(paths.some((path) => path.endsWith('.app'))).toBe(false);
  });
});

describe('the operator override keeps its precedence and its meaning (DEF-R241-1)', () => {
  it('puts the override first, legacy variable before the R2.4 generic alias', () => {
    const env: NodeJS.ProcessEnv = {
      COMMERCIAL_PDF_BROWSER_PATH: 'C:\\pinned\\legacy-chrome.exe',
      PDF_BROWSER_PATH: 'C:\\pinned\\generic-chrome.exe',
    };
    const paths = browserCandidatePaths(env, 'win32');

    expect(BROWSER_PATH_ENV_VARS).toEqual(['COMMERCIAL_PDF_BROWSER_PATH', 'PDF_BROWSER_PATH']);
    expect(paths[0]).toBe('C:\\pinned\\legacy-chrome.exe');
    expect(paths[1]).toBe('C:\\pinned\\generic-chrome.exe');
  });

  it('keeps the legacy variable working alone, which is every deployment that exists today', () => {
    expect(browserCandidatePaths({ COMMERCIAL_PDF_BROWSER_PATH: '/opt/chrome' }, 'linux')[0]).toBe(
      '/opt/chrome'
    );
  });

  it('lets a new consumer use the generic alias on its own', () => {
    expect(browserCandidatePaths({ PDF_BROWSER_PATH: '/opt/chrome2' }, 'linux')[0]).toBe(
      '/opt/chrome2'
    );
  });

  it('lists one entry per path, so an override that is also a platform default is checked once', () => {
    const paths = browserCandidatePaths(
      { COMMERCIAL_PDF_BROWSER_PATH: '/usr/bin/chromium' },
      'linux'
    );
    expect(paths.filter((path) => path === '/usr/bin/chromium')).toHaveLength(1);
  });
});

describe('expandEnvPath — placeholders resolve against the SUPPLIED environment (DEF-R241-1)', () => {
  it('expands %NAME% and both POSIX spellings', () => {
    const env = { PROGRAMFILES: 'C:\\PF', LOCALAPPDATA: '/home/op/.local' };
    expect(expandEnvPath('%PROGRAMFILES%\\x.exe', env)).toBe('C:\\PF\\x.exe');
    expect(expandEnvPath('${LOCALAPPDATA}/x', env)).toBe('/home/op/.local/x');
    expect(expandEnvPath('$LOCALAPPDATA/x', env)).toBe('/home/op/.local/x');
  });

  it('answers null for an unresolved variable, rather than a path that cannot exist', () => {
    expect(expandEnvPath('%PROGRAMFILES%\\x.exe', {})).toBeNull();
    expect(expandEnvPath('${NOPE}/x', {})).toBeNull();
    expect(expandEnvPath('   ', {})).toBeNull();
  });

  it('reads a variable whatever case the host spells it in', () => {
    expect(expandEnvPath('%ProgramFiles%\\x.exe', { PROGRAMFILES: 'C:\\PF' })).toBe(
      'C:\\PF\\x.exe'
    );
  });
});

describe('resolveExecutableDetailed — the refusal is diagnosable (DEF-R241-1)', () => {
  it('reports CONFIGURED for an existing override, and never consults Puppeteer first', async () => {
    let asked = 0;
    const { path, diagnostics } = await resolveExecutableDetailed(
      {
        executablePath: () => {
          asked += 1;
          return Promise.resolve(MISSING);
        },
      },
      { COMMERCIAL_PDF_BROWSER_PATH: process.execPath },
      'linux'
    );

    expect(path).toBe(process.execPath);
    expect(diagnostics.outcome).toBe('CONFIGURED');
    /* An existing override ends the search: a wrong automatic answer must never override it. */
    expect(asked).toBe(0);
    expect(diagnostics.configuredVariables[0]).toEqual({
      variable: 'COMMERCIAL_PDF_BROWSER_PATH',
      configured: true,
      exists: true,
    });
  });

  it('carries NAMES and COUNTS in the diagnostic, never a resolved path value', async () => {
    const { diagnostics } = await resolveExecutableDetailed(
      {},
      { COMMERCIAL_PDF_BROWSER_PATH: process.execPath },
      'linux'
    );
    expect(JSON.stringify(diagnostics)).not.toContain(process.execPath);
    expect(JSON.stringify(diagnostics)).toContain('COMMERCIAL_PDF_BROWSER_PATH');
  });

  it('records a thenable answer that names a real file as PUPPETEER', async () => {
    const { path, diagnostics } = await resolveExecutableDetailed(
      { executablePath: () => Promise.resolve(process.execPath) },
      {},
      'linux'
    );

    expect(path).toBe(process.execPath);
    expect(diagnostics.outcome).toBe('PUPPETEER');
    expect(diagnostics.puppeteerReport).toBe('ASYNC_PATH');
    expect(diagnostics.puppeteerPathExists).toBe(true);
  });

  it('accepts a synchronous string answer from an older Puppeteer, and records it as STRING', async () => {
    const { path, diagnostics } = await resolveExecutableDetailed(
      { executablePath: () => process.execPath },
      {},
      'linux'
    );
    expect(path).toBe(process.execPath);
    expect(diagnostics.puppeteerReport).toBe('SYNC_STRING');
  });

  it('distinguishes NO_PATH, a reported-but-absent path, and a THROWING answer', async () => {
    /* Puppeteer answered, and the answer named nothing usable. */
    const noPath = await resolveExecutableDetailed(
      { executablePath: () => Promise.resolve(undefined as unknown as string) },
      {},
      'linux'
    );
    expect(noPath.path).toBeNull();
    expect(noPath.diagnostics.puppeteerReport).toBe('NO_PATH');
    expect(noPath.diagnostics.outcome).toBe('NONE');

    /* Puppeteer named a path that does not exist — the `PUPPETEER_SKIP_DOWNLOAD=true` shape. */
    const absent = await resolveExecutableDetailed(
      { executablePath: () => Promise.resolve(MISSING) },
      {},
      'linux'
    );
    expect(absent.path).toBeNull();
    expect(absent.diagnostics.puppeteerReport).toBe('ASYNC_PATH');
    expect(absent.diagnostics.puppeteerPathExists).toBe(false);
    expect(absent.diagnostics.outcome).toBe('NONE');

    const throwing = await resolveExecutableDetailed(
      {
        executablePath: () => {
          throw new Error('no browser was downloaded');
        },
      },
      {},
      'linux'
    );
    expect(throwing.path).toBeNull();
    expect(throwing.diagnostics.puppeteerReport).toBe('ERROR');
  });

  it('reports NOT_INSTALLED when Puppeteer exposes no executablePath at all', async () => {
    const { path, diagnostics } = await resolveExecutableDetailed({}, {}, 'linux');
    expect(path).toBeNull();
    expect(diagnostics.puppeteerReport).toBe('NOT_INSTALLED');
  });

  it('counts every candidate it walked before giving up', async () => {
    const { diagnostics } = await resolveExecutableDetailed({}, {}, 'linux');
    expect(diagnostics.candidatesChecked).toBe(browserCandidatePaths({}, 'linux').length);
    /* The walk is consistent: every candidate either existed (the search stopped) or did not. */
    expect(diagnostics.candidatesChecked - diagnostics.candidatesMissing).toBe(
      diagnostics.outcome === 'NONE' ? 0 : 1
    );
  });

  it('keeps resolveExecutable, the shape every existing caller imports, working unchanged', async () => {
    await expect(
      resolveExecutable({ executablePath: () => Promise.resolve(process.execPath) }, {})
    ).resolves.toBe(process.execPath);
    await expect(
      resolveExecutable({ executablePath: () => Promise.resolve(MISSING) }, {})
    ).resolves.toBeNull();
  });
});
