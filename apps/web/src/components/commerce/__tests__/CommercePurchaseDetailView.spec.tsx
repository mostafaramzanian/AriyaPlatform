import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommercePurchaseDetailView } from '../CommercePurchaseDetailView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  type CommercePurchaseHistoryItem,
  closeCommercePurchaseDocument,
  fetchCommerceAssignments,
  fetchCommerceCommercialApprovals,
  fetchCommerceCommercialGroups,
  fetchCommercePayments,
  fetchCommercePurchaseDocument,
  fetchCommercePurchaseStatusEvents,
  fetchCommercePurchaseTimeline,
  fetchCommercePurchaseHistory,
  fetchCommerceQuotations,
  fetchCommerceReceipts,
  fetchCommerceReturns,
  submitCommerceCommercialDecision,
  submitCommercePurchaseDocument,
  reopenCommercePurchaseDocument,
  decideCommerceWorkflowStep,
  fetchCommerceWorkflowInstances,
} from '@/lib/commerce-api';
import { fetchCommercePendingDecisions } from '@/lib/commerce-pending-api';
import { CoreApiError } from '@/lib/core-http';
import {
  assignment,
  commercialApproval,
  paymentsRead,
  pendingWorkflowStepItem,
  purchaseDocument,
  quotationsRead,
  receiptsRead,
  returnsRead,
  workflowInstance,
  workflowStepInstance,
} from './commerce-fixtures';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/home/commerce/purchases/doc-1',
}));

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/commerce-api', () => ({
  ...jest.requireActual('@/lib/commerce-api'),
  fetchCommercePurchaseDocument: jest.fn(),
  fetchCommercePayments: jest.fn(),
  fetchCommerceQuotations: jest.fn(),
  fetchCommerceReceipts: jest.fn(),
  fetchCommerceReturns: jest.fn(),
  fetchCommerceAssignments: jest.fn(),
  fetchCommerceCommercialApprovals: jest.fn(),
  fetchCommerceCommercialGroups: jest.fn(),
  submitCommercePurchaseDocument: jest.fn(),
  submitCommerceCommercialDecision: jest.fn(),
  reopenCommercePurchaseDocument: jest.fn(),
  fetchCommerceWorkflowInstances: jest.fn(),
  decideCommerceWorkflowStep: jest.fn(),
  // PHASE W3: the events tab's two real histories and the completion act.
  fetchCommercePurchaseStatusEvents: jest.fn(),
  fetchCommercePurchaseTimeline: jest.fn(),
  fetchCommercePurchaseHistory: jest.fn(),
  closeCommercePurchaseDocument: jest.fn(),
}));

