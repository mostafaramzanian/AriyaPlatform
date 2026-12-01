import { expect, test } from '@playwright/test';
import { apiGet, unwrap } from './support/lab';

/**
 * W2.27H.4 — BROWSER ACCEPTANCE FOR THE LEAVE POLICY CATALOGUE AND THE DUPLICATE REFUSAL (check D).
 *
 * WHAT THIS PROVES THAT A COMPONENT TEST CANNOT: the catalogue card is fed by the REAL
 * `GET /hr/leave-policies` of the deployed H4 API; the policy it shows is the REAL W2.27H.2 lab row;
 * and a duplicate creation typed into the REAL form reaches the REAL server, which answers **409**,
 * which the screen renders as a specific duplicate — with no second policy created and no change to
 * the accepted policy version.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: it never publishes the policy and never edits a limit. The lab's
 * only policy is a TEST-ONLY document with no limits, and its `VALIDATED`/unpublished state is the
 * evidence that L-07 remains policy-blocked rather than fabricated — so the test asserts that state
 * and leaves it exactly as it found it.
 */

const POLICY_CODE = 'W227H2-LEAVE-POLICY-001';
const POLICY_VERSION = 'W227H2-TEST-ONLY-NO-LIMITS';
const POLICY_PAGE = '/home/hr/leave-policies';

interface PolicySummary {
  id: string;
  code: string;
  versionCount: number;
  publishedVersionId: string | null;
  versions: Array<{ versionLabel: string; status: string }>;
}

interface PolicyPage {
  items: PolicySummary[];
  total: number;
}

test.describe('leave policies — the catalogue and the duplicate refusal', () => {
  /**
   * THE HR READER's session, established by `e2e/auth.setup.ts` through the real form. This principal
   * holds `hr.leave.read` (the page's own grant) AND `hr.leave.policy` (the create route's), which is
   * what makes the duplicate attempt reachable at all.
   */
  test.use({ storageState: 'e2e/.auth/hr-reader.json' });

  test('D — the catalogue loads from the real API, and a duplicate create is a visible 409', async ({
    page,
  }) => {
    // The page's OWN catalogue request is observed, not simulated.
    const catalogueResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' && /\/hr\/leave-policies(\?|$)/.test(response.url())
    );

    await page.goto(POLICY_PAGE);
    await expect(page.getByTestId('hr-leave-policy-entry')).toBeVisible();

    const response = await catalogueResponse;
    expect(response.status()).toBe(200);

    // THE ACCEPTED POLICY IS DISPLAYED ACCURATELY — by code, in the catalogue the page rendered.
    const item = page.getByTestId(`hr-leave-policy-catalogue-item-${POLICY_CODE}`);
    await expect(item).toBeVisible();
    // It is UNPUBLISHED, and the screen says so rather than implying an entitlement is in force.
    await expect(item).toContainText('بدون نسخهٔ معتبر');

    // THE SERVER'S OWN STATE, read beside the screen: one policy, one VALIDATED version, nothing
    // published. L-07 stays a product-policy blocker; nothing here "completes" it.
    const catalogue = await apiGet(page, '/hr/leave-policies?pageSize=100');
    expect(catalogue.status).toBe(200);
    const page1 = unwrap<PolicyPage>(catalogue.body);
    expect(page1.total).toBe(1);
    expect(page1.items.map((entry) => entry.code)).toEqual([POLICY_CODE]);
    expect(page1.items[0].versionCount).toBe(1);
    expect(page1.items[0].publishedVersionId).toBeNull();
    expect(
      page1.items[0].versions.map((version) => [version.versionLabel, version.status])
    ).toEqual([[POLICY_VERSION, 'VALIDATED']]);

    // THE DUPLICATE, THROUGH THE REAL FORM. The code is typed in LOWER CASE on purpose: the server
    // normalizes before it compares, so this reaches the normalization + conflict logic rather than
    // being caught by a client-side equality check — and it is exactly the spelling an operator would
    // reach for after seeing the stored code.
    await expect(page.getByTestId('hr-leave-policy-create')).toBeVisible();
    await page.getByTestId('hr-policy-create-code').fill('w227h2-leave-policy-001');
    await page.getByTestId('hr-policy-create-name').fill('سیاست تکراری برای آزمون پذیرش');
    await page.getByTestId('hr-policy-create-submit').click();

    const alert = page.getByTestId('hr-policy-create-error');
    await expect(alert).toBeVisible();
    // THE STATUS IS ASSERTED, so the check is about the CONTRACT and not about wording.
    await expect(alert).toHaveAttribute('data-create-status', '409');
    // AND THE MESSAGE IS SPECIFIC: it names the code and says the code must be unique.
    await expect(alert).toContainText('از قبل در این سازمان ثبت شده است');
    await expect(alert).toContainText('یکتا');
    // NOT a success, NOT a silent failure: the form stays put with what was typed.
    await expect(page.getByTestId('hr-policy-create-notice')).toHaveCount(0);
    await expect(page.getByTestId('hr-policy-create-code')).toHaveValue('w227h2-leave-policy-001');

    // THE DUPLICATE ATTEMPT CREATED NOTHING — read back from the API, not assumed from the screen.
    const after = await apiGet(page, '/hr/leave-policies?pageSize=100');
    expect(after.status).toBe(200);
    const afterPage = unwrap<PolicyPage>(after.body);
    expect(afterPage.total).toBe(1);
    expect(afterPage.items.map((entry) => entry.code)).toEqual([POLICY_CODE]);
    // AND THE ACCEPTED VERSION IS STILL VALIDATED, STILL UNPUBLISHED.
    expect(
      afterPage.items[0].versions.map((version) => [version.versionLabel, version.status])
    ).toEqual([[POLICY_VERSION, 'VALIDATED']]);
    expect(afterPage.items[0].publishedVersionId).toBeNull();
  });

  test('E — an INACCESSIBLE resource renders a safe notice (no crash, no stack, no data)', async ({
    page,
  }) => {
    // WHY THIS IS THE *POLICY* ROUTE AND NOT AN APPROVAL ONE. The leave approval surface has no
    // id-addressed page at all — it is a queue whose rows carry their own ids — so "navigate to a
    // stale approval id" is not a journey the product offers; a queue row can only 404 if the flow
    // moved on between the queue read and the row's verdict read, which the row renders as a stale
    // notice (covered by `HrLeaveApprovalView.spec.tsx`). This route IS id-addressed and IS reachable
    // with a stale id, so it is where the "unknown resource" experience can be exercised for real.
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const response = await page.goto(
      '/home/hr/leave-policies/00000000-0000-4000-8000-000000000000'
    );

    // The DOCUMENT is served (the route exists); the API answered 404 and the screen states it.
    expect(response?.status()).toBe(200);
    await expect(page.getByText('این سیاست مرخصی در سازمان شما یافت نشد.')).toBeVisible();

    // NO CRASH, NO RAW ERROR, NO LEAK.
    expect(pageErrors).toEqual([]);
    const text = (await page.locator('body').innerText()).slice(0, 4000);
    expect(text).not.toMatch(/TypeError|undefined is not|stack|at Object\./);
    expect(text).not.toContain('"statusCode"');
    expect(text).not.toContain('prisma');

    // AND AN UNRELATED POLICY IS NOT EXPOSED: the accepted policy's code is not on this page.
    expect(text).not.toContain(POLICY_CODE);
  });
});
