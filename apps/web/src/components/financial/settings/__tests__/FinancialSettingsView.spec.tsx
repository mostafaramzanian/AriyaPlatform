import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { FinancialSettingsView } from '../FinancialSettingsView';
import { useCorePermissions } from '../../../core/useCorePermissions';
import {
  createFinancialEntitySettingsVersion,
  fetchCurrentFinancialConfiguration,
  fetchFinancialConfigurationVersions,
  fetchFinancialSettingsSections,
} from '@/lib/financial-settings-api';

/**
 * FS-1 — the Financial tab of the Settings Center, from the CLIENT side.
 *
 * WHAT IS CHECKED HERE, AND WHY EACH ONE IS A REAL RISK
 * ----------------------------------------------------
 *  1. THE TAB GATE IS THE UNION OF THE EIGHT REMITS. A caller holding only `financial.check.read`
 *     must see the forbidden state — that is the line between "reads the cheque register" and
 *     "configures the books", and a single-string gate would quietly blur it.
 *  2. THE SECTIONS COME FROM THE SERVER. The panel renders what the endpoint returns, so a
 *     `PREPARED` section renders «آماده — فعال‌نشده» with NO form, and a live one renders its
 *     editor. If the client had its own list, this test would pass while the product drifted.
 *  3. READ-ONLY IS A REAL STATE. `financial.settings.read` without a manage remit shows the fields
 *     disabled and offers no save — presentation on top of a boundary the backend enforces.
 *  4. THE SAVE CARRIES THE DERIVED CURRENCY LIST. The form states two ISO codes; the list sent is
 *     the one the server's rules accept (exactly one base row naming `baseCurrency`), the only
 *     shape that is not refused with `FINANCIAL_SETTINGS_INVALID`.
 *  5. `?view=` ADDRESSES A SECTION, so a refresh or a shared link opens the same one.
 */

const mockSearchParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => '/home/settings',
  useSearchParams: () => mockSearchParams,
}));
jest.mock('../../../core/useCorePermissions', () => ({ useCorePermissions: jest.fn() }));
jest.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
jest.mock('@/lib/financial-settings-api', () => ({
  fetchFinancialSettingsSections: jest.fn(),
  fetchCurrentFinancialConfiguration: jest.fn(),
  fetchFinancialConfigurationVersions: jest.fn(),
  createFinancialEntitySettingsVersion: jest.fn(),
  updateFinancialEntitySettingsVersion: jest.fn(),
  createFinancialFiscalCalendarVersion: jest.fn(),
  updateFinancialFiscalCalendarVersion: jest.fn(),
  validateFinancialConfigurationVersion: jest.fn(),
  approveFinancialConfigurationVersion: jest.fn(),
  publishFinancialConfigurationVersion: jest.fn(),
  archiveFinancialConfigurationVersion: jest.fn(),
}));

const permissions = jest.mocked(useCorePermissions);
const loadSections = jest.mocked(fetchFinancialSettingsSections);
const loadCurrent = jest.mocked(fetchCurrentFinancialConfiguration);
const loadVersions = jest.mocked(fetchFinancialConfigurationVersions);
const createEntity = jest.mocked(createFinancialEntitySettingsVersion);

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

/** Three of the thirteen — enough to prove the catalogue is RENDERED, not re-implemented. */
const SECTIONS = [
  {
    key: 'entity-settings',
    title: 'اطلاعات پایه مالی',
    description: 'نام قانونی شرکت و واحد پول',
    state: 'ACTIVE' as const,
    managePermission: 'financial.settings.manage',
    scope: 'ENTITY_SETTINGS' as const,
  },
  {
    key: 'fiscal-calendar',
    title: 'تقویم و سال مالی',
    description: 'آغاز سال مالی و دوره‌ها',
    state: 'ACTIVE' as const,
    managePermission: 'financial.settings.manage',
    scope: 'FISCAL_CALENDAR' as const,
  },
  {
    key: 'chart-of-accounts',
    title: 'کدینگ حسابداری',
    description: 'ساختار حساب‌ها',
    state: 'PREPARED' as const,
    managePermission: 'financial.chart.manage',
    scope: null,
  },
];

const CURRENT_VERSION = {
  id: 'v1',
  scope: 'ENTITY_SETTINGS' as const,
  versionNumber: 1,
  status: 'PUBLISHED' as const,
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  supersededById: null,
  notes: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  validatedAt: '2026-01-01T00:00:00.000Z',
  approvedAt: '2026-01-01T00:00:00.000Z',
  approvedByUserId: 'user-2',
  publishedAt: '2026-01-01T00:00:00.000Z',
  archivedAt: null,
  canValidate: false,
  canApprove: false,
  canPublish: false,
  canArchive: true,
  entitySettings: {
    legalName: 'شرکت نمونه',
    baseCurrency: 'IRR',
    displayCurrency: 'IRR',
    currencyDisplayPolicy: 'BASE_UNIT',
    decimalPrecision: 0,
    numberFormat: 'PERSIAN_DIGITS',
    calendarSystem: 'JALALI',
    exchangeRateEntryMode: 'MANUAL',
    activeBranchName: null,
    currencies: [{ code: 'IRR', label: 'ریال', isBase: true }],
  },
  fiscalCalendar: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockSearchParams.delete('view');
  loadSections.mockResolvedValue(SECTIONS);
  loadCurrent.mockResolvedValue(CURRENT_VERSION);
  loadVersions.mockResolvedValue([CURRENT_VERSION]);
  createEntity.mockResolvedValue(CURRENT_VERSION);
});