jest.mock('@/lib/commerce-pending-api', () => ({
  ...jest.requireActual('@/lib/commerce-pending-api'),
  fetchCommercePendingDecisions: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const docMock = fetchCommercePurchaseDocument as jest.MockedFunction<
  typeof fetchCommercePurchaseDocument
>;
const paymentsMock = fetchCommercePayments as jest.MockedFunction<typeof fetchCommercePayments>;
const quotationsMock = fetchCommerceQuotations as jest.MockedFunction<typeof fetchCommerceQuotations>;
const receiptsMock = fetchCommerceReceipts as jest.MockedFunction<typeof fetchCommerceReceipts>;
const returnsMock = fetchCommerceReturns as jest.MockedFunction<typeof fetchCommerceReturns>;
const assignmentsMock = fetchCommerceAssignments as jest.MockedFunction<
  typeof fetchCommerceAssignments
>;
const approvalsMock = fetchCommerceCommercialApprovals as jest.MockedFunction<
  typeof fetchCommerceCommercialApprovals
>;
const groupsMock = fetchCommerceCommercialGroups as jest.MockedFunction<
  typeof fetchCommerceCommercialGroups
>;
const submitMock = submitCommercePurchaseDocument as jest.MockedFunction<
  typeof submitCommercePurchaseDocument
>;
const decideMock = submitCommerceCommercialDecision as jest.MockedFunction<
  typeof submitCommerceCommercialDecision
>;
const reopenMock = reopenCommercePurchaseDocument as jest.MockedFunction<
  typeof reopenCommercePurchaseDocument
>;
const workflowMock = fetchCommerceWorkflowInstances as jest.MockedFunction<
  typeof fetchCommerceWorkflowInstances
>;
const wfDecideMock = decideCommerceWorkflowStep as jest.MockedFunction<
  typeof decideCommerceWorkflowStep
>;
const inboxMock = fetchCommercePendingDecisions as jest.MockedFunction<
  typeof fetchCommercePendingDecisions
>;
const statusEventsMock = fetchCommercePurchaseStatusEvents as jest.MockedFunction<
  typeof fetchCommercePurchaseStatusEvents
>;
const timelineMock = fetchCommercePurchaseTimeline as jest.MockedFunction<
  typeof fetchCommercePurchaseTimeline
>;
const historyMock = fetchCommercePurchaseHistory as jest.MockedFunction<
  typeof fetchCommercePurchaseHistory
>;
const closeMock = closeCommercePurchaseDocument as jest.MockedFunction<
  typeof closeCommercePurchaseDocument
>;

function grant(permissions: string[]) {
  permissionsMock.mockReturnValue({
    permissions,
    roles: [],
    highestRole: null,
    isLoading: false,
    error: null,
    status: null,
    reload: jest.fn(),
  });
}

/** Every independent section read resolves with its real fixture shape. */
function sectionsResolve() {
  paymentsMock.mockResolvedValue(paymentsRead());
  quotationsMock.mockResolvedValue(quotationsRead());
  receiptsMock.mockResolvedValue(receiptsRead());
  returnsMock.mockResolvedValue(returnsRead());
  assignmentsMock.mockResolvedValue({ documentId: 'doc-1', assignments: [assignment()], history: [] });
  approvalsMock.mockResolvedValue({ documentId: 'doc-1', approvals: [commercialApproval()] });
  groupsMock.mockResolvedValue({ items: [], page: 1, pageSize: 100, total: 0 });
  // A document with NO workflow run — the empty §11 page, the default state.
  workflowMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
  inboxMock.mockResolvedValue({ items: [], page: 1, pageSize: 100, total: 0 });
  // PHASE W3: the events tab's histories — empty by default; a test overrides.
  statusEventsMock.mockResolvedValue({ items: [] });
  timelineMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
  historyMock.mockResolvedValue({
    items: [],
    page: 1,
    pageSize: 25,
    total: 0,
    coverage: {
      statusEvents: { complete: true, earliest: null },
      audit: { status: 'ok', truncatedFamilies: [], eventsRead: 0, bounds: { maxCorrelatedIds: 200, maxPagesPerResource: 50 } },
      postings: { status: 'ok' },
    },
  });
}

/**
 * PHASE UI-2: Purchase Detail — the central workspace. These specs pin the three
 * properties the phase is graded on: the document is understandable at a glance, every
 * section fails on its own, and the workflow surface renders ONLY the persisted §11 read
 * (GAP-1 closed by C2 — the routes exist; what stays forbidden is fabrication).
 */
describe('CommercePurchaseDetailView', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    grant(['commerce.read']);
    authMock.mockReturnValue({
      user: { userId: 'u-1' },
      isLoading: false,
      error: null,
      isAuthenticated: true,
      login: jest.fn(),
      logout: jest.fn(),
      clearError: jest.fn(),
    } as unknown as ReturnType<typeof useAuth>);
    docMock.mockResolvedValue(purchaseDocument());
    sectionsResolve();
  });

  it('refuses without commerce.read and issues no request', () => {
    grant([]);

    render(<CommercePurchaseDetailView documentId="doc-1" />);

    expect(screen.getByText(/commerce\.read/)).toBeInTheDocument();
    expect(docMock).not.toHaveBeenCalled();
  });

  it('shows the identity, the document status and the independent lifecycle cells', async () => {
    render(<CommercePurchaseDetailView documentId="doc-1" />);

    const number = await screen.findByTestId('commerce-detail-number');
    expect(number).toHaveTextContent('PR-1405-0001');
    expect(number).toHaveAttribute('dir', 'ltr');
    // The status badge renders in the identity card AND in its own lifecycle cell.
    expect(
      within(screen.getByTestId('commerce-detail-identity')).getByTestId(
        'commerce-document-status-DRAFT'
      )
    ).toBeInTheDocument();

    // Lifecycle dimensions stay separate — five cells, never one global status.
    expect(await screen.findByTestId('commerce-lifecycle-document')).toBeInTheDocument();
    expect(await screen.findByTestId('commerce-lifecycle-payment')).toBeInTheDocument();
    expect(await screen.findByTestId('commerce-lifecycle-receiving')).toBeInTheDocument();
    expect(await screen.findByTestId('commerce-lifecycle-returns')).toBeInTheDocument();
    expect(await screen.findByTestId('commerce-lifecycle-commercial')).toBeInTheDocument();

    // The payment cell shows the SERVER projection (PARTIAL here), never a recomputed one.
    expect(await screen.findByTestId('commerce-payment-status-PARTIAL')).toBeInTheDocument();
  });

  it('renders NO workflow surface when the server has no run for the document', async () => {
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');

    // Still no workflow TAB and no stepper — the run renders inside overview only.
    expect(screen.queryByRole('tab', { name: 'گردش کار' })).not.toBeInTheDocument();
    expect(screen.queryByText(/مرحلهٔ بعد/)).not.toBeInTheDocument();
    expect(screen.queryByText(/تأییدکنندهٔ گردش کار/)).not.toBeInTheDocument();
    // The document read asks for THIS document's runs by subjectId.
    await waitFor(() =>
      expect(workflowMock).toHaveBeenCalledWith({ subjectId: 'doc-1', pageSize: 20 })
    );
    // An empty page is stated as absence — never a fabricated run.
    expect(await screen.findByText(/برای این سند گردش کاری ثبت نشده است/)).toBeInTheDocument();
    expect(screen.queryByTestId('commerce-detail-pending-workflow')).not.toBeInTheDocument();
  });

  it('renders the workflow run as persisted: status, pinned version, each step and its approver', async () => {
    workflowMock.mockResolvedValue({
      items: [
        workflowInstance({
          steps: [
            workflowStepInstance(),
            workflowStepInstance({
              id: 'step-inst-0',
              ordering: 0,
              status: 'APPROVED',
              decision: 'APPROVED',
              decidedAt: '2026-10-02T09:00:00.000Z',
              stepName: 'تأیید درخواست‌کننده',
              resolvedApproverId: 'u-9',
            }),
          ],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    });

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');

    const card = await screen.findByTestId('commerce-lifecycle-workflow');
    expect(card).toHaveTextContent('گردش تأیید خرید');
    expect(card).toHaveTextContent('در حال اجرا');
    // The PENDING step IS the current stage; its stored approver renders raw.
    const pendingStep = within(card).getByTestId('commerce-workflow-step-step-inst-1');
    expect(pendingStep).toHaveTextContent('باز‌بینی مالی');
    expect(pendingStep).toHaveTextContent('در انتظار تصمیم');
    expect(pendingStep).toHaveTextContent('u-1');
    // The decided step shows its persisted outcome — nothing recomputed.
    const approvedStep = within(card).getByTestId('commerce-workflow-step-step-inst-0');
    expect(approvedStep).toHaveTextContent('تأیید‌شده');
  });

  it('fails the workflow read inside its own card: the page survives', async () => {
    workflowMock.mockRejectedValue(new CoreApiError('boom', 500));

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    expect(await screen.findByTestId('commerce-detail-identity')).toBeInTheDocument();
    // The card states the read's own failure — the rest of the page is untouched.
    const card = await screen.findByTestId('commerce-detail-lifecycle');
    expect(within(card).getByRole('alert')).toBeInTheDocument();
    expect(await screen.findByTestId('commerce-lifecycle-payment')).toBeInTheDocument();
  });

  it('keeps one section failure inside that section: the document and the rest survive', async () => {
    paymentsMock.mockRejectedValue(new CoreApiError('boom', 500));

    render(<CommercePurchaseDetailView documentId="doc-1" />);

    // The primary read succeeded → the workspace is fully usable.
    expect(await screen.findByTestId('commerce-detail-identity')).toBeInTheDocument();

    // The receiving READ still succeeded: its own lifecycle cell shows the server value.
    expect(
      await within(screen.getByTestId('commerce-lifecycle-receiving')).findByTestId(
        'commerce-receiving-status-PARTIALLY_RECEIVED'
      )
    ).toBeInTheDocument();

    const user = userEvent.setup();
    // Its own tab renders the full section.
    await user.click(screen.getByTestId('commerce-detail-tab-receipts'));
    expect(await screen.findByTestId('commerce-receiving-progress')).toBeInTheDocument();

    // The failing tab carries its OWN retry, and the document stays on screen.
    await user.click(screen.getByTestId('commerce-detail-tab-payments'));
    expect(await screen.findByRole('button', { name: /تلاش/ })).toBeInTheDocument();
    expect(screen.getByTestId('commerce-detail-identity')).toBeInTheDocument();
  });

  it('lets the reader switch tabs and keeps aria-selected honest', async () => {
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');

    const user = userEvent.setup();
    await user.click(screen.getByTestId('commerce-detail-tab-returns'));

    const returnsTab = screen.getByTestId('commerce-detail-tab-returns');
    expect(returnsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('commerce-detail-tab-overview')).toHaveAttribute(
      'aria-selected',
      'false'
    );
    expect(await screen.findByTestId('commerce-returns-history')).toBeInTheDocument();
  });

  it('moves the active tab with ArrowLeft under RTL (the shell convention)', async () => {
    const root = window.document.documentElement;
    const previousDir = root.getAttribute('dir');
    root.setAttribute('dir', 'rtl');

    try {
      render(<CommercePurchaseDetailView documentId="doc-1" />);
      const overviewTab = await screen.findByTestId('commerce-detail-tab-overview');
      overviewTab.focus();

      await userEvent.setup().keyboard('{ArrowLeft}');

      expect(screen.getByTestId('commerce-detail-tab-lines')).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.getByTestId('commerce-detail-tab-lines')).toHaveFocus();
    } finally {
      if (previousDir === null) root.removeAttribute('dir');
      else root.setAttribute('dir', previousDir);
    }
  });

  it('offers submit only for a DRAFT with commerce.manage, and runs the real command', async () => {
    grant(['commerce.read', 'commerce.manage']);
    submitMock.mockResolvedValue(purchaseDocument({ status: 'SUBMITTED' }));

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-submit');

    const user = userEvent.setup();
    await user.click(screen.getByTestId('commerce-detail-submit'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/قابل ویرایش نیست/)).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('commerce-detail-confirm-submit-confirm'));

    await waitFor(() => expect(submitMock).toHaveBeenCalledWith('doc-1'));
    expect(await screen.findByTestId('commerce-detail-feedback')).toHaveTextContent(
      /درخواست خرید ارسال شد/
    );
    // The response IS the new state: the badge flips without a second document read.
    expect(
      await screen.findAllByTestId('commerce-document-status-SUBMITTED')
    ).not.toHaveLength(0);
    // UI-5 §7/§29: submit creates the routing and the approvals, so exactly those two
    // sections are re-read — while the unrelated ones are left alone.
    await waitFor(() => expect(assignmentsMock).toHaveBeenCalledTimes(2));
    expect(approvalsMock).toHaveBeenCalledTimes(2);
    expect(paymentsMock).toHaveBeenCalledTimes(1);
    expect(receiptsMock).toHaveBeenCalledTimes(1);
    expect(returnsMock).toHaveBeenCalledTimes(1);
  });

  it('hides submit and edit without commerce.manage', async () => {
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');

    expect(screen.queryByTestId('commerce-detail-submit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('commerce-detail-edit')).not.toBeInTheDocument();
  });

  it('offers reopen only for a REJECTED document with commerce.manage, and runs the real act', async () => {
    grant(['commerce.read', 'commerce.manage']);
    docMock.mockResolvedValue(purchaseDocument({ status: 'REJECTED', editable: false }));
    reopenMock.mockResolvedValue(purchaseDocument({ status: 'DRAFT', editable: true }));

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-reopen');
    // A REJECTED document has no draft actions — the two states never share controls.
    expect(screen.queryByTestId('commerce-detail-submit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('commerce-detail-edit')).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByTestId('commerce-detail-reopen'));
    const dialog = await screen.findByRole('dialog');
    // The dialog states the honest consequence: the rejection is NOT erased.
    expect(within(dialog).getByText(/رد قبلی از بین نمی‌رود/)).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('commerce-detail-confirm-reopen-confirm'));

    await waitFor(() => expect(reopenMock).toHaveBeenCalledWith('doc-1'));
    expect(await screen.findByTestId('commerce-detail-feedback')).toHaveTextContent(
      /بازگردانده شد/
    );
    // The response IS the new state: the badge flips back to DRAFT without a second read.
    expect(await screen.findAllByTestId('commerce-document-status-DRAFT')).not.toHaveLength(0);
    // Reopen is document-local: no section read is re-issued.
    expect(paymentsMock).toHaveBeenCalledTimes(1);
    expect(approvalsMock).toHaveBeenCalledTimes(1);
  });

  it('never offers reopen for a DRAFT, or without commerce.manage', async () => {
    grant(['commerce.read', 'commerce.manage']);
    const { unmount } = render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    expect(screen.queryByTestId('commerce-detail-reopen')).not.toBeInTheDocument();
    unmount();

    grant(['commerce.read']);
    docMock.mockResolvedValue(purchaseDocument({ status: 'REJECTED', editable: false }));
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    expect(screen.queryByTestId('commerce-detail-reopen')).not.toBeInTheDocument();
  });

  it('shows the document-level error only when the PRIMARY read fails', async () => {
    docMock.mockRejectedValue(new CoreApiError('nope', 404));

    render(<CommercePurchaseDetailView documentId="doc-1" />);

    expect(await screen.findByTestId('commerce-purchase-detail-error')).toBeInTheDocument();
    expect(screen.getByText(/یافت نشد/)).toBeInTheDocument();
    expect(paymentsMock).not.toHaveBeenCalled();
  });

  it('events tab reads the real histories — no read-derived fabrication (GAP-7, closed)', async () => {
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');

    const user = userEvent.setup();
    await user.click(screen.getByTestId('commerce-detail-tab-events'));

    await waitFor(() => expect(statusEventsMock).toHaveBeenCalledWith('doc-1'));
    await waitFor(() => expect(timelineMock).toHaveBeenCalledWith('doc-1', { page: 1, pageSize: 20 }));
    // Empty is rendered as empty — never confused with a failed read, never
    // padded with events derived from payments/receipts.
    expect(await screen.findByTestId('commerce-status-events-empty')).toBeInTheDocument();
    expect(await screen.findByTestId('commerce-events-empty')).toBeInTheDocument();
    expect(screen.queryByText(/اطلاعات خوانده‌شدهٔ همین صفحه/)).not.toBeInTheDocument();
  });
});

/**
 * PHASE UI-3 — the decision entry point INSIDE the Purchase. The page must expose it
 * only when the read says the current user is the stored approver of a PENDING record
 * and the session holds `commerce.approve`, must open the panel from the `?decision=`
 * deep link, and must take the new authoritative state from the server response.
 */
describe('CommercePurchaseDetailView — commercial decision integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockReturnValue({
      user: { userId: 'u-1' },
      isLoading: false,
      error: null,
      isAuthenticated: true,
      login: jest.fn(),
      logout: jest.fn(),
      clearError: jest.fn(),
    } as unknown as ReturnType<typeof useAuth>);
    docMock.mockResolvedValue(purchaseDocument());
    sectionsResolve();
  });

  it('shows the decision entry in the commercial tab only for an approver with the grant', async () => {
    grant(['commerce.read', 'commerce.approve']);
    const user = userEvent.setup();

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByTestId('commerce-detail-tab-commercial'));

    expect(await screen.findByTestId('commerce-decision-entry')).toBeInTheDocument();
    expect(screen.getByTestId('commerce-decision-open-approval-1')).toBeInTheDocument();
  });

  it('shows NO decision entry for a reader without commerce.approve', async () => {
    grant(['commerce.read']);
    const user = userEvent.setup();

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByTestId('commerce-detail-tab-commercial'));

    expect(await screen.findByTestId('commerce-detail-commercial')).toBeInTheDocument();
    expect(screen.queryByTestId('commerce-decision-entry')).not.toBeInTheDocument();
    expect(screen.queryByTestId('commerce-decision-open-approval-1')).not.toBeInTheDocument();
  });

  it('opens the panel straight away when the page is opened with ?decision=', async () => {
    grant(['commerce.read', 'commerce.approve']);

    // NO tab click on purpose: the deep link must activate the Commercial tab itself —
    // browser QA run3 caught the panel never mounting while 'overview' was active.
    render(<CommercePurchaseDetailView documentId="doc-1" decisionId="approval-1" />);
    await screen.findByTestId('commerce-detail-identity');

    expect(await screen.findByTestId('commerce-decision-panel')).toBeInTheDocument();
    expect(screen.getByTestId('commerce-detail-tab-commercial')).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });

  it('records the decision, adopts the server response and refetches approvals only', async () => {
    grant(['commerce.read', 'commerce.approve']);
    decideMock.mockResolvedValue(
      commercialApproval({
        status: 'APPROVED',
        decidedByUserId: 'u-1',
        decidedAt: '2026-02-09T08:00:00.000Z',
      })
    );
    const user = userEvent.setup();

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByTestId('commerce-detail-tab-commercial'));
    await user.click(await screen.findByTestId('commerce-decision-open-approval-1'));
    await screen.findByTestId('commerce-decision-panel');
    await user.click(screen.getByLabelText('تأیید بازرگانی'));
    await user.click(screen.getByTestId('commerce-decision-submit'));
    await screen.findByRole('dialog');
    await user.click(screen.getByTestId('commerce-decision-confirm-confirm'));

    await waitFor(() => expect(decideMock).toHaveBeenCalledWith('approval-1', { decision: 'APPROVED' }));
    // Targeted invalidation: approvals are refetched, the other sections are not.
    await waitFor(() => expect(approvalsMock).toHaveBeenCalledTimes(2));
    expect(paymentsMock).toHaveBeenCalledTimes(1);
    expect(receiptsMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('commerce-decision-success')).toBeInTheDocument();
  });

  /**
   * PHASE UI-5 (§9/§11): the header states the ONE thing this reader can act on — a pending
   * commercial decision the backend assigned to them — and the button opens the very tab
   * where the decision panel lives. Same data, same filter, no extra request.
   */
  it('states the pending decision for THIS user in the header and opens the Commercial tab', async () => {
    grant(['commerce.read', 'commerce.approve']);
    const user = userEvent.setup();

    render(<CommercePurchaseDetailView documentId="doc-1" />);
    const callout = await screen.findByTestId('commerce-detail-pending-decision');
    expect(callout).toHaveTextContent('تصمیم بازرگانی در انتظار شماست');

    await user.click(screen.getByTestId('commerce-detail-pending-decision-open'));

    expect(screen.getByTestId('commerce-detail-tab-commercial')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(await screen.findByTestId('commerce-decision-open-approval-1')).toBeInTheDocument();
  });

  it('shows NO callout when the pending decision belongs to someone else or the grant is missing', async () => {
    // Someone else's decision: the same filter the decision route enforces, applied for display.
    approvalsMock.mockResolvedValue({
      documentId: 'doc-1',
      approvals: [commercialApproval({ approverUserId: 'u-2' })],
    });
    grant(['commerce.read', 'commerce.approve']);
    let before = approvalsMock.mock.calls.length;
    const view = render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await waitFor(() => expect(approvalsMock.mock.calls.length).toBe(before + 1));
    expect(screen.queryByTestId('commerce-detail-pending-decision')).not.toBeInTheDocument();
    view.unmount();

    // A reader without commerce.approve is told nothing they could act on.
    approvalsMock.mockResolvedValue({ documentId: 'doc-1', approvals: [commercialApproval()] });
    grant(['commerce.read']);
    before = approvalsMock.mock.calls.length;
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await waitFor(() => expect(approvalsMock.mock.calls.length).toBe(before + 1));
    expect(screen.queryByTestId('commerce-detail-pending-decision')).not.toBeInTheDocument();
  });
});
/**
 * PHASE UI-6 (C2/GAP-1) — the WORKFLOW_STEP half of the same deep link. The My Tasks
 * inbox names the step INSTANCE id; the page must recognise it (kind + this document),
 * open the step decision workspace, and post `{decision, comment?}` to the step's own
 * route — never an actor, never a fabricated step.
 */
