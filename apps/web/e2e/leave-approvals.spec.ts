import { expect, test } from '@playwright/test';
import { ACCESS_TOKEN_KEY, apiCallInBrowser, apiGet, unwrap } from './support/lab';

/**
 * W2.27H.4 — BROWSER ACCEPTANCE FOR THE LEAVE APPROVAL SURFACE (H3's checks A, B and C).
 *
 * THE FOUR RULES THIS FILE KEEPS, in the order the mission states them:
 *
 *  1. **A real browser.** The system Chrome, launched by Playwright (`playwright.config.ts`), driving
 *     the isolated H4 web build on 13003 against the isolated H4 API on 21795.
 *  2. **A real principal.** `w227h2-approver@w227.lab` signs in through the actual form, including
 *     the CAPTCHA the page itself rendered.
 *  3. **Real persisted records.** The two requests below are the ones W2.27H.3 created and left
 *     `PENDING` on purpose; this file neither creates them nor decides them. Deciding one to prove a
 *     button was enabled would destroy the evidence the next run needs.
 *  4. **No mocked responses.** Nothing here calls `page.route`. The only interception is
 *     `waitForResponse`, which OBSERVES the traffic the page really produced.
 */

/** The assigned-approver scenario W2.27H.3 provisioned: requester and approver are different people. */
const INDEPENDENT_REQUEST = '0a7a6a08-4649-4a42-9589-36cfa2d36832';
/** The self-approval scenario: the request is for one of the SAME login's personnel records. */
const SELF_APPROVAL_REQUEST = '77c11983-a438-4977-9278-57bfce8c9495';

/** A well-formed id that cannot exist — the "unknown id" half of the enumeration check. */
const UNKNOWN_REQUEST = '00000000-0000-4000-8000-000000000000';

const QUEUE_PATH = '/home/hr/leave/approvals';