describe('FinancialSettingsView — the tab gate', () => {
  it('forbids a caller who holds only the check-request remit', async () => {
    grant('financial.check.read');
    render(<FinancialSettingsView />);

    expect(await screen.findByText(/مجوزهای پیکربندی مالی/)).toBeTruthy();
    expect(loadSections).not.toHaveBeenCalled();
  });

  it('opens for a caller holding ONE settings remit, without demanding a read', async () => {
    // `financial.tax.rules.manage` alone: the union gate, exactly as the server's list states.
    grant('financial.tax.rules.manage');
    render(<FinancialSettingsView />);

    expect(await screen.findByTestId('financial-settings-view')).toBeTruthy();
    expect(loadSections).toHaveBeenCalledTimes(1);
  });
});

describe('FinancialSettingsView — the sections come from the server', () => {
  it('renders one nav entry per returned section and mounts the first by default', async () => {
    grant('financial.settings.read', 'financial.settings.manage');
    render(<FinancialSettingsView />);

    expect(await screen.findByTestId('financial-settings-nav-entity-settings')).toBeTruthy();
    expect(screen.getByTestId('financial-settings-nav-fiscal-calendar')).toBeTruthy();
    expect(screen.getByTestId('financial-settings-nav-chart-of-accounts')).toBeTruthy();
    expect(await screen.findByTestId('financial-settings-section-entity-settings')).toBeTruthy();
  });

  it('renders a PREPARED section as «آماده — فعال‌نشده» with no form and no save', async () => {
    mockSearchParams.set('view', 'chart-of-accounts');
    grant('financial.settings.read', 'financial.chart.manage');
    render(<FinancialSettingsView />);

    expect(await screen.findByTestId('financial-settings-section-chart-of-accounts')).toBeTruthy();
    expect(screen.getByTestId('financial-settings-state-chart-of-accounts').textContent).toContain(
      'آماده — فعال‌نشده'
    );
    // The honest report: no input exists for a section whose engine does not.
    expect(screen.queryByTestId('financial-settings-save')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('opens the section the URL names, so a refresh restores it', async () => {
    mockSearchParams.set('view', 'fiscal-calendar');
    grant('financial.settings.read', 'financial.settings.manage');
    render(<FinancialSettingsView />);

    expect(await screen.findByTestId('financial-settings-section-fiscal-calendar')).toBeTruthy();
    // The Jalali year field, and the month length the platform's own arithmetic reports.
    expect(screen.getByTestId('financial-calendar-year')).toBeTruthy();
    expect(screen.getByTestId('financial-calendar-month-length').textContent).toContain('روز دارد');
  });
});

describe('FinancialSettingsView — read-only versus manage', () => {
  it('disables the form and offers no save to a read-only holder', async () => {
    grant('financial.settings.read');
    render(<FinancialSettingsView />);

    const legalName = (await screen.findByTestId(
      'financial-entity-legal-name'
    )) as HTMLInputElement;
    expect(legalName.disabled).toBe(true);
    expect(screen.queryByTestId('financial-settings-save')).toBeNull();
    expect(screen.queryByTestId('financial-settings-validate')).toBeNull();
  });

  it('saves a draft with the DERIVED currency list when the holder may manage', async () => {
    grant('financial.settings.manage');
    render(<FinancialSettingsView />);

    const legalName = (await screen.findByTestId(
      'financial-entity-legal-name'
    )) as HTMLInputElement;
    // Wait for the version to LOAD before typing: the form rebinds to the version it edits as soon
    // as the read resolves, and a real operator types into the loaded form (this is also what keeps
    // the test from racing the fetch).
    await waitFor(() => expect(legalName.value).toBe('شرکت نمونه'));
    fireEvent.change(legalName, { target: { value: 'شرکت نمونهٔ دوم' } });
    await waitFor(() => expect(legalName.value).toBe('شرکت نمونهٔ دوم'));
    fireEvent.click(screen.getByTestId('financial-settings-save'));

    await waitFor(() => expect(createEntity).toHaveBeenCalledTimes(1));
    expect(createEntity).toHaveBeenCalledWith(
      expect.objectContaining({
        legalName: 'شرکت نمونهٔ دوم',
        baseCurrency: 'IRR',
        displayCurrency: 'IRR',
        // Exactly one base row, naming the configured base — the shape the server accepts.
        currencies: [{ code: 'IRR', label: 'ریال', isBase: true }],
      })
    );
  });
});