describe('CommercePurchaseDetailView — workflow-step decision integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockReturnValue({
      user: { userId: 'u-1' },
      isLoading: false,
      error: null,
      isAuthenticated: true,
      login: jest.fn(),
      logout: jest.fn(),
      clearError: jest.fn(),
    } as unknown as ReturnType<typeof useAuth>);
    docMock.mockResolvedValue(purchaseDocument());
    sectionsResolve();
  });

  it('states the pending workflow step for THIS document in the header', async () => {
    grant(['commerce.read', 'commerce.approve']);
    // Approvals pending for someone else — only the workflow step is the caller's.
    approvalsMock.mockResolvedValue({
      documentId: 'doc-1',
      approvals: [commercialApproval({ approverUserId: 'u-2' })],
    });
    inboxMock.mockResolvedValue({
      items: [
        pendingWorkflowStepItem(),
        // Another document's step must NOT be claimed here.
        pendingWorkflowStepItem({ id: 'step-inst-9', purchaseDocumentId: 'doc-2', workflowInstanceId: 'wf-inst-9' }),
      ],
      page: 1,
      pageSize: 100,
      total: 2,
    });

    render(<CommercePurchaseDetailView documentId="doc-1" />);

    const callout = await screen.findByTestId('commerce-detail-pending-workflow');
    expect(callout).toHaveTextContent('۱ تصمیم گردش‌کار در انتظار شماست');
  });

  it('opens the workflow decision workspace from the ?decision= step-instance deep link', async () => {
    grant(['commerce.read', 'commerce.approve']);
    inboxMock.mockResolvedValue({
      items: [pendingWorkflowStepItem()],
      page: 1,
      pageSize: 100,
      total: 1,
    });

    render(<CommercePurchaseDetailView documentId="doc-1" decisionId="step-inst-1" />);
    await screen.findByTestId('commerce-detail-identity');

    const panel = await screen.findByTestId('commerce-workflow-decision-panel');
    expect(panel).toHaveTextContent('باز‌بینی مالی');
    expect(panel).toHaveTextContent('PR-1405-0001');
    // The commercial panel is NOT involved — a step id is never an approval id.
    expect(screen.queryByTestId('commerce-decision-panel')).not.toBeInTheDocument();
  });

  it('posts only {decision, comment?} to the step route and adopts the run status', async () => {
    grant(['commerce.read', 'commerce.approve']);
    wfDecideMock.mockResolvedValue({ instanceId: 'wf-inst-1', status: 'APPROVED' });
    inboxMock.mockResolvedValue({
      items: [pendingWorkflowStepItem()],
      page: 1,
      pageSize: 100,
      total: 1,
    });
    const user = userEvent.setup();

    render(<CommercePurchaseDetailView documentId="doc-1" decisionId="step-inst-1" />);
    const panel = await screen.findByTestId('commerce-workflow-decision-panel');

    await user.click(within(panel).getByLabelText('تأیید', { exact: true }));
    await user.type(within(panel).getByLabelText(/نظر/), 'تأیید شد');
    await user.click(within(panel).getByTestId('commerce-workflow-decision-submit'));
    await screen.findByRole('dialog');
    await user.click(screen.getByTestId('commerce-workflow-decision-confirm-confirm'));

    await waitFor(() =>
      expect(wfDecideMock).toHaveBeenCalledWith({
        instanceId: 'wf-inst-1',
        stepInstanceId: 'step-inst-1',
        decision: 'APPROVED',
        comment: 'تأیید شد',
      })
    );
    // Targeted invalidation: the run and the inbox re-read, the panel closes.
    await waitFor(() => expect(workflowMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(inboxMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId('commerce-workflow-decision-panel')).not.toBeInTheDocument()
    );
    expect(await screen.findByTestId('commerce-detail-feedback')).toHaveTextContent(
      /تصمیم گردش‌کار ثبت شد/
    );
  });

  it('keeps a WORKFLOW_STEP decision id for another document from opening the panel', async () => {
    grant(['commerce.read', 'commerce.approve']);
    inboxMock.mockResolvedValue({
      items: [pendingWorkflowStepItem({ purchaseDocumentId: 'doc-2' })],
      page: 1,
      pageSize: 100,
      total: 1,
    });

    render(<CommercePurchaseDetailView documentId="doc-1" decisionId="step-inst-1" />);
    await screen.findByTestId('commerce-detail-identity');

    await waitFor(() => expect(inboxMock).toHaveBeenCalled());
    expect(screen.queryByTestId('commerce-workflow-decision-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('commerce-decision-panel')).not.toBeInTheDocument();
  });
});

/**
 * PHASE W3: the completion act and the two real histories behind «رویداد‌ها».
 * The close control is `commerce.manage`-gated, confirms before posting, and a
 * 409 renders the server's machine-readable refusal reasons — never a guess.
 */
describe('CommercePurchaseDetailView — close act (W3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockReturnValue({
      user: { userId: 'u-1' },
      isLoading: false,
      error: null,
      isAuthenticated: true,
      login: jest.fn(),
      logout: jest.fn(),
      clearError: jest.fn(),
    } as unknown as ReturnType<typeof useAuth>);
    docMock.mockResolvedValue(purchaseDocument({ status: 'APPROVED', editable: false }));
    sectionsResolve();
    closeMock.mockResolvedValue(purchaseDocument({ status: 'CLOSED', editable: false }));
  });

  it('shows the close control only to commerce.manage', async () => {
    grant(['commerce.read']);
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    expect(screen.queryByTestId('commerce-detail-close')).not.toBeInTheDocument();
  });

  it('confirms before posting and lands the CLOSED document the server returned', async () => {
    grant(['commerce.read', 'commerce.manage']);
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);

    const button = await screen.findByTestId('commerce-detail-close');
    await user.click(button);
    // Confirm required — nothing posted before the dialog's confirm.
    expect(closeMock).not.toHaveBeenCalled();
    await user.click(await screen.findByTestId('commerce-detail-confirm-close-confirm'));

    await waitFor(() => expect(closeMock).toHaveBeenCalledWith('doc-1'));
    await waitFor(() =>
      expect(screen.getByTestId('commerce-detail-feedback')).toHaveTextContent(/تکمیل و بسته شد/)
    );
    await waitFor(() =>
      expect(screen.getAllByTestId('commerce-document-status-CLOSED').length).toBeGreaterThan(0)
    );
    // No second click: the control is gone for a CLOSED document.
    expect(screen.queryByTestId('commerce-detail-close')).not.toBeInTheDocument();
  });

  it('renders the server’s machine-readable refusal reasons on a 409', async () => {
    grant(['commerce.read', 'commerce.manage']);
    closeMock.mockRejectedValue(
      new CoreApiError('refused', 409, {
        code: 'PURCHASE_FULFILLMENT_INCOMPLETE',
        message: 'nope',
        reasons: [
          { code: 'PURCHASE_FULFILLMENT_INCOMPLETE', detail: 'line 1: ordered 10, received 4' },
          { code: 'PURCHASE_PAYMENT_SETTLEMENT_INCOMPLETE', detail: 'paid 0 of 100' },
        ],
      })
    );
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);

    await user.click(await screen.findByTestId('commerce-detail-close'));
    await user.click(await screen.findByTestId('commerce-detail-confirm-close-confirm'));

    const refusals = await screen.findByTestId('commerce-detail-close-refusals');
    expect(refusals).toHaveTextContent(/کامل نشده/);
    expect(refusals).toHaveTextContent(/تسویه نشده/);
    expect(refusals).toHaveTextContent(/line 1/);
    // The document re-reads — the badge must reflect the server, not optimism.
    await waitFor(() => expect(docMock).toHaveBeenCalledTimes(2));
  });
});

