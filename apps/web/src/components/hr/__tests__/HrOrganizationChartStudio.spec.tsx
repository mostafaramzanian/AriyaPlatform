import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { HrOrganizationChartStudio } from '../HrOrganizationChartStudio';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreApiError } from '@/lib/core-http';
import { fetchHrOrganizationTree } from '@/lib/hr-api';
import { node, tree } from './hr-fixtures';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchHrOrganizationTree: jest.fn(),
}));

jest.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: () => null }),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const treeMock = fetchHrOrganizationTree as jest.MockedFunction<typeof fetchHrOrganizationTree>;

const READ = 'hr.organization.read';
const MANAGE = 'hr.organization.manage';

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
 * A 3-level chart: HQ root with a staffed division that itself has a leaf, so
 * depth filtering, collapsing and stats all have something real to count.
 */
const CHART = tree([
  node({
    id: 'u-1',
    code: 'HQ',
    name: 'دفتر مرکزی',
    headcount: 12,
    positionsCount: 4,
    managerName: 'دکتر کیانی',
    children: [
      node({
        id: 'u-2',
        code: 'DEV-01',
        name: 'فنی و مهندسی',
        parentId: 'u-1',
        headcount: 34,
        positionsCount: 2,
        managerName: 'مهندس احمدی',
        children: [
          node({ id: 'u-3', code: 'ARCH', name: 'معماری', parentId: 'u-2', headcount: 8 }),
        ],
      }),
      node({ id: 'u-4', code: 'FIN-02', name: 'مالی', parentId: 'u-1', headcount: 22 }),
    ],
  }),
]);

function settle() {
  treeMock.mockResolvedValue(CHART);
}

describe('HrOrganizationChartStudio', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('gates the studio on hr.organization.read without fetching the tree', () => {
    grant([]);

    render(<HrOrganizationChartStudio />);

    expect(screen.getByText(/مجوز hr\.organization\.read نیاز دارید/)).toBeInTheDocument();
    expect(treeMock).not.toHaveBeenCalled();
  });

  it('renders the metric ribbon with real counts from the tree', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    // 1 root, 3 sub-units, 12+34+22+8 = 76 staff, 6 positions.
    expect(screen.getByText('۱ واحد')).toBeInTheDocument();
    expect(screen.getByText('۳ بخش')).toBeInTheDocument();
    expect(screen.getByText('۷۶ نفر')).toBeInTheDocument();
    expect(screen.getByTestId('studio-stat-positions')).toHaveTextContent('۶ موقعیت');
  });

  it('zooms in and out within the clamped range and reports the level', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    expect(screen.getByTestId('studio-zoom-level')).toHaveTextContent('۱۰۰٪');
    await userEvent.click(screen.getByTestId('studio-zoom-in'));
    expect(screen.getByTestId('studio-zoom-level')).toHaveTextContent('۱۱۵٪');
    await userEvent.click(screen.getByTestId('studio-zoom-out'));
    await userEvent.click(screen.getByTestId('studio-zoom-out'));
    expect(screen.getByTestId('studio-zoom-level')).toHaveTextContent('۸۵٪');
    await userEvent.click(screen.getByTestId('studio-zoom-reset'));
    expect(screen.getByTestId('studio-zoom-level')).toHaveTextContent('۱۰۰٪');
  });

  it('collapses a subtree and expands it again from the node toggle', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    await userEvent.click(screen.getByTestId('studio-collapse-HQ'));
    expect(screen.queryByTestId('studio-node-DEV-01')).not.toBeInTheDocument();
    expect(screen.queryByTestId('studio-node-FIN-02')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('studio-collapse-HQ'));
    expect(await screen.findByTestId('studio-node-DEV-01')).toBeInTheDocument();
  });

  it('filters depth so level-1 units hide their deeper children', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');
    expect(screen.getByTestId('studio-node-ARCH')).toBeInTheDocument();

    await userEvent.selectOptions(
      document.getElementById('studio-depth') as HTMLSelectElement,
      '2'
    );
    // Depth cap 2 keeps roots + first level, hides ARCH at depth 2.
    expect(screen.getByTestId('studio-node-DEV-01')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-node-ARCH')).not.toBeInTheDocument();
  });

  it('dims non-matching nodes when the search box has a query', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    await userEvent.type(screen.getByTestId('studio-search'), 'فنی');
    const dev = screen.getByTestId('studio-node-DEV-01');
    const fin = screen.getByTestId('studio-node-FIN-02');
    expect(dev.closest('div')).not.toHaveClass('opacity-30');
    expect(fin.closest('div')).toHaveClass('opacity-30');
  });

  it('opens the inspector on node click and switches selection through the cadre list', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    await userEvent.click(screen.getByTestId('studio-node-HQ'));
    const inspector = await screen.findByTestId('studio-inspector');
    expect(inspector).toHaveTextContent('دفتر مرکزی');
    expect(inspector).toHaveTextContent('دکتر کیانی');
    // Cadre lists the child's manager.
    expect(inspector).toHaveTextContent('مهندس احمدی');

    await userEvent.click(screen.getByTestId('studio-inspector-close'));
    expect(screen.queryByTestId('studio-inspector')).not.toBeInTheDocument();
  });

  it('switches between tree, horizontal and matrix layouts', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    await userEvent.click(screen.getByTestId('studio-layout-horizontal'));
    expect(await screen.findByTestId('studio-horizontal')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-tree')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('studio-layout-matrix'));
    expect(await screen.findByTestId('studio-matrix')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-horizontal')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('studio-layout-vertical'));
    expect(await screen.findByTestId('studio-tree')).toBeInTheDocument();
  });

  it('hides manage-gated actions from a read-only operator', async () => {
    grant([READ]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    expect(screen.queryByTestId('studio-create-unit')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('studio-node-HQ'));
    await screen.findByTestId('studio-inspector');
    expect(screen.queryByTestId('studio-edit-structure')).not.toBeInTheDocument();
  });

  it('shows manage-gated actions to an operator with manage', async () => {
    grant([READ, MANAGE]);
    settle();

    render(<HrOrganizationChartStudio />);
    await screen.findByTestId('studio-tree');

    expect(screen.getByTestId('studio-create-unit')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('studio-node-HQ'));
    expect(await screen.findByTestId('studio-edit-structure')).toBeInTheDocument();
  });

  it('answers a server 403 with the forbidden state and no chart data', async () => {
    grant([READ]);
    treeMock.mockRejectedValue(new CoreApiError('شما به این بخش دسترسی ندارید.', 403));

    render(<HrOrganizationChartStudio />);

    expect(await screen.findByRole('alert')).toHaveTextContent('شما به این بخش دسترسی ندارید.');
    expect(screen.queryByTestId('studio-tree')).not.toBeInTheDocument();
    expect(screen.queryByTestId('studio-canvas')).not.toBeInTheDocument();
  });
});
