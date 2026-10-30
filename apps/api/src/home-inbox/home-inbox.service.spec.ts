import { ForbiddenException, HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { HomeInboxService } from './home-inbox.service';
import { InboxSourceRegistry } from '../platform/home-inbox/inbox-source.module';
import { RequestContextService } from '../common/request-context.service';
import type { InboxSource } from '../platform/home-inbox/inbox-source.contract';

const USER = 'user-1';
const TENANT = 'tenant-1';

function setContext(userId: string | null = USER, tenantId: string | null = TENANT) {
  RequestContextService.set({
    requestId: 'req-1',
    correlationId: 'corr-1',
    startTime: Date.now(),
    ...(tenantId ? { tenantId } : {}),
    ...(userId ? { userId } : {}),
  });
}

function source(overrides: Partial<InboxSource>): InboxSource {
  return {
    id: 'NOTIFICATION',
    label: 'اعلان‌ها',
    category: 'NOTIFICATION',
    permissions: [],
    read: jest.fn(async () => ({ items: [], nextCursor: null })),
    ...overrides,
  };
}

describe('HomeInboxService', () => {
  let registry: InboxSourceRegistry;
  let permissions: { getUserPermissions: jest.Mock };
  let entitlements: { decide: jest.Mock };
  let service: HomeInboxService;

  beforeEach(() => {
    registry = new InboxSourceRegistry();
    permissions = { getUserPermissions: jest.fn(async () => ['a.read', 'b.read']) };
    entitlements = { decide: jest.fn(async () => ({ ok: true })) };
    service = new HomeInboxService(registry as never, permissions as never, entitlements as never);
  });

  it('refuses when the principal does not match the resolved context', async () => {
    await expect(service.list('other-user', {})).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses when no tenant is resolved', async () => {
    setContext(USER, null);
    await expect(service.list(USER, {})).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a cursor without a source', async () => {
    setContext();
    await expect(service.list(USER, { cursor: 'c1' })).rejects.toBeInstanceOf(HttpException);
  });

  it('skips sources whose permission the user does not hold', async () => {
    const gated = jest.fn(async () => ({ items: [], nextCursor: null }));
    setContext();
    registry.register(source({ id: 'HR_LEAVE', label: 'مرخصی', category: 'ACTION', permissions: ['hr.leave.approve'], read: gated }));
    registry.register(source({ id: 'MESSAGE', label: 'پیام', category: 'COMMUNICATION', permissions: ['a.read'] }));

    const result = await service.list(USER, {});
    expect(gated).not.toHaveBeenCalled();
    expect(result.sources.map((s) => s.source)).toEqual(['MESSAGE']);
  });

  it('marks an entitlement-refused source FORBIDDEN without calling read', async () => {
    setContext();
    entitlements.decide.mockResolvedValueOnce({ ok: false });
    const read = jest.fn();
    registry.register(source({ id: 'COMMERCE_APPROVAL', label: 'بازرگانی', category: 'ACTION', permissions: ['a.read'], entitlement: { moduleId: 'commerce' }, read }));

    const result = await service.list(USER, {});
    expect(read).not.toHaveBeenCalled();
    expect(result.sources[0].state).toBe('FORBIDDEN');
  });

  it('maps a source 403 to FORBIDDEN and keeps healthy sources READY', async () => {
    setContext();
    registry.register(source({ id: 'HR_MISSION', label: 'مأموریت', category: 'ACTION', permissions: ['a.read'], read: jest.fn(async () => { throw new ForbiddenException(); }) }));
    registry.register(source({ id: 'NOTIFICATION', read: jest.fn(async () => ({ items: [{ id: 'n1', title: 't', status: 's', timestamp: '2026-01-01T00:00:00Z', href: '/x' }], nextCursor: null, unreadCount: 1 })) }));

    const result = await service.list(USER, {});
    const states = Object.fromEntries(result.sources.map((s) => [s.source, s.state]));
    expect(states.HR_MISSION).toBe('FORBIDDEN');
    expect(states.NOTIFICATION).toBe('READY');
  });

  it('maps 404/503 to UNAVAILABLE and other failures to ERROR', async () => {
    setContext();
    registry.register(source({ id: 'MESSAGE', read: jest.fn(async () => { throw new NotFoundException(); }) }));
    registry.register(source({ id: 'FINANCIAL_CHECK', label: 'چک', category: 'ACTION', permissions: ['a.read'], read: jest.fn(async () => { throw new ServiceUnavailableException(); }) }));
    registry.register(source({ id: 'CORRESPONDENCE', label: 'مکاتبات', category: 'COMMUNICATION', read: jest.fn(async () => { throw new Error('db down'); }) }));

    const result = await service.list(USER, {});
    const states = Object.fromEntries(result.sources.map((s) => [s.source, s.state]));
    expect(states.MESSAGE).toBe('UNAVAILABLE');
    expect(states.FINANCIAL_CHECK).toBe('UNAVAILABLE');
    expect(states.CORRESPONDENCE).toBe('ERROR');
  });

  it('forwards the actor and cursor to the source, never trusting client ids', async () => {
    setContext();
    const read = jest.fn(async () => ({ items: [], nextCursor: null }));
    registry.register(source({ id: 'MESSAGE', read }));

    await service.list(USER, { source: 'MESSAGE', cursor: 'c-9' });
    const [actor, cursor] = read.mock.calls[0] as unknown as [{ userId: string; tenantId: string }, string];
    expect(actor.userId).toBe(USER);
    expect(actor.tenantId).toBe(TENANT);
    expect(cursor).toBe('c-9');
  });
});
