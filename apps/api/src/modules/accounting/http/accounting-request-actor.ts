/**
 * WP-05 / `FL-022` — REQUEST → `AccountingActor`: the ONE place the HTTP surface turns an
 * authenticated request into the writer's actor shape.
 *
 * THREE FACTS, EACH FROM ITS OWN AUTHORITY, NONE FROM THE CALLER:
 *   * `tenantId` — `RequestContextService`, populated from the verified principal. A request body,
 *     query parameter, or path segment can never state a tenant here.
 *   * `userId` — the verified token subject (`req.user.sub`/`userId`). A MACHINE principal has no
 *     person behind it, so `userId` is `null`-handled by the services' own rules.
 *   * `grantedPermissions` — `PermissionSource`, the same authority `RolesGuard` consults. The
 *     controller never computes or forwards its own list.
 * The `authorizedBookIds` set is then DERIVED by `AccountingBookAccessResolver` — there is no
 * request field that could carry a scope, and an unresolved permission leaves the set empty,
 * which `assertBookScope` fails closed.
 */
import { ForbiddenException, Injectable } from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { RequestContextService } from '../../../common/request-context.service';
import { PermissionSource } from '../../../platform/auth/permission-source.contract';
import type { TrustedTokenClaims } from '../../../platform/auth/token-contract';
import { AccountingBookAccessResolver } from '../access/accounting-book-access.resolver';
import type { AccountingActor } from '../posting/accounting-posting.types';

@Injectable()
export class AccountingRequestActorResolver {
  constructor(
    private readonly access: AccountingBookAccessResolver,
    private readonly permissions: PermissionSource
  ) {}

  async resolve(req: ExRequest, requestedBookId?: string): Promise<AccountingActor> {
    const context = RequestContextService.get();
    const user = (
      req as ExRequest & {
        user?: { sub?: string; userId?: string; id?: string; claims?: TrustedTokenClaims };
      }
    ).user;
    const userId = user?.userId ?? user?.sub ?? user?.id;
    if (!context?.tenantId || !userId) {
      throw new ForbiddenException({ code: 'ACCOUNTING_TENANT_REQUIRED' });
    }
    return this.access.resolve({
      principal: {
        tenantId: context.tenantId,
        userId,
        grantedPermissions: await this.permissions.getEffectivePermissions(
          userId,
          user?.claims ?? null
        ),
      },
      requestedBookId,
    });
  }
}