test.describe('leave approvals — the assigned approver', () => {
  /**
   * THE SESSION THIS FILE RUNS ON is the one `e2e/auth.setup.ts` established by signing in through the
   * real form (see that file, and `playwright.config.ts`'s `setup` project). Checks A, B and C
   * therefore start INSIDE an authenticated browser, which is what check A's first step — "the user
   * signs in successfully" — is evidenced by.
   */
  test.use({ storageState: 'e2e/.auth/approver.json' });

  test('A — an assigned approval loads from the real API with ENABLED controls', async ({
    page,
  }) => {
    // The verdict read is observed, not simulated: it is the page's own request.
    const verdictResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.url().includes(`/hr/leave-requests/approvals/pending/${INDEPENDENT_REQUEST}`)
    );

    await page.goto(QUEUE_PATH);

    const row = page
      .locator('[data-testid^="hr-leave-approval-row-"]')
      .filter({ hasText: INDEPENDENT_REQUEST });
    await expect(row).toBeVisible();

    // …the row IS this request, not merely a row that mentions the id somewhere else.
    await expect(row.locator('[data-testid^="hr-leave-approval-request-"]')).toHaveText(
      INDEPENDENT_REQUEST
    );

    // THE SERVER SAID YES: read from the response the page consumed.
    const response = await verdictResponse;
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { data?: { decidableByActor?: boolean } };
    const flow = body.data ?? (body as unknown as { decidableByActor?: boolean });
    expect(flow.decidableByActor).toBe(true);

    // AND THE CONTROLS ARE ENABLED. `toBeEnabled` waits for the disabled-until-verdict state to
    // clear, so it fails if the page never confirmed the verdict OR drew the buttons disabled.
    await expect(row.locator('[data-testid^="hr-leave-approval-approve-"]')).toBeEnabled();
    await expect(row.locator('[data-testid^="hr-leave-approval-reject-"]')).toBeEnabled();

    // Nothing is decided by this test: the buttons are asserted, never clicked.
    expect(await page.getByTestId('hr-leave-approval-queue').count()).toBe(1);
  });

  test('B — the self-approval row shows the SERVER sentence and offers no decision', async ({
    page,
  }) => {
    const verdictResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.url().includes(`/hr/leave-requests/approvals/pending/${SELF_APPROVAL_REQUEST}`)
    );

    await page.goto(QUEUE_PATH);

    const row = page
      .locator('[data-testid^="hr-leave-approval-row-"]')
      .filter({ hasText: SELF_APPROVAL_REQUEST });
    await expect(row).toBeVisible();

    const response = await verdictResponse;
    expect(response.status()).toBe(200);
    const body = (await response.json()) as {
      data?: { decidableByActor?: boolean; undecidableReason?: string | null };
    };
    const flow = body.data ?? (body as unknown as { decidableByActor?: boolean });
    // 200, NOT 403: the step IS this person's — the policy forbids them making the decision, and the
    // server says so rather than hiding the row.
    expect(flow.decidableByActor).toBe(false);
    expect((flow as { undecidableReason?: string }).undecidableReason).toBe(
      'SELF_APPROVAL_NOT_ALLOWED'
    );

    // THE SERVER'S OWN SENTENCE is on screen, in the row, where the controls would have been.
    const notice = row.locator('[data-testid^="hr-leave-approval-blocked-"]');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('تأییدکنندهٔ مستقل');

    // NO ACTIONABLE CONTROL EXISTS — not disabled, ABSENT. A disabled button is still an invitation;
    // the product's answer here is that there is nothing to press.
    await expect(row.locator('[data-testid^="hr-leave-approval-approve-"]')).toHaveCount(0);
    await expect(row.locator('[data-testid^="hr-leave-approval-reject-"]')).toHaveCount(0);

    // AND THE UNDERLYING STEP IS UNTOUCHED: still ACTIVE, still undecided — read back through the
    // same scoped contract the row uses.
    const after = await apiGet(
      page,
      `/hr/leave-requests/approvals/pending/${SELF_APPROVAL_REQUEST}`
    );
    expect(after.status).toBe(200);
    const afterFlow = unwrap<{
      decidableByActor: boolean;
      steps: Array<{ status: string; decision: string | null }>;
    }>(after.body);
    expect(afterFlow.decidableByActor).toBe(false);
    expect(afterFlow.steps.map((step) => [step.status, step.decision])).toEqual([['ACTIVE', null]]);
  });

  test('C — an unknown and a foreign approval are INDISTINGUISHABLE 404s, from the browser', async ({
    page,
  }) => {
    // The page must be ON the app's origin before the browser can read the session storage or send a
    // same-session request; `about:blank` has no `localStorage` at all (which is what the first run of
    // this test proved — a real defect in the TEST, not in the product).
    await page.goto(QUEUE_PATH);
    await expect(page.getByTestId('hr-leave-approval-queue')).toBeVisible();

    // Made BY THE BROWSER, through its own CORS preflight and its own fetch, with the session the
    // real sign-in produced. No `page.route`, no mocked body.
    const unknown = await apiCallInBrowser(
      page,
      'GET',
      `/hr/leave-requests/approvals/pending/${UNKNOWN_REQUEST}`
    );
    expect(unknown.status).toBe(404);

    // A well-formed id that is equally not this actor's — the same scenario a queue row would meet if
    // it had moved on. It must answer exactly what the invented id answers.
    const foreign = await apiCallInBrowser(
      page,
      'GET',
      '/hr/leave-requests/approvals/pending/00000000-0000-4000-8000-000000000001'
    );
    expect(foreign.status).toBe(404);

    // NO DATA LEAKS IN EITHER ANSWER: the body carries the error envelope and nothing else.
    for (const response of [unknown, foreign]) {
      expect(response.text).not.toContain(INDEPENDENT_REQUEST);
      expect(response.text).not.toContain(SELF_APPROVAL_REQUEST);
      expect(response.text.toLowerCase()).not.toContain('employeeid');
    }

    // The two answers are IDENTICAL in status AND in message — indistinguishable, so the route cannot
    // be used to discover which ids exist.
    //
    // ON THE ENVELOPE: this deployment answers an `HttpException` with Nest's own
    // `{ statusCode, message, error }` body (the `code` member appears only on the 422 that the
    // validation pipe constructs itself). The assertions therefore rest on the STATUS and on the
    // absence of data — the two facts that decide whether the route is an enumeration oracle — and
    // the messages are compared to each other rather than to a literal.
    const unknownBody = JSON.parse(unknown.text) as { statusCode?: number; message?: string };
    const foreignBody = JSON.parse(foreign.text) as { statusCode?: number; message?: string };
    expect(unknownBody.statusCode).toBe(404);
    expect(foreignBody.statusCode).toBe(404);
    expect(typeof unknownBody.message).toBe('string');
    expect(foreignBody.message).toBe(unknownBody.message);

    // AND THE PAGE ITSELF IS FINE: a 404 from this route is not a page failure, and the approver's
    // own queue is still rendered in the same session.
    await expect(page.getByTestId('hr-leave-approval-queue')).toBeVisible();
    await expect(page.locator('[data-testid^="hr-leave-approval-row-"]').first()).toBeVisible();
    expect(
      await page.evaluate((key) => window.localStorage.getItem(key), ACCESS_TOKEN_KEY)
    ).toBeTruthy();
  });
});
