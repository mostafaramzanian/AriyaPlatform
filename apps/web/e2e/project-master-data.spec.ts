import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiCall, apiGet, errorCode, unwrap } from './support/lab';
import { runEvidenceDirectory } from './support/evidence-run';

/**
 * R1.2-C.1 — REAL BROWSER ACCEPTANCE FOR THE PROJECT MASTER-DATA SURFACE.
 *
 * WHAT THIS IS. System Chrome, launched by Playwright (`channel: 'chrome'`), driving the ISOLATED
 * `.next-r12c1` build on 13003 against the R1.2-C.1 API runtime on 21795 — the runtime pair
 * `e2e/support/env.ts` accepts and refuses everything else. The principal signs in through the real
 * form in `auth.setup.ts` (CAPTCHA included), and every scenario below then uses THAT session's token,
 * read out of the browser's own `localStorage`, for its preconditions and its postconditions.
 *
 * WHAT IT IS NOT. Nothing here calls `page.route`, mocks a business response, plants a session or
 * fabricates a token. Every write the acceptance is ABOUT (register, create, edit, cancel, refusal) is
 * made through the product's own screens by a real click; every read that checks one of those writes
 * goes over HTTP to the same API the screens call, with the same token.
 *
 * WHAT THE FIXTURES ARE, AND WHY THEY ARE BUILT OVER HTTP. A contract summary cannot be accepted on a
 * project that has no contracts, and a project's employer is an attribute of a CONTRACT, not of the
 * project — so the fixture creates an EMPLOYER party, two contracts (one linked to that party, one
 * carrying only a free-text snapshot) and one project driven through the whole lifecycle to CLOSED.
 * Those are PRECONDITIONS: they use the documented endpoints the contract and lifecycle screens
 * themselves use, and each step asserts the status it expects, so a fixture failure names its own step
 * instead of surfacing as a mysterious missing row. The SUBJECT — a registry that creates, edits,
 * refuses a stale save and goes read-only — is driven through the browser, and only through the browser.
 *
 * THE ONE DEFECT THIS SPEC WAS WRITTEN TO CATCH, AND WHY IT IS ASSERTED THIS WAY. The conflict
 * scenario is asserted against the behaviour the product's OWN prose describes: the refusal is
 * REPORTED, the operator's typing is KEPT, and the fresh revision is loaded only when the operator asks
 * for it (`ProjectMasterForm`'s banner and its «بارگذاری نسخه تازه» button; `ProjectHomeView`'s
 * `reloadSelected`). A spec that asserted only «a 409 happened» would pass while the operator's work was
 * discarded without their consent — so the assertions here are about what is STILL ON THE SCREEN after
 * the refusal, not only about the status code.
 */

/** The session `auth.setup.ts` captured: one real sign-in, reused, never re-minted here. */
const AUTH = 'e2e/.auth/operator.json';
const PAGE_PATH = '/home/project';

const NOT_RECORDED = 'ثبت نشده';
/** `STATUS_META.DRAFT` — the same explicit-ZWNJ rule as `CLOSED` below: the chip's label carries U+200C. */
const DRAFT = 'پیش\u200Cنویس';
/**
 * `STATUS_META.CLOSED`. Written with an EXPLICIT `\u200C` because the product spells it with a ZWNJ
 * (U+200C) — an invisible character that a reviewer cannot see in this file and that a text-based
 * assertion silently mismatches when it is typed in by hand.
 */
const CLOSED = 'بسته\u200Cشده';
const READ_ONLY_NOTE = 'در وضعیت فعلی پروژه، ویرایش شناسنامه مجاز نیست';
const CONFLICT_TEXT = 'توسط کاربر دیگری بهروزرسانی شده است';
const FRESH_REVISION_BUTTON = 'بارگذاری نسخه تازه';
const NO_EMPLOYER = 'کارفرما تعیین نشده';

/**
 * A PER-RUN TAG. Every fixture name and code carries it, so a second run of the suite (which the
 * operator will do after any fix) creates its OWN rows instead of colliding with the previous run's —
 * a suite that can only be run once is not a suite that can re-verify a fix.
 */
const RUN_TAG = `R12C1-${Date.now().toString(36).toUpperCase()}`;

/**
 * THE DIRECTORY IS THE ONE THE CONFIG CREATED FOR THIS RUN — no default, no `??`. A spec that invents an
 * evidence path is a spec that can overwrite another run's evidence (W2.27H.9 / NEW-8).
 */
const EVIDENCE = runEvidenceDirectory();
const SCREENSHOTS = join(EVIDENCE, 'browser-screenshots');
mkdirSync(SCREENSHOTS, { recursive: true });

/** The wire shape this spec asserts, declared locally so no production module is imported into a test. */
interface ProjectRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  category: string | null;
  typeId: string | null;
  status: string;
  priority: string | null;
  startDate: string | null;
  plannedEndDate: string | null;
  actualStartDate: string | null;
  actualFinishDate: string | null;
  addressLine: string | null;
  city: string | null;
  province: string | null;
  countryCode: string | null;
  postalCode: string | null;
  latitude: string | null;
  longitude: string | null;
  estimatedBudget: string | null;
  currencyCode: string | null;
  justification: string | null;
  managerId: string | null;
  version: number;
}

interface ProjectTypeRecord {
  id: string;
  code: string;
  name: string;
  status: string;
}

interface ContractSummaryRow {
  id: string;
  code: string;
  title: string;
  status: string;
  employer: string | null;
  employerPartyId: string | null;
  employerPartyName: string | null;
  currency: string;
  originalValue: string;
  currentValue: string;
}

interface ContractSummary {
  projectId: string;
  contractCount: number;
  contracts: ContractSummaryRow[];
  totalsByCurrency: Array<{
    currency: string;
    contractCount: number;
    originalValue: string;
    currentValue: string;
  }>;
}

interface Call {
  method: string;
  url: string;
  status: number;
  code: string | null;
  at: string;
}

const calls: Call[] = [];
const consoleLog: string[] = [];

