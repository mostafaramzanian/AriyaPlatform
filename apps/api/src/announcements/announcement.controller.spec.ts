import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AnnouncementController } from './announcement.controller';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Permissions } from '../auth/rbac/constants/permissions';

describe('announcement route authorization contract', () => {
  it('requires authentication on every route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AnnouncementController)).toContain(JwtAuthGuard);
  });

  it.each(['management', 'create', 'edit', 'transition'] as const)('%s requires the explicit publishing permission', (method) => {
    expect(Reflect.getMetadata('roles', AnnouncementController.prototype[method])).toEqual([Permissions.ANNOUNCEMENTS_MANAGE]);
  });

  it('allows ordinary authenticated members to read their applicable announcements', () => {
    expect(Reflect.getMetadata('roles', AnnouncementController.prototype.list)).toBeUndefined();
  });

  it('exposes the caller-scoped unread aggregate as a literal path before any :id route', () => {
    expect(Reflect.getMetadata('path', AnnouncementController.prototype.unreadCount)).toBe('unread-count');
    // Caller-scoped like the list: no publishing permission, because the caller is the only
    // subject it can count.
    expect(Reflect.getMetadata('roles', AnnouncementController.prototype.unreadCount)).toBeUndefined();

    // ORDER IS THE CONTRACT. Nest matches the first declared route, so a literal segment
    // declared after a parameterised one is unreachable — `unread-count` would be parsed as
    // an announcement id. The trap is documented on UsersController in 49D-1, and the only
    // place it can be asserted is the class's own declaration order.
    const order = Object.getOwnPropertyNames(AnnouncementController.prototype);
    expect(order.indexOf('unreadCount')).toBeGreaterThan(order.indexOf('list'));
    expect(order.indexOf('unreadCount')).toBeLessThan(order.indexOf('readReport'));
    expect(order.indexOf('unreadCount')).toBeLessThan(order.indexOf('markRead'));
  });
});
