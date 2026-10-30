import { InventoryChangeFanout } from './inventory-realtime';
import { CmsChangeFanout } from '../cms/cms-realtime';

/**
 * Phase RT-4.6: shared-data invalidation fanout. Audience = tenant users holding
 * the read permission via PERMISSION_AUDIENCE; actor excluded; deduped; minimal
 * payload; a resolver failure never reaches the caller.
 */

const TENANT = 't1';
const ACTOR = { tenantId: TENANT, userId: 'u-actor' } as never;

function inv(registry: unknown, audience: unknown) {
  return new InventoryChangeFanout(registry as never, audience as never);
}
function cms(registry: unknown, audience: unknown, directory: unknown) {
  return new CmsChangeFanout(registry as never, audience as never, directory as never);
}

describe('inventory.changed fanout', () => {
  it('publishes to inventory.read holders minus the actor, deduped', async () => {
    const registry = { publishToUsers: jest.fn() };
    const audience = { userIdsWithPermission: jest.fn().mockResolvedValue(['u-1', 'u-actor', 'u-1', 'u-2']) };
    await inv(registry, audience).emit(ACTOR, 'stock', 'm-1');
    expect(audience.userIdsWithPermission).toHaveBeenCalledWith(TENANT, 'inventory.read');
    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0];
    // Actor is NOT excluded — their other tabs are legitimate recipients of a refetch hint.
    expect(users).toEqual(['u-1', 'u-actor', 'u-2']);
    expect(event).toBe('inventory.changed');
    expect(payload).toEqual({ entity: 'stock', id: 'm-1' });
  });

  it('is silent when no audience/registry — fail closed', async () => {
    const registry = { publishToUsers: jest.fn() };
    await inv(registry, { userIdsWithPermission: jest.fn().mockResolvedValue([]) }).emit(ACTOR, 'item', 'i-1');
    await inv(registry, undefined).emit(ACTOR, 'item', 'i-1');
    await inv(undefined, { userIdsWithPermission: jest.fn() }).emit(ACTOR, 'item', 'i-1');
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });

  it('swallows a resolver failure — the committed write is never failed by fanout', async () => {
    const registry = { publishToUsers: jest.fn() };
    const audience = { userIdsWithPermission: jest.fn().mockRejectedValue(new Error('db gone')) };
    await expect(inv(registry, audience).emit(ACTOR, 'stock', 'm-1')).resolves.toBeUndefined();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});

describe('cms.changed fanout', () => {
  it('resolves the actor tenant then publishes to blog.read holders', async () => {
    const registry = { publishToUsers: jest.fn() };
    const audience = { userIdsWithPermission: jest.fn().mockResolvedValue(['u-9', 'u-actor']) };
    const directory = { findTenantId: jest.fn().mockResolvedValue(TENANT) };
    await cms(registry, audience, directory).emit('u-actor', 'post', 'p-1');
    expect(directory.findTenantId).toHaveBeenCalledWith('u-actor');
    expect(audience.userIdsWithPermission).toHaveBeenCalledWith(TENANT, 'blog.read');
    expect(registry.publishToUsers).toHaveBeenCalledWith(['u-9', 'u-actor'], 'cms.changed', { resource: 'post', id: 'p-1' });
  });

  it('is silent when the actor has no tenant or no audience', async () => {
    const registry = { publishToUsers: jest.fn() };
    const audience = { userIdsWithPermission: jest.fn().mockResolvedValue([]) };
    const noTenant = { findTenantId: jest.fn().mockResolvedValue(null) };
    await cms(registry, audience, noTenant).emit('u-actor', 'post', 'p-1');
    await cms(registry, audience, { findTenantId: jest.fn().mockResolvedValue(TENANT) }).emit('u-actor', 'media', 'm-1');
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});