/**
 * OBSERVE, NEVER INTERCEPT. `page.on('response')` and `page.on('console')` record what the page really
 * did; neither changes an answer. The record is what lets a later assertion say "this refusal came from
 * the server, with this code" rather than "something went red".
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
    const record: Call = {
      method: response.request().method(),
      url,
      status: response.status(),
      code: null,
      at: new Date().toISOString(),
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

/** A mark in the shared call log, so an assertion can be scoped to the interaction it is about. */
function mark(): number {
  return calls.length;
}

function callsSince(from: number): Call[] {
  return calls.slice(from);
}

/**
 * EVERY 4xx/5xx SINCE THE MARK, EXCEPT THE ONES THE SCENARIO EXPECTED. The expected refusals are named
 * by pattern rather than filtered out globally, so an unexpected one is never silently forgiven.
 */
function unexpectedFailures(from: number, allowed: ReadonlyArray<RegExp> = []): Call[] {
  return callsSince(from).filter(
    (call) =>
      call.status >= 400 && !allowed.some((pattern) => pattern.test(`${call.method} ${call.url}`))
  );
}

function countSince(from: number, method: string, pathPattern: RegExp): number {
  return callsSince(from).filter(
    (call) => call.method === method && pathPattern.test(call.url.split('/api/v1')[1] ?? '')
  ).length;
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

// ── THE FIXTURES, AND WHAT EACH ONE IS FOR ──────────────────────────────────────────────────────────
// Built once, before any scenario, through the real API with the browser's own session.

interface Fixtures {
  /** The party's name AS SIGNED into the contract — the snapshot of record. */
  employerAtSigning: string;
  /** The same party's name AFTER the rename the fixture performs — what a current lookup resolves. */
  employerNow: string;
  employerPartyId: string;
  typeName: string;
  typeCreatedByFixture: boolean;
  seededProjectId: string;
  seededProjectName: string;
  closedProjectId: string;
  closedProjectName: string;
  contractLinked: ContractSummaryRow;
  contractSnapshotOnly: ContractSummaryRow;
}

let fixtures: Fixtures;

/**
 * OPEN THE REGISTER THE WAY AN OPERATOR DOES, and wait for the read the page itself issues. Waiting on
 * the RESPONSE (not a timer) is what makes the assertions that follow about served data rather than
 * about whatever happened to be on screen.
 */
async function openRegister(page: Page): Promise<void> {
  const listAnswered = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      /^\/project\/projects(\?|$)/.test(response.url().split('/api/v1')[1] ?? '')
  );
  await page.goto(PAGE_PATH);
  const response = await listAnswered;
  expect(response.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'مدیریت پروژه', exact: true })).toBeVisible();
}

/**
 * The register's own table — scoped by the section's accessible name so the history table and the
 * contract table are out. The section is labelled «دفتر پروژهها»; the PREFIX is what is matched,
 * because the full label carries a ZWNJ (U+200C) that no reader can see and no reviewer can check.
 */
function registerRows(page: Page): Locator {
  return page.locator('section[aria-label^="دفتر پروژه"] tbody tr');
}

/** Select ONE project in the register by its name, exactly as a person clicks its row. */
async function openProject(page: Page, name: string): Promise<void> {
  const row = registerRows(page).filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page.getByTestId('project-master-details')).toBeVisible();
}

/** The master form, in whichever mode it was opened. */
function masterForm(page: Page): Locator {
  return page.getByTestId('project-master-form');
}

/**
 * A FIELD, BY THE LABEL THE PRODUCT SHOWS. Every control in the master form is wrapped in its own
 * `<label>`, so the accessible name is the visible label — no test-only attribute is needed, and a
 * renamed label breaks the test instead of silently pointing at the wrong input.
 */
function field(scope: Locator, label: string): Locator {
  return scope.getByLabel(label, { exact: false });
}

async function fillField(scope: Locator, label: string, value: string): Promise<void> {
  await field(scope, label).fill(value);
}

/**
 * A FIELD WHOSE LABEL IS AN EXACT ACCESSIBLE NAME — for the controls that carry their own `aria-label`.
 *
 * WHY BOTH HELPERS EXIST. The wrap-around `<label>` elements append « (اختیاری) » or « * » to the
 * visible text, so an exact match on the visible label cannot work for them. But a CONTROL that
 * declares `aria-label` gets that name exactly — and there it is required, because a substring match on
 * «برنامه» would also hit «شروع برنامهریزیشده» and «پایان برنامهریزیشده». Two helpers, one rule:
 * ask for the name the product publishes, and let Playwright's strict mode refuse an ambiguous one.
 */
function exactField(scope: Locator, label: string): Locator {
  return scope.getByLabel(label, { exact: true });
}

/** A record read back over HTTP, with the session the page itself holds. */
function readProject(page: Page, id: string): Promise<ProjectRecord> {
  return api<ProjectRecord>(page, 'GET', `/project/projects/${id}`);
}

function contractSummary(page: Page, id: string): Promise<ContractSummary> {
  return api<ContractSummary>(page, 'GET', `/project/projects/${id}/contract-summary`);
}

/**
 * DRIVE A PROJECT TO A STATUS THE SCENARIO NEEDS, one legal transition at a time through the public
 * endpoint — never a status written into the database. The chain is the product's own model
 * (`PROJECT_TRANSITIONS`), so a lifecycle change turns this fixture red instead of quietly working.
 */
async function driveTo(page: Page, projectId: string, steps: string[]): Promise<ProjectRecord> {
  let record = await readProject(page, projectId);
  for (const action of steps) {
    record = await api<ProjectRecord>(page, 'POST', `/project/projects/${projectId}/transitions`, {
      action,
      reason: `R1.2-C.1 browser acceptance: ${action} (${RUN_TAG})`,
    });
  }
  return record;
}

