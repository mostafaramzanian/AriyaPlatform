import { assignCoreRole, fetchAssignableRoles, fetchMyRbac } from '../rbac-api';
import { coreGet, corePost } from '../core-http';

jest.mock('../core-http', () => ({
  ...jest.requireActual('../core-http'),
  coreGet: jest.fn(),
  corePost: jest.fn(),
}));

const getMock = coreGet as jest.MockedFunction<typeof coreGet>;
const postMock = corePost as jest.MockedFunction<typeof corePost>;

describe('rbac-api — the HR access-level surface', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reads the assignable roles from the route whose own gate is admin.roles.assign', async () => {
    getMock.mockResolvedValue([
      { id: 'role-1', name: 'viewer', displayName: 'کارشناس', description: null, hierarchy: 1 },
      // A malformed row (no id) is dropped rather than offered as a selectable that 400s.
      { name: 'broken', displayName: 'خراب', hierarchy: 2 },
      'not-even-an-object',
    ] as never);

    const roles = await fetchAssignableRoles();

    expect(getMock).toHaveBeenLastCalledWith('/rbac/roles/assignable');
    expect(roles).toEqual([
      { id: 'role-1', name: 'viewer', displayName: 'کارشناس', description: null, hierarchy: 1 },
    ]);
  });

  it('answers an empty assignable list rather than throwing on a non-array body', async () => {
    getMock.mockResolvedValue({ unexpected: 'shape' } as never);

    await expect(fetchAssignableRoles()).resolves.toEqual([]);
  });

  it('grants exactly one role to exactly one user, and nothing else', async () => {
    postMock.mockResolvedValue({ message: 'Role assigned successfully' } as never);

    await assignCoreRole('user-9', 'role-3');

    expect(postMock).toHaveBeenLastCalledWith('/rbac/assign-role', {
      userId: 'user-9',
      roleId: 'role-3',
    });
  });

  it('keeps fetchMyRbac on the plain /rbac summary route', async () => {
    getMock.mockResolvedValue({
      userId: 'user-1',
      roles: [],
      permissions: [],
      highestRole: null,
    } as never);

    const summary = await fetchMyRbac();

    expect(getMock).toHaveBeenLastCalledWith('/rbac');
    expect(summary.userId).toBe('user-1');
  });
});