import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommercePurchaseDetailView } from '../CommercePurchaseDetailView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import {
  fetchCommerceAssignments,
  fetchCommerceCommercialApprovals,
  fetchCommerceCommercialGroups,
  fetchCommercePayments,
  fetchCommercePurchaseDocument,
  fetchCommercePurchaseHistory,
  fetchCommercePurchaseStatusEvents,
  fetchCommercePurchaseTimeline,
  fetchCommerceQuotations,
  fetchCommerceReceipts,
  fetchCommerceReturns,
  fetchCommerceWorkflowInstances,
} from '@/lib/commerce-api';
import { fetchCommercePendingDecisions } from '@/lib/commerce-pending-api';
import {
  assignment,
  commercialApproval,
  paymentsRead,
  purchaseDocument,
  quotationsRead,
  receiptsRead,
  returnsRead,
} from './commerce-fixtures';

/**
 * Phase 7.24 / B-724-5: every Commerce purchase-detail section that reads on the shared
 * `inbox` channel must LIST the version in its effect dependency array. A frame the
 * provider already delivers is otherwise a no-op on an open screen — the section keeps the
 * stale read until it remounts.
 *
 * The version hook is driven directly (the provider's own mapping is proved by
 * `RealtimeProvider.spec.tsx`), so this spec fails the moment one of those four arrays
 * loses `inboxVersion` again.
 */

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/components/providers/RealtimeProvider', () => ({
  useRealtimeVersion: jest.fn(),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/admin/commerce/purchases/doc-1',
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
  fetchCommerceWorkflowInstances: jest.fn(),
  fetchCommercePurchaseStatusEvents: jest.fn(),
  fetchCommercePurchaseTimeline: jest.fn(),
  fetchCommercePurchaseHistory: jest.fn(),
}));

jest.mock('@/lib/commerce-pending-api', () => ({
  ...jest.requireActual('@/lib/commerce-pending-api'),
  fetchCommercePendingDecisions: jest.fn(),
}));

const permissionsMock = jest.mocked(useCorePermissions);
const authMock = jest.mocked(useAuth);
const versionMock = jest.mocked(useRealtimeVersion);
const docMock = jest.mocked(fetchCommercePurchaseDocument);
const paymentsMock = jest.mocked(fetchCommercePayments);
const quotationsMock = jest.mocked(fetchCommerceQuotations);
const receiptsMock = jest.mocked(fetchCommerceReceipts);
const returnsMock = jest.mocked(fetchCommerceReturns);
const assignmentsMock = jest.mocked(fetchCommerceAssignments);
const approvalsMock = jest.mocked(fetchCommerceCommercialApprovals);
const groupsMock = jest.mocked(fetchCommerceCommercialGroups);
const workflowMock = jest.mocked(fetchCommerceWorkflowInstances);
const statusEventsMock = jest.mocked(fetchCommercePurchaseStatusEvents);
const timelineMock = jest.mocked(fetchCommercePurchaseTimeline);
const historyMock = jest.mocked(fetchCommercePurchaseHistory);
const inboxMock = jest.mocked(fetchCommercePendingDecisions);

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

beforeEach(() => {
  jest.clearAllMocks();
  grant(['commerce.read', 'commerce.manage']);
  authMock.mockReturnValue({
    user: { userId: 'u-1' },
    isLoading: false,
    error: null,
    isAuthenticated: true,
    login: jest.fn(),
    logout: jest.fn(),
    clearError: jest.fn(),
  } as unknown as ReturnType<typeof useAuth>);
  versionMock.mockReturnValue(0);
  docMock.mockResolvedValue(purchaseDocument());
  paymentsMock.mockResolvedValue(paymentsRead());
  quotationsMock.mockResolvedValue(quotationsRead());
  receiptsMock.mockResolvedValue(receiptsRead());
  returnsMock.mockResolvedValue(returnsRead());
  assignmentsMock.mockResolvedValue({
    documentId: 'doc-1',
    assignments: [assignment()],
    history: [],
  });
  approvalsMock.mockResolvedValue({ documentId: 'doc-1', approvals: [commercialApproval()] });
  groupsMock.mockResolvedValue({ items: [], page: 1, pageSize: 100, total: 0 });
  workflowMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
  inboxMock.mockResolvedValue({ items: [], page: 1, pageSize: 100, total: 0 });
  statusEventsMock.mockResolvedValue({ items: [] });
  timelineMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
  historyMock.mockResolvedValue({
    items: [],
    page: 1,
    pageSize: 25,
    total: 0,
    coverage: {
      statusEvents: { complete: true, earliest: null },
      audit: {
        status: 'ok',
        truncatedFamilies: [],
        eventsRead: 0,
        bounds: { maxCorrelatedIds: 200, maxPagesPerResource: 50 },
      },
      postings: { status: 'ok' },
    },
  });
});

describe('CommercePurchaseDetailView — the inbox version re-arms every section read', () => {
  it('re-reads payments/quotations, receipts/workflow and returns when the version bumps', async () => {
    const { rerender } = render(<CommercePurchaseDetailView documentId="doc-1" />);
    await waitFor(() => expect(paymentsMock).toHaveBeenCalledTimes(1));

    // One baseline each — every one of these is armed by the mount-time effects.
    expect(quotationsMock).toHaveBeenCalledTimes(1);
    expect(receiptsMock).toHaveBeenCalledTimes(1);
    expect(workflowMock).toHaveBeenCalledTimes(1);
    expect(returnsMock).toHaveBeenCalledTimes(1);

    versionMock.mockReturnValue(1);
    rerender(<CommercePurchaseDetailView documentId="doc-1" />);

    await waitFor(() => expect(paymentsMock).toHaveBeenCalledTimes(2));
    expect(quotationsMock).toHaveBeenCalledTimes(2);
    expect(receiptsMock).toHaveBeenCalledTimes(2);
    expect(workflowMock).toHaveBeenCalledTimes(2);
    expect(returnsMock).toHaveBeenCalledTimes(2);
  });

  it('re-reads the commercial groups when the version bumps on the open tab', async () => {
    const { rerender } = render(<CommercePurchaseDetailView documentId="doc-1" />);
    await screen.findByTestId('commerce-detail-identity');

    await userEvent.click(screen.getByTestId('commerce-detail-tab-commercial'));
    await waitFor(() => expect(groupsMock).toHaveBeenCalledTimes(1));

    versionMock.mockReturnValue(1);
    rerender(<CommercePurchaseDetailView documentId="doc-1" />);

    // The read is reopened by the frame, not by re-clicking the tab.
    await waitFor(() => expect(groupsMock).toHaveBeenCalledTimes(2));
    expect(versionMock).toHaveBeenCalledWith('inbox');
  });
});

