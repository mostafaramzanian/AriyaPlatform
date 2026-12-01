import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiGet, errorCode, unwrap } from './support/lab';
import { runEvidenceDirectory } from './support/evidence-run';

/**
 * W2.27H.8 / NEW-1 — REAL BROWSER ACCEPTANCE FOR THE PAYROLL RUN SCREEN.
 *
 * WHAT THIS IS. System Chrome, launched by Playwright (`channel: 'chrome'`), driving the ISOLATED
 * `.next-w227h8` build on 13004 against the SEVENTH API runtime on 21797 — the `dist-w227h7` H7
 * runtime, no new slot. The principal signs in through the real form, CAPTCHA included.
 *
 * WHAT IT IS NOT. Nothing here calls `page.route`: no business response is mocked, stubbed or replaced.
 * `page.on('response')` and `waitForResponse` only OBSERVE traffic the page really produced. That
 * distinction is the point of the mission — H7 could already prove the API; what was missing was proof
 * that a browser, given that API, renders it and behaves when it refuses.
 *
 * WHAT IT REFUSES TO DO. It creates nothing. `resolve` on this run resolves ZERO participants (no
 * ACTIVE compensation assignment exists), so it persists no participant row; `prepare` is REFUSED with
 * `409 PAYROLL_PARTICIPANTS_NOT_RESOLVED` and writes nothing at all. The run is DRAFT before the suite
 * and DRAFT after it.
 */

const RUN_ID = '7ab904c7-c620-48b3-acd6-fd0658427202';
const RUN_CODE = 'W227F-PAY-GRP-01/W227G-PERIOD-1405-09/1';
const GROUP_CODE = 'W227F-PAY-GRP-01';
const PERIOD_CODE = 'W227G-PERIOD-1405-09';
const LEGAL_ENTITY_ID = '38e6956a-ade2-56a1-8652-d70c321735d1';

/** The persisted status label, as `payroll-labels.ts` writes it. */
const DRAFT = 'پیش‌نویس';
const NOT_EMPLOYED = 'در این دوره اشتغال ندارد';

const PAGE_PATH = '/home/payroll';
/**
 * W2.27H.9 / NEW-8 — THE DIRECTORY IS THE ONE THE CONFIG CREATED FOR THIS RUN.
 *
 * No default, no `??`: if the variable is absent the helper throws, because a spec that invents a path
 * is a spec that can overwrite another run's evidence.
 */
const EVIDENCE = runEvidenceDirectory();
const SCREENSHOTS = join(EVIDENCE, 'browser-screenshots');
mkdirSync(SCREENSHOTS, { recursive: true });

interface Call {
  method: string;
  url: string;
  status: number;
  code: string | null;
  at: string;
}

const calls: Call[] = [];
const consoleLog: string[] = [];

