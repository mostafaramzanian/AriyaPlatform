import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HrAttendanceVisibilitySettingsView } from '../HrAttendanceVisibilitySettingsView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { coreGet, corePut } from '@/lib/core-http';

jest.mock('@/components/core/useCorePermissions', () => ({ useCorePermissions: jest.fn() }));
jest.mock('@/lib/core-http', () => ({
  ...jest.requireActual('@/lib/core-http'),
  coreGet: jest.fn(),
  corePut: jest.fn(),
}));

const grant = (permissions: string[]) => {
  jest.mocked(useCorePermissions).mockReturnValue({
    permissions,
    roles: [],
    highestRole: null,
    isLoading: false,
    error: null,
    status: null,
    reload: jest.fn(),
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  grant(['hr.attendance.scope.manage']);
  jest.mocked(coreGet).mockImplementation(async (path) => {
    if (path === '/hr/organization') return { roots: [], total: 0 };
    return [
      {
        userId: 'user-1',
        scope: 'SELF',
        organizationUnitId: null,
        includeDescendants: false,
        canExport: false,
        updatedAt: '2026-10-25',
      },
    ];
  });
  jest.mocked(corePut).mockResolvedValue({});
});

it('renders forbidden without a grant and does not read policies', () => {
  grant([]);
  render(<HrAttendanceVisibilitySettingsView />);
  expect(screen.getByTestId('core-forbidden')).toBeInTheDocument();
  expect(coreGet).not.toHaveBeenCalled();
});

it('lists policies with Persian scope labels', async () => {
  render(<HrAttendanceVisibilitySettingsView />);
  expect(await screen.findByText('user-1')).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: 'خودم' })).toBeInTheDocument();
});

it('PUTs the chosen policy and shows save confirmation', async () => {
  const user = userEvent.setup();
  render(<HrAttendanceVisibilitySettingsView />);
  await screen.findByText('user-1');
  await user.type(screen.getByLabelText('شناسه کاربر'), 'user-2');
  await user.click(screen.getByLabelText('محدوده'));
  await user.click(screen.getByRole('option', { name: 'کل سازمان' }));
  await user.click(screen.getByLabelText('اجازه خروجی'));
  await user.click(screen.getByRole('button', { name: 'ذخیره سیاست' }));
  await waitFor(() =>
    expect(corePut).toHaveBeenCalledWith('/hr/attendance-visibility-policies/user-2', {
      scope: 'TENANT',
      includeDescendants: false,
      canExport: true,
    })
  );
  expect(await screen.findByText('سیاست با موفقیت ذخیره شد.')).toBeInTheDocument();
});

it('shows a save error without claiming success', async () => {
  jest.mocked(corePut).mockRejectedValue(new Error('ذخیره ناموفق'));
  const user = userEvent.setup();
  render(<HrAttendanceVisibilitySettingsView />);
  await screen.findByText('user-1');
  await user.type(screen.getByLabelText('شناسه کاربر'), 'user-2');
  await user.click(screen.getByRole('button', { name: 'ذخیره سیاست' }));
  expect(await screen.findByText('ذخیره ناموفق')).toBeInTheDocument();
  expect(screen.queryByText('سیاست با موفقیت ذخیره شد.')).not.toBeInTheDocument();
});
