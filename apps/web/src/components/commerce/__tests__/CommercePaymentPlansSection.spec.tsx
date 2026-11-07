import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommercePaymentPlansSection } from '../purchase/CommercePaymentPlansSection';
import type { SectionState } from '../purchase/section-state';
import {
  approveCommercePaymentInstallment,
  createCommercePaymentPlan,
  type CommercePaymentPlan,
  type CommercePaymentPlansRead,
} from '@/lib/commerce-api';
import { CoreApiError } from '@/lib/core-http';

/**
 * PAYMENT PLANS («دستور‌های پرداخت»): the instruction surface renders only what
 * the server states, sends no fabricated fields, and every act refetches —
 * never optimistic.
 */

jest.mock('@/lib/commerce-api', () => ({
  ...jest.requireActual('@/lib/commerce-api'),
  approveCommercePaymentInstallment: jest.fn(),
  cancelCommercePaymentPlan: jest.fn(),
  createCommercePaymentPlan: jest.fn(),
  executeCommercePaymentInstallment: jest.fn(),
  submitCommercePaymentPlan: jest.fn(),
  supersedeCommercePaymentPlan: jest.fn(),
}));

const createPlanMock = createCommercePaymentPlan as jest.MockedFunction<
  typeof createCommercePaymentPlan
>;
const approveStageMock = approveCommercePaymentInstallment as jest.MockedFunction<
  typeof approveCommercePaymentInstallment
>;

function ready<T>(data: T): SectionState<T> {
  return { status: 'ready', data, error: null };
}
const noop = () => undefined;

function plan(over: Partial<CommercePaymentPlan> = {}): CommercePaymentPlan {
  return {
    id: 'plan-1',
    status: 'APPROVED',
    committedAmount: '612000000',
    currency: 'IRR',
    note: null,
    supersedesPlanId: null,
    requestedByUserId: 'u1',
    submittedAt: '2026-10-18T08:00:00Z',
    approvedByUserId: 'u2',
    approvedAt: '2026-10-18T08:01:00Z',
    cancelledAt: null,
    cancelReason: null,
    createdAt: '2026-10-18T08:00:00Z',
    totalPlanned: '612000000.0000',
    totalExecuted: '400000000.0000',
    installments: [
      {
        seq: 1,
        amount: '400000000',
        dueDate: null,
        method: 'CHECK',
        status: 'APPROVED',
        note: null,
        approvedByUserId: 'u2',
        approvedAt: '2026-10-18T08:02:00Z',
        executedPaymentId: 'pay-1',
        executedAt: '2026-10-18T08:03:00Z',
        createdAt: '2026-10-18T08:00:00Z',
      },
      {
        seq: 2,
        amount: '212000000',
        dueDate: null,
        method: 'CASH',
        status: 'PENDING',
        note: null,
        approvedByUserId: null,
        approvedAt: null,
        executedPaymentId: null,
        executedAt: null,
        createdAt: '2026-10-18T08:00:00Z',
      },
    ],
    ...over,
  };
}

function plansRead(over: Partial<CommercePaymentPlansRead> = {}): CommercePaymentPlansRead {
  return {
    document: { totalAmount: '612000000', currency: 'IRR' },
    paidAmount: '400000000',
    remainingPayable: '212000000.0000',
    plans: [plan()],
    ...over,
  };
}

describe('CommercePaymentPlansSection', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders the empty state and hides writes without commerce.manage', () => {
    render(
      <CommercePaymentPlansSection
        documentId="doc-1"
        state={ready(plansRead({ plans: [] }))}
        canManage={false}
        canApprove={false}
        onRetry={noop}
        onMutated={noop}
      />
    );
    expect(screen.getByTestId('commerce-plans-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('commerce-plan-create-open')).not.toBeInTheDocument();
  });

  it('renders staged totals from the server, never computed locally', () => {
    render(
      <CommercePaymentPlansSection
        documentId="doc-1"
        state={ready(plansRead())}
        canManage={false}
        canApprove={false}
        onRetry={noop}
        onMutated={noop}
      />
    );
    expect(screen.getByTestId('commerce-plan-row-plan-1')).toBeInTheDocument();
    expect(screen.getByText('پرداخت‌شده')).toBeInTheDocument();
    // seq 1 executed → no action buttons; seq 2 pending → approve button only
    // for an approver, which this reader is not.
    expect(screen.queryByTestId('commerce-plan-stage-approve-plan-1-2')).not.toBeInTheDocument();
  });

  it('approve stage posts the act with the path seq and refetches', async () => {
    approveStageMock.mockResolvedValue(plan());
    const onMutated = jest.fn();
    render(
      <CommercePaymentPlansSection
        documentId="doc-1"
        state={ready(plansRead())}
        canManage={false}
        canApprove={true}
        onRetry={noop}
        onMutated={onMutated}
      />
    );
    await userEvent.click(screen.getByTestId('commerce-plan-stage-approve-plan-1-2'));
    await waitFor(() => {
      expect(approveStageMock).toHaveBeenCalledWith('doc-1', 'plan-1', 2);
      expect(onMutated).toHaveBeenCalled();
    });
  });

  it('create maps the stage list server-side order and never sends seq/id', async () => {
    createPlanMock.mockResolvedValue(plan({ status: 'DRAFT' }));
    const onMutated = jest.fn();
    render(
      <CommercePaymentPlansSection
        documentId="doc-1"
        state={ready(plansRead({ plans: [] }))}
        canManage={true}
        canApprove={false}
        onRetry={noop}
        onMutated={onMutated}
      />
    );
    await userEvent.click(screen.getByTestId('commerce-plan-create-open'));
    await userEvent.click(screen.getByTestId('commerce-plan-stage-add'));
    await userEvent.type(screen.getByLabelText('مبلغ قسط 1'), '100');
    await userEvent.type(screen.getByLabelText('مبلغ قسط 2'), '50');
    await userEvent.click(screen.getByTestId('commerce-plan-submit'));
    await waitFor(() => {
      expect(createPlanMock).toHaveBeenCalledWith('doc-1', {
        installments: [
          { amount: 100, method: 'CASH' },
          { amount: 50, method: 'CASH' },
        ],
      });
      expect(onMutated).toHaveBeenCalled();
    });
  });

  it('keeps entered values and shows the server refusal on a rejected create', async () => {
    createPlanMock.mockRejectedValue(new CoreApiError('installments exceed', 409));
    render(
      <CommercePaymentPlansSection
        documentId="doc-1"
        state={ready(plansRead({ plans: [] }))}
        canManage={true}
        canApprove={false}
        onRetry={noop}
        onMutated={noop}
      />
    );
    await userEvent.click(screen.getByTestId('commerce-plan-create-open'));
    await userEvent.type(screen.getByLabelText('مبلغ قسط 1'), '999');
    await userEvent.click(screen.getByTestId('commerce-plan-submit'));
    await waitFor(() => {
      expect(screen.getByTestId('commerce-plans-error')).toBeInTheDocument();
    });
    expect((screen.getByLabelText('مبلغ قسط 1') as HTMLInputElement).value).toBe('999');
  });
});
