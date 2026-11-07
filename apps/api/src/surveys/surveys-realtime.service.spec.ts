import { SurveysRealtimeService } from './surveys-realtime.service';
import { PrismaService } from '../database/prisma.service';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { Permissions } from '../auth/rbac/constants/permissions';
import type { ConnectionRegistryPort } from '../messaging/connection-registry';

describe('SurveysRealtimeService', () => {
  const prisma = { user: { findMany: jest.fn() } };
  const permissions = { userHasPermission: jest.fn() };
  const connections = { onlineAmong: jest.fn(), publishToUsers: jest.fn() };
  const scope = { userId: 'author', tenantId: 'tenant-a' };
  let service: SurveysRealtimeService;

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.user.findMany.mockResolvedValue([
      { id: 'author' },
      { id: 'manager' },
      { id: 'participant' },
    ]);
    connections.onlineAmong.mockImplementation((ids: string[]) => ids);
    permissions.userHasPermission.mockImplementation(async (id: string) => id === 'manager');
    service = new SurveysRealtimeService(
      prisma as unknown as PrismaService,
      permissions as unknown as PermissionService,
      connections as unknown as ConnectionRegistryPort
    );
  });

  it('scopes all audience queries by tenant and withholds draft invalidations from participants', async () => {
    await service.changed(scope, 'survey', 'managers');
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 'tenant-a' }, select: { id: true }, take: 200 })
    );
    expect(connections.publishToUsers).toHaveBeenCalledWith(
      ['author', 'manager'],
      'survey.changed',
      expect.objectContaining({ surveyId: 'survey' })
    );
    expect(permissions.userHasPermission).toHaveBeenCalledWith(
      'participant',
      Permissions.ADMIN_SURVEYS_MANAGE
    );
  });

  it('invalidates a published survey for same-tenant participants without disclosing content', async () => {
    await service.changed(scope, 'survey', 'participants');
    const [recipients, event, payload] = connections.publishToUsers.mock.calls[0];
    expect(recipients).toEqual(['author', 'manager', 'participant']);
    expect(event).toBe('survey.changed');
    expect(Object.keys(payload).sort()).toEqual(['id', 'surveyId']);
    expect(permissions.userHasPermission).not.toHaveBeenCalled();
  });

  it('checks the separate results permission for response invalidations', async () => {
    await service.changed(scope, 'survey', 'results');
    expect(permissions.userHasPermission).toHaveBeenCalledWith(
      'manager',
      Permissions.ADMIN_SURVEYS_RESULTS
    );
    expect(connections.publishToUsers.mock.calls[0][0]).toEqual(['author', 'manager']);
  });

  it('never broadcasts null-tenant activity to all unassigned users', async () => {
    await service.changed({ userId: 'author', tenantId: null }, 'survey', 'participants');
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(connections.publishToUsers.mock.calls[0][0]).toEqual(['author']);
  });

  it('checks permissions only for online users', async () => {
    connections.onlineAmong.mockReturnValue(['author']);
    await service.changed(scope, 'survey', 'managers');
    expect(permissions.userHasPermission).not.toHaveBeenCalled();
    expect(connections.publishToUsers.mock.calls[0][0]).toEqual(['author']);
  });

  it('does not fail committed operations when delivery or recipient resolution fails', async () => {
    connections.publishToUsers.mockImplementation(() => {
      throw new Error('socket unavailable');
    });
    await expect(service.changed(scope, 'survey', 'participants')).resolves.toBeUndefined();
    prisma.user.findMany.mockRejectedValue(new Error('database unavailable'));
    await expect(service.changed(scope, 'survey', 'managers')).resolves.toBeUndefined();
  });

  it('uses a distinct event ID for successive edits of the same survey', async () => {
    await service.changed(scope, 'survey', 'managers');
    await service.changed(scope, 'survey', 'managers');
    expect(connections.publishToUsers.mock.calls[0][2].id).not.toBe(
      connections.publishToUsers.mock.calls[1][2].id
    );
  });
});
