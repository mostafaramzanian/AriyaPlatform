import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { HrSettingsView } from '../settings/HrSettingsView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { HR_MAX_PAGE_SIZE, fetchHrLeaveTypes } from '@/lib/hr-api';
import {
  fetchMissionApprovalDefinitions,
  fetchMissionOptionGroups,
  fetchMissionPolicyVersions,
} from '@/lib/hr-mission-api';
import { leaveType, page } from './hr-fixtures';

/**
 * CONFIGURATION BRIEF: the HR configuration DOMAIN as the Settings Center mounts it.
 *
 * THE CLAIMS ONLY THIS SPEC CAN PIN — the mirror of `CommerceSettingsView.spec.tsx` for the HR
 * domain:
 *
 *   * the two surfaces that used to be HR rail rows («پیکربندی ماموریت‌ها», «سیاست‌های مرخصی»)
 *     are reached through this panel, and each is the REAL, already-verified view — proven by
 *     the mounted screen's own test id and by the fact that its own reads fire;
 *   * the third section, the leave-type CATALOGUE, is the REAL panel that used to be a card in the
 *     leave register. It carries `hr.leave.manage` rather than a policy grant — the authority its
 *     two write routes enforce — so it is asserted both ways: offered with that grant and absent
 *     without it, and its mount is proven by its own read and its own row;
 *   * a section is OFFERED only with the grant its own screen enforces, so a one-grant caller
 *     sees one section and never a control whose every action would be refused;
 *   * a caller holding NEITHER grant gets the honest refusal with ZERO requests — not hidden
 *     controls over a page that already fetched;
 *   * the sub-navigation extends the center's `?tab=` convention with `?view=` through
 *     `replace`, is refresh-restorable, and an unknown or unauthorized value falls back to the
 *     first section the caller may open;
 *   * the leave section's OWN requirement (`hr.leave.read`, which its screen has always stated)
 *     is not silently satisfied or duplicated here: the panel issues no read for a section whose
 *     screen will refuse. The catalogue section has the same shape — a write grant is not a read
 *     grant — and its refusal sentence is asserted rather than the read being issued on its behalf.
 */

const replace = jest.fn();
let mockViewParam: string | null = null;

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace }),
  usePathname: () => '/admin/settings',
  useSearchParams: () =>
    new URLSearchParams(mockViewParam === null ? {} : { view: mockViewParam }),
}));

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/lib/hr-mission-api', () => ({
  ...jest.requireActual('@/lib/hr-mission-api'),
  fetchMissionOptionGroups: jest.fn(),
  fetchMissionApprovalDefinitions: jest.fn(),
  fetchMissionPolicyVersions: jest.fn(),
}));

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchHrLeaveTypes: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const groupsMock = fetchMissionOptionGroups as jest.MockedFunction<typeof fetchMissionOptionGroups>;
const definitionsMock = fetchMissionApprovalDefinitions as jest.MockedFunction<
  typeof fetchMissionApprovalDefinitions
>;
const versionsMock = fetchMissionPolicyVersions as jest.MockedFunction<
  typeof fetchMissionPolicyVersions
>;
const typesMock = fetchHrLeaveTypes as jest.MockedFunction<typeof fetchHrLeaveTypes>;

/** The four strings this panel distinguishes: two configuration grants, one action grant, one read. */
const MISSION_POLICY = 'hr.mission.policy';
const LEAVE_POLICY = 'hr.leave.policy';
/** The catalogue's own write grant — the authority of the third section. */
const LEAVE_MANAGE = 'hr.leave.manage';
const LEAVE_READ = 'hr.leave.read';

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

beforeEach(() => {
  jest.clearAllMocks();
  mockViewParam = null;
  grant([MISSION_POLICY, LEAVE_POLICY, LEAVE_READ]);
  groupsMock.mockResolvedValue(page([]));
  definitionsMock.mockResolvedValue(page([]));
  versionsMock.mockResolvedValue(page([]));
  typesMock.mockResolvedValue(page([]));
});