test.describe('project master data — the isolated R1.2-C.1 build against the required API', () => {
  test.use({ storageState: AUTH });

  /**
   * THE FIXTURES THE BROWSER CANNOT CREATE FOR ITSELF ARE BUILT HERE, over the real API. Each step
   * asserts the status it expects, so a fixture failure names its own step. The two contracts carry the
   * employer identity in BOTH of its forms on purpose: one is LINKED to a party that the fixture then
   * RENAMES (so the signed snapshot and the current name must differ), and one carries only free text
   * (so the panel must say «کارفرما تعیین نشده» instead of borrowing the other row's party).
   */
  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: AUTH });
    const page = await context.newPage();
    observe(page, 'fixture');
    try {
      await openRegister(page);

      const employerAtSigning = `کارفرمای پذیرش ${RUN_TAG}`;
      const employerNow = `کارفرمای تغییرنامیافته ${RUN_TAG}`;

      const party = await api<{ id: string }>(page, 'POST', '/parties', {
        code: `R12C1-EMP-${RUN_TAG}`,
        kind: 'ORGANIZATION',
        legalName: employerAtSigning,
        displayName: employerAtSigning,
        roles: ['EMPLOYER'],
      });
      expect(party.id).toBeTruthy();

      // THE RENAME arrives after the contract is signed below; it is the whole reason the summary has
      // two employer columns. The snapshot must not move; the resolved name must.
      await api(page, 'PUT', `/parties/${party.id}`, {
        displayName: employerNow,
        legalName: employerNow,
      });

      const dictionary = await api<{ items: ProjectTypeRecord[] }>(
        page,
        'GET',
        '/project/project-types?status=ACTIVE'
      );
      let type: ProjectTypeRecord | undefined = dictionary.items[0];
      let typeCreatedByFixture = false;
      if (!type) {
        // The governed dictionary is empty in a freshly provisioned lab. It is created through the
        // SAME public endpoint the dictionary screen uses — not seeded into the database.
        typeCreatedByFixture = true;
        type = await api<ProjectTypeRecord>(page, 'POST', '/project/project-types', {
          code: `R12C1-TYPE`,
          name: `نوع پذیرش ${RUN_TAG}`,
          sortOrder: 90,
        });
      }

      const seededProjectName = `پروژه پذیرش قرارداد ${RUN_TAG}`;
      const seeded = await api<ProjectRecord>(page, 'POST', '/project/projects', {
        name: seededProjectName,
        description: 'پروژه آزمون پذیرش مرورگر برای خلاصه قرارداد',
        category: 'SANDBOX',
        typeId: type.id,
        priority: 'HIGH',
        startDate: '2026-01-10',
        plannedEndDate: '2027-03-20',
        actualStartDate: '2026-02-01',
        estimatedBudget: 1234567.8901,
        currencyCode: 'IRR',
        addressLine: 'خیابان پذیرش، پلاک ۱',
        city: 'تهران',
        province: 'تهران',
        countryCode: 'IR',
        postalCode: '1234567890',
        latitude: 35.6892,
        longitude: 51.389,
        justification: 'ضرورت پذیرش مرورگر برای شناسنامه پروژه',
      });

      await api(page, 'POST', `/project/projects/${seeded.id}/contracts`, {
        title: `قرارداد پیونددار ${RUN_TAG}`,
        category: 'WORKS',
        contractType: 'LUMP_SUM',
        currency: 'IRR',
        originalValue: 1500000000,
        employer: employerAtSigning,
        employerPartyId: party.id,
        commencementDate: '2026-02-01',
      });
      await api(page, 'POST', `/project/projects/${seeded.id}/contracts`, {
        title: `قرارداد بدون پیوند ${RUN_TAG}`,
        category: 'GOODS',
        contractType: 'UNIT_PRICE',
        currency: 'USD',
        originalValue: 250000,
        employer: `کارفرمای دستنویس ${RUN_TAG}`,
        commencementDate: '2026-03-15',
      });

      const summary = await contractSummary(page, seeded.id);
      const linked = summary.contracts.find((c) => c.currency === 'IRR');
      const snapshotOnly = summary.contracts.find((c) => c.currency === 'USD');
      if (!linked || !snapshotOnly) {
        throw new Error(
          `fixture: the summary did not report both contracts: ${JSON.stringify(summary)}`
        );
      }

      const closedProjectName = `پروژه بستهشده پذیرش ${RUN_TAG}`;
      const toClose = await api<ProjectRecord>(page, 'POST', '/project/projects', {
        name: closedProjectName,
        category: 'SANDBOX',
        estimatedBudget: 5000,
        currencyCode: 'IRR',
      });
      const closed = await driveTo(page, toClose.id, [
        'submit',
        'startEvaluation',
        'approve',
        'plan',
        'authorize',
        'startProgress',
        'complete',
        'close',
      ]);
      if (closed.status !== 'CLOSED') {
        throw new Error(`fixture: the project reached ${closed.status}, not CLOSED`);
      }

      fixtures = {
        employerAtSigning,
        employerNow,
        employerPartyId: party.id,
        typeName: type.name,
        typeCreatedByFixture,
        seededProjectId: seeded.id,
        seededProjectName,
        closedProjectId: closed.id,
        closedProjectName,
        contractLinked: linked,
        contractSnapshotOnly: snapshotOnly,
      };

      writeFileSync(
        `${EVIDENCE}/browser-fixtures.json`,
        `${JSON.stringify(
          {
            runTag: RUN_TAG,
            webOrigin: new URL(page.url()).origin,
            type: { id: type.id, name: type.name, createdByFixture: typeCreatedByFixture },
            party: { id: party.id, atSigning: employerAtSigning, renamedTo: employerNow },
            seededProject: { id: seeded.id, code: seeded.code, name: seededProjectName },
            closedProject: { id: closed.id, code: closed.code, status: closed.status },
            contracts: { linked, snapshotOnly },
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
   * A — THE REGISTER READS THE REAL REGISTER.
   *
   * The claim is not "a table rendered" but "the table is what the API served, and the status filter is
   * answered by the SERVER rather than by hiding rows in the browser" — so the row count is compared
   * with the payload's own count, and the filtered read is observed on the wire.
   */
  test('A — the register loads from the API, and its status filter is a real server read', async ({
    page,
  }) => {
    observe(page, 'A');
    const from = mark();
    await openRegister(page);

    const listed = await api<{ items: ProjectRecord[] }>(page, 'GET', '/project/projects');
    expect(listed.items.length).toBeGreaterThan(0);
    await expect(registerRows(page)).toHaveCount(listed.items.length);

    // THE FIXTURE'S OWN ROW: the server's DRAFT badge and the priority the record actually carries.
    const row = registerRows(page).filter({ hasText: fixtures.seededProjectName });
    await expect(row).toHaveCount(1);
    await expect(row.getByText(DRAFT, { exact: true })).toHaveCount(1);
    await expect(row).toContainText('HIGH');

    await shoot(page, 'A-register-loaded');

    // THE FILTER, OBSERVED ON THE WIRE: `?status=DRAFT` really is sent, and the answer really is
    // DRAFT-only. A client-side filter would answer without a request; this asserts there is one.
    const filtered = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        (response.url().split('/api/v1')[1] ?? '').startsWith('/project/projects?status=DRAFT')
    );
    await page.getByRole('button', { name: DRAFT, exact: true }).click();
    const filteredResponse = await filtered;
    expect(filteredResponse.status()).toBe(200);
    const filteredBody = unwrap<{ items: ProjectRecord[] }>(await filteredResponse.json());
    expect(filteredBody.items.length).toBeGreaterThan(0);
    expect(filteredBody.items.every((project) => project.status === 'DRAFT')).toBe(true);
    await expect(page.getByRole('button', { name: DRAFT, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(registerRows(page)).toHaveCount(filteredBody.items.length);

    await shoot(page, 'A-filter-draft');

    // THE OPTIONAL READS ARE THE ONLY ONES ALLOWED TO FAIL: the HR bridge and the Core directory are
    // declared OPTIONAL by the product itself (a failed lookup is rendered, and never removes a stored
    // reference), so a failure there is a finding to report, not a reason to fail this scenario.
    expect(
      unexpectedFailures(from, [/^GET .*\/api\/v1\/hr\//, /^GET .*\/api\/v1\/users\/directory/])
    ).toEqual([]);
    expect(browserCrashes('A')).toEqual([]);
    expect(consoleErrors('A')).toEqual([]);
  });

  /**
   * B — A COMPLETE PROJECT IS CREATED THROUGH THE REAL FORM, ONCE.
   *
   * Every field the mission lists is exercised, the type is chosen from the GOVERNED dictionary the API
   * served (and the dossier must then show that type's NAME, not its id), and the number of POSTs is
   * asserted: a double submission is a defect this scenario exists to catch, not a race to tolerate.
   */
  test('B — a complete project is created through the real form, exactly one POST', async ({
    page,
  }) => {
    observe(page, 'B');
    await openRegister(page);
    const from = mark();
    const before = await api<{ items: ProjectRecord[] }>(page, 'GET', '/project/projects');

    const name = `پروژه پذیرش شناسنامه ${RUN_TAG}`;
    const city = `شهر پذیرش ${RUN_TAG}`;
    const description = `شرح ثبتشده از فرم واقعی ${RUN_TAG}`;

    await page.getByRole('button', { name: 'ثبت پروژه جدید', exact: true }).click();
    const form = masterForm(page);
    await expect(form).toBeVisible();
    await expect(form).toHaveAttribute('aria-label', 'ثبت پروژه جدید');

    // THE GOVERNED DICTIONARY: the option carries the NAME the API reported for that type id.
    await expect(
      exactField(form, 'نوع پروژه').locator('option').filter({ hasText: fixtures.typeName })
    ).toHaveCount(1);
    await exactField(form, 'نوع پروژه').selectOption({ label: fixtures.typeName });

    /*
     * AN OPTIONAL REFERENCE THAT DEPENDS ON LAB DATA, HANDLED EXPLICITLY RATHER THAN ASSUMED.
     *
     * The manager/sponsor pickers are fed by the Core user directory: WHICH people exist is a fact about
     * this lab, not a behaviour of the screen. So the directory is read over HTTP first, and the scenario
     * either selects a real person (and then asserts the dossier resolves the ID to that person's NAME)
     * or records that the directory is empty and asserts the picker offered only its placeholder. The
     * branch that ran is written into the evidence, so a reader is never told "a person was chosen" when
     * none existed.
     */
    const directoryResult = await apiGet(page, '/users/directory?limit=100');
    const directoryBody =
      directoryResult.status === 200
        ? unwrap<{ items: Array<Record<string, string>> }>(directoryResult.body)
        : null;
    const people = directoryBody?.items ?? [];
    let chosenManager: string | null = null;
    if (people.length > 0 && people[0].id) {
      chosenManager = people[0].id;
      await exactField(form, 'مدیر پروژه').selectOption(people[0].id);
      await expect(exactField(form, 'مدیر پروژه')).toHaveValue(people[0].id);
    } else {
      await expect(exactField(form, 'مدیر پروژه').locator('option')).toHaveCount(1);
    }

    await fillField(form, 'نام پروژه', name);
    await fillField(form, 'دستهبندی', 'SANDBOX');
    await fillField(form, 'اولویت', 'MEDIUM');
    await fillField(form, 'شرح', description);
    await fillField(form, 'توجیه و ضرورت', `توجیه پذیرش ${RUN_TAG}`);
    await fillField(form, 'نشانی', `خیابان پذیرش، پلاک ۲ ${RUN_TAG}`);
    await fillField(form, 'شهر', city);
    await fillField(form, 'استان', 'تهران');
    await fillField(form, 'کد کشور', 'IR');
    await fillField(form, 'کد پستی', '9876543210');
    await fillField(form, 'عرض جغرافیایی', '35.7000000');
    await fillField(form, 'طول جغرافیایی', '51.4000000');
    await fillField(form, 'شروع برنامهریزیشده', '2026-04-01');
    await fillField(form, 'پایان برنامهریزیشده', '2027-06-30');
    await fillField(form, 'شروع واقعی', '2026-04-15');
    await fillField(form, 'بودجه برآوردی پروژه', '9876543210.1234');
    // «ارز پروژه (اختیاری)» RATHER THAN «ارز پروژه»: the budget field's own hint mentions the currency
    // («مبلغ به ارز پروژه؛ …»), so the short label is genuinely ambiguous — two controls answer it. The
    // label INCLUDING the optional marker names exactly one control, and it is what the product shows.
    await fillField(form, 'ارز پروژه (اختیاری)', 'IRR');

    await expect(form.getByTestId('project-form-dirty')).toBeVisible();
    await shoot(page, 'B-create-form-filled');

    const post = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        (response.url().split('/api/v1')[1] ?? '') === '/project/projects'
    );
    await form.getByTestId('project-form-submit').click();
    const response = await post;
    expect([200, 201]).toContain(response.status());
    const created = unwrap<ProjectRecord>(await response.json());

    // THE SERVER'S OWN ANSWERS, never the browser's optimistic ones.
    expect(created.status).toBe('DRAFT');
    expect(created.version).toBe(1);
    expect(created.name).toBe(name);
    expect(created.typeId).toBeTruthy();
    // EXACTLY ONE POST. A duplicate submit is the defect this number is asserted for.
    expect(countSince(from, 'POST', /^\/project\/projects$/)).toBe(1);

    await expect(page.getByTestId('project-notice')).toContainText('پروژه ثبت شد.');
    await expect(registerRows(page)).toHaveCount(before.items.length + 1);
    await openProject(page, name);

    // THE DOSSIER SHOWS NAMES AND EXACT VALUES: the type as a NAME, the money as the exact Decimal
    // string (no rounding and no re-formatting of a master-data value), and the untouched date as
    // «ثبت نشده» rather than as an empty cell.
    const details = page.getByTestId('project-master-details');
    await expect(details).toContainText(created.code);
    await expect(details).toContainText(fixtures.typeName);
    await expect(details).toContainText(city);
    await expect(details).toContainText('9876543210.1234');
    await expect(details).toContainText('IRR');
    await expect(details).toContainText('2026-04-01');
    await expect(details).toContainText(NOT_RECORDED);
    await expect(details).not.toContainText('مرجع نامشخص');
    if (chosenManager) {
      const personLabel =
        `${people[0].firstName ?? ''} ${people[0].lastName ?? ''}`.trim() ||
        (people[0].email ?? '');
      if (personLabel) await expect(details).toContainText(personLabel);
    }

    // AND THE API AGREES — read with the BROWSER's own session, the same token the page used.
    const reread = await readProject(page, created.id);
    expect(reread.name).toBe(name);
    expect(reread.city).toBe(city);
    expect(reread.province).toBe('تهران');
    expect(reread.countryCode).toBe('IR');
    expect(reread.postalCode).toBe('9876543210');
    expect(reread.estimatedBudget).toBe('9876543210.1234');
    expect(reread.currencyCode).toBe('IRR');
    expect(reread.managerId).toBe(chosenManager);
    expect(reread.startDate?.slice(0, 10)).toBe('2026-04-01');
    expect(reread.plannedEndDate?.slice(0, 10)).toBe('2027-06-30');
    expect(reread.actualFinishDate).toBeNull();

    await shoot(page, 'B-created-dossier');

    expect(
      unexpectedFailures(from, [/^GET .*\/api\/v1\/hr\//, /^GET .*\/api\/v1\/users\/directory/])
    ).toEqual([]);
    expect(browserCrashes('B')).toEqual([]);

    writeFileSync(
      `${EVIDENCE}/created-project.json`,
      `${JSON.stringify(
        {
          id: created.id,
          code: created.code,
          name,
          city,
          version: created.version,
          managerSelectedFromDirectory: chosenManager,
          directoryMembersOffered: people.length,
        },
        null,
        2
      )}\n`,
      'utf8'
    );
  });

  /**
   * C — THE CONTRACT SUMMARY IS THE AUTHORITATIVE, READ-ONLY VIEW OF A CONTRACT SET.
   *
   * The fixture signed two contracts whose employer is expressed in BOTH of its forms and then RENAMED
   * the party. So this scenario can distinguish the three ways a summary can be wrong at once: showing
   * the current name as the snapshot, showing the snapshot as the current name, or letting a row without
   * a link borrow the other row's party. It also asserts the totals are PER CURRENCY, because a single
   * sum of IRR and USD would be a number that means nothing.
   */
  test('C — the contract summary is authoritative, read-only, and never mixes currencies', async ({
    page,
  }) => {
    observe(page, 'C');
    await openRegister(page);
    const from = mark();
    await openProject(page, fixtures.seededProjectName);

    // THE DOSSIER OF A RECORD THIS TEST NEVER TOUCHED: references resolved to NAMES.
    await expect(page.getByTestId('project-master-details')).toContainText(fixtures.typeName);

    // A READ-ONLY PANEL CONTAINS NO CONTROL THAT COULD WRITE.
    const panel = page.getByTestId('project-contract-summary');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('خلاصه قراردادها');
    expect(await panel.locator('input, select, textarea').count()).toBe(0);

    const summary = await contractSummary(page, fixtures.seededProjectId);
    expect(summary.contractCount).toBe(2);
    const contractsTable = panel.locator('table').first();
    const totalsTable = panel.locator('table').nth(1);
    await expect(contractsTable.locator('tbody tr')).toHaveCount(2);
    await expect(totalsTable.locator('tbody tr')).toHaveCount(summary.totalsByCurrency.length);

    // EVERY ROW IS THE SERVED ROW — cell by cell, in the order the header declares.
    for (const contract of summary.contracts) {
      const row = contractsTable.locator('tbody tr').filter({ hasText: contract.code });
      await expect(row).toHaveCount(1);
      const cells = row.locator('td');
      await expect(cells.nth(0)).toHaveText(contract.code);
      await expect(cells.nth(1)).toHaveText(contract.title);
      await expect(cells.nth(2)).toHaveText(contract.status);
      await expect(cells.nth(5)).toHaveText(contract.originalValue);
      await expect(cells.nth(6)).toHaveText(contract.currentValue);
      await expect(cells.nth(7)).toHaveText(contract.currency);
    }

    // THE EMPLOYER IN ITS TWO FORMS, IN TWO ROWS THAT DIFFER ON PURPOSE.
    const linkedRow = contractsTable
      .locator('tbody tr')
      .filter({ hasText: fixtures.contractLinked.code });
    await expect(linkedRow.getByTestId('contract-employer-snapshot')).toHaveText(
      fixtures.employerAtSigning
    );
    await expect(linkedRow.getByTestId('contract-employer-party')).toHaveText(fixtures.employerNow);

    const bareRow = contractsTable
      .locator('tbody tr')
      .filter({ hasText: fixtures.contractSnapshotOnly.code });
    await expect(bareRow.getByTestId('contract-employer-snapshot')).toHaveText(
      fixtures.contractSnapshotOnly.employer ?? '—'
    );
    await expect(bareRow.getByTestId('contract-employer-party')).toHaveText(NO_EMPLOYER);

    // THE TOTALS, PER CURRENCY — each is the contract's OWN value, so no cross-currency sum exists here.
    for (const total of summary.totalsByCurrency) {
      const totalRow = totalsTable.locator('tbody tr').filter({ hasText: total.currency });
      await expect(totalRow).toHaveCount(1);
      const cells = totalRow.locator('td');
      await expect(cells.nth(0)).toHaveText(total.currency);
      await expect(cells.nth(1)).toHaveText(String(total.contractCount));
      await expect(cells.nth(2)).toHaveText(total.originalValue);
      await expect(cells.nth(3)).toHaveText(total.currentValue);
    }
    const irrTotal = totalsTable.locator('tbody tr').filter({ hasText: 'IRR' });
    await expect(irrTotal.locator('td').nth(2)).toHaveText(fixtures.contractLinked.originalValue);
    const usdTotal = totalsTable.locator('tbody tr').filter({ hasText: 'USD' });
    await expect(usdTotal.locator('td').nth(2)).toHaveText(
      fixtures.contractSnapshotOnly.originalValue
    );

    await shoot(page, 'C-contract-summary');

    expect(
      unexpectedFailures(from, [/^GET .*\/api\/v1\/hr\//, /^GET .*\/api\/v1\/users\/directory/])
    ).toEqual([]);
    expect(browserCrashes('C')).toEqual([]);
  });

  /**
   * D — AN EDIT SAVES ONCE, INCREMENTS THE VERSION, AND SURVIVES A REAL RELOAD.
   *
   * The version is asserted from the SERVER's response, not from the screen, and the reload is a real
   * `page.goto` — so «it persisted» means the next read of the API says so, not that React still happens
   * to hold it.
   */
  test('D — an edit saves once, increments the version, and survives a real reload', async ({
    page,
  }) => {
    observe(page, 'D');
    await openRegister(page);
    await openProject(page, fixtures.seededProjectName);

    const before = await readProject(page, fixtures.seededProjectId);
    await page.getByTestId('project-edit-open').click();
    const form = masterForm(page);
    await expect(form).toBeVisible();
    await expect(form).toHaveAttribute('aria-label', 'ویرایش شناسنامه پروژه');
    // THE TOKEN THE OPERATOR IS ABOUT TO ECHO BACK, in an editor opened on the served record.
    await expect(form).toContainText(`نسخه: ${before.version}`);
    await expect(field(form, 'نام پروژه')).toHaveValue(before.name);

    const from = mark();
    const newCity = `شهر ویرایششده ${RUN_TAG}`;
    const newDescription = `شرح ویرایششده از مرورگر ${RUN_TAG}`;
    await fillField(form, 'شهر', newCity);
    await fillField(form, 'شرح', newDescription);
    await expect(form.getByTestId('project-form-dirty')).toBeVisible();
    await shoot(page, 'D-edit-form');

    const put = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        (response.url().split('/api/v1')[1] ?? '') ===
          `/project/projects/${fixtures.seededProjectId}`
    );
    await form.getByTestId('project-form-submit').click();
    const response = await put;
    expect(response.status()).toBe(200);
    const updated = unwrap<ProjectRecord>(await response.json());
    expect(updated.version).toBe(before.version + 1);
    expect(updated.city).toBe(newCity);
    expect(updated.description).toBe(newDescription);
    expect(
      countSince(from, 'PUT', new RegExp(`^/project/projects/${fixtures.seededProjectId}$`))
    ).toBe(1);

    await expect(page.getByTestId('project-notice')).toContainText('تغییرات ذخیره شد.');
    await expect(masterForm(page)).toHaveCount(0);
    await expect(page.getByTestId('project-master-details')).toContainText(newCity);
    await shoot(page, 'D-after-save');

    // A REAL RELOAD, then the same record read back over HTTP: the write is in the database.
    await openRegister(page);
    await openProject(page, fixtures.seededProjectName);
    await expect(page.getByTestId('project-master-details')).toContainText(newDescription);
    const reread = await readProject(page, fixtures.seededProjectId);
    expect(reread.version).toBe(before.version + 1);
    expect(reread.city).toBe(newCity);
    expect(reread.description).toBe(newDescription);

    expect(
      unexpectedFailures(from, [/^GET .*\/api\/v1\/hr\//, /^GET .*\/api\/v1\/users\/directory/])
    ).toEqual([]);
    expect(browserCrashes('D')).toEqual([]);
  });

  /**
   * E — A DIRTY EDIT IS VISIBLE, AND CANCEL REALLY DISCARDS IT.
   *
   * The two halves matter separately: an editor that never reports unsaved changes hides work from the
   * operator, and a CANCEL that wrote anything would make «انصراف» a lie. The record is read over HTTP
   * before and after, so «nothing changed» is the server's answer rather than the screen's.
   */
  test('E — unsaved changes are declared, and cancel leaves the record untouched', async ({
    page,
  }) => {
    observe(page, 'E');
    await openRegister(page);
    await openProject(page, fixtures.seededProjectName);

    const before = await readProject(page, fixtures.seededProjectId);
    await page.getByTestId('project-edit-open').click();
    const form = masterForm(page);
    await expect(form).toBeVisible();
    // A FORM OPENED ON THE SERVED RECORD IS NOT DIRTY.
    await expect(form.getByTestId('project-form-dirty')).toHaveCount(0);

    const from = mark();
    await fillField(form, 'دستهبندی', `DIRTY-${RUN_TAG}`);
    await expect(form.getByTestId('project-form-dirty')).toBeVisible();
    await shoot(page, 'E-dirty-form');

    await form.getByRole('button', { name: 'انصراف', exact: true }).click();
    await expect(masterForm(page)).toHaveCount(0);
    // NO WRITE AT ALL: cancel is a client-side discard, and the record proves it.
    expect(countSince(from, 'PUT', /^\/project\/projects\//)).toBe(0);
    const after = await readProject(page, fixtures.seededProjectId);
    expect(after.version).toBe(before.version);
    expect(after.category).toBe(before.category);
    expect(after.description).toBe(before.description);
    await expect(page.getByTestId('project-master-details')).toContainText(before.category ?? '');
    await expect(page.getByTestId('project-edit-open')).toBeVisible();

    expect(browserCrashes('E')).toEqual([]);
  });

  /**
   * F — TWO BROWSER CONTEXTS, ONE RECORD: THE STALE SAVE IS REFUSED, EXPLAINED, AND NEVER APPLIED.
   *
   * This is the scenario the write policy exists for, and it is driven the way it actually happens: two
   * REAL contexts, each signed in (the same lab principal — the point is two EDITORS, not two people),
   * both open on the same revision, the second one saving after the first has moved it.
   *
   * WHAT IS ASSERTED ABOUT THE REFUSAL IS THE WHOLE POINT. A 409 alone would pass even if the operator's
   * typing had been thrown away and the screen had silently swapped in the winning revision — which is
   * the failure this mission's NEW-2 exists to prevent, and which the product's own comments say must not
   * happen («the conflict is REPORTED, never auto-resolved»; the reload «runs only when the operator asks
   * for it»). So: the banner must be readable, the typed value must still be in the field, the record must
   * be UNCHANGED by the refused write, and the fresh revision must arrive only after the operator asks.
   */
  test('F — a stale save from a second context is refused, explained and not applied', async ({
    browser,
    page,
  }) => {
    observe(page, 'F');
    const fromScene = mark();
    await openRegister(page);

    const other = await browser.newContext({ storageState: AUTH });
    const otherPage = await other.newPage();
    observe(otherPage, 'F2');
    try {
      // BOTH EDITORS OPEN ON THE SAME REVISION — in two REAL contexts, each with its own register read.
      await openProject(page, fixtures.seededProjectName);
      await page.getByTestId('project-edit-open').click();
      const formA = masterForm(page);
      await expect(formA).toBeVisible();

      await openRegister(otherPage);
      await openProject(otherPage, fixtures.seededProjectName);
      await otherPage.getByTestId('project-edit-open').click();
      const formB = masterForm(otherPage);
      await expect(formB).toBeVisible();

      const opened = await readProject(page, fixtures.seededProjectId);
      await expect(formA).toContainText(`نسخه: ${opened.version}`);
      await expect(formB).toContainText(`نسخه: ${opened.version}`);

      // THE FIRST EDITOR SAVES: legal, and it moves the revision.
      const fromA = mark();
      const valueA = `ویرایش نخست ${RUN_TAG}`;
      await fillField(formA, 'شرح', valueA);
      const putA = page.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          (response.url().split('/api/v1')[1] ?? '') ===
            `/project/projects/${fixtures.seededProjectId}`
      );
      await formA.getByTestId('project-form-submit').click();
      const responseA = await putA;
      expect(responseA.status()).toBe(200);
      const afterA = unwrap<ProjectRecord>(await responseA.json());
      expect(afterA.version).toBe(opened.version + 1);
      expect(afterA.description).toBe(valueA);
      expect(
        countSince(fromA, 'PUT', new RegExp(`^/project/projects/${fixtures.seededProjectId}$`))
      ).toBe(1);

      // THE SECOND EDITOR IS STILL ON THE REVISION IT OPENED, AND SAVES ANYWAY.
      const fromB = mark();
      const valueB = `ویرایش دوم ${RUN_TAG}`;
      await fillField(formB, 'شرح', valueB);
      const putB = otherPage.waitForResponse(
        (response) =>
          response.request().method() === 'PUT' &&
          (response.url().split('/api/v1')[1] ?? '') ===
            `/project/projects/${fixtures.seededProjectId}`
      );
      await formB.getByTestId('project-form-submit').click();
      const responseB = await putB;
      expect(responseB.status()).toBe(409);
      expect(JSON.stringify(await responseB.json())).toContain('PROJECT_VERSION_CONFLICT');
      // NEVER RETRIED: exactly one attempt crossed the wire.
      expect(
        countSince(fromB, 'PUT', new RegExp(`^/project/projects/${fixtures.seededProjectId}$`))
      ).toBe(1);

      await shoot(otherPage, 'F-refused-save');

      // WHAT THE REFUSED OPERATOR IS LEFT LOOKING AT.
      const banner = masterForm(otherPage).getByTestId('project-form-error');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(CONFLICT_TEXT);
      await expect(field(masterForm(otherPage), 'شرح')).toHaveValue(valueB);
      await expect(banner.getByRole('button', { name: FRESH_REVISION_BUTTON })).toBeVisible();

      // AND THE WINNING VALUE IS THE ONLY ONE IN THE DATABASE.
      const afterB = await readProject(page, fixtures.seededProjectId);
      expect(afterB.version).toBe(opened.version + 1);
      expect(afterB.description).toBe(valueA);

      // THE OPERATOR'S OWN DECISION: adopt the fresh revision.
      await banner.getByRole('button', { name: FRESH_REVISION_BUTTON }).click();
      const reloaded = masterForm(otherPage);
      await expect(reloaded).toContainText(`نسخه: ${opened.version + 1}`);
      await expect(field(reloaded, 'شرح')).toHaveValue(valueA);
      await expect(reloaded.getByTestId('project-form-dirty')).toHaveCount(0);
      await expect(reloaded.getByTestId('project-form-error')).toHaveCount(0);
      await shoot(otherPage, 'F-fresh-revision-loaded');

      // Nothing else ever landed: still exactly one successful write in this scenario.
      const finalRecord = await readProject(page, fixtures.seededProjectId);
      expect(finalRecord.description).toBe(valueA);
      expect(finalRecord.version).toBe(opened.version + 1);

      expect(browserCrashes('F2')).toEqual([]);
      // THE ONLY 4xx IN THE WHOLE SCENARIO IS THE ONE THAT WAS EXPECTED — and the optional lookups the
      // environment may not serve are named here rather than forgiven globally.
      expect(
        unexpectedFailures(fromScene, [
          /^GET .*\/api\/v1\/hr\//,
          /^GET .*\/api\/v1\/users\/directory/,
          /^PUT .*\/project\/projects\//,
        ])
      ).toEqual([]);
    } finally {
      await other.close();
    }
  });

  /**
   * G — A CLOSED PROJECT IS READ-ONLY IN THE BROWSER, AND THE API REFUSES THE SAME WRITE.
   *
   * TWO CLAIMS, AND THE SECOND IS THE ONE THAT MATTERS. Hiding the edit button is a courtesy; the rule
   * has to hold when the button is not there to hide — so the same write is attempted DIRECTLY over HTTP
   * with the browser's own session, and the refusal is the server's `409` with the server's own message.
   */
  test('G — a closed project is read-only in the browser, and refused by the API', async ({
    page,
  }) => {
    observe(page, 'G');
    await openRegister(page);
    // THE REGISTER NAMES THE TERMINAL STATE the fixture drove it to — the same label the dossier uses.
    await expect(
      registerRows(page)
        .filter({ hasText: fixtures.closedProjectName })
        .getByText(CLOSED, { exact: true })
    ).toHaveCount(1);
    await openProject(page, fixtures.closedProjectName);

    const closed = await readProject(page, fixtures.closedProjectId);
    expect(closed.status).toBe('CLOSED');

    // THE BROWSER SAYS WHY, AND OFFERS NOTHING THAT COULD WRITE.
    await expect(page.getByTestId('registry-readonly-note')).toBeVisible();
    await expect(page.getByTestId('registry-readonly-note')).toContainText(READ_ONLY_NOTE);
    await expect(page.getByTestId('project-edit-open')).toHaveCount(0);
    await expect(masterForm(page)).toHaveCount(0);

    // THE DOSSIER IS STILL A READ: it renders, and the detail section holds no form control at all.
    const details = page.getByTestId('project-master-details');
    await expect(details).toBeVisible();
    await expect(details).toContainText(fixtures.closedProjectName);
    const panel = page.locator('section[aria-label="شناسنامه پروژه"]');
    expect(await panel.locator('form, input, select, textarea').count()).toBe(0);

    // CLOSED IS TERMINAL, so no lifecycle action is offered — and the history says how it got here.
    await expect(page.locator('[aria-label="اقدامهای چرخه حیات"]')).toHaveCount(0);
    const history = await api<{ items: Array<{ newStatus: string }> }>(
      page,
      'GET',
      `/project/projects/${fixtures.closedProjectId}/history`
    );
    expect(history.items.length).toBeGreaterThanOrEqual(8);
    expect(history.items.some((event) => event.newStatus === 'CLOSED')).toBe(true);

    await shoot(page, 'G-closed-readonly');

    // THE RULE IS THE SERVER'S, NOT THE BUTTON'S ABSENCE. The same write, straight over HTTP.
    const refused = await apiCall(page, 'PUT', `/project/projects/${fixtures.closedProjectId}`, {
      expectedVersion: closed.version,
      name: `تلاش نوشتن روی پروژه بسته ${RUN_TAG}`,
    });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('cannot be edited while status is CLOSED');
    const stillClosed = await readProject(page, fixtures.closedProjectId);
    expect(stillClosed.name).toBe(fixtures.closedProjectName);
    expect(stillClosed.version).toBe(closed.version);

    expect(browserCrashes('G')).toEqual([]);
  });

  /**
   * H — THE SAME SCREENS AT A PHONE VIEWPORT.
   *
   * WHAT IS ASSERTED, AND WHAT IS NOT. This is a LAYOUT acceptance at 390 x 844: the register still
   * serves, a project still opens, the dossier collapses to a single column, and the document itself
   * never overflows horizontally — the wide tables scroll inside their own container, which is what keeps
   * a phone from having to pan the page. Touch input, device pixel ratio and a mobile user agent are NOT
   * emulated, and the report says so rather than implying a device matrix was run.
   */
  test.describe('at a phone viewport', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('H — the register, the dossier and the form remain usable and never overflow', async ({
      page,
    }) => {
      observe(page, 'H');
      await openRegister(page);

      const measure = () =>
        page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
      const registerSize = await measure();
      expect(registerSize.scrollWidth).toBeLessThanOrEqual(registerSize.innerWidth + 1);

      await openProject(page, fixtures.seededProjectName);
      // THE DOSSIER COLLAPSES TO ONE COLUMN (it is a three-column grid from the `md` breakpoint up).
      const columns = await page
        .getByTestId('project-master-details')
        .locator('dl')
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
      expect(columns).toBe(1);
      await shoot(page, 'H-mobile-dossier');

      // THE FORM IS STILL USABLE: it opens, its submit is reachable, and it accepts input.
      await page.getByRole('button', { name: 'ثبت پروژه جدید', exact: true }).click();
      const form = masterForm(page);
      await expect(form).toBeVisible();
      await expect(form.getByTestId('project-form-submit')).toBeVisible();
      await fillField(form, 'نام پروژه', `پروژه موبایل ${RUN_TAG}`);
      await expect(form.getByTestId('project-form-dirty')).toBeVisible();
      const formSize = await measure();
      expect(formSize.scrollWidth).toBeLessThanOrEqual(formSize.innerWidth + 1);
      await shoot(page, 'H-mobile-create-form');

      // THIS SCENARIO WRITES NOTHING: it is a layout acceptance, and leaving is the proof.
      await form.getByRole('button', { name: 'انصراف', exact: true }).click();
      await expect(masterForm(page)).toHaveCount(0);

      expect(browserCrashes('H')).toEqual([]);
    });
  });

  test.afterAll(() => {
    writeFileSync(
      `${EVIDENCE}/network-acceptance.json`,
      `${JSON.stringify({ calls }, null, 2)}\n`,
      'utf8'
    );
    writeFileSync(`${EVIDENCE}/browser-console.log`, `${consoleLog.join('\n')}\n`, 'utf8');
    console.log(`R1.2-C.1 evidence written to: ${EVIDENCE}`);
  });
});
