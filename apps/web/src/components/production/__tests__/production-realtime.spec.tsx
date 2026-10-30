import { render, waitFor } from '@testing-library/react';

import { ProductionBomListView } from '../ProductionBomListView';
import { ProductionBomChangeListView } from '../ProductionBomChangeListView';
import { ProductionBomDetailView } from '../ProductionBomDetailView';
import { ProductionBomChangeDetailView } from '../ProductionBomChangeDetailView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import {
  fetchProductionBoms,
  fetchProductionBomSummary,
  fetchProductionBom,
  fetchProductionBomItems,
  fetchProductionBomChangeRequests,
  fetchProductionBomChangeSummary,
  fetchProductionBomChangeRequest,
} from '@/lib/production-api';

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

jest.mock('@/lib/production-api', () => ({
  ...jest.requireActual('@/lib/production-api'),
  fetchProductionBoms: jest.fn(),
  fetchProductionBomSummary: jest.fn(),
  fetchProductionBom: jest.fn(),
  fetchProductionBomItems: jest.fn(),
  fetchProductionBomChangeRequests: jest.fn(),
  fetchProductionBomChangeSummary: jest.fn(),
  fetchProductionBomChangeRequest: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const versionMock = useRealtimeVersion as jest.MockedFunction<typeof useRealtimeVersion>;

/**
 * Phase RT-4.3 frontend proof: the production views subscribe to the `inbox`
 * channel version. A bumped version MUST re-run the authorized read — the
 * frame is only a hint; the refetch is the refresh.
 */

const BOM = {
  id: 'bom-1', title: 'BOM', status: 'DRAFT', projectRef: null, productTreeRef: null,
  requesterUserId: 'u-1', approverUserId: 'u-2', managerOpinion: null, comments: null,
  submittedAt: null, decidedAt: null, decidedByUserId: null,
  createdAt: '2026-10-26T00:00:00Z', updatedAt: '2026-10-26T00:00:00Z',
};
const CHANGE = { ...BOM, id: 'bcr-1', bomId: 'bom-1', notes: null, requestDate: '2026-10-26T00:00:00Z', items: [] };
const PAGE = { items: [], total: 0, page: 1, pageSize: 20 };
const BOM_SUMMARY = {
  total: 0,
  statusCounts: { DRAFT: 0, SUBMITTED: 0, APPROVED: 0, REJECTED: 0 },
  activeItems: 0,
  inFlightChanges: 0,
  projectRefs: [],
  productTreeRefs: [],
};
const CHANGE_SUMMARY = {
  total: 0,
  statusCounts: { DRAFT: 0, SUBMITTED: 0, APPROVED: 0, REJECTED: 0 },
  approvedLast30Days: 0,
  rework: 0,
};

function grant(permissions: string[]) {
  permissionsMock.mockReturnValue({
    permissions, roles: [], highestRole: null, isLoading: false, error: null,
    status: null, reload: jest.fn(),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  grant(['production.bom.read']);
  authMock.mockReturnValue({
    user: { userId: 'u-1' }, isLoading: false, error: null, isAuthenticated: true,
    login: jest.fn(), logout: jest.fn(), clearError: jest.fn(),
  } as unknown as ReturnType<typeof useAuth>);
  versionMock.mockReturnValue(0);
  (fetchProductionBoms as jest.Mock).mockResolvedValue(PAGE);
  (fetchProductionBomSummary as jest.Mock).mockResolvedValue(BOM_SUMMARY);
  (fetchProductionBom as jest.Mock).mockResolvedValue(BOM);
  (fetchProductionBomItems as jest.Mock).mockResolvedValue(PAGE);
  (fetchProductionBomChangeRequests as jest.Mock).mockResolvedValue(PAGE);
  (fetchProductionBomChangeSummary as jest.Mock).mockResolvedValue(CHANGE_SUMMARY);
  (fetchProductionBomChangeRequest as jest.Mock).mockResolvedValue(CHANGE);
});

describe('production views — inbox realtime subscription', () => {
  it('BOM list refetches when the inbox version bumps', async () => {
    const { rerender } = render(<ProductionBomListView />);
    await waitFor(() => expect(fetchProductionBoms).toHaveBeenCalledTimes(1));

    versionMock.mockReturnValue(1);
    rerender(<ProductionBomListView />);
    await waitFor(() => expect(fetchProductionBoms).toHaveBeenCalledTimes(2));
  });

  it('BOM-change list refetches when the inbox version bumps', async () => {
    const { rerender } = render(<ProductionBomChangeListView />);
    await waitFor(() => expect(fetchProductionBomChangeRequests).toHaveBeenCalledTimes(1));

    versionMock.mockReturnValue(1);
    rerender(<ProductionBomChangeListView />);
    await waitFor(() => expect(fetchProductionBomChangeRequests).toHaveBeenCalledTimes(2));
  });

  it('BOM detail refetches the header when the inbox version bumps', async () => {
    const { rerender } = render(<ProductionBomDetailView bomId="bom-1" />);
    await waitFor(() => expect(fetchProductionBom).toHaveBeenCalledTimes(1));

    versionMock.mockReturnValue(1);
    rerender(<ProductionBomDetailView bomId="bom-1" />);
    await waitFor(() => expect(fetchProductionBom).toHaveBeenCalledTimes(2));
  });

  it('BOM-change detail reloads when the inbox version bumps', async () => {
    const { rerender } = render(<ProductionBomChangeDetailView requestId="bcr-1" />);
    await waitFor(() => expect(fetchProductionBomChangeRequest).toHaveBeenCalledTimes(1));

    versionMock.mockReturnValue(1);
    rerender(<ProductionBomChangeDetailView requestId="bcr-1" />);
    await waitFor(() => expect(fetchProductionBomChangeRequest).toHaveBeenCalledTimes(2));
  });
});
