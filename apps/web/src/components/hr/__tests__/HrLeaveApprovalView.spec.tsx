import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { HrLeaveApprovalView } from '../HrLeaveApprovalView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreApiError } from '@/lib/core-http';
import { fetchMyLeaveApprovals, type HrLeaveApprovalQueueItem } from '@/lib/hr-api';
import { approveLeaveRequest, rejectLeaveRequest } from '@/lib/hr-leave-approval-api';
import { executableSource } from './source-scan';

/**
 * The MANAGER leave approval queue (`/home/hr/leave/approvals`).
 *
 * WHAT THESE SPECS ARE FOR. The claims worth pinning here are the ones only THIS screen can get
 * wrong:
 *
 *   * that the queue read answers to `hr.leave.approve` ALONE, and that a caller without it issues
 *     NO request at all — asserted as an ABSENT call, not merely a hidden table;
 *   * that the endpoint's shape is honoured: a bare array, no query, no parameter, no paging —
 *     because the server resolved the awaiting steps from the actor;
 *   * that the decision goes to `POST /hr/leave-requests/:id/approve|reject` with the REQUEST id —
 *     `approvalInstance.leaveRequestId`, never the step's own id — and at most a `reason`;
 *   * that a rejection states why BEFORE it is sent (the DTO requires a non-blank reason);
 *   * that the queue is refetched after a decision, so what remains waiting is the server's answer;
 *   * that an EMPTY queue is stated as the absence of work rather than as an error.
 *
 * THE PERMISSION SIGNAL IS STUBBED, THE CLIENT IS NOT. `useCorePermissions` is mocked because a
 * spec cannot enrol a user; the api modules are mocked so no network is touched, but every
 * assertion about WHAT was called is made on the real production functions' call arguments.
 */

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchMyLeaveApprovals: jest.fn(),
}));

