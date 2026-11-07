import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { Permissions } from '../auth/rbac/constants/permissions';
import { CONNECTION_REGISTRY, type ConnectionRegistryPort } from '../messaging/connection-registry';

@Injectable()
export class SurveysRealtimeService {
  private readonly logger = new Logger(SurveysRealtimeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    @Inject(CONNECTION_REGISTRY) private readonly connections: ConnectionRegistryPort
  ) {}

  async changed(
    scope: { userId: string; tenantId: string | null },
    surveyId: string,
    audience: 'managers' | 'participants' | 'results'
  ): Promise<void> {
    try {
      const payload = { id: randomUUID(), surveyId };
      if (scope.tenantId === null) {
        this.connections.publishToUsers([scope.userId], 'survey.changed', payload);
        return;
      }
      let cursor: string | undefined;
      for (;;) {
        const users = await this.prisma.user.findMany({
          where: { tenantId: scope.tenantId },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: 200,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        const online = this.connections.onlineAmong(users.map((user) => user.id));
        const allowed = await Promise.all(
          online.map(async (id) => {
            if (audience === 'participants' || id === scope.userId) return id;
            const permission =
              audience === 'results'
                ? Permissions.ADMIN_SURVEYS_RESULTS
                : Permissions.ADMIN_SURVEYS_MANAGE;
            return (await this.permissions.userHasPermission(id, permission)) ? id : null;
          })
        );
        const recipients = allowed.filter((id): id is string => id !== null);
        if (recipients.length)
          this.connections.publishToUsers(recipients, 'survey.changed', payload);
        if (users.length < 200) break;
        cursor = users[users.length - 1].id;
      }
    } catch (error) {
      this.logger.warn({ error, surveyId }, 'Survey realtime delivery failed after commit');
    }
  }

  /**
   * Per-user READ invalidation for the sidebar badge: only the reader's own
   * sessions changed count, so only they are told — nobody else needs a recount.
   */
  readChanged(userId: string, surveyId: string): void {
    try {
      this.connections.publishToUsers([userId], 'survey.read', { id: randomUUID(), surveyId });
    } catch (error) {
      this.logger.warn({ error, surveyId }, 'Survey read realtime delivery failed');
    }
  }
}
