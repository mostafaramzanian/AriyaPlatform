import { render, screen, waitFor } from '@testing-library/react';
import { FinancialHomeView } from '../FinancialHomeView';
import { useCorePermissions } from '../../core/useCorePermissions';
import { fetchCheckRequestReport } from '@/lib/reporting-api';
import {
  fetchFinancialCheckRegisterSummary,
  fetchFinancialCheckRequests,
} from '@/lib/financial-api';
import { CoreApiError } from '@/lib/core-http';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('../../core/useCorePermissions', () => ({ useCorePermissions: jest.fn() }));
jest.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
jest.mock('@/components/providers/RealtimeProvider', () => ({
  useRealtimeVersion: () => 0,
}));
jest.mock('@/lib/reporting-api', () => ({ fetchCheckRequestReport: jest.fn() }));
jest.mock('@/lib/financial-api', () => ({
  fetchFinancialCheckRegisterSummary: jest.fn(),
  fetchFinancialCheckRequests: jest.fn(),
}));

const permissions = jest.mocked(useCorePermissions);
const report = jest.mocked(fetchCheckRequestReport);
const registerSummary = jest.mocked(fetchFinancialCheckRegisterSummary);
const listRequests = jest.mocked(fetchFinancialCheckRequests);

const rbacBase = {
  roles: [],
  highestRole: null,
  status: null,
  reload: jest.fn(),
  isLoading: false,
  error: null,
};

function grant(...perms: string[]) {
  permissions.mockReturnValue({
    ...rbacBase,
    permissions: perms,
  } as ReturnType<typeof useCorePermissions>);
}

const SUMMARY = {
  total: 9,
  drafts: 2,
  waitingManager: 4,
  readyToIssue: 1,
  readyAmount: '2400000000',
};

function reportPage(byStatus: Record<string, number> = {}) {
  return { items: [], total: 9, page: 1, pageSize: 1, summary: { total: 9, byStatus } };
}

function request(overrides = {}) {
  return {
    id: 'r1',
    title: 'درخواست صدور چک شماره ۱',
    status: 2,
    requestDate: '2026-10-20T00:00:00.000Z',
    requesterUserId: 'u1',
    requesterOpinion: 'CONTINUE' as const,
    checkIssueType: 'PURCHASE' as const,
    purchaseType: null,
    orderReference: null,
    projectReference: null,
    projectManagerUserId: null,
    managerDecision: null,
    managerComment: null,
    submittedAt: null,
    decidedAt: null,
    decidedByUserId: null,
    createdAt: '2026-10-20T00:00:00.000Z',
    updatedAt: '2026-10-20T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  registerSummary.mockResolvedValue(SUMMARY);
  report.mockResolvedValue(reportPage({ '0': 2, '2': 4, '6': 1, '8': 3 }));
  listRequests.mockResolvedValue({ items: [request()], total: 4, page: 1, pageSize: 4 });
});

describe('FinancialHomeView — command center', () => {
  it('renders the module title, KPI strip and the live sub-module card with server figures', async () => {
    grant('financial.check.read');
    render(<FinancialHomeView />);
    await screen.findByText('پیشخوان مالی');
    expect(screen.getByTestId('financial-capability-check-requests')).toBeInTheDocument();
    // KPI figures come from the register summary, Persian-rendered.
    await waitFor(() => expect(screen.getByTestId('financial-kpi-total')).toHaveTextContent('۹'));
    expect(screen.getByTestId('financial-kpi-waiting')).toHaveTextContent('۴');
    // Stage counters inside the live module card come from the report summary.
    const card = screen.getByTestId('financial-capability-check-requests');
    await waitFor(() => expect(card).toHaveTextContent('۳'));
    // No ten-status grid and no request table on the landing.
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('marks unimplemented sub-modules as roadmap without fake data or links', async () => {
    grant('financial.check.read');
    render(<FinancialHomeView />);
    await screen.findByText('پیشخوان مالی');
    for (const key of ['ledger', 'ar-ap', 'cash-flow', 'assets', 'budget']) {
      const tile = screen.getByTestId(`financial-roadmap-${key}`);
      expect(tile).toHaveTextContent('در برنامهٔ توسعه');
      expect(tile.querySelector('a')).toBeNull();
    }
  });

  it('renders the action queue from the real status-2 list with a review link', async () => {
    grant('financial.check.read');
    render(<FinancialHomeView />);
    await screen.findByText('درخواست صدور چک شماره ۱');
    expect(listRequests).toHaveBeenCalledWith(expect.objectContaining({ status: 2, pageSize: 4 }));
    expect(screen.getByRole('link', { name: 'بررسی و اقدام' })).toHaveAttribute(
      'href',
      '/home/financial/check-requests/r1'
    );
  });

  it('routes every action to a real destination', async () => {
    grant('financial.check.read');
    render(<FinancialHomeView />);
    await screen.findByText('پیشخوان مالی');
    expect(screen.getByRole('link', { name: /ورود به سامانهٔ چک/ })).toHaveAttribute(
      'href',
      '/home/financial/check-requests'
    );
    expect(screen.getByRole('link', { name: 'مشاهده همه' })).toHaveAttribute(
      'href',
      '/home/financial/check-requests?status=2'
    );
    for (const link of screen.getAllByRole('link', { name: /گزارش/ })) {
      expect(link).toHaveAttribute('href', '/home/reporting');
    }
  });

  it('hides create actions from a read-only user and shows them for a manager', async () => {
    grant('financial.check.read');
    const first = render(<FinancialHomeView />);
    await screen.findByText('پیشخوان مالی');
    expect(
      screen.queryByRole('link', { name: /ثبت درخواست صدور چک جدید/ })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '+ چک جدید' })).not.toBeInTheDocument();
    first.unmount();

    grant('financial.check.read', 'financial.check.manage');
    render(<FinancialHomeView />);
    expect(await screen.findByRole('link', { name: /ثبت درخواست صدور چک جدید/ })).toHaveAttribute(
      'href',
      '/home/financial/check-requests/new'
    );
  });

  it('renders forbidden without requesting data when the permission is missing', async () => {
    grant();
    render(<FinancialHomeView />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/مجوز/);
    expect(registerSummary).not.toHaveBeenCalled();
    expect(listRequests).not.toHaveBeenCalled();
  });

  it('surfaces a retry when every summary fetch fails, without fake zeros', async () => {
    grant('financial.check.read');
    registerSummary.mockRejectedValue(new CoreApiError('خطای شبکه', 500));
    report.mockRejectedValue(new CoreApiError('خطای شبکه', 500));
    render(<FinancialHomeView />);
    await screen.findByText('دریافت آمار پیشخوان با خطا مواجه شد.');
    expect(screen.queryByText('۰')).not.toBeInTheDocument();
    // Navigation still works — the landing degrades, it does not die.
    expect(screen.getByRole('link', { name: /ورود به سامانهٔ چک/ })).toBeInTheDocument();
  });
});
