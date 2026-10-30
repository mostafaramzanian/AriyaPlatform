import { Module } from '@nestjs/common';
import { PrismaModule } from '../database/prisma.module';
import { NotificationModule } from '../notifications/notification.module';
import { TokenAuthModule } from '../platform/auth/token-auth.module';
import {
  PRINCIPAL_STATUS_AUTHORITY,
} from '../platform/auth/principal-status.contract';
import { CorePrincipalStatusAuthority } from './principal-status.core';
import { PrincipalRevocationService } from './principal-revocation.service';

/**
 * Phase 7.29: the principal-revocation module — the DURABLE half of revocation, in one place.
 *
 * WHY THIS IS ITS OWN MODULE AND NOT A PROVIDER IN `AuthModule`
 * -----------------------------------------------------------
 * `AuthModule` imports `UsersModule`, so a revocation capability living inside it could not be
 * reached from `UsersModule` without a cycle — and the administrative revocation endpoint this
 * phase adds belongs to the USERS surface (it is the admin's view of an account), while the
 * identity it revokes belongs to AUTH. The module boundary is what lets both sides share ONE
 * implementation of the act instead of each growing its own copy of "bump the version and tell
 * everybody".
 *
 * `useExisting`, NOT `useClass`, for the authority token: a second instance would be a second
 * object with the same behaviour, and the log line an operator reads would then depend on which one
 * answered. One class, one instance, one answer.
 *
 * It imports `PrismaModule` (the durable row), `NotificationModule` (the dissemination seam) and
 * `TokenAuthModule` (the deny-set) — and NOTHING else. It has no opinion about HTTP, sockets,
 * controllers or permissions: enforcement points inject the authority, and the act is called by the
 * services that own the lifecycle of an account or a session.
 */
@Module({
  imports: [PrismaModule, NotificationModule, TokenAuthModule],
  providers: [
    CorePrincipalStatusAuthority,
    PrincipalRevocationService,
    {
      provide: PRINCIPAL_STATUS_AUTHORITY,
      useExisting: CorePrincipalStatusAuthority,
    },
  ],
  exports: [PrincipalRevocationService, CorePrincipalStatusAuthority, PRINCIPAL_STATUS_AUTHORITY],
})
export class PrincipalRevocationModule {}
