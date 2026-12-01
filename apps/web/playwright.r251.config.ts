import { defineConfig, devices } from '@playwright/test';
import { join } from 'node:path';
import { resolveOrCreateEvidenceRun, RUN_EVIDENCE_ENV } from './e2e/support/evidence-run';

/**
 * R2.5.1 — THE FOCUSED BROWSER ACCEPTANCE FOR THE PROJECT-DOSSIER DOWNLOADS.
 *
 * WHY A SECOND CONFIGURATION RATHER THAN A SECOND HARNESS. `playwright.config.ts` is the
 * repository's browser acceptance harness (W2.27H.4) and it stays exactly as it was: it owns the
 * `./e2e` directory, the two real sign-ins, the per-run evidence directory and the zero-retry rule.
 * `playwright.w228/w229/w230/w231a2.config.ts` already establish the convention that a mission adds
 * a configuration rather than editing the shared one, and this file follows it: same helpers, same
 * evidence discipline, same target guard (`e2e/support/env.ts`), but SCOPED to the project-dossier
 * suite and to the R2.5.1 evidence root.
 *
 * THE SCOPE IS A `testMatch`, NOT A `testDir`, ON PURPOSE. The setup project must still match
 * `auth.setup.ts` — the two real form sign-ins — and the chrome project must match only the
 * dossier spec. Pointing `testDir` at a subdirectory would silently drop the setup project and every
 * test would then run without a session.
 *
 * RETRIES ARE ZERO. An acceptance that turns red into green by retrying is not an acceptance. If an
 * infrastructure hiccup ever forces a retry, the number and the reason belong in the report beside
 * the first-attempt outcome.
 *
 * ONE WORKER. The scenarios share ONE persistent lab — one tenant, one policy, one approver — and
 * two workers acting on the same rows would race each other rather than the code.
 *
 * THE TARGET IS ASSERTED, NOT ASSUMED. `e2e/support/env.ts` refuses any web->api pair other than the
 * accepted ones, so this configuration cannot be pointed at production or at the standing dev
 * server; test N proves those refusals rather than trusting them.
 */

/** Set BEFORE the evidence helper is consulted, so the R2.5.1 runs land in their own tree. */
const EVIDENCE_ROOT = process.env.W227H9_EVIDENCE_ROOT ?? 'E:/Ariya-Dev/.tmp-r251/playwright-runs';
process.env.W227H9_EVIDENCE_ROOT = EVIDENCE_ROOT;

const WEB_URL =
  process.env.W227_WEB_URL ?? process.env.W227H4_WEB_URL ?? 'http://127.0.0.1:13003';

const evidence = resolveOrCreateEvidenceRun();
process.env[RUN_EVIDENCE_ENV] = evidence.directory;
if (!evidence.inherited) {
  // eslint-disable-next-line no-console
  console.log(`R2.5.1 evidence directory: ${evidence.directory}`);
}

export const EVIDENCE_RUN = evidence;

export default defineConfig({
  testDir: './e2e',
  outputDir: join(evidence.directory, 'playwright-artifacts'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [
    ['list'],
    ['json', { outputFile: join(evidence.directory, 'results.json') }],
    ['html', { outputFolder: join(evidence.directory, 'html-report'), open: 'never' }],
  ],
  use: {
    baseURL: WEB_URL,
    channel: 'chrome',
    headless: true,
    locale: 'fa-IR',
    timezoneId: 'Asia/Tehran',
    viewport: { width: 1440, height: 900 },
    // Kept on failure only: a trace of a passing navigation is megabytes nobody reads.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    acceptDownloads: true,
    actionTimeout: 25_000,
    navigationTimeout: 90_000,
  },
  projects: [
    {
      /** The two real sign-ins, ONCE per run — the captcha issuer is rate-limited per IP. */
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: { ...devices['Desktop Chrome'], channel: 'chrome', headless: true },
    },
    {
      /** The dossier acceptance only, on the session the setup project captured. */
      name: 'chrome',
      testMatch: /project-dossier\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
      dependencies: ['setup'],
    },
  ],
});