jest.mock('@/lib/hr-leave-approval-api', () => ({
  ...jest.requireActual('@/lib/hr-leave-approval-api'),
  approveLeaveRequest: jest.fn(),
  rejectLeaveRequest: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const queueMock = fetchMyLeaveApprovals as jest.MockedFunction<typeof fetchMyLeaveApprovals>;
const approveMock = approveLeaveRequest as jest.MockedFunction<typeof approveLeaveRequest>;
const rejectMock = rejectLeaveRequest as jest.MockedFunction<typeof rejectLeaveRequest>;

const APPROVE = 'hr.leave.approve';

function grant(permissions: string[], isLoading = false) {
  permissionsMock.mockReturnValue({
    permissions,
    roles: [],
    highestRole: null,
    isLoading,
    error: null,
    status: null,
    reload: jest.fn(),
  });
}

/**
 * One awaiting STEP, as `listAwaitingSteps` emits it: the step-instance scalars, the two labelled
 * relations, and the projected instance carrying the request id and the snapshotted day range.
 * `requestStartDate`/`requestEndDate` keep the raw `Date` serialisation — the projection is not
 * passed through `serializeInstance`, so a fixture carrying an ISO midnight is the honest shape.
 */
function queueItem(overrides: Partial<HrLeaveApprovalQueueItem> = {}): HrLeaveApprovalQueueItem {
  return {
    id: 'step-1',
    approvalInstanceId: 'inst-1',
    approvalStepDefinitionId: 'def-step-1',
    order: 1,
    status: 'ACTIVE',
    resolvedApproverEmployeeId: 'emp-mgr',
    resolutionReason: 'PRIMARY',
    resolutionSignal: null,
    decision: null,
    decidedByEmployeeId: null,
    decisionReason: null,
    decidedAt: null,
    ruleVersionLabel: 'v1',
    resolvedApproverEmployee: { id: 'emp-mgr', employeeCode: 'E-2001' },
    decidedByEmployee: null,
    approvalInstance: {
      id: 'inst-1',
      leaveRequestId: 'lr-1',
      requestStartDate: '2026-09-20T00:00:00.000Z',
      requestEndDate: '2026-09-22T00:00:00.000Z',
      stepCount: 2,
    },
    ...overrides,
  };
}

/**
 * The shipped source, so an absence can be asserted where it would actually appear — see
 * `source-scan` for why comments are stripped: the file legitimately DISCUSSES the grants it does
 * not consult.
 */
const VIEW_SOURCE = executableSource('src/components/hr/HrLeaveApprovalView.tsx');

beforeEach(() => {
  jest.clearAllMocks();
  grant([APPROVE]);
  queueMock.mockResolvedValue([queueItem()]);
  approveMock.mockResolvedValue({} as never);
  rejectMock.mockResolvedValue({} as never);
});

describe('the grant, and the single read it covers', () => {
  it('reads the queue through the real client, with NO argument at all', async () => {
    render(<HrLeaveApprovalView />);

    await waitFor(() => expect(queueMock).toHaveBeenCalled());
    // No query, no page, no actor: the queue is resolved from the authenticated actor SERVER-side,
    // which is what makes it a queue rather than a search.
    expect(queueMock).toHaveBeenCalledWith();
    expect(queueMock.mock.calls[0]).toHaveLength(0);
  });

  it('issues NO request at all when the actor holds no hr.leave.approve', async () => {
    grant([]);
    render(<HrLeaveApprovalView />);

    await waitFor(() => expect(screen.getByText(/hr\.leave\.approve/)).toBeInTheDocument());
    // The refusal is stated, and NOTHING is attempted: a read that would 403 is a request the
    // grants do not cover.
    expect(queueMock).not.toHaveBeenCalled();
    expect(approveMock).not.toHaveBeenCalled();
    expect(rejectMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('hr-leave-approval-queue')).not.toBeInTheDocument();
  });

  it('does not consult hr.leave.read, which is a different surface’s grant', async () => {
    // Holding ONLY the approval grant must be sufficient to do the job that grant names.
    grant([APPROVE]);
    render(<HrLeaveApprovalView />);

    await waitFor(() => expect(queueMock).toHaveBeenCalled());
    expect(VIEW_SOURCE).not.toContain('hr.leave.read');
    expect(screen.getByTestId('hr-leave-approval-queue')).toBeInTheDocument();
  });

  it('waits for the permission signal before reading anything', async () => {
    grant([APPROVE], true);
    render(<HrLeaveApprovalView />);

    // Still loading: no read may race the answer that decides whether the read is allowed.
    expect(queueMock).not.toHaveBeenCalled();
  });
});

describe('the queue itself', () => {
  it('lists the rows the server returned, with their snapshotted period and step', async () => {
    queueMock.mockResolvedValue([queueItem({ id: 'step-7' })]);

    render(<HrLeaveApprovalView />);

    expect(await screen.findByTestId('hr-leave-approval-row-step-7')).toBeInTheDocument();
    // The day range is labelled in the reader's calendar — ۱۴۰۵/۰۶/۲۹ – ۱۴۰۵/۰۶/۳۱.
    expect(screen.getByTestId('hr-leave-approval-row-range-step-7')).toHaveTextContent(
      '۱۴۰۵/۰۶/۲۹ – ۱۴۰۵/۰۶/۳۱'
    );
    expect(screen.getByTestId('hr-leave-approval-step-step-7')).toHaveTextContent('مرحلهٔ ۱ از ۲');
    expect(screen.getByTestId('hr-leave-approval-row-status-step-7')).toHaveTextContent(
      'در نوبت تصمیم'
    );
  });

  it('states an EMPTY queue as the absence of work, not as a failure', async () => {
    queueMock.mockResolvedValue([]);

    render(<HrLeaveApprovalView />);

    expect(await screen.findByText(/در نوبت تأیید شما نیست/)).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-approval-queue')).not.toBeInTheDocument();
  });

  it('surfaces a failed read with a retry that re-issues the queue request', async () => {
    queueMock.mockRejectedValueOnce(new CoreApiError('خطای سرور', 500));
    queueMock.mockResolvedValueOnce([queueItem()]);

    render(<HrLeaveApprovalView />);

    expect(await screen.findByText('خطای سرور')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));

    await waitFor(() => expect(queueMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('hr-leave-approval-row-step-1')).toBeInTheDocument();
  });

  it('offers NO pagination and NO total, because the route implements neither', async () => {
    render(<HrLeaveApprovalView />);

    expect(await screen.findByTestId('hr-leave-approval-row-step-1')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-team-prev')).not.toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-team-next')).not.toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-team-total')).not.toBeInTheDocument();
  });
});

describe('the decision', () => {
  it('approves through the REQUEST id — approvalInstance.leaveRequestId, never the step id', async () => {
    render(<HrLeaveApprovalView />);

    await userEvent.click(await screen.findByTestId('hr-leave-approval-approve-step-1'));

    await waitFor(() => expect(approveMock).toHaveBeenCalledWith('lr-1', {}));
    expect(approveMock).toHaveBeenCalledTimes(1);
    expect(rejectMock).not.toHaveBeenCalled();
  });

  it('refetches the queue after an approval — what remains waiting is the server’s answer', async () => {
    queueMock.mockResolvedValueOnce([queueItem()]);
    queueMock.mockResolvedValueOnce([]);

    render(<HrLeaveApprovalView />);
    await userEvent.click(await screen.findByTestId('hr-leave-approval-approve-step-1'));

    await waitFor(() => expect(queueMock).toHaveBeenCalledTimes(2));
    // The decided step leaves the queue because the server says so, not because a row was spliced.
    expect(await screen.findByText(/در نوبت تأیید شما نیست/)).toBeInTheDocument();
  });

  it('refuses to send a rejection without a stated reason', async () => {
    render(<HrLeaveApprovalView />);

    await userEvent.click(await screen.findByTestId('hr-leave-approval-reject-step-1'));

    const submit = screen.getByTestId('hr-leave-approval-reject-submit-step-1');
    // The DTO requires a non-blank reason; the button states the rule rather than discovering a 400.
    expect(submit).toBeDisabled();
    await userEvent.click(submit);
    expect(rejectMock).not.toHaveBeenCalled();
  });

  it('rejects with the decider’s own note and nothing else', async () => {
    render(<HrLeaveApprovalView />);

    await userEvent.click(await screen.findByTestId('hr-leave-approval-reject-step-1'));
    await userEvent.type(
      screen
        .getByTestId('hr-leave-approval-reject-submit-step-1')
        .closest('form')!
        .querySelector('textarea')!,
      'با سیاست مرخصی سازگار نیست'
    );
    await userEvent.click(screen.getByTestId('hr-leave-approval-reject-submit-step-1'));

    // The REQUEST id and the reason — no step id, no approver id, no status (§2).
    await waitFor(() =>
      expect(rejectMock).toHaveBeenCalledWith('lr-1', { reason: 'با سیاست مرخصی سازگار نیست' })
    );
    expect(approveMock).not.toHaveBeenCalled();
  });

  it('shows the server’s own message when a decision fails', async () => {
    approveMock.mockRejectedValueOnce(new CoreApiError('این مرحله قبلاً تصمیم شده است', 409));

    render(<HrLeaveApprovalView />);
    await userEvent.click(await screen.findByTestId('hr-leave-approval-approve-step-1'));

    expect(await screen.findByText('این مرحله قبلاً تصمیم شده است')).toBeInTheDocument();
    // A failed decision does NOT refetch into a retry: the queue stays as read, the notice carries
    // the refusal.
    expect(queueMock).toHaveBeenCalledTimes(1);
  });
});
