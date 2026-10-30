import { BadRequestException, ForbiddenException, HttpException, Inject, Injectable } from '@nestjs/common';
import { InboxSourceRegistry } from '../platform/home-inbox/inbox-source.module';
import { ENTITLEMENT_PORT, type EntitlementPort } from '../platform/entitlement/entitlement.contract';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { RequestContextService } from '../common/request-context.service';
import type { InboxActor, InboxSource, InboxSourcePage } from '../platform/home-inbox/inbox-source.contract';
import { HomeInboxQueryDto } from './home-inbox.dto';

@Injectable()
export class HomeInboxService {
  constructor(
    private readonly registry: InboxSourceRegistry,
    private readonly permissions: PermissionService,
    @Inject(ENTITLEMENT_PORT) private readonly entitlements: EntitlementPort,
  ) {}

  async list(userId: string, query: HomeInboxQueryDto) {
    const context = RequestContextService.get();
    if (!userId || context?.userId !== userId || !context.tenantId) throw new ForbiddenException('عضویت سازمانی معتبر لازم است.');
    if (query.cursor && !query.source) throw new BadRequestException('برای ادامه فهرست، منبع را مشخص کنید.');
    const permissions = await this.permissions.getUserPermissions(userId);
    const actor: InboxActor = {
      userId, tenantId: context.tenantId, permissions, requestId: context.requestId,
      correlationId: context.correlationId, ip: context.ip ?? null, userAgent: context.userAgent ?? null,
    };
    const sources = this.registry.list().filter((source) =>
      (!query.source || source.id === query.source) && (!query.category || source.category === query.category) &&
      source.permissions.every((permission) => permissions.includes(permission)),
    );
    const results = await Promise.all(sources.map((source) => this.read(source, actor, query.cursor)));
    return { sources: results, refreshedAt: new Date().toISOString() };
  }

  private async read(source: InboxSource, actor: InboxActor, cursor?: string) {
    const descriptor = { source: source.id, label: source.label, category: source.category };
    try {
      if (source.entitlement && !(await this.entitlements.decide(source.entitlement)).ok) {
        return { ...descriptor, state: 'FORBIDDEN' as const };
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let page: InboxSourcePage;
      try {
        page = await Promise.race([
          source.read(actor, cursor),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Inbox source timed out')), 8000); }),
        ]);
      } finally { if (timer) clearTimeout(timer); }
      return { ...descriptor, state: 'READY' as const, ...page };
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      return { ...descriptor, state: status === 403 ? 'FORBIDDEN' as const : status === 404 || status === 503 ? 'UNAVAILABLE' as const : 'ERROR' as const };
    }
  }
}
