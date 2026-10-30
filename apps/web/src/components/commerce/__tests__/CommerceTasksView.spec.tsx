import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommerceTasksView } from '../CommerceTasksView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchCommercePendingDecisions,
  type CommercePendingDecisionItem,
} from '@/lib/commerce-pending-api';
import { fetchCommercePurchaseDocuments } from '@/lib/commerce-api';
import { purchaseDocument } from './commerce-fixtures';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/commerce-pending-api', () => ({
  fetchCommercePendingDecisions: jest.fn(),
}));

jest.mock('@/lib/commerce-api', () => ({
  ...jest.requireActual('@/lib/commerce-api'),
  fetchCommercePurchaseDocuments: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const pendingMock = fetchCommercePendingDecisions as jest.MockedFunction<typeof fetchCommercePendingDecisions>;
const registerMock = fetchCommercePurchaseDocuments as jest.MockedFunction<typeof fetchCommercePurchaseDocuments>;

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

function authState(user: { userId?: string } | null = { userId: 'u-1' }) {
  return {
    user,
    isLoading: false,
    error: null,
    isAuthenticated: user !== null,
    login: jest.fn(),
    logout: jest.fn(),
    clearError: jest.fn(),
  } as ReturnType<typeof useAuth>;
}

function pendingDecision(overrides: Partial<CommercePendingDecisionItem> = {}): CommercePendingDecisionItem {
  return {
    kind: 'COMMERCIAL_APPROVAL',
    id: 'approval-1',
    status: 'PENDING',
    createdAt: '2026-02-03T08:00:00.000Z',
    purchaseDocumentId: 'doc-1',
    documentNumber: 'PR-1405-0001',
    purchaseLineId: 'line-1',
    workflowInstanceId: null,
    stepKey: null,
    stepName: null,
    document: {
      id: 'doc-1',
      documentNumber: 'PR-1405-0001',
      status: 'SUBMITTED',
      requesterId: 'u-requester',
      requester: {
        id: 'u-requester',
        firstName: 'سارا',
        lastName: 'محمدی',
        avatarUrl: null,
        jobTitle: null,
        department: null,
      },
      costCenter: 'دفتر مرکزی تهران',
      totalAmount: '612000000',
      currency: 'IRR',
      createdAt: '2026-02-03T08:00:00.000Z',
    },
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  grant(['commerce.read', 'commerce.approve']);
  authMock.mockReturnValue(authState());
  pendingMock.mockResolvedValue({
    items: [pendingDecision()],
    page: 1,
    pageSize: 20,
    total: 1,
  });
  registerMock.mockResolvedValue({
    items: [],
    page: 1,
    pageSize: 20,
    total: 0,
  });
});

describe('CommerceTasksView — server-authoritative inbox', () => {
  it('renders the page heading and quick stats', async () => {
    render(<CommerceTasksView />);

    await screen.findByText('نیازمند اقدام من');
    await screen.findByText('در انتظار تصمیم');
    await screen.findByText('۱ مورد');
  });

  it('shows the SERVER total in the quick stat, not the page length', async () => {
    pendingMock.mockResolvedValue({
      items: [pendingDecision()],
      page: 1,
      pageSize: 20,
      total: 45,
    });
    render(<CommerceTasksView />);

    await screen.findByText('۴۵ مورد');
    expect(screen.getByText('۱ از ۴۵')).toBeInTheDocument();
  });

  it('shows the SERVER total in the approvals tab badge', async () => {
    pendingMock.mockResolvedValue({
      items: [pendingDecision()],
      page: 1,
      pageSize: 20,
      total: 45,
    });
    render(<CommerceTasksView />);

    const tab = await screen.findByRole('tab', { name: /تصمیم‌های بازرگانی من/ });
    await waitFor(() => expect(tab).toHaveTextContent('۴۵'));
  });

  it('paginates from the server envelope and fetches the requested page', async () => {
    pendingMock.mockResolvedValue({
      items: [pendingDecision()],
      page: 1,
      pageSize: 20,
      total: 45,
    });
    render(<CommerceTasksView />);

    await screen.findByTestId('commerce-task-card-approval-1');
    await userEvent.click(screen.getByRole('button', { name: 'صفحهٔ بعدی' }));

    expect(pendingMock).toHaveBeenCalledWith({ page: 2, pageSize: 20 });
  });

  it('re-fetches the active inbox from the refresh control', async () => {
    render(<CommerceTasksView />);

    await screen.findByTestId('commerce-task-card-approval-1');
    expect(pendingMock).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId('commerce-tasks-refresh'));

    expect(pendingMock).toHaveBeenCalledTimes(2);
    expect(pendingMock).toHaveBeenLastCalledWith({ page: 1, pageSize: 20 });
  });

  it('renders no fabricated furniture — no hard-coded metrics, codes or steppers', async () => {
    const { container } = render(<CommerceTasksView />);

    await screen.findByTestId('commerce-task-card-approval-1');
    expect(screen.queryByText('۲.۴ ساعت')).toBeNull();
    expect(screen.queryByText(/AR-PROC-88/)).toBeNull();
    expect(screen.queryByText(/مهلت اقدام/)).toBeNull();
    expect(container.querySelector('#toggle-view-state')).toBeNull();
  });

  it('links the empty state to the real register route', async () => {
    pendingMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    render(<CommerceTasksView />);

    const cta = await screen.findByRole('link', { name: /مشاهدهٔ کلیه درخواست‌های خرید/ });
    expect(cta).toHaveAttribute('href', '/admin/commerce/purchases');
  });

  it('fetches pending decisions from the real endpoint', async () => {
    render(<CommerceTasksView />);

    expect(pendingMock).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
    await screen.findByTestId('commerce-task-card-approval-1');
  });

  it('renders each pending decision as a row with document number', async () => {
    render(<CommerceTasksView />);

    const row = await screen.findByTestId('commerce-task-card-approval-1');
    expect(row).toHaveTextContent('PR-1405-0001');
    expect(row).toHaveTextContent('تأیید بازرگانی');
    expect(row).toHaveTextContent('در انتظار بررسی بازرگانی');
  });

  it('renders the server-resolved document block — requester, cost center and total', async () => {
    render(<CommerceTasksView />);

    const row = await screen.findByTestId('commerce-task-card-approval-1');
    expect(row).toHaveTextContent('سارا محمدی');
    expect(row).toHaveTextContent('دفتر مرکزی تهران');
    expect(row).toHaveTextContent(Number('612000000').toLocaleString('fa-IR'));
    expect(row).toHaveTextContent('برآورد کل تأمین');
  });

  it('renders workflow step rows with step name', async () => {
    pendingMock.mockResolvedValue({
      items: [pendingDecision({ kind: 'WORKFLOW_STEP', stepKey: 'manager-review', stepName: 'بررسی مدیر' })],
      page: 1,
      pageSize: 20,
      total: 1,
    });
    render(<CommerceTasksView />);

    await waitFor(() => screen.getByText(/گام گردش کار — بررسی مدیر/));
    await screen.findByText(/در انتظار بررسی مدیر/);
  });

  it('links each row to its document decision panel', async () => {
    render(<CommerceTasksView />);

    const action = await screen.findByTestId('commerce-task-action-approval-1');
    expect(action).toHaveAttribute('href', '/admin/commerce/purchases/doc-1?decision=approval-1');
    expect(action).toHaveTextContent('مشاهده و تصمیم‌گیری');
  });

  it('shows error state on fetch failure', async () => {
    pendingMock.mockRejectedValue(new Error('شبکه قطع شد'));
    render(<CommerceTasksView />);

    await waitFor(() => screen.getByText(/شبکه قطع شد/));
  });

  it('shows empty state when no pending decisions', async () => {
    pendingMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    render(<CommerceTasksView />);

    await screen.findByText('در حال حاضر موردی در انتظار تصمیم بازرگانی شما نیست');
  });

  it('renders drafts tab when commerce.manage is held', async () => {
    grant(['commerce.read', 'commerce.approve', 'commerce.manage']);
    registerMock.mockResolvedValue({
      items: [purchaseDocument({ documentNumber: 'PR-1405-0002', lines: [], updatedAt: '2026-02-04T08:00:00.000Z' })],
      page: 1,
      pageSize: 20,
      total: 1,
    });
    render(<CommerceTasksView />);

    await waitFor(() => screen.getByRole('tab', { name: /پیش‌نویس‌های من/ }));
    await userEvent.click(screen.getByRole('tab', { name: /پیش‌نویس‌های من/ }));
    await screen.findByText('PR-1405-0002');
  });

  it('forbids access without commerce.read', async () => {
    grant([]);
    render(<CommerceTasksView />);

    await screen.findByText(/برای این بخش به مجوز/);
  });
});