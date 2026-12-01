import { test as setup } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { signIn } from './support/lab';

/**
 * THE SESSIONS THE SUITE RUNS ON (W2.27H.4).
 *
 * WHY A SETUP PROJECT AND NOT A SIGN-IN PER TEST. Each real sign-in spends ONE captcha challenge, and
 * the issuer is rate-limited per IP (`CAPTCHA_RATE_LIMIT_MAX`, default 40 per 15 minutes — see
 * `apps/api/src/common/rate-limit.middleware.ts`). A suite that logged in once per test would consume
 * that budget and then fail on a THROTTLE rather than on the product — measuring the limiter instead
 * of the code. Two sign-ins per run keep the budget comfortable and are still two REAL form logins,
 * in a real browser, against the real API.
 *
 * WHAT IS SAVED, AND WHAT IS NOT. `storageState` is the browser's own storage — the `aria_access_token`
 * `localStorage` entry the app's client writes — captured after a successful sign-in. No token is
 * minted, decoded, forged or injected; `.auth/` is Git-ignored so no artefact of a session is ever
 * committed.
 */
const AUTH_DIR = join('e2e', '.auth');

setup('the approver signs in through the real form', async ({ page }) => {
  mkdirSync(AUTH_DIR, { recursive: true });
  await signIn(page, 'approver');
  await page.context().storageState({ path: join(AUTH_DIR, 'approver.json') });
});

setup('the HR reader signs in through the real form', async ({ page }) => {
  mkdirSync(AUTH_DIR, { recursive: true });
  await signIn(page, 'hrReader');
  await page.context().storageState({ path: join(AUTH_DIR, 'hr-reader.json') });
});

/**
 * W2.27H.8 — the PAYROLL operator, added rather than replaced.
 *
 * The Payroll run screen's acts need `payroll.runs.manage`, which neither of the two H4 principals holds;
 * the lab's `operator` account is the one W2.27H.7 used over HTTP for exactly this run, so the browser
 * and the H7 HTTP acceptance now speak as the same person. This is a third REAL form login (captcha
 * included) — three sign-ins per run against a 40-per-15-minutes issuer budget.
 */
setup('the payroll operator signs in through the real form', async ({ page }) => {
  mkdirSync(AUTH_DIR, { recursive: true });
  await signIn(page, 'operator');
  await page.context().storageState({ path: join(AUTH_DIR, 'operator.json') });
});