describe('HrSettingsView', () => {
  it('refuses without either configuration grant and issues NO configuration request', () => {
    grant([]);

    render(<HrSettingsView />);

    expect(screen.getByText(/hr\.mission\.policy/)).toBeInTheDocument();
    expect(screen.queryByTestId('hr-settings-view')).not.toBeInTheDocument();
    // A refusal that had already asked for the data it refuses to show would be the failure mode.
    expect(groupsMock).not.toHaveBeenCalled();
    expect(definitionsMock).not.toHaveBeenCalled();
    expect(versionsMock).not.toHaveBeenCalled();
    expect(typesMock).not.toHaveBeenCalled();
  });

  it('shows the permission skeleton while /rbac is in flight', () => {
    grant([], true);

    render(<HrSettingsView />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-settings-view')).not.toBeInTheDocument();
    expect(versionsMock).not.toHaveBeenCalled();
  });

  it('offers only the sections the caller may open, and mounts the REAL Mission screen', async () => {
    grant([MISSION_POLICY]);

    render(<HrSettingsView />);

    const subnav = screen.getByTestId('hr-settings-subnav');
    expect(within(subnav).getByTestId('hr-settings-nav-mission-configuration')).toHaveAttribute(
      'aria-current',
      'true'
    );
    // The leave section is not offered — its own screen would refuse every action.
    expect(within(subnav).queryByTestId('hr-settings-nav-leave-policies')).not.toBeInTheDocument();

    // REUSE PROOF: the mounted screen is the existing one, and its OWN reads fired.
    await waitFor(() => expect(versionsMock).toHaveBeenCalledTimes(1));
    expect(groupsMock).toHaveBeenCalledTimes(1);
    expect(definitionsMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('hr-mission-configuration')).toBeInTheDocument();
    // The other section is not mounted, so it asked for nothing.
    expect(typesMock).not.toHaveBeenCalled();
  });

  it('offers only the leave section to a leave-configuration holder, and mounts the REAL entry screen', async () => {
    grant([LEAVE_POLICY, LEAVE_READ]);

    render(<HrSettingsView />);

    const subnav = screen.getByTestId('hr-settings-subnav');
    expect(
      within(subnav).queryByTestId('hr-settings-nav-mission-configuration')
    ).not.toBeInTheDocument();
    // Nor is the catalogue offered: that section answers to `hr.leave.manage`, which this caller does
    // not hold. A policy grant is authority over the RULES, not over the list of kinds.
    expect(within(subnav).queryByTestId('hr-settings-nav-leave-types')).not.toBeInTheDocument();
    expect(within(subnav).getByTestId('hr-settings-nav-leave-policies')).toHaveAttribute(
      'aria-current',
      'true'
    );

    await waitFor(() => expect(typesMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('hr-leave-policy-entry')).toBeInTheDocument();
    // The Mission screen is not mounted, so its reads never ran under this caller.
    expect(versionsMock).not.toHaveBeenCalled();
  });

  it("does not satisfy the leave screen's own read: the section is offered, the screen refuses, no read is issued", () => {
    // `hr.leave.policy` opens the SECTION (the authority the removed rail row carried), while the
    // screen inside still demands `hr.leave.read` for its two reads — its long-standing contract,
    // deliberately left where it was rather than duplicated or silently satisfied here.
    grant([LEAVE_POLICY]);

    render(<HrSettingsView />);

    expect(screen.getByTestId('hr-settings-view')).toBeInTheDocument();
    expect(screen.getByText(/hr\.leave\.read/)).toBeInTheDocument();
    expect(typesMock).not.toHaveBeenCalled();
  });

  it('moves between sections through ?view= with replace, mounting one section at a time', async () => {
    const user = userEvent.setup();

    render(<HrSettingsView />);
    await waitFor(() => expect(versionsMock).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId('hr-settings-nav-leave-policies'));

    expect(replace).toHaveBeenCalledWith('/admin/settings?tab=hr&view=leave-policies', {
      scroll: false,
    });
    expect(await screen.findByTestId('hr-leave-policy-entry')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-mission-configuration')).not.toBeInTheDocument();
  });

  it('restores the section from ?view on mount, without mounting the other one', async () => {
    mockViewParam = 'leave-policies';

    render(<HrSettingsView />);

    expect(screen.getByTestId('hr-settings-nav-leave-policies')).toHaveAttribute(
      'aria-current',
      'true'
    );
    await waitFor(() => expect(typesMock).toHaveBeenCalledTimes(1));
    expect(versionsMock).not.toHaveBeenCalled();
  });

  it('falls back to the first visible section for an unknown value, and does not rewrite the URL', async () => {
    mockViewParam = 'not-a-section';

    render(<HrSettingsView />);

    expect(screen.getByTestId('hr-settings-nav-mission-configuration')).toHaveAttribute(
      'aria-current',
      'true'
    );
    // A fallback is not a navigation the caller asked for, so the address stays as they left it.
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() => expect(versionsMock).toHaveBeenCalledTimes(1));
  });

  it('falls back for an UNAUTHORIZED value: a one-grant caller lands on their own section', async () => {
    mockViewParam = 'mission-configuration';
    grant([LEAVE_POLICY, LEAVE_READ]);

    render(<HrSettingsView />);

    // Mission was requested by URL but is not offered to this caller, so it is neither shown nor
    // mounted — and its reads are never issued.
    expect(
      screen.queryByTestId('hr-settings-nav-mission-configuration')
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('hr-settings-nav-leave-policies')).toHaveAttribute(
      'aria-current',
      'true'
    );
    await waitFor(() => expect(typesMock).toHaveBeenCalledTimes(1));
    expect(versionsMock).not.toHaveBeenCalled();
  });

  // -- The third section: the leave-type catalogue, moved out of the leave register ---------------

  it('offers the catalogue with hr.leave.manage, and mounts the REAL catalogue panel', async () => {
    // The catalogue's authority is its own two write routes' grant, so this is the caller the third
    // section exists for: no policy grant at all, and every control inside answers to what they hold.
    grant([LEAVE_READ, LEAVE_MANAGE]);
    typesMock.mockResolvedValue(page([leaveType()]));

    render(<HrSettingsView />);

    const subnav = screen.getByTestId('hr-settings-subnav');
    expect(within(subnav).getByTestId('hr-settings-nav-leave-types')).toHaveAttribute(
      'aria-current',
      'true',
    );
    // Neither policy section is offered to this caller — and therefore neither is mounted nor read.
    expect(
      within(subnav).queryByTestId('hr-settings-nav-mission-configuration'),
    ).not.toBeInTheDocument();
    expect(within(subnav).queryByTestId('hr-settings-nav-leave-policies')).not.toBeInTheDocument();

    // REUSE PROOF: the mounted section is the panel the register used to host — the same endpoint at
    // the same cap, the same row, and the same lifecycle act this caller's grant unlocks.
    expect(await screen.findByTestId('hr-leave-catalogue')).toBeInTheDocument();
    await waitFor(() => expect(typesMock).toHaveBeenCalledWith({ pageSize: HR_MAX_PAGE_SIZE }));
    expect(screen.getByTestId('hr-leave-type-row-lt-1')).toBeInTheDocument();
    expect(screen.getByTestId('hr-leave-type-toggle-lt-1')).toHaveTextContent('بازنشستگی');
    expect(versionsMock).not.toHaveBeenCalled();
  });

  it('offers the catalogue without hr.leave.read, and lets its panel state the missing read', async () => {
    // A WRITE grant is not a READ grant: the section is the authority's, and the panel inside names
    // the read it needs rather than this view fetching on its behalf — the leave section's own shape.
    grant([LEAVE_MANAGE]);

    render(<HrSettingsView />);

    expect(screen.getByTestId('hr-settings-nav-leave-types')).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(await screen.findByText(/hr\.leave\.read/)).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-catalogue')).not.toBeInTheDocument();
    expect(typesMock).not.toHaveBeenCalled();
  });

  it('moves into the catalogue through ?view=leave-types, mounting one section at a time', async () => {
    const user = userEvent.setup();
    grant([MISSION_POLICY, LEAVE_READ, LEAVE_MANAGE]);

    render(<HrSettingsView />);
    await waitFor(() => expect(versionsMock).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId('hr-settings-nav-leave-types'));

    expect(replace).toHaveBeenCalledWith('/admin/settings?tab=hr&view=leave-types', {
      scroll: false,
    });
    expect(await screen.findByTestId('hr-leave-catalogue')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-mission-configuration')).not.toBeInTheDocument();
  });

  it('restores the catalogue section from ?view on mount, without mounting the others', async () => {
    mockViewParam = 'leave-types';
    grant([MISSION_POLICY, LEAVE_READ, LEAVE_MANAGE]);

    render(<HrSettingsView />);

    expect(screen.getByTestId('hr-settings-nav-leave-types')).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(await screen.findByTestId('hr-leave-catalogue')).toBeInTheDocument();
    expect(versionsMock).not.toHaveBeenCalled();
  });

  it('falls back for an UNAUTHORIZED catalogue value: a policy-only caller lands on their own', async () => {
    mockViewParam = 'leave-types';
    grant([LEAVE_POLICY, LEAVE_READ]);

    render(<HrSettingsView />);

    // Requested by URL but not offered to this caller: neither shown nor mounted.
    expect(screen.queryByTestId('hr-settings-nav-leave-types')).not.toBeInTheDocument();
    expect(screen.getByTestId('hr-settings-nav-leave-policies')).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.queryByTestId('hr-leave-catalogue')).not.toBeInTheDocument();
  });
});