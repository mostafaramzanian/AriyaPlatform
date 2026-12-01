import { expect, test, type Locator, type Page, type Response as PwResponse } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { API_URL, WEB_URL, assertLabTargets } from './support/env';
import { ACCESS_TOKEN_KEY, accessToken, apiCall, errorCode, unwrap } from './support/lab';
import { runEvidenceDirectory } from './support/evidence-run';

/**
 * R2.3.1 — REAL BROWSER ACCEPTANCE OF THE MULTI-PROJECT DOSSIER WORKSPACE.
 *
 * WHAT THIS IS. System Chrome, launched by Playwright (`channel: 'chrome'`), driving THIS MISSION'S
 * isolated `.next-r231` build on 13003 against the `dist-r231` API on 21795 — the runtime pair
 * `e2e/support/env.ts` accepts and refuses everything else. The principal signs in through the real form
 * in `auth.setup.ts` (CAPTCHA included); every scenario then uses THAT session's token, read out of the
 * browser's own `localStorage`, for its preconditions and its postconditions.
 *
 * WHAT IT IS NOT. Nothing here calls `page.route`, mocks a business response, plants a session or
 * fabricates a token. The downloadable artefacts are produced by the real API from real rows: the PDF is
 * parsed with pdf.js and the ZIP is opened with JSZip, so "the download worked" means a file whose bytes
 * were read and checked — not a 200 response.
 *
 * WHY THE FIXTURES ARE BUILT OVER HTTP, IN `beforeAll`. The lab's `project_db` holds 37 projects but no
 * portfolio, no program, no annual plan and not one document (see
 * `docs/reports/project-management-r2/R2.3.1-EXECUTION-BASELINE.md`). Three of the seven scopes and the
 * whole document register therefore cannot be exercised against existing data, and the mission forbids
 * satisfying them "by intercepting the API and returning mocked projects". So the missing rows are
 * created through the PRODUCT'S OWN endpoints — the same ones the portfolio, program, annual-plan and
 * document screens call — and each step asserts the status it expects, so a fixture failure names its own
 * step instead of surfacing as a mysteriously empty table.
 *
 * THE ONE THING THE FIXTURE NEEDS A SECOND PRINCIPAL FOR. The document lifecycle enforces separation of
 * duties: `transitionRevision` refuses an approval by the uploader (`SELF_APPROVAL`). A fixture that
 * uploaded and approved as one person would be testing a rule it had bypassed. The revisions are
 * therefore uploaded by `operator` and approved by `selfApprover` — two REAL sign-ins, two real users,
 * both through the product's form. That second sign-in costs one CAPTCHA challenge from a budget of 40
 * per 15 minutes, and it is bounded (one, not one per test).
 */

/** The session `auth.setup.ts` captured: one real sign-in, reused, never re-minted here. */
const AUTH = 'e2e/.auth/operator.json';
const PAGE_PATH = '/home/project/dossier';

/** A per-run tag, so a second run creates its OWN rows instead of colliding with the first. */
const RUN_TAG = `R231-${Date.now().toString(36).toUpperCase()}`;

/**
 * THE DIRECTORY IS THE ONE THE CONFIG CREATED FOR THIS RUN — no default, no `??`. A spec that invents an
 * evidence path is a spec that can overwrite another run's evidence (W2.27H.9 / NEW-8).
 */
const EVIDENCE = runEvidenceDirectory();
const SCREENSHOTS = join(EVIDENCE, 'browser-screenshots');
const DOWNLOADS = join(EVIDENCE, 'downloads');
mkdirSync(SCREENSHOTS, { recursive: true });
mkdirSync(DOWNLOADS, { recursive: true });

/** One row of `GET /project/projects` — declared locally so no production module enters a test. */
interface ProjectRecord {
  id: string;
  code: string;
  name: string;
  status: string;
  version: number;
  portfolioId: string | null;
  programId: string | null;
  currencyCode: string | null;
}

/** The resolved scope the API reports — the answer to «what is in this dossier», not an echo. */
interface ScopeEnvelope {
  type: string;
  label: string;
  container: { id: string; code: string | null; name: string | null } | null;
  filters: Record<string, string | null>;
  selection: { requested: number; resolved: number } | null;
}

interface SummaryResult {
  scope: ScopeEnvelope;
  scopeSize: number;
  dataDate: string;
  page: number;
  pageCount: number;
  total: number;
  summary: { total: number; delayed: number; costOverruns: number };
  coverage: Record<string, number | string[]>;
  financial: { crossCurrencyTotal: boolean; groups: unknown[] };
  attention: Record<string, number>;
  items: Array<{
    projectId: string;
    code: string;
    name: string;
    status: string;
    currency: string | null;
    portfolioId: string | null;
    programId: string | null;
    bac: { value: number | null; availability: string; reason?: string } | null;
    cpi: { value: number | null; availability: string; reason?: string } | null;
    measurable: boolean;
  }>;
}

interface DocumentsResult {
  scope: ScopeEnvelope;
  total: number;
  page: number;
  pageCount: number;
  revisionsTruncated: boolean;
  coverage: Record<string, number>;
  policy: {
    exportableRevisionStatuses: string[];
    exclusionReasons: string[];
    confidentiality: { levels: string[]; enforcedAsAccessGate: boolean; note: string };
  };
  items: Array<{
    id: string;
    code: string;
    title: string;
    confidentiality: string;
    packageable: boolean;
    coverageState: string;
    project: { id: string; code: string; name: string } | null;
    currentRevision: { id: string; status: string; isCurrent: boolean } | null;
    exclusions: Array<{ revisionId: string; reason: string }>;
    downloadPaths?: Record<string, string>;
  }>;
}

/** The slice of pdf.js this spec uses, declared locally so the test needs no pdf type package. */
interface PdfTextItem {
  str: string;
}
interface PdfPage {
  getTextContent(): Promise<{ items: PdfTextItem[] }>;
}
interface PdfDocument {
  numPages: number;
  getPage(page: number): Promise<PdfPage>;
}

/**
 * The `Manifest.json` contract the ZIP must carry, declared locally so the test reads the artefact's own
 * document rather than importing the service that wrote it.
 */
interface DossierManifest {
  schemaVersion: number;
  exportId: string;
  generatedAt: string;
  scopeType: string;
  requestedScope: { scopeType: string };
  resolvedScope: { projectCount: number };
  projectCount: number;
  projects: Array<{ id: string; code: string; name: string; status: string; folder: string }>;
  files: Array<{ path: string; kind: string; format: string; bytes: number; sha256: string }>;
  checksums: { algorithm: string; files: Record<string, string> };
  exclusions: Array<{ code?: string; reason: string }>;
  limitations: string[];
}

/** Every browser observation this run made, written to the evidence directory at the end. */
const consoleLog: string[] = [];
const calls: Array<{ method: string; url: string; status: number; code: string | null }> = [];

/**
 * OBSERVE, NEVER INTERCEPT. `page.on(...)` records what the page really did; none of it changes an answer.
 */
function observe(page: Page, label: string): void {
  page.on('console', (message) =>
    consoleLog.push(`[${label}][console:${message.type()}] ${message.text()}`)
  );
  page.on('pageerror', (error) => consoleLog.push(`[${label}][pageerror] ${error.message}`));
  page.on('requestfailed', (request) =>
    consoleLog.push(
      `[${label}][requestfailed] ${request.method()} ${request.url()} ${
        request.failure()?.errorText ?? ''
      }`
    )
  );
  page.on('response', (response) => {
    const url = response.url();
    if (!url.includes('/api/v1/')) return;
    const record = {
      method: response.request().method(),
      url,
      status: response.status(),
      code: null as string | null,
    };
    calls.push(record);
    if (response.status() >= 400) {
      void response
        .json()
        .then((body) => {
          record.code = errorCode(body);
        })
        .catch(() => undefined);
    }
  });
}

function browserCrashes(label: string): string[] {
  return consoleLog.filter((line) => line.startsWith(`[${label}][pageerror]`));
}

function consoleErrors(label: string): string[] {
  return consoleLog.filter((line) => line.startsWith(`[${label}][console:error]`));
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: `${SCREENSHOTS}/${name}.png`, fullPage: true });
}

/** One authenticated call, with the response ENVELOPE unwrapped and a non-2xx made fatal by name. */
async function api<T>(
  page: Page,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  payload?: unknown
): Promise<T> {
  const result = await apiCall(page, method, path, payload);
  if (result.status >= 300) {
    throw new Error(
      `fixture step failed: ${method} ${path} answered ${result.status} ${JSON.stringify(
        result.body
      ).slice(0, 400)}`
    );
  }
  return unwrap<T>(result.body);
}

/** The API path of a URL, so an assertion can talk about the route rather than the whole origin. */
function apiPath(url: string): string {
  const index = url.indexOf('/api/v1');
  return index < 0 ? url : url.slice(index + '/api/v1'.length);
}

/**
 * OPEN THE WORKSPACE THE WAY AN OPERATOR DOES, and wait for the read the page itself issues. Waiting on
 * the RESPONSE (not a timer) is what makes the assertions that follow about served data rather than about
 * whatever happened to be on screen.
 */
async function openDossier(page: Page): Promise<void> {
  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && /^\/project\/dossier\/summary/.test(apiPath(response.url()))
  );
  await page.goto(PAGE_PATH);
  const response = await answered;
  expect(response.status(), 'the summary read must succeed').toBe(200);
  await expect(page.getByRole('heading', { name: /پرونده چند/ })).toBeVisible();
}

/**
 * THE SEVEN SCOPE BUTTONS, AS A RADIO GROUP.
 *
 * They are matched by the START of their accessible name, because each button's name is its label
 * concatenated with its one-line hint — so `{ exact: true }` would never match, and a substring match on
 * «برنامه» would also hit «برنامه سالانه». The anchors below are the label prefixes the product publishes.
 */