test.beforeEach(async ({ page }) => {
  page.on('console', (message) => consoleLog.push(`[console:${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => consoleLog.push(`[pageerror] ${error.message}`));
  page.on('requestfailed', (request) =>
    consoleLog.push(
      `[requestfailed] ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ''}`
    )
  );
  page.on('response', (response) => {
    const url = response.url();
    if (!url.includes('/payroll/')) return;
    const record: Call = {
      method: response.request().method(),
      url,
      status: response.status(),
      code: null,
      at: new Date().toISOString(),
    };
    calls.push(record);
    // Only failures are parsed: a 38 KB readiness payload is not worth deserialising to learn nothing.
    if (response.status() >= 400) {
      void response
        .json()
        .then((body) => {
          record.code = errorCode(body);
        })
        .catch(() => undefined);
    }
  });
});

test.afterAll(() => {
  writeFileSync(`${EVIDENCE}/network-acceptance.json`, `${JSON.stringify({ calls }, null, 2)}\n`, 'utf8');
  writeFileSync(`${EVIDENCE}/browser-console.log`, `${consoleLog.join('\n')}\n`, 'utf8');
  // Printed AGAIN at the end (the config prints it at the start): the artifacts and the directory that
  // holds them are named in the same scroll an operator is looking at.
  // eslint-disable-next-line no-console
  console.log(`W2.27H.9 evidence written to: ${EVIDENCE}`);
});

/** The persisted state out of any of the envelopes this API uses, without guessing which one. */
function stateOf(body: unknown): string | null {
  const payload = unwrap<Record<string, unknown>>(body);
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.state === 'string') return payload.state;
  const run = payload.run as Record<string, unknown> | undefined;
  return typeof run?.state === 'string' ? run.state : null;
}

/**
 * OPEN THE EXISTING RUN, as an operator does: state the legal-entity scope, choose the runs tab, open the
 * row. The scope is the one in `payroll_db`; it is not remembered, written or guessed.
 */
async function openRun(page: Page): Promise<void> {
  await page.goto(PAGE_PATH);

  await page.locator('#payroll-legal-entity').fill(LEGAL_ENTITY_ID);
  await page.getByRole('button', { name: 'اعمال', exact: true }).click();

  await page.getByRole('button', { name: 'اجراها', exact: true }).click();

  const row = page.locator('tbody tr').filter({ hasText: GROUP_CODE });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'بازکردن', exact: true }).click();

  await expect(page.getByRole('heading', { name: RUN_CODE, exact: true })).toBeVisible();
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: `${EVIDENCE}/browser-screenshots/${name}.png`, fullPage: true });
}

test.describe('payroll runs — the isolated H8 build against the H7 API', () => {
  test.use({ storageState: 'e2e/.auth/operator.json' });

  test('A — the existing DRAFT run loads from the real API and is displayed', async ({ page }) => {
    await openRun(page);

    // THE IDENTITY: code, group, period — the persisted row, not a placeholder.
    await expect(page.getByText(RUN_CODE).first()).toBeVisible();
    await expect(page.getByText(GROUP_CODE).first()).toBeVisible();
    await expect(page.getByText(PERIOD_CODE).first()).toBeVisible();
    // The badge is the SERVER's DRAFT, and it appears on the list row and on the open run.
    expect(await page.getByText(DRAFT, { exact: true }).count()).toBeGreaterThan(1);
    // The acts are offered — what holding `payroll.runs.manage` looks like.
    await expect(page.getByRole('button', { name: 'بازخوانی جمعیت', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'ثبت ورودی‌ها', exact: true })).toBeEnabled();
    // No invented money anywhere on the run screen.
    expect(await page.getByText(/IRR\s*[0-9]/).count()).toBe(0);

    await shoot(page, 'A-run-loaded');

    // AND THE API AGREES, read with the BROWSER's own session — the same token the page used.
    const detail = await apiGet(page, `/payroll/runs/${RUN_ID}`);
    expect(detail.status).toBe(200);
    expect(stateOf(detail.body)).toBe('DRAFT');
  });

  test('B — the real population verdict is rendered, and nothing is invented', async ({ page }) => {
    await openRun(page);

    // THE REAL STATE: zero payable, zero participants — because this deployment has no compensation
    // assignment. The screen must say so and must not fabricate an eligibility row to fill the table.
    await expect(page.getByText(/0 نفر قابل محاسبه/)).toBeVisible();
    await expect(page.getByText(/هنوز جمعیتی بازخوانی نشده است/)).toBeVisible();
    expect(await page.getByText(NOT_EMPLOYED).count()).toBe(0);

    await shoot(page, 'B-real-empty-population');

    // The empty population is the API's answer, not a rendering accident.
    const readiness = await apiGet(page, `/payroll/runs/${RUN_ID}/readiness`);
    expect(readiness.status).toBe(200);
    const payload = unwrap<{ total?: number; payable?: number; ready?: boolean }>(readiness.body);
    expect(payload.total).toBe(0);
    expect(payload.payable).toBe(0);
    expect(payload.ready).toBe(false);
  });

  test('C — a real `prepare` refusal is shown as a refusal, and the run survives it', async ({ page }) => {
    await openRun(page);

    const refusal = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === 'POST' &&
        candidate.url().includes(`/payroll/runs/${RUN_ID}/prepare`)
    );

    await page.getByRole('button', { name: 'ثبت ورودی‌ها', exact: true }).click();

    // THE REAL ANSWER, observed as the page consumed it.
    const response = await refusal;
    expect(response.status()).toBe(409);
    expect(errorCode(await response.json())).toBe('PAYROLL_PARTICIPANTS_NOT_RESOLVED');

    // AND THE SCREEN SAYS SO — the server's own code, attributed to the act that failed.
    const banner = page.getByTestId('run-action-error');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-error-code', 'PAYROLL_PARTICIPANTS_NOT_RESOLVED');
    await expect(banner).toHaveAttribute('data-error-status', '409');
    await expect(banner).toContainText('ثبت ورودی‌ها');

    // NOT A SUCCESS, NOT A MISSING RUN, NOT A LOCALLY ADVANCED STATE.
    await expect(page.getByTestId('run-action-notice')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: RUN_CODE, exact: true })).toBeVisible();
    await expect(page.getByText(/اجرا یافت نشد/)).toHaveCount(0);
    expect(await page.getByText(DRAFT, { exact: true }).count()).toBeGreaterThan(1);

    await shoot(page, 'C-prepare-refused');

    // The refusal wrote nothing: the row is still DRAFT, as the database says.
    const detail = await apiGet(page, `/payroll/runs/${RUN_ID}`);
    expect(stateOf(detail.body)).toBe('DRAFT');
  });

  test('D — a double click cannot leave as two requests', async ({ page }) => {
    await openRun(page);

    let posts = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().includes(`/payroll/runs/${RUN_ID}/prepare`)) {
        posts += 1;
      }
    });

    const answered = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === 'POST' &&
        candidate.url().includes(`/payroll/runs/${RUN_ID}/prepare`)
    );

    // TWO CLICKS IN ONE TASK, on the real button, before React can re-render it disabled. That is the
    // race a disabled attribute cannot close; the component's synchronous guard must.
    await page
      .getByRole('button', { name: 'ثبت ورودی‌ها', exact: true })
      .evaluate((element) => {
        (element as HTMLButtonElement).click();
        (element as HTMLButtonElement).click();
      });

    await answered;
    // Give a second request every chance to appear, then prove it did not.
    await page.waitForTimeout(1500);
    expect(posts).toBe(1);

    await shoot(page, 'D-single-request');
  });

  test('E — recovery: the refusal clears on a real successful act', async ({ page }) => {
    await openRun(page);

    await page.getByRole('button', { name: 'ثبت ورودی‌ها', exact: true }).click();
    await expect(page.getByTestId('run-action-error')).toBeVisible();

    // A REAL ACT that succeeds on this run: `resolve` resolves zero participants, persists nothing.
    const resolved = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === 'POST' &&
        candidate.url().includes(`/payroll/runs/${RUN_ID}/resolve`)
    );
    await page.getByRole('button', { name: 'بازخوانی جمعیت', exact: true }).click();
    expect((await resolved).status()).toBe(201);

    // The refusal is cleared by the later success, the notice is the server's, the run is untouched.
    await expect(page.getByTestId('run-action-notice')).toBeVisible();
    await expect(page.getByTestId('run-action-error')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: RUN_CODE, exact: true })).toBeVisible();
    // BOTH badges, and WAITED for. A successful act calls `onChanged`, which reloads the LIST, so the
    // row's badge is briefly replaced by the list's own loading state. `toHaveCount` retries; a bare
    // `count()` samples that gap and reports a false failure — which is what the first run of this
    // scenario did, and why the assertion is an exact, retrying count (2: the list row and the open run).
    await expect(page.getByText(DRAFT, { exact: true })).toHaveCount(2);

    await shoot(page, 'E-recovered');
  });
});