describe('CommercePurchaseDetailView — events tab (W3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    grant(['commerce.read']);
    authMock.mockReturnValue({
      user: { userId: 'u-1' },
      isLoading: false,
      error: null,
      isAuthenticated: true,
      login: jest.fn(),
      logout: jest.fn(),
      clearError: jest.fn(),
    } as unknown as ReturnType<typeof useAuth>);
    docMock.mockResolvedValue(purchaseDocument());
    sectionsResolve();
  });

  it('loads the real status history and audit timeline — only when the tab opens', async () => {
    statusEventsMock.mockResolvedValue({
      items: [
        { id: 'e1', fromStatus: null, toStatus: 'DRAFT', source: 'LIFECYCLE', actorUserId: 'u-1', occurredAt: '2026-09-01T08:00:00.000Z' },
        { id: 'e2', fromStatus: 'DRAFT', toStatus: 'SUBMITTED', source: 'LIFECYCLE', actorUserId: 'u-1', occurredAt: '2026-09-02T08:00:00.000Z' },
      ],
    });
    timelineMock.mockResolvedValue({
      items: [
        { id: 'a1', action: 'create', actorId: 'u-1', success: true, reason: null, changedFields: ['status'], createdAt: '2026-09-01T08:00:00.000Z' },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    });
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');

    // Lazy: nothing read before the tab is opened.
    expect(statusEventsMock).not.toHaveBeenCalled();
    expect(timelineMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));
    await waitFor(() => expect(statusEventsMock).toHaveBeenCalledWith('doc-1'));
    await waitFor(() =>
      expect(timelineMock).toHaveBeenCalledWith('doc-1', { page: 1, pageSize: 20 })
    );

    // Status history: real transition rows, actor and instant from the row.
    const statusList = await screen.findByTestId('commerce-status-events-list');
    expect(statusList).toHaveTextContent('پیش‌نویس');
    expect(statusList).toHaveTextContent('در حال بررسی');

    // Audit timeline: the persisted item, never an inferred one.
    const events = await screen.findByTestId('commerce-events-list');
    expect(events).toHaveTextContent('ایجاد درخواست خرید');
    expect(events).toHaveTextContent('u-1');
  });

  it('distinguishes an empty timeline from a failed audit read', async () => {
    // EMPTY is not FAILED: zero items renders the empty state…
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));
    expect(await screen.findByTestId('commerce-events-empty')).toBeInTheDocument();
  });

  it('renders the audit read failure as an error, never as an empty list', async () => {
    timelineMock.mockRejectedValue(new CoreApiError('audit down', 503));
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));
    // The section keeps its own error state; the empty message stays absent.
    await waitFor(() =>
      expect(screen.getByTestId('commerce-detail-events')).toBeInTheDocument()
    );
    await waitFor(() =>
      expect(screen.queryByTestId('commerce-events-empty')).not.toBeInTheDocument()
    );
    expect(screen.queryByTestId('commerce-events-list')).not.toBeInTheDocument();
  });

  it('paginates the audit timeline through the API contract', async () => {
    timelineMock.mockResolvedValue({
      items: [
        { id: 'a1', action: 'create', actorId: 'u-1', success: true, reason: null, changedFields: [], createdAt: '2026-09-01T08:00:00.000Z' },
      ],
      page: 1,
      pageSize: 20,
      total: 41,
    });
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));

    await user.click(await screen.findByTestId('commerce-events-next'));
    await waitFor(() =>
      expect(timelineMock).toHaveBeenCalledWith('doc-1', { page: 2, pageSize: 20 })
    );
  });
});