const SCOPE_BUTTON: Record<string, RegExp> = {
  ALL_TENANT: /^همه پروژه/,
  PORTFOLIO: /^یک سبد/,
  PROGRAM: /^یک برنامه /,
  ANNUAL_PLAN: /^برنامه سالانه/,
  SELECTED_PROJECTS: /^پروژه/,
  SINGLE_PROJECT: /^یک پروژه /,
  FILTERED: /^مجموعه فیلتر/,
};

function scopeGroup(page: Page): Locator {
  return page.locator('section[aria-label^="انتخاب دامنه"]');
}

async function chooseScope(page: Page, type: string): Promise<void> {
  await page.getByRole('group', { name: 'نوع دامنه' }).getByRole('button', { name: SCOPE_BUTTON[type] }).click();
  await expect(
    page.getByRole('group', { name: 'نوع دامنه' }).getByRole('button', { name: SCOPE_BUTTON[type] })
  ).toHaveAttribute('aria-pressed', 'true');
}

/** The aggregate section, the collection section, the comparison and the document panel. */
function aggregatePanel(page: Page): Locator {
  return page.locator('section[aria-label^="نمای تجمیعی"]');
}

function collectionPanel(page: Page): Locator {
  return page.locator('section[aria-label^="فهرست پروژه"]');
}

function comparisonPanel(page: Page): Locator {
  return page.locator('section[aria-label^="مقایسه پروژه"]');
}

function documentPanel(page: Page): Locator {
  return page.locator('section[aria-label^="شفافیت مجموعه اسناد"]');
}

/** The current URL's query, as an object — the browser's own statement about the scope. */
function queryOf(page: Page): Record<string, string> {
  const url = new URL(page.url());
  return Object.fromEntries(url.searchParams.entries());
}

/**
 * The `summary` response the page most recently received — the RESPONSE, not a parsed copy, so a caller can
 * assert its status, read its URL and parse its body without three separate waiters.
 */
async function waitForSummary(page: Page): Promise<PwResponse> {
  return page.waitForResponse(
    (candidate) =>
      candidate.request().method() === 'GET' &&
      /^\/project\/dossier\/summary/.test(apiPath(candidate.url())) &&
      candidate.status() === 200
  );
}

/**
 * THE ROWS THIS RUN CREATES, AND WHY EACH ONE EXISTS.
 *
 * `p4` IS THE DISCRIMINATOR FOR THE PROGRAM SCOPE. It belongs to the PROGRAM but to NO portfolio. If a
 * `PROGRAM` request ever carried a portfolio filter as a target, `p4` would silently vanish and the
 * program count would fall from 3 to 2 — so the assertion «p4 is in the program scope» IS the assertion
 * «PROGRAM did not become PROGRAM ∩ PORTFOLIO», checked against served rows rather than against a query.
 */
interface Fixtures {
  portfolioId: string;
  portfolioCode: string;
  portfolioName: string;
  programId: string;
  programCode: string;
  programName: string;
  annualPlanId: string;
  annualPlanCode: string;
  annualPlanTitle: string;
  /** Three projects in the portfolio (p1, p2) and (p1, p2, p4) in the program. */
  inPortfolio: ProjectRecord[];
  inProgram: ProjectRecord[];
  /** In the program only — never in the portfolio. */
  programOnly: ProjectRecord;
  /** In no container at all: it must still be inside ALL_TENANT. */
  standalone: ProjectRecord;
  /** A project that is in neither the portfolio nor the program, used for absence assertions. */
  outsider: ProjectRecord;
  documents: {
    /** A document with a name that must appear in the panel. */
    titled: { id: string; code: string; title: string };
    /** A second document, for the register's own pagination/independent rows. */
    second: { id: string; code: string; title: string };
  };
  /**
   * THE OBJECT-STORE RESULT, RECORDED RATHER THAN ASSUMED.
   *
   * The API's only `IStorageProvider` is `MinioProvider`, and this host has no object store (no container,
   * no local image, no reachable registry — see `R2.3.1-H4-ENVIRONMENT-VERIFICATION.md`). The fixture
   * therefore ATTEMPTS one real revision upload against the product's own endpoint and records the exact
   * answer, so the document-coverage assertions below are written against the state the system is
   * actually in — and a later run on a host WITH a store flips `uploadAccepted` to true and exercises the
   * binary path without a code change.
   */
  upload: { attempted: boolean; accepted: boolean; status: number; code: string | null };
}

let fixtures: Fixtures;

