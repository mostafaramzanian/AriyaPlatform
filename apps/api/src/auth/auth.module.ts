import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule } from '@nestjs/config';
import { CacheModule } from '@nestjs/cache-manager';
import { UsersModule } from '../users/users.module';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { TokenJwksController } from './token-jwks.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { LocalStrategy } from './strategies/local.strategy';
import { PrismaModule } from '../database/prisma.module';
import { RefreshTokenService } from './refresh-token.service';
import { NotificationModule } from '../notifications/notification.module';
import { TokenHashService } from './services/token-hash.service';
import { SessionService } from './services/session.service';
import { RbacModule } from './rbac/rbac.module';
import { AuditService } from '../common/audit.service';
import { TokenAuthModule } from '../platform/auth/token-auth.module';
import { PrincipalRevocationModule } from './principal-revocation.module';
import { SsoAuthorizationService } from './sso-authorization.service';
import { CaptchaController } from './captcha/captcha.controller';
import { CaptchaService } from './captcha/captcha.service';
import { LocalAuthGuard } from './guards/local-auth.guard';

/**
 * Phase 51-HR-ARCH-3A: `JwtModule.registerAsync` used to live here, giving this module its
 * own copy of the shared secret so `AuthService` could sign and `JwtStrategy` could verify.
 * Both now go through `TokenAuthModule` (the platform issuer and verifier), so this module
 * holds no signing material of its own — the secret exists in exactly one place, and a
 * deployment on RS256 never places a signing key in a verifier.
 */
@Module({
  imports: [
    ConfigModule,
    PassportModule,
    CacheModule.register(),
    TokenAuthModule,
    // Phase 7.29: `AuthService.incrementTokenVersion` delegates to the one revocation act, so this
    // module must import the module that provides it.
    PrincipalRevocationModule,
    UsersModule,
    PrismaModule,
    NotificationModule,
    RbacModule,
  ],
  providers: [
    AuthService,
    AuditService,
    JwtStrategy,
    LocalStrategy,
    RefreshTokenService,
    TokenHashService,
    SessionService,
    // The SSO entry point's configuration reader. Provided here rather than inside `AuthService`
    // so the login path's own dependency list is not widened by a feature it never runs.
    SsoAuthorizationService,
    // The login challenge: issued by `CaptchaController`, verified inside `LocalAuthGuard`
    // before passport is allowed to run. Registered as providers so both resolve through DI.
    CaptchaService,
    LocalAuthGuard,
  ],
  controllers: [AuthController, TokenJwksController, CaptchaController],
  exports: [AuthService, AuditService, TokenHashService, SessionService, RbacModule],
})
export class AuthModule {}