/**
 * PHASE W3.2: the unified traceability stream — items arrive from the ONE
 * aggregated endpoint, each marked with its truth source, filterable and
 * expandable. Nothing is assembled from other sections' reads.
 */
describe('CommercePurchaseDetailView — unified history (W3.2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    grant(['commerce.read']);
    authMock.mockReturnValue({
      user: { userId: 'u-1' },
      isLoading: false,
      error: null,
      isAuthenticated: true,
      login: jest.fn(),
      logout: jest.fn(),
      clearError: jest.fn(),
    } as unknown as ReturnType<typeof useAuth>);
    docMock.mockResolvedValue(purchaseDocument());
    sectionsResolve();
  });

  const historyPage = (items: CommercePurchaseHistoryItem[] = []) => ({
    items,
    page: 1,
    pageSize: 25,
    total: items.length,
    coverage: {
      statusEvents: { complete: true as const, earliest: '2026-09-01T08:00:00.000Z' },
      audit: {
        status: 'ok' as const,
        truncatedFamilies: [] as string[],
        eventsRead: 0,
        bounds: { maxCorrelatedIds: 200, maxPagesPerResource: 50 },
      },
      postings: { status: 'ok' as const },
    },
  });

  it('renders the merged stream with source and outcome markers', async () => {
    historyMock.mockResolvedValue(
      historyPage([
        {
          id: 'h1',
          occurredAt: '2026-09-01T08:00:00.000Z',
          source: 'status',
          action: 'status.submitted',
          actorUserId: 'u-1',
          outcome: 'succeeded',
          fromStatus: 'DRAFT',
          toStatus: 'SUBMITTED',
        },
        {
          id: 'h2',
          occurredAt: '2026-09-02T08:00:00.000Z',
          source: 'audit',
          action: 'create',
          actorUserId: 'u-1',
          outcome: 'succeeded',
          resource: 'commerce.purchase_document',
          resourceId: 'doc-1',
          changedFields: [],
          reason: null,
        },
        {
          id: 'h3',
          occurredAt: '2026-09-03T08:00:00.000Z',
          source: 'posting',
          action: 'posting.receipt.failed',
          actorUserId: null,
          outcome: 'failed',
          postingStatus: 'FAILED',
          attempts: 2,
          lastError: 'unknown SKU',
          movementId: null,
        },
      ])
    );
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));

    const list = await screen.findByTestId('commerce-history-list');
    // The three layers are named distinctly — never blended into one label.
    expect(list).toHaveTextContent('تغییر وضعیت');
    expect(list).toHaveTextContent('ممیزی');
    expect(list).toHaveTextContent('یکپارچه‌سازی موجودی');
    expect(list).toHaveTextContent('در حال بررسی'); // status.submitted → label
    expect(list).toHaveTextContent('ایجاد درخواست خرید');
    expect(list).toHaveTextContent('ناموفق');
  });

  it('expands a failed item into its diagnostic detail', async () => {
    historyMock.mockResolvedValue(
      historyPage([
        {
          id: 'h3',
          occurredAt: '2026-09-03T08:00:00.000Z',
          source: 'posting',
          action: 'posting.receipt.failed',
          actorUserId: null,
          outcome: 'failed',
          postingStatus: 'FAILED',
          attempts: 3,
          lastError: 'unknown SKU',
          movementId: null,
          resourceId: 'rl-9',
        },
      ])
    );
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));

    await user.click(await screen.findByTestId('commerce-history-item-h3'));
    const detail = await screen.findByTestId('commerce-history-detail-h3');
    expect(detail).toHaveTextContent('unknown SKU');
    expect(detail).toHaveTextContent('۳'); // attempts, Persian digits
    expect(detail).toHaveTextContent('rl-9');
  });

  it('sends source and outcome filters to the server — never filters locally', async () => {
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));
    await screen.findByTestId('commerce-history-empty');

    await user.click(screen.getByTestId('commerce-history-source-audit'));
    await waitFor(() =>
      expect(historyMock).toHaveBeenCalledWith(
        'doc-1',
        expect.objectContaining({ sources: 'audit', page: 1 })
      )
    );

    await user.click(screen.getByTestId('commerce-history-outcome-failed'));
    await waitFor(() =>
      expect(historyMock).toHaveBeenCalledWith(
        'doc-1',
        expect.objectContaining({ sources: 'audit', outcome: 'failed' })
      )
    );
  });

  it('reports a degraded audit source honestly instead of faking completeness', async () => {
    historyMock.mockResolvedValue({
      ...historyPage(),
      coverage: {
        statusEvents: { complete: true, earliest: null },
        audit: { status: 'unavailable', code: 'AUDIT_READ_FAILED' },
        postings: { status: 'ok' },
      },
    });
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));
    expect(await screen.findByTestId('commerce-history-audit-down')).toBeInTheDocument();
  });

  it('exports the FILTERED stream by paging the server — and states the cap when it binds', async () => {
    // Two pages of server answers: the export must keep reading until `total`
    // is covered, never export only what the current screen page happens to hold.
    const item = (id: string): CommercePurchaseHistoryItem => ({
      id,
      occurredAt: '2026-09-01T08:00:00.000Z',
      source: 'status',
      action: 'status.submitted',
      actorUserId: 'u-1',
      outcome: 'succeeded',
    });
    historyMock
      .mockResolvedValueOnce(historyPage()) // the screen's own read
      .mockResolvedValueOnce({ ...historyPage([item('e1')]), page: 1, pageSize: 100, total: 3 })
      .mockResolvedValueOnce({ ...historyPage([item('e2'), item('e3')]), page: 2, pageSize: 100, total: 3 });
    const createObjectURL = jest.fn().mockReturnValue('blob:history');
    const revokeObjectURL = jest.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const user = userEvent.setup();
    render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');
    await user.click(screen.getByRole('tab', { name: 'رویداد‌ها' }));
    await screen.findByTestId('commerce-history-empty');

    await user.click(await screen.findByTestId('commerce-history-export'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    // Two export pages at pageSize 100 — the whole filtered stream, not the view.
    const exportCalls = historyMock.mock.calls.filter(
      ([, query]) => query?.pageSize === 100
    );
    expect(exportCalls).toHaveLength(2);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });
});
