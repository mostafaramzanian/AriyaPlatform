import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CONNECTION_REGISTRY, type ConnectionRegistryPort } from '../../messaging/connection-registry';
import {
  PERMISSION_AUDIENCE,
  type PermissionAudienceContract,
} from '../../platform/user-directory/permission-audience.contract';
import {
  USER_DIRECTORY,
  type UserDirectoryContract,
} from '../../platform/user-directory/user-directory.contract';
import { Permissions } from '../../auth/rbac/constants/permissions';

export type CmsChangeResource = 'post' | 'media';

/**
 * Phase RT-4.6 — SHARED-DATA invalidation for CMS content.
 *
 * Blog posts and media carry no per-row tenant or assignee: the same content
 * library is what every `blog.read` holder in the actor's tenant manages. The
 * actor's tenant is resolved through `USER_DIRECTORY.findTenantId` (the port's
 * own identity→tenant read), the audience through `PERMISSION_AUDIENCE` on the
 * SAME graph the read edge enforces — never a guessed broadcast.
 *
 * The frame is a hint (`{resource, id}`), never content: published OR draft
 * changes reach only permission holders, and a fanout failure can never fail
 * the write that triggered it.
 */
@Injectable()
export class CmsChangeFanout {
  private readonly logger = new Logger(CmsChangeFanout.name);

  constructor(
    @Optional() @Inject(CONNECTION_REGISTRY) private readonly registry?: ConnectionRegistryPort,
    @Optional() @Inject(PERMISSION_AUDIENCE) private readonly audience?: PermissionAudienceContract,
    @Optional() @Inject(USER_DIRECTORY) private readonly directory?: UserDirectoryContract
  ) {}

  async emit(actorUserId: string | undefined, resource: CmsChangeResource, id: string): Promise<void> {
    try {
      if (!this.registry || !this.audience || !this.directory || !actorUserId) return;
      const tenantId = await this.directory.findTenantId(actorUserId);
      if (!tenantId) return;
      // No actor exclusion: a refetch hint costs the actor's other tabs nothing
      // and keeps every session of the editor consistent.
      const recipients = new Set(await this.audience.userIdsWithPermission(tenantId, Permissions.BLOG_READ));
      if (recipients.size === 0) return;
      this.registry.publishToUsers([...recipients], 'cms.changed', { resource, id });
    } catch (err) {
      this.logger.warn(`cms.changed fanout failed for ${resource}:${id}: ${(err as Error).message}`);
    }
  }
}