test.describe('multi-project dossier workspace — the isolated R2.3.1 build against the required API', () => {
  test.use({ storageState: AUTH });

  /**
   * THE FIXTURES THE BROWSER CANNOT CREATE FOR ITSELF ARE BUILT HERE, over the real API, with the
   * browser's own session. Every step asserts the status it expects, so a fixture failure names its own
   * step instead of surfacing as a mysteriously empty table.
   */
  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: AUTH });
    const page = await context.newPage();
    observe(page, 'fixture');
    try {
      await openDossier(page);

      const existing = await api<{ items: ProjectRecord[] }>(page, 'GET', '/project/projects');
      const pool = (existing.items ?? []).filter((row) => row.status !== 'CLOSED');
      expect(pool.length, 'the lab must hold readable projects to scope').toBeGreaterThan(6);
      // Five distinct rows, so the PLACEMENT below can make the scopes disagree ON PURPOSE.
      const [p1, p2, p3, p4, outsider] = pool.slice(0, 5);

      const portfolioCode = `PF-${RUN_TAG}`;
      const portfolioName = `سبد پذیرش ${RUN_TAG}`;
      const portfolio = await api<{ id: string }>(page, 'POST', '/project/portfolios', {
        code: portfolioCode,
        name: portfolioName,
      });

      const programCode = `PG-${RUN_TAG}`;
      const programName = `برنامه پذیرش ${RUN_TAG}`;
      const program = await api<{ id: string }>(page, 'POST', '/project/programs', {
        code: programCode,
        name: programName,
        portfolioId: portfolio.id,
      });

      /** Assign a container the way the master-data form does — through the project's own PUT. */
      const place = async (row: ProjectRecord, patch: Record<string, unknown>) => {
        await api<ProjectRecord>(page, 'PUT', `/project/projects/${row.id}`, {
          expectedVersion: row.version,
          ...patch,
        });
        return api<ProjectRecord>(page, 'GET', `/project/projects/${row.id}`);
      };

      const portfolioMembers = [
        await place(p1, { portfolioId: portfolio.id, programId: program.id }),
        // A SECOND CURRENCY, ON PURPOSE. `crossCurrencyTotal` and the comparison's money rows are only
        // meaningful when the scope actually holds two currencies, and the acceptance has to prove that
        // no total is stated across them.
        await place(p2, { portfolioId: portfolio.id, programId: program.id, currencyCode: 'USD' }),
        await place(p3, { portfolioId: portfolio.id }),
      ];
      // p4 IS IN THE PROGRAM AND IN NO PORTFOLIO — the discriminator described on `Fixtures`.
      const programOnly = await place(p4, { portfolioId: null, programId: program.id });

      const standalone = await api<ProjectRecord>(page, 'POST', '/project/projects', {
        name: `پروژه مستقل ${RUN_TAG}`,
        description: 'پروژه بدون سبد و بدون برنامه — برای اثبات حضور در دامنه سازمان',
        category: 'SANDBOX',
        startDate: '2026-01-10',
        plannedEndDate: '2027-01-10',
        estimatedBudget: 500000000,
        currencyCode: 'IRR',
      });

      const annualPlanCode = `AP-${RUN_TAG}`;
      const annualPlanTitle = `برنامه سالانه پذیرش ${RUN_TAG}`;
      const plan = await api<{ id: string }>(page, 'POST', '/project/portfolio/annual-plans', {
        code: annualPlanCode,
        title: annualPlanTitle,
        fiscalYear: '1404',
        portfolioId: portfolio.id,
      });
      for (const row of portfolioMembers.slice(0, 2)) {
        await api(page, 'POST', `/project/portfolio/annual-plans/${plan.id}/entries`, {
          kind: 'PROJECT',
          refId: row.id,
        });
      }

      const doc1Title = `نقشه اجرایی ${RUN_TAG}`;
      const doc2Title = `مشخصات فنی ${RUN_TAG}`;
      const doc1 = await api<{ id: string; code: string }>(
        page,
        'POST',
        `/project/projects/${p1.id}/documents`,
        { title: doc1Title, category: 'OTHER', confidentiality: 'CONFIDENTIAL' }
      );
      const doc2 = await api<{ id: string; code: string }>(
        page,
        'POST',
        `/project/projects/${p2.id}/documents`,
        { title: doc2Title, category: 'OTHER' }
      );

      /**
       * ONE REAL UPLOAD ATTEMPT, recorded either way. `context.request` is the browser context's own
       * request API, so the bytes travel the same path a form upload would.
       */
      const token = await accessToken(page);
      const uploadResponse = await context.request.post(
        `${API_URL}/project/projects/${p1.id}/documents/${doc1.id}/revisions`,
        {
          headers: { authorization: `Bearer ${token}` },
          multipart: {
            label: 'R1',
            file: {
              name: `evidence-${RUN_TAG}.txt`,
              mimeType: 'text/plain',
              buffer: Buffer.from(`R2.3.1 acceptance revision ${RUN_TAG}\n`, 'utf8'),
            },
          },
        }
      );
      const uploadBody: unknown = await uploadResponse.json().catch(() => null);

      fixtures = {
        portfolioId: portfolio.id,
        portfolioCode,
        portfolioName,
        programId: program.id,
        programCode,
        programName,
        annualPlanId: plan.id,
        annualPlanCode,
        annualPlanTitle,
        inPortfolio: portfolioMembers,
        inProgram: [...portfolioMembers.slice(0, 2), programOnly],
        programOnly,
        standalone,
        outsider,
        documents: {
          titled: { id: doc1.id, code: doc1.code, title: doc1Title },
          second: { id: doc2.id, code: doc2.code, title: doc2Title },
        },
        upload: {
          attempted: true,
          accepted: uploadResponse.ok(),
          status: uploadResponse.status(),
          code: errorCode(uploadBody),
        },
      };

      writeFileSync(
        join(EVIDENCE, 'fixtures.json'),
        `${JSON.stringify(
          {
            runTag: RUN_TAG,
            portfolio: { id: portfolio.id, code: portfolioCode, name: portfolioName },
            program: { id: program.id, code: programCode, name: programName },
            annualPlan: { id: plan.id, code: annualPlanCode, title: annualPlanTitle },
            inPortfolio: portfolioMembers.map((row) => ({ id: row.id, code: row.code })),
            inProgram: fixtures.inProgram.map((row) => ({ id: row.id, code: row.code })),
            standalone: { id: standalone.id, code: standalone.code },
            outsider: { id: outsider.id, code: outsider.code },
            documents: fixtures.documents,
            revisionUpload: fixtures.upload,
          },
          null,
          2
        )}\n`,
        'utf8'
      );
    } finally {
      await context.close();
    }
  });

  /**
   * ZERO DEFECT TOLERANCE ON THE CONSOLE. A page that throws, or logs a React error, is failing even when
   * the table it produced looks right — so every browser observation of this run is written out at the end
   * and the two assertions below are about the run as a whole.
   */
  test.afterAll(() => {
    writeFileSync(
      join(EVIDENCE, 'browser-console.log'),
      `${consoleLog.join('\n')}\n`,
      'utf8'
    );
    writeFileSync(
      join(EVIDENCE, 'network-calls.json'),
      `${JSON.stringify(calls, null, 2)}\n`,
      'utf8'
    );
  });

  /**
   * A — THE ROUTE, THE NAVIGATION ENTRY, AND A CLEAN RUN.
   *
   * Three separate claims, none of which the others imply: the route the mission shipped answers 200; the
   * rail actually offers it (a page nobody can reach is not a feature); and the screen runs without a
   * crash, a React error or a failed request. The last one is why the console is observed rather than
   * screenshotted.
   */
  test('A — the dossier route loads from the rail, with a clean console and no failed request', async ({
    page,
  }) => {
    observe(page, 'A');
    await openDossier(page);

    // THE RAIL. Any element that links to the route proves the registration; `href` is what a user clicks.
    const railLink = page.locator('a[href*="/home/project/dossier"]');
    await expect(railLink.first(), 'the navigation must offer the dossier route').toBeVisible();

    // THE HEADER STATES THE RESOLVED SCOPE, which is the API's own sentence and not a client guess.
    // Matched by a ZWNJ-free fragment: the product spells «پروژههای» with U+200C, which no reviewer can
    // see in this file and which a hand-typed assertion silently mismatches.
    await expect(page.getByRole('heading', { name: /پرونده چند/ })).toBeVisible();
    await expect(page.locator('header').getByText(/مجاز سازمان/).first()).toBeVisible();

    await shoot(page, 'A-route');

    expect(browserCrashes('A'), 'no uncaught browser exception').toEqual([]);
    expect(consoleErrors('A'), 'no console error').toEqual([]);
  });

  /**
   * B1 — ALL_TENANT: EVERY AUTHORIZED PROJECT, INCLUDING THE ONE WITH NO CONTAINER.
   *
   * The standalone project is the assertion that matters: a project without a portfolio or a program must
   * not disappear from the organization-wide scope. Its presence is checked in the SERVED payload (the
   * whole set, asked for with a page size the API allows) and the count is checked against the screen.
   */
  test('B1 — ALL_TENANT resolves every authorized project, standalone projects included', async ({
    page,
  }) => {
    observe(page, 'B1');
    const answered = waitForSummary(page);
    await page.goto(PAGE_PATH);
    const served = unwrap<SummaryResult>(await (await answered).json());
    expect(served.scope.type).toBe('ALL_TENANT');

    // The same scope, read deliberately with a page size that returns the whole set.
    const whole = await api<SummaryResult>(
      page,
      'GET',
      '/project/dossier/summary?scopeType=ALL_TENANT&pageSize=200'
    );
    const codes = whole.items.map((item) => item.code);
    expect(codes, 'the container-less project belongs to ALL_TENANT').toContain(
      fixtures.standalone.code
    );
    expect(codes, 'and so does a project placed inside a portfolio').toContain(
      fixtures.inPortfolio[0].code
    );
    expect(whole.scopeSize).toBeGreaterThanOrEqual(38);

    // The screen agrees with the served count — the aggregate is not a second, independent arithmetic.
    // Digits only: `toLocaleString('fa-IR')` inserts U+066C above 999, so a count below 1000 is the one
    // comparison that is identical in Node and in Chrome without asserting a separator.
    expect(whole.scopeSize).toBeLessThan(1000);
    await expect(aggregatePanel(page), 'the aggregate section is rendered').toBeVisible();
    await expect(
      page.locator('header').getByText(new RegExp(`${whole.scopeSize.toLocaleString('fa-IR')}\\s*پروژه`))
    ).toBeVisible();
    // The aggregate says in words what the counters do: absence is not zero.
    await expect(aggregatePanel(page)).toContainText(/نبود داده/);

    await shoot(page, 'B1-all-tenant');
    expect(browserCrashes('B1')).toEqual([]);
  });

  /**
   * B2 — PORTFOLIO resolves THAT portfolio's projects and nothing else.
   *
   * The absence assertion is the substance: `programOnly` belongs to a program inside this very portfolio's
   * parent, so a resolver that widened to «everything in the program» would include it. And the request
   * must name the portfolio as its TARGET while carrying no program target at all.
   */
  test('B2 — PORTFOLIO resolves its members, and names the portfolio as the only target', async ({
    page,
  }) => {
    observe(page, 'B2');
    await openDossier(page);
    await chooseScope(page, 'PORTFOLIO');

    const answered = waitForSummary(page);
    await scopeGroup(page).locator('select').first().selectOption(fixtures.portfolioId);
    const response = await answered;
    const url = new URL(response.url());
    const body = unwrap<SummaryResult>(await response.json());

    expect(url.searchParams.get('scopeType')).toBe('PORTFOLIO');
    expect(url.searchParams.get('portfolioId')).toBe(fixtures.portfolioId);
    expect(url.searchParams.get('programId'), 'a program must not narrow a portfolio target').toBeNull();

    expect(body.scope.type).toBe('PORTFOLIO');
    expect(body.scope.container?.id).toBe(fixtures.portfolioId);
    expect(body.scopeSize).toBe(3);

    const codes = body.items.map((item) => item.code);
    for (const member of fixtures.inPortfolio) expect(codes).toContain(member.code);
    expect(codes, 'a program-only project is not a portfolio member').not.toContain(
      fixtures.programOnly.code
    );

    await shoot(page, 'B2-portfolio');
    expect(browserCrashes('B2')).toEqual([]);
  });

  /**
   * B3 — PROGRAM: THE SCOPE THAT MUST NOT SILENTLY BECOME «PROGRAM ∩ PORTFOLIO».
   *
   * Two independent proofs, because either alone can pass by luck:
   *   · the REQUEST carries `programId` and NO `portfolioId` — the serializer's own contract;
   *   · the SERVED SET contains `programOnly`, the project that belongs to the program and to no portfolio.
   * The second is the one a silently-added filter cannot survive: the count would drop from 3 to 2.
   * The URL is checked too, because the scope is supposed to be the URL.
   */
  test('B3 — PROGRAM resolves the program, carries no portfolio target, and keeps its portfolio-less member', async ({
    page,
  }) => {
    observe(page, 'B3');
    await openDossier(page);

    // Arrive at PROGRAM from PORTFOLIO, so a stale portfolio id WOULD be present if the serializer leaked it.
    await chooseScope(page, 'PORTFOLIO');
    const portfolioAnswered = waitForSummary(page);
    await scopeGroup(page).locator('select').first().selectOption(fixtures.portfolioId);
    await portfolioAnswered;

    await chooseScope(page, 'PROGRAM');
    const answered = waitForSummary(page);
    await scopeGroup(page).locator('select').first().selectOption(fixtures.programId);
    const response = await answered;
    const url = new URL(response.url());
    const body = unwrap<SummaryResult>(await response.json());

    expect(url.searchParams.get('scopeType')).toBe('PROGRAM');
    expect(url.searchParams.get('programId')).toBe(fixtures.programId);
    expect(
      url.searchParams.get('portfolioId'),
      'PROGRAM must not carry the portfolio that was selected a moment earlier'
    ).toBeNull();

    // The URL the operator can share is the same statement.
    const query = queryOf(page);
    expect(query.scopeType).toBe('PROGRAM');
    expect(query.programId).toBe(fixtures.programId);
    expect(query.portfolioId, 'the shareable URL must not retain the obsolete portfolio').toBeUndefined();

    expect(body.scope.type).toBe('PROGRAM');
    expect(body.scope.container?.id).toBe(fixtures.programId);
    expect(body.scope.filters.portfolioId, 'the resolved scope states no portfolio filter').toBeNull();
    expect(body.scopeSize, 'p1 + p2 + the program-only project').toBe(3);

    const codes = body.items.map((item) => item.code);
    expect(codes, 'the program-only project proves no portfolio filter was applied').toContain(
      fixtures.programOnly.code
    );
    expect(codes, 'a portfolio-only project is not a program member').not.toContain(
      fixtures.inPortfolio[2].code
    );

    await shoot(page, 'B3-program');
    expect(browserCrashes('B3')).toEqual([]);
  });

  /**
   * B4 — ANNUAL_PLAN resolves the projects its ENTRIES name.
   *
   * Membership comes from the plan's entries, never from a date heuristic, so the two projects the fixture
   * wrote as entries must be exactly the two that resolve — and `p3`, which is in the same portfolio but
   * has no entry, must not appear.
   */
  test('B4 — ANNUAL_PLAN resolves the plan entries and nothing else', async ({ page }) => {
    observe(page, 'B4');
    await openDossier(page);
    await chooseScope(page, 'ANNUAL_PLAN');

    const answered = waitForSummary(page);
    await scopeGroup(page).locator('select').first().selectOption(fixtures.annualPlanId);
    const response = await answered;
    const url = new URL(response.url());
    const body = unwrap<SummaryResult>(await response.json());

    expect(url.searchParams.get('scopeType')).toBe('ANNUAL_PLAN');
    expect(url.searchParams.get('annualPlanId')).toBe(fixtures.annualPlanId);
    expect(body.scope.type).toBe('ANNUAL_PLAN');
    expect(body.scope.container?.id).toBe(fixtures.annualPlanId);
    expect(body.scopeSize).toBe(2);

    const codes = body.items.map((item) => item.code);
    expect(codes).toContain(fixtures.inPortfolio[0].code);
    expect(codes).toContain(fixtures.inPortfolio[1].code);
    expect(codes, 'a portfolio member with no plan entry is not in the plan').not.toContain(
      fixtures.inPortfolio[2].code
    );

    await shoot(page, 'B4-annual-plan');
    expect(browserCrashes('B4')).toEqual([]);
  });

  /**
   * B5 — SELECTED_PROJECTS: ADD, REMOVE, AND NO DUPLICATES.
   *
   * The picker is driven by clicking the rows it renders, exactly as an operator does. Every add fires the
   * read, and the id list is checked in the URL (the shareable statement) AND in the served scope's own
   * `selection.requested` / `.resolved` — the API reports both, so a client that sent five ids and got
   * three rows cannot quietly claim five.
   */
  test('B5 — SELECTED_PROJECTS honours the picked set, drops duplicates, and removes on a second click', async ({
    page,
  }) => {
    observe(page, 'B5');
    await openDossier(page);
    await chooseScope(page, 'SELECTED_PROJECTS');

    const pick = async (code: string) => {
      await page.locator('#dossier-project-search').fill(code);
      const answered = waitForSummary(page);
      await page
        .locator('ul[aria-label^="فهرست پروژه"] button')
        .filter({ hasText: code })
        .first()
        .click();
      return unwrap<SummaryResult>(await (await answered).json());
    };

    const wanted = fixtures.inPortfolio.map((row) => row.code);
    await pick(wanted[0]);
    await pick(wanted[1]);
    const body = await pick(wanted[2]);

    expect(body.scope.type).toBe('SELECTED_PROJECTS');
    expect(body.scope.selection?.requested, 'three ids were sent').toBe(3);
    expect(body.scope.selection?.resolved, 'and all three resolved in this tenant').toBe(3);

    const query = queryOf(page);
    const ids = (query.projectIds ?? '').split(',').filter(Boolean);
    expect(new Set(ids).size, 'the URL carries three DISTINCT ids').toBe(3);
    for (const member of fixtures.inPortfolio) expect(ids).toContain(member.id);

    // REMOVAL — a second click on the same row takes it back out, and the request shrinks with it.
    const shrunk = await pick(wanted[0]);
    expect(shrunk.scope.selection?.requested).toBe(2);
    expect((queryOf(page).projectIds ?? '').split(',').filter(Boolean)).toHaveLength(2);

    await shoot(page, 'B5-selected');
    expect(browserCrashes('B5')).toEqual([]);
  });

  /**
   * B6 — SINGLE_PROJECT: one project, and the individual surfaces still exist beside it.
   *
   * The requirement is that the dossier uses the project's EXISTING authoritative identity rather than a
   * second notion of «the project». So the resolved row's id and code are compared with the registry's own
   * record for that id, and the individual master-data route is loaded to prove the operator can still get
   * there from the same tenant.
   */
  test('B6 — SINGLE_PROJECT uses the registry identity, and the individual project route remains reachable', async ({
    page,
  }) => {
    observe(page, 'B6');
    await openDossier(page);
    await chooseScope(page, 'SINGLE_PROJECT');

    const target = fixtures.inPortfolio[0];
    await page.locator('#dossier-project-search').fill(target.code);
    const answered = waitForSummary(page);
    await page
      .locator('ul[aria-label^="فهرست پروژه"] button')
      .filter({ hasText: target.code })
      .first()
      .click();
    const body = unwrap<SummaryResult>(await (await answered).json());

    expect(body.scope.type).toBe('SINGLE_PROJECT');
    expect(body.scopeSize).toBe(1);
    expect(body.items[0].projectId).toBe(target.id);
    expect(body.items[0].code).toBe(target.code);

    // The identity is the REGISTRY's, read back through its own route.
    const registry = await api<ProjectRecord>(page, 'GET', `/project/projects/${target.id}`);
    expect(registry.code).toBe(body.items[0].code);
    expect(registry.id).toBe(body.items[0].projectId);

    // The master-data surface the operator navigates to is still served from the same tenant.
    const individual = await page.request.get('/home/project', { failOnStatusCode: false });
    expect(individual.status(), 'the individual project surface must still answer').toBe(200);

    await shoot(page, 'B6-single');
    expect(browserCrashes('B6')).toEqual([]);
  });

  /**
   * B7 — FILTERED is a SERVER-SIDE filter.
   *
   * Two statuses are applied in turn over the same population. A filter implemented only in the browser
   * would return the same `scopeSize` both times (the whole tenant); a server-side filter returns the
   * population of that status, and every row it returns states it.
   */
  test('B7 — FILTERED narrows on the server, and every returned row states the filtered status', async ({
    page,
  }) => {
    observe(page, 'B7');
    await openDossier(page);
    const allSize = (
      await api<SummaryResult>(page, 'GET', '/project/dossier/summary?scopeType=ALL_TENANT&pageSize=1')
    ).scopeSize;

    await chooseScope(page, 'FILTERED');
    const statusField = page.getByPlaceholder('مثلاً ACTIVE');

    const draftAnswered = waitForSummary(page);
    await statusField.fill('DRAFT');
    const draft = unwrap<SummaryResult>(await (await draftAnswered).json());

    const filteredUrl = new URL(page.url());
    expect(filteredUrl.searchParams.get('scopeType')).toBe('FILTERED');
    expect(filteredUrl.searchParams.get('projectStatus')).toBe('DRAFT');
    expect(draft.scope.type).toBe('FILTERED');
    expect(draft.scope.filters.projectStatus).toBe('DRAFT');
    expect(draft.scopeSize, 'the filter narrowed the population').toBeLessThan(allSize);
    expect(draft.items.length).toBeGreaterThan(0);
    for (const item of draft.items) expect(item.status).toBe('DRAFT');

    const closedAnswered = waitForSummary(page);
    await statusField.fill('CLOSED');
    const closed = unwrap<SummaryResult>(await (await closedAnswered).json());
    expect(closed.scopeSize).toBeLessThan(allSize);
    expect(closed.scopeSize).not.toBe(draft.scopeSize);
    for (const item of closed.items) expect(item.status).toBe('CLOSED');
    expect(closed.items.map((item) => item.code)).not.toContain(fixtures.standalone.code);

    await shoot(page, 'B7-filtered');
    expect(browserCrashes('B7')).toEqual([]);
  });

  /**
   * C — THE SCOPE IS THE URL, AND THE URL IS NOT AN AUTHORIZATION SOURCE.
   *
   * Four distinct claims:
   *   1. a shareable URL opens the same scope (reload-safe, bookmark-safe);
   *   2. real history navigation (two real page loads) can be walked back and forward;
   *   3. a malformed URL opens the workspace instead of a 500 — the fallback is the tenant-wide view;
   *   4. a URL naming a container this tenant does not own is refused BY THE API, not by the page, and the
   *      sentence the operator sees is the product's own.
   */
  test('C — the scope survives reload and history, a malformed URL is safe, and an unknown container is refused by the API', async ({
    page,
  }) => {
    observe(page, 'C');

    // 1 — SAME URL, SAME DOSSIER.
    const shared = `${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`;
    const first = waitForSummary(page);
    await page.goto(shared);
    const opened = unwrap<SummaryResult>(await (await first).json());
    expect(opened.scope.type).toBe('PORTFOLIO');
    expect(opened.scopeSize).toBe(3);

    const reloaded = waitForSummary(page);
    await page.reload();
    const afterReload = unwrap<SummaryResult>(await (await reloaded).json());
    expect(afterReload.scope.type, 'a refresh restores the same scope').toBe('PORTFOLIO');
    expect(afterReload.scopeSize).toBe(3);
    await expect(page.locator('header').getByText(/سبد پروژه/).first()).toBeVisible();

    // 2 — REAL HISTORY. Two navigations, so this is the browser's history and not an in-memory stack.
    const tenantAnswered = waitForSummary(page);
    await page.goto(PAGE_PATH);
    expect(unwrap<SummaryResult>(await (await tenantAnswered).json()).scope.type).toBe('ALL_TENANT');

    const backAnswered = waitForSummary(page);
    await page.goBack();
    expect(unwrap<SummaryResult>(await (await backAnswered).json()).scope.type).toBe('PORTFOLIO');

    const forwardAnswered = waitForSummary(page);
    await page.goForward();
    expect(unwrap<SummaryResult>(await (await forwardAnswered).json()).scope.type).toBe('ALL_TENANT');

    // 3 — A MALFORMED URL IS A CONVENIENCE PROBLEM, NOT A CRASH.
    const junkAnswered = waitForSummary(page);
    await page.goto(`${PAGE_PATH}?scopeType=NOT_A_SCOPE&portfolioId=not-a-uuid&projectIds=&page=abc`);
    const junk = unwrap<SummaryResult>(await (await junkAnswered).json());
    expect(junk.scope.type, 'an unknown scopeType falls back to the tenant-wide view').toBe(
      'ALL_TENANT'
    );
    expect(browserCrashes('C'), 'a stale bookmark must not throw').toEqual([]);

    // 4 — A CONTAINER FROM NOWHERE IS REFUSED BY THE SERVER.
    const unknown = '00000000-0000-4000-8000-00000000dead';
    const refusedAnswered = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === 'GET' &&
        /^\/project\/dossier\/summary/.test(apiPath(candidate.url())) &&
        candidate.status() === 404
    );
    await page.goto(`${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${unknown}`);
    expect((await refusedAnswered).status()).toBe(404);
    await expect(
      page.getByText(/در محدوده مجاز شما پیدا نشد/).first(),
      'the API 404 is stated in the product\'s own words'
    ).toBeVisible();
    expect(browserCrashes('C')).toEqual([]);

    await shoot(page, 'C-url-refusal');
  });

  /**
   * C2 — FAST SWITCHING MUST NOT LET AN OLDER ANSWER REPLACE THE NEWER SCOPE.
   *
   * The defect this exists to catch is the classic one: a slow first request resolves after the operator
   * has already chosen something else, and the screen silently reverts. The page guards it with an
   * `active` flag per effect; the assertion is about the FINAL state after a rapid switch, which is what a
   * user would see.
   */
  test('C2 — a rapid scope switch settles on the LAST choice, not on the slowest answer', async ({
    page,
  }) => {
    observe(page, 'C2');
    const settled = waitForSummary(page);
    await page.goto(`${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`);
    await settled;

    // Switch to PROGRAM and then, without waiting, back to the tenant-wide view.
    await chooseScope(page, 'PROGRAM');
    await chooseScope(page, 'ALL_TENANT');

    await expect(
      page.locator('header').getByText(/مجاز سازمان/).first(),
      'the header settles on the last chosen scope'
    ).toBeVisible();
    const query = queryOf(page);
    expect(query.scopeType).toBe('ALL_TENANT');
    expect(query.portfolioId ?? '', 'no obsolete target survives the switch').toBe('');

    await shoot(page, 'C2-rapid-switch');
    expect(browserCrashes('C2')).toEqual([]);
  });

  /**
   * D — THE COLLECTION IS THE SERVED SET, AND AN ABSENT METRIC IS NEVER A ZERO.
   *
   * The table is compared with the payload the page itself received, row for row. The decisive assertion
   * is the «absent is not zero» one: for a project whose BAC the API reports as unavailable, the cell must
   * print the API's REASON (or «در دسترس نیست») and must not print a digit — a `0` there would rank a
   * project last for a figure it never had.
   */
  test('D — the collection table renders the served rows, and a missing metric is stated rather than zeroed', async ({
    page,
  }) => {
    observe(page, 'D');
    const answered = waitForSummary(page);
    await page.goto(PAGE_PATH);
    const body = unwrap<SummaryResult>(await (await answered).json());

    const rows = collectionPanel(page).locator('tbody tr');
    await expect(rows, 'one row per served project on this page').toHaveCount(body.items.length);
    await expect(
      collectionPanel(page).getByText(new RegExp(`${body.total.toLocaleString('fa-IR')}\\s*پروژه`))
    ).toBeVisible();

    const first = body.items[0];
    const firstRow = rows.first();
    await expect(firstRow, 'the code is the registry code').toContainText(first.code);
    await expect(firstRow).toContainText(first.name);
    // Column 4 is the currency; a project without one shows the dash, never a blank.
    await expect(firstRow.locator('td').nth(4)).toHaveText(first.currency ?? '—');

    const unavailable = body.items.find((item) => item.bac && item.bac.value === null);
    if (unavailable) {
      const row = rows.filter({ hasText: unavailable.code });
      const cell = row.locator('td').nth(5);
      await expect(cell).toHaveText(unavailable.bac!.reason ?? 'در دسترس نیست');
      await expect(cell, 'an unavailable budget must not be printed as a number').not.toHaveText(
        /^[\u06F0-\u06F90-9،,.\s]+$/
      );
    }

    // PAGINATION — a second page is a DIFFERENT page of the same scope, fetched as such.
    if (body.pageCount > 1) {
      const secondPage = page.waitForResponse(
        (candidate) =>
          /^\/project\/dossier\/summary/.test(apiPath(candidate.url())) &&
          new URL(candidate.url()).searchParams.get('page') === '2'
      );
      await collectionPanel(page).getByRole('button', { name: 'صفحه بعد' }).click();
      const page2 = unwrap<SummaryResult>(await (await secondPage).json());
      expect(page2.page).toBe(2);
      await expect(rows).toHaveCount(page2.items.length);
      expect(page2.items.map((item) => item.code)).not.toEqual(body.items.map((item) => item.code));
    }

    await shoot(page, 'D-collection');
    expect(browserCrashes('D')).toEqual([]);
  });

  /**
   * E — THE COMPARISON REFUSES TO OVERSTATE.
   *
   * Three rules are asserted against the SERVED data, not against a wish:
   *   · money rows are NOT comparable when the projects disagree about their currency, and the row says so
   *     in the reader's own terms;
   *   · «بهترین» appears on a ranked row ONLY when at least two projects supplied a value — the fixture
   *     holds one IRR project and one USD project, so the money rows have exactly one usable value each;
   *   · removing a column and clearing the panel both work through the product's own buttons.
   */
  test('E — the comparison never mixes currencies and marks «best» only where the row is comparable', async ({
    page,
  }) => {
    observe(page, 'E');
    const answered = waitForSummary(page);
    await page.goto(`${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`);
    const body = unwrap<SummaryResult>(await (await answered).json());
    expect(body.items).toHaveLength(3);

    const rows = collectionPanel(page).locator('tbody tr');
    for (let index = 0; index < 3; index += 1) {
      await rows.nth(index).locator('input[type=checkbox]').check();
    }

    const panel = comparisonPanel(page);
    await expect(panel).toBeVisible();
    for (const item of body.items) await expect(panel.locator('thead')).toContainText(item.code);

    // MONEY — two currencies in scope, so no money comparison and no ranking.
    const currencies = new Set(body.items.map((item) => item.currency));
    const moneyRow = panel.locator('tbody tr').filter({ hasText: 'بودجه مصوب' });
    await expect(moneyRow).toHaveCount(1);
    if (currencies.size > 1) {
      await expect(moneyRow, 'the row states WHY it is not comparable').toContainText('یکسان نیست');
      await expect(moneyRow.getByText('بهترین'), 'no money row is ranked across currencies').toHaveCount(
        0
      );
    }

    // RATIO — ranked only when two projects really reported the figure.
    const cpiRow = panel.locator('tbody tr').filter({ hasText: 'شاخص عملکرد هزینه' });
    const usable = body.items.filter((item) => item.cpi && item.cpi.value !== null).length;
    await expect(cpiRow.getByText('بهترین')).toHaveCount(usable >= 2 ? 1 : 0);

    // REMOVE ONE COLUMN, THEN CLEAR.
    await panel.getByRole('button', { name: 'حذف از مقایسه' }).first().click();
    await expect(panel.locator('thead th'), 'the metric column plus two projects').toHaveCount(3);

    await panel.getByRole('button', { name: /کردن مقایسه/ }).click();
    await expect(panel, 'cleared, the panel explains how to compare').toContainText(/دو تا شش/);

    await shoot(page, 'E-comparison');
    expect(browserCrashes('E')).toEqual([]);
  });

  /**
   * F — THE DOCUMENT PANEL STATES WHAT A PACKAGE CONTAINS, AND WHAT IT LEAVES OUT.
   *
   * Five claims, all checked against the SERVED projection rather than the screen's prose:
   *   · the counters PARTITION the register (`packageable + currentNotApproved + superseded = revisions`) —
   *     the arithmetic that makes double-counting impossible;
   *   · the exportable statuses are the policy's, and the panel states them;
   *   · confidentiality is reported as a LABEL and the panel prints that sentence — the workspace must not
   *     imply an access gate the backend does not enforce;
   *   · every document keeps its own project, and a confidential one keeps its classification;
   *   · a document with no current revision is `NO_CURRENT_REVISION`, and the badge says so.
   */
  test('F — the document panel reports the register honestly, including the confidentiality limit', async ({
    page,
  }) => {
    observe(page, 'F');
    const documentsAnswered = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === 'GET' &&
        /^\/project\/dossier\/documents/.test(apiPath(candidate.url()))
    );
    const summaryAnswered = waitForSummary(page);
    await page.goto(`${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`);
    const documents = unwrap<DocumentsResult>(await (await documentsAnswered).json());
    await summaryAnswered;

    // The scope is the portfolio, so the register holds the two fixture documents and nothing else — a
    // stable population for a counter assertion. (The overview scope pages over PROJECTS first, so a
    // document on a project outside the first page would not be in the projection at all; asserting
    // counters over an explicitly bounded scope is what makes the arithmetic checkable.)
    expect(documents.coverage.projectsInScope).toBe(3);
    // NOT an exact count: earlier runs of this same suite wrote their own documents onto the same
    // projects, and a suite that can only pass on a virgin database cannot re-verify a fix. What must hold
    // is that THIS run's two documents are in the register and that the buckets partition it exactly.
    expect(documents.coverage.documents).toBeGreaterThanOrEqual(2);

    // THE PARTITION. Three disjoint buckets over every revision in scope.
    expect(documents.coverage.revisions).toBe(
      documents.coverage.packageableRevisions +
        documents.coverage.currentNotApprovedRevisions +
        documents.coverage.supersededRevisions
    );

    // THE POLICY THE PANEL QUOTES IS THE POLICY THE API APPLIES.
    expect(documents.policy.exportableRevisionStatuses).toEqual(['APPROVED', 'APPROVED_WITH_COMMENTS']);
    expect(documents.policy.exclusionReasons).toEqual(['REVISION_NOT_CURRENT', 'REVISION_NOT_APPROVED']);
    expect(
      documents.policy.confidentiality.enforcedAsAccessGate,
      'the backend does not enforce classification as an access gate'
    ).toBe(false);

    const panel = documentPanel(page);
    await expect(panel).toBeVisible();

    // THE CONFIDENTIALITY SENTENCE IS ON THE SCREEN, not merely in the payload.
    await expect(panel).toContainText(/برچسب/);
    await expect(panel).toContainText(/محدود نمیکنند/);

    // EVERY DOCUMENT KEEPS ITS PROJECT, AND ITS CLASSIFICATION.
    const titled = documents.items.find((item) => item.id === fixtures.documents.titled.id);
    expect(titled, 'the fixture document is in the projection').toBeTruthy();
    expect(titled!.project?.code).toBe(fixtures.inPortfolio[0].code);
    expect(titled!.confidentiality).toBe('CONFIDENTIAL');
    await expect(panel).toContainText(fixtures.documents.titled.title);
    await expect(panel).toContainText(fixtures.documents.second.title);
    await expect(panel).toContainText('CONFIDENTIAL');

    // A DOCUMENT WITH NOTHING UPLOADED IS «NO CURRENT REVISION», AND SAYS SO.
    if (!fixtures.upload.accepted) {
      expect(titled!.currentRevision).toBeNull();
      expect(titled!.coverageState).toBe('NO_CURRENT_REVISION');
      expect(titled!.packageable).toBe(false);
      await expect(panel).toContainText('نسخه جاری ندارد');
      await expect(panel, 'nothing is packageable, so no download link exists').toContainText('—');
    } else {
      // The host has an object store: the upload succeeded and the binary path is exercised instead.
      expect(titled!.currentRevision?.isCurrent).toBe(true);
      expect(titled!.downloadPaths?.[titled!.currentRevision!.id]).toBeTruthy();
    }

    await shoot(page, 'F-documents');
    expect(browserCrashes('F')).toEqual([]);
  });

  /**
   * G — A REAL PDF DOWNLOAD, PARSED.
   *
   * The click is a click on the product's own button; the file is the file Chromium actually saved. The
   * assertions are about BYTES: a PDF signature, a non-zero length, and the text pdf.js extracts from it.
   * The two membership claims are the ones that matter — every project IN the scope is named in the
   * document, and a project outside it is not, which is what makes «the file matches the screen» a fact
   * rather than an intention.
   */
  test('G — Export PDF produces a real, parseable PDF whose contents match the resolved scope', async ({
    page,
  }) => {
    observe(page, 'G');
    const answered = waitForSummary(page);
    await page.goto(`${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`);
    const body = unwrap<SummaryResult>(await (await answered).json());
    expect(body.items).toHaveLength(3);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'دریافت PDF پرونده' }).click(),
    ]);
    const pdfPath = join(DOWNLOADS, download.suggestedFilename() || 'dossier.pdf');
    await download.saveAs(pdfPath);

    expect(await download.failure(), 'the browser must not report a failed download').toBeNull();
    const bytes = readFileSync(pdfPath);
    expect(statSync(pdfPath).size, 'the saved file is not empty').toBeGreaterThan(1024);
    expect(bytes.subarray(0, 5).toString('latin1'), 'a real PDF signature').toBe('%PDF-');
    expect(
      bytes.subarray(0, 1024).toString('latin1').includes('<html'),
      'an HTML error page must never be served as a PDF'
    ).toBe(false);

    // INDEPENDENT PARSER — pdf.js, not the renderer that produced the file.
    const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as {
      getDocument: (options: Record<string, unknown>) => { promise: Promise<PdfDocument> };
    };
    const document_ = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      useSystemFonts: false,
    }).promise;
    expect(document_.numPages).toBeGreaterThan(0);

    let text = '';
    for (let index = 1; index <= document_.numPages; index += 1) {
      const pdfPage = await document_.getPage(index);
      const content = await pdfPage.getTextContent();
      text += `${content.items.map((item) => item.str).join(' ')}\n`;
    }
    writeFileSync(join(DOWNLOADS, 'dossier.pdf.txt'), `${text}\n`, 'utf8');

    for (const item of body.items) {
      expect(text, `the scoped project ${item.code} must be printed`).toContain(item.code);
    }
    expect(text, 'a project outside the scope must not be printed').not.toContain(
      fixtures.outsider.code
    );
    expect(text, 'a program-only project is outside a portfolio dossier').not.toContain(
      fixtures.programOnly.code
    );

    // THE SCREEN REPORTS WHAT IT RECEIVED, named by the server's own Content-Disposition.
    await expect(page.getByText(/دریافت شد:/).first()).toBeVisible();
    await expect(page.getByText(/دریافت شد:/).first()).toContainText('.pdf');

    writeFileSync(
      join(DOWNLOADS, 'dossier.pdf.json'),
      `${JSON.stringify(
        {
          path: pdfPath,
          bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          pages: document_.numPages,
          suggestedFilename: download.suggestedFilename(),
          scopeSize: body.scopeSize,
          projectCodes: body.items.map((item) => item.code),
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    await shoot(page, 'G-pdf-download');
    expect(browserCrashes('G')).toEqual([]);
  });

  /**
   * H — A REAL ZIP DOWNLOAD, OPENED AND CHECKED AGAINST ITS OWN MANIFEST.
   *
   * The archive is not inspected through headers: it is read with JSZip, `Manifest.json` is parsed as JSON,
   * and every file's SHA-256 is RECOMPUTED from the extracted bytes and compared with the digest the
   * manifest published. That is the only assertion that proves the manifest describes the package rather
   * than merely accompanying it.
   *
   * Also checked: the schema name, the scope the package claims, that the included projects are exactly the
   * resolved ones, that a server-side `storageKey` never leaks into a client artefact, and that every
   * archive path is a safe relative path.
   */
  test('H — Export ZIP produces a real archive whose manifest matches its bytes and its scope', async ({
    page,
  }) => {
    observe(page, 'H');
    const answered = waitForSummary(page);
    await page.goto(`${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`);
    const body = unwrap<SummaryResult>(await (await answered).json());

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'دریافت بسته رسمی ZIP' }).click(),
    ]);
    const zipPath = join(DOWNLOADS, download.suggestedFilename() || 'dossier.zip');
    await download.saveAs(zipPath);
    expect(await download.failure(), 'the browser must not report a failed download').toBeNull();

    const archiveBytes = readFileSync(zipPath);
    expect(archiveBytes.length).toBeGreaterThan(1024);
    expect(archiveBytes.subarray(0, 2).toString('latin1'), 'a real ZIP signature').toBe('PK');

    const zip = await JSZip.loadAsync(archiveBytes);
    const manifestEntry = zip.file('Manifest.json');
    expect(manifestEntry, 'the package carries a Manifest.json at its root').not.toBeNull();
    const manifestText = await manifestEntry!.async('string');
    const manifest = JSON.parse(manifestText) as DossierManifest;
    writeFileSync(join(DOWNLOADS, 'Manifest.json'), `${manifestText}\n`, 'utf8');

    // THE MANIFEST'S OWN SHAPE.
    expect(manifest.schemaVersion).toBeGreaterThanOrEqual(1);
    expect(manifest.exportId).toMatch(/^[0-9a-f-]{8,}$/i);
    expect(Number.isNaN(Date.parse(manifest.generatedAt))).toBe(false);
    expect(manifest.scopeType).toBe('PORTFOLIO');
    expect(manifest.requestedScope.scopeType).toBe('PORTFOLIO');
    expect(manifest.projectCount).toBe(3);
    expect(manifest.resolvedScope.projectCount).toBe(3);
    expect(manifest.checksums.algorithm).toBe('sha256');
    expect(Array.isArray(manifest.exclusions)).toBe(true);
    expect(Array.isArray(manifest.limitations)).toBe(true);

    // THE INCLUDED PROJECTS ARE THE RESOLVED ONES — the same set, by code.
    expect(manifest.projects.map((project) => project.code).sort()).toEqual(
      body.items.map((item) => item.code).sort()
    );

    // NO SERVER-SIDE STORAGE KEY LEAKS INTO A CLIENT ARTEFACT.
    expect(manifestText).not.toContain('storageKey');
    expect(manifestText).not.toContain('project-docs/');

    // EVERY PATH IS SAFE, AND EVERY DIGEST IS TRUE.
    let checked = 0;
    for (const file of manifest.files) {
      expect(file.path.startsWith('/'), `${file.path} must be relative`).toBe(false);
      expect(file.path.includes('..'), `${file.path} must not traverse`).toBe(false);
      const entry = zip.file(file.path);
      expect(entry, `${file.path} is listed and present`).not.toBeNull();
      const bytes = await entry!.async('nodebuffer');
      expect(bytes.length, `${file.path} length agrees with the manifest`).toBe(file.bytes);
      const digest = createHash('sha256').update(bytes).digest('hex');
      expect(digest, `${file.path} digest agrees with the manifest`).toBe(file.sha256);
      expect(manifest.checksums.files[file.path], `${file.path} is in checksums.files`).toBe(digest);
      checked += 1;
    }
    expect(checked, 'the manifest describes at least the executive summary').toBeGreaterThan(0);

    // ONE EXECUTIVE SUMMARY AND ONE PER-PROJECT DOSSIER, under a safe folder per project.
    expect(manifest.files.some((file) => file.path.endsWith('00-Executive-Summary.pdf'))).toBe(true);
    for (const project of manifest.projects) {
      expect(project.folder.startsWith('Projects/')).toBe(true);
      expect(
        manifest.files.some((file) => file.path === `${project.folder}/Project-Dossier.pdf`),
        `${project.code} has its own dossier in the archive`
      ).toBe(true);
    }

    // 12.1 — PDF AND ZIP DESCRIBE THE SAME SCOPE. The PDF of this exact scope was written by test G; when it
    // exists, every project the archive claims must also be printed in it.
    const pdfTextPath = join(DOWNLOADS, 'dossier.pdf.txt');
    if (existsSync(pdfTextPath)) {
      const pdfText = readFileSync(pdfTextPath, 'utf8');
      for (const project of manifest.projects) expect(pdfText).toContain(project.code);
    }

    writeFileSync(
      join(DOWNLOADS, 'dossier.zip.json'),
      `${JSON.stringify(
        {
          path: zipPath,
          bytes: archiveBytes.length,
          sha256: createHash('sha256').update(archiveBytes).digest('hex'),
          suggestedFilename: download.suggestedFilename(),
          exportId: manifest.exportId,
          projectCount: manifest.projectCount,
          filesVerified: checked,
          exclusions: manifest.exclusions.length,
          limitations: manifest.limitations,
          entries: Object.keys(zip.files),
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    await shoot(page, 'H-zip-download');
    expect(browserCrashes('H')).toEqual([]);
  });

  /**
   * I — THE BROWSER IS NOT THE SECURITY LAYER.
   *
   * The dossier route is reached through the page's client, but the AUTHORITY is the controller: without a
   * token, and with a forged one, the API refuses before any row is read. The mixed-id case then checks the
   * documented policy for a selection that names an id this tenant does not own — the request must resolve
   * the authorized part and REPORT the shortfall in its own numbers, never guess and never leak whether the
   * other id exists.
   */
  test('I — the API refuses unauthenticated reads, and a mixed selection reports rather than reveals', async ({
    page,
  }) => {
    observe(page, 'I');
    await openDossier(page);

    const anonymous = await page.request.get(`${API_URL}/project/dossier/summary?scopeType=ALL_TENANT`);
    expect(anonymous.status(), 'no token is refused').toBe(401);

    const forged = await page.request.get(`${API_URL}/project/dossier/summary?scopeType=ALL_TENANT`, {
      headers: { authorization: 'Bearer not-a-real-token' },
    });
    expect(forged.status(), 'a forged token is refused').toBe(401);

    const documentsAnonymous = await page.request.get(
      `${API_URL}/project/dossier/documents?scopeType=ALL_TENANT`
    );
    expect(documentsAnonymous.status(), 'the document projection is guarded too').toBe(401);

    const exportAnonymous = await page.request.get(
      `${API_URL}/project/dossier/export.pdf?scopeType=ALL_TENANT`
    );
    expect(exportAnonymous.status(), 'the export is guarded too').toBe(401);

    // MIXED SELECTION — one real id, one id belonging to nothing.
    const stranger = '00000000-0000-4000-8000-00000000beef';
    const mixed = await api<SummaryResult>(
      page,
      'GET',
      `/project/dossier/summary?scopeType=SELECTED_PROJECTS&projectIds=${fixtures.inPortfolio[0].id},${stranger}`
    );
    expect(mixed.scope.selection?.requested).toBe(2);
    expect(mixed.scope.selection?.resolved, 'only the authorized id resolved').toBe(1);
    expect(mixed.items.map((item) => item.projectId)).toEqual([fixtures.inPortfolio[0].id]);

    // And the observation is recorded, so the report can quote the statuses it saw.
    writeFileSync(
      join(EVIDENCE, 'security-checks.json'),
      `${JSON.stringify(
        {
          anonymousSummary: anonymous.status(),
          forgedSummary: forged.status(),
          anonymousDocuments: documentsAnonymous.status(),
          // NOT `documentsAnonymous` — the two are separate requests, and an evidence file that recorded the
          // same variable twice would silently claim to have checked the export when it had not.
          anonymousExport: exportAnonymous.status(),
          mixedSelection: mixed.scope.selection,
          policy: 'authorized-scope: the resolvable ids are served, the rest are counted not disclosed',
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    expect(browserCrashes('I')).toEqual([]);
  });

  /**
   * J — DESKTOP AND PHONE, MEASURED IN A REAL BROWSER.
   *
   * Two viewports, each measured rather than eyeballed: the document must not scroll horizontally (the wide
   * tables scroll INSIDE their own containers), the page must be right-to-left, and the controls the
   * operator needs must still be clickable at 390px.
   */
  test('J — the workspace is usable and RTL at phone and tablet widths, with no page-level overflow', async ({
    page,
  }) => {
    observe(page, 'J');

    for (const viewport of [
      { width: 390, height: 844, label: 'phone-portrait' },
      { width: 844, height: 390, label: 'phone-landscape' },
      { width: 768, height: 1024, label: 'tablet-portrait' },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const answered = waitForSummary(page);
      await page.goto(PAGE_PATH);
      await answered;

      await expect(page.locator('main[dir="rtl"]').first(), 'the dossier renders right-to-left').toBeVisible();
      await expect(
        page.getByRole('button', { name: 'دریافت PDF پرونده' }),
        `the PDF action is reachable at ${viewport.label}`
      ).toBeVisible();
      await expect(
        page.getByRole('group', { name: 'نوع دامنه' }).getByRole('button', { name: SCOPE_BUTTON.FILTERED })
      ).toBeVisible();

      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(
        metrics.scrollWidth,
        `no page-level horizontal overflow at ${viewport.label} (${metrics.scrollWidth} > ${metrics.clientWidth})`
      ).toBeLessThanOrEqual(metrics.clientWidth + 2);

      // The scope control still WORKS at this width, not merely renders.
      const switched = waitForSummary(page);
      await chooseScope(page, 'PORTFOLIO');
      await scopeGroup(page).locator('select').first().selectOption(fixtures.portfolioId);
      expect(unwrap<SummaryResult>(await (await switched).json()).scopeSize).toBe(3);

      await shoot(page, `J-${viewport.label}`);
    }

    expect(browserCrashes('J')).toEqual([]);
    expect(consoleErrors('J')).toEqual([]);
  });
/**
   * K — R2.5.1 / AC13 — ONE SCOPE, TWO ARTEFACTS, ONE ANSWER.
   *
   * R2.3.1's test H compared the PDF with the ZIP only if the PDF happened to exist on disk, which
   * made the strongest consistency claim in the suite conditional. R2.5.1 requires it unconditionally
   * and in ONE run: both artefacts are downloaded for the SAME scope in the same test, the PDF is read
   * with pdf.js, the archive with JSZip, and the two are compared as SETS of project codes — neither
   * may be a superset of the other.
   *
   * It also closes a gap nothing had covered: the PDFs INSIDE the archive were never opened. A
   * `Project-Dossier.pdf` that is really an HTML error page would have satisfied every existing
   * assertion, because those assertions were about the manifest's declared lengths and digests — and a
   * digest of an error page is a perfectly valid digest. Each archived PDF is therefore required to
   * carry the `%PDF-` signature, to contain no `<html`, and to PARSE with pdf.js into at least one page.
   */
  test('K — the PDF and the ZIP of the same scope agree, and every PDF inside the archive is a real PDF', async ({
    page,
  }) => {
    observe(page, 'K');
    const answered = waitForSummary(page);
    await page.goto(`${PAGE_PATH}?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`);
    const body = unwrap<SummaryResult>(await (await answered).json());
    const scopeCodes = body.items.map((item) => item.code).sort();
    expect(scopeCodes, 'the portfolio resolves three projects').toHaveLength(3);

    // ---- THE PDF, DOWNLOADED FOR THIS EXACT SCOPE.
    const [pdfDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /PDF/ }).click(),
    ]);
    const pdfPath = join(DOWNLOADS, pdfDownload.suggestedFilename() || 'R251-scope.pdf');
    await pdfDownload.saveAs(pdfPath);
    expect(await pdfDownload.failure(), 'the browser must not report a failed download').toBeNull();

    const pdfBytes = readFileSync(pdfPath);
    expect(pdfBytes.subarray(0, 5).toString('latin1'), 'a real PDF signature').toBe('%PDF-');
    expect(
      pdfBytes.subarray(0, 1024).toString('latin1').includes('<html'),
      'an HTML error page must never be served as a PDF'
    ).toBe(false);

    const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as {
      getDocument: (options: Record<string, unknown>) => { promise: Promise<PdfDocument> };
    };
    const pdfDocument = await pdfjs.getDocument({
      data: new Uint8Array(pdfBytes),
      isEvalSupported: false,
      useSystemFonts: false,
    }).promise;

    let pdfText = '';
    for (let index = 1; index <= pdfDocument.numPages; index += 1) {
      const pdfPage = await pdfDocument.getPage(index);
      const content = await pdfPage.getTextContent();
      pdfText += `${content.items.map((item) => item.str).join(' ')}\n`;
    }
    writeFileSync(join(DOWNLOADS, 'R251-scope.pdf.txt'), `${pdfText}\n`, 'utf8');

    // ---- THE ZIP, FOR THE SAME SCOPE.
    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /ZIP/ }).click(),
    ]);
    const zipPath = join(DOWNLOADS, zipDownload.suggestedFilename() || 'R251-scope.zip');
    await zipDownload.saveAs(zipPath);
    expect(await zipDownload.failure(), 'the browser must not report a failed download').toBeNull();

    const zipBytes = readFileSync(zipPath);
    expect(zipBytes.subarray(0, 2).toString('latin1'), 'a real ZIP signature').toBe('PK');

    const zip = await JSZip.loadAsync(zipBytes);
    const manifestEntry = zip.file('Manifest.json');
    expect(manifestEntry, 'the package carries a Manifest.json at its root').not.toBeNull();
    const manifest = JSON.parse(await manifestEntry!.async('string')) as DossierManifest;

    // ---- THE TWO ARTEFACTS NAME THE SAME PROJECTS. NEITHER MAY BE A SUPERSET.
    expect(manifest.projects.map((project) => project.code).sort(), 'ZIP == scope').toEqual(
      scopeCodes
    );
    for (const code of scopeCodes) {
      expect(pdfText, `the PDF prints the archived project ${code}`).toContain(code);
    }
    for (const outside of [fixtures.outsider, fixtures.programOnly, fixtures.standalone]) {
      expect(
        pdfText,
        `${outside.code} is outside this portfolio and must not be printed`
      ).not.toContain(outside.code);
    }

    // ---- EVERY PDF IN THE ARCHIVE IS A PDF, AND PARSES.
    const archivedPdfs = manifest.files.filter((file) => file.path.toLowerCase().endsWith('.pdf'));
    expect(
      archivedPdfs.length,
      'the executive summary plus one dossier per project'
    ).toBeGreaterThanOrEqual(1 + manifest.projects.length);

    const parsed: Array<{ path: string; bytes: number; pages: number }> = [];
    for (const file of archivedPdfs) {
      const entry = zip.file(file.path);
      expect(entry, `${file.path} is present in the archive`).not.toBeNull();
      const bytes = await entry!.async('nodebuffer');
      expect(bytes.subarray(0, 5).toString('latin1'), `${file.path} is a real PDF`).toBe('%PDF-');
      expect(
        bytes.subarray(0, 1024).toString('latin1').includes('<html'),
        `${file.path} is not an HTML error page`
      ).toBe(false);

      const inner = await pdfjs.getDocument({
        data: new Uint8Array(bytes),
        isEvalSupported: false,
        useSystemFonts: false,
      }).promise;
      expect(inner.numPages, `${file.path} has at least one page`).toBeGreaterThan(0);
      parsed.push({ path: file.path, bytes: bytes.length, pages: inner.numPages });
    }

    writeFileSync(
      join(EVIDENCE, 'cross-format-consistency.json'),
      `${JSON.stringify(
        {
          scopeType: 'PORTFOLIO',
          portfolioId: fixtures.portfolioId,
          scopeCodes,
          pdf: {
            path: pdfPath,
            bytes: pdfBytes.length,
            pages: pdfDocument.numPages,
            sha256: createHash('sha256').update(pdfBytes).digest('hex'),
          },
          zip: {
            path: zipPath,
            bytes: zipBytes.length,
            entries: Object.keys(zip.files),
            filesVerified: manifest.files.length,
            sha256: createHash('sha256').update(zipBytes).digest('hex'),
          },
          archivedPdfs: parsed,
          agreement: 'manifest.projects == summary.items, and every archived PDF parses',
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    await shoot(page, 'K-cross-format');
    expect(browserCrashes('K')).toEqual([]);
  });

  /**
   * L — R2.5.1 / AC14 — A DOWNLOAD WITHOUT A SESSION PRODUCES NO FILE.
   *
   * Test I proved the routes answer 401 to an anonymous caller. That is a statement about the API.
   * This is the statement the acceptance actually needs: *a browser that has lost its session cannot
   * obtain the artefact.* The page's token is removed with `localStorage.removeItem` — exactly what a
   * sign-out or an expired session does to the client — and the export action is then clicked. No
   * download event may fire.
   *
   * Deliberately NOT a mocked 401: nothing is intercepted, the request really leaves the browser and
   * the API really refuses it.
   */
  test('L — a download without a session produces no file', async ({ page }) => {
    observe(page, 'L');
    await openDossier(page);

    // The route's own guard, proven with no credential at all.
    const anonymous = await page.request.get(
      `${API_URL}/project/dossier/export.zip?scopeType=PORTFOLIO&portfolioId=${fixtures.portfolioId}`
    );
    expect(anonymous.status(), 'the ZIP export route refuses an anonymous caller').toBe(401);
    expect(
      (await anonymous.text()).slice(0, 1024).includes('<html'),
      'a refusal is JSON, never an HTML login page'
    ).toBe(false);

    // ...and the BROWSER can no longer obtain the file once its session is gone.
    await page.evaluate((key) => window.localStorage.removeItem(key), ACCESS_TOKEN_KEY);

    const download = await Promise.all([
      page.waitForEvent('download', { timeout: 8_000 }).catch(() => null),
      page.getByRole('button', { name: /ZIP/ }).click(),
    ]).then(([event]) => event);

    expect(download, 'a download without a session must not produce a file').toBeNull();

    writeFileSync(
      join(EVIDENCE, 'download-authorization.json'),
      `${JSON.stringify(
        {
          anonymousExportStatus: anonymous.status(),
          browserDownloadAfterTokenRemoval: download === null ? 'NONE' : 'PRODUCED',
          note: 'the token was removed with localStorage.removeItem, on the product’s own key',
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    expect(browserCrashes('L')).toEqual([]);
  });

  /**
   * M — R2.5.1 / §4.7 — A REFUSED OR FAILING EXPORT IS NEVER A FILE.
   *
   * The download contract has a failure half that nothing had asserted: when the API refuses an
   * export, the response must be a JSON error with a non-document content type, so that a client (or
   * a browser) can never save an error page as `dossier.pdf` / `dossier.zip`. That is exactly the
   * shape that turns a 400 into a corrupt artefact on an operator's disk.
   *
   * The refusal is provoked with scopes the API genuinely rejects, not by intercepting anything.
   */
  test('M — a refused export is a JSON error and never a document', async ({ page }) => {
    observe(page, 'M');
    await openDossier(page);

    const cases = [
      { label: 'unknown scope type (pdf)', path: '/project/dossier/export.pdf?scopeType=NONSENSE' },
      { label: 'unknown scope type (zip)', path: '/project/dossier/export.zip?scopeType=NONSENSE' },
      {
        label: 'a container id this tenant does not own',
        path: '/project/dossier/export.zip?scopeType=PORTFOLIO&portfolioId=00000000-0000-4000-8000-0000000000ff',
      },
    ];

    const observed: Array<{
      label: string;
      status: number;
      contentType: string;
      disposition: string | null;
      code: string | null;
      looksLikeDocument: boolean;
    }> = [];

    for (const item of cases) {
      const token = await accessToken(page);
      const response = await fetch(`${API_URL}${item.path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = await response.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = null;
      }

      const record = {
        label: item.label,
        status: response.status,
        contentType: response.headers.get('content-type') ?? '',
        disposition: response.headers.get('content-disposition'),
        code: errorCode(parsed),
        looksLikeDocument: body.slice(0, 5).includes('%PDF-') || body.slice(0, 2) === 'PK',
      };
      observed.push(record);

      expect(record.status, `${item.label} is refused`).toBeGreaterThanOrEqual(400);
      expect(record.status, `${item.label} is a client refusal, not a server fault`).toBeLessThan(
        500
      );
      expect(
        record.looksLikeDocument,
        `${item.label} must not answer with a PDF or a ZIP body`
      ).toBe(false);
      expect(record.contentType, `${item.label} must not be a PDF`).not.toContain('application/pdf');
      expect(record.contentType, `${item.label} must not be a zip`).not.toContain('application/zip');
      expect(record.disposition, `${item.label} must not offer a filename to save`).toBeNull();
    }

    writeFileSync(
      join(EVIDENCE, 'export-failure-contract.json'),
      `${JSON.stringify({ cases: observed }, null, 2)}\n`,
      'utf8'
    );

    expect(browserCrashes('M')).toEqual([]);
  });

  /**
   * N — R2.5.1 / AC17 — THE HARNESS REFUSES ANY TARGET THAT IS NOT THE APPROVED PAIR.
   *
   * The suite's value depends entirely on this. A browser acceptance that can be pointed at
   * production — or at the standing dev server — reports on code nobody deployed. `assertLabTargets`
   * is the guard, and until R2.5.1 its refusals had never been executed, because it read module
   * constants and a test cannot re-evaluate a constant. It now takes the two URLs as optional
   * arguments defaulting to exactly those constants, so the refusals are provable here without
   * changing a single existing call site.
   */
  test('N — the harness refuses any target that is not the approved runtime pair', async () => {
    // The pair this very run used must pass, or every other test in this suite is meaningless.
    expect(() => assertLabTargets()).not.toThrow();
    expect(() => assertLabTargets(WEB_URL, API_URL)).not.toThrow();

    // A remote host — the production shape — is refused before the port is even considered.
    expect(() => assertLabTargets('https://aria.example.com', API_URL)).toThrow(
      /not the loopback lab/
    );
    expect(() => assertLabTargets(WEB_URL, 'https://api.example.com/api/v1')).toThrow(
      /not the loopback lab/
    );

    // A LOOPBACK HOST ON THE WRONG PORT IS ALSO REFUSED: the accepted set is a PAIR, so "a browser
    // driving the H4 build while reading another API" cannot happen by accident.
    expect(() => assertLabTargets(WEB_URL, 'http://127.0.0.1:13001/api/v1')).toThrow(
      /not an accepted runtime pair/
    );
    expect(() => assertLabTargets('http://127.0.0.1:13000', API_URL)).toThrow(
      /not an accepted runtime pair/
    );

    writeFileSync(
      join(EVIDENCE, 'target-guard.json'),
      `${JSON.stringify(
        {
          acceptedPair: { web: WEB_URL, api: API_URL },
          refused: [
            'https://aria.example.com + the approved API',
            'the approved web origin + https://api.example.com/api/v1',
            'the approved web origin + http://127.0.0.1:13001/api/v1',
            'http://127.0.0.1:13000 (the standing dev server) + the approved API',
          ],
          rule: 'loopback only, and only an accepted web->api pair',
        },
        null,
        2
      )}\n`,
      'utf8'
    );
  });
});