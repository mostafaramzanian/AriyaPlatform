import { Injectable, CanActivate, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';

/**
 * JwtAuthGuard validates JWT tokens in Authorization header
 * Rejects requests with invalid or expired tokens
 * Allows @Public() decorated routes to bypass authentication
 * Sets request.user with decoded JWT payload
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') implements CanActivate {
  constructor(private reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    // PHASE 7.25 — NON-HTTP CONTEXTS ARE NOT PASSPORT'S BUSINESS.
    //
    // This guard is a global `APP_GUARD`, so Nest also runs it for every message handled by
    // a `@WebSocketGateway` handler. Passport's JWT strategies extract from an HTTP request
    // (`ExtractJwt.fromAuthHeaderAsBearerToken()` reads `request.headers`), and a WS message
    // context has no HTTP request, so `super.canActivate` threw
    // `TypeError: Cannot read properties of undefined (reading 'authorization')` on EVERY
    // inbound frame: `conversation.subscribe` was answered with an `exception` frame instead
    // of `conversation.subscribed`, so subscriptions, read receipts, typing and the
    // reconnect recovery anchor were all silently dead in the running process. The unit and
    // gateway specs never saw it because they invoke the handlers directly, without the
    // global guard chain.
    //
    // Each non-HTTP transport authenticates at its OWN boundary — `MessagingGateway`
    // verifies `?token=` during the handshake with the same `TokenVerifier` this guard uses
    // and closes unauthenticated sockets — so the correct answer here is "not my layer".
    // This is the same rule `TenantContextGuard` already states explicitly.
    if (context.getType() !== 'http') {
      return true;
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    return super.canActivate(context);
  }

  // Passport's own shape: the strategy's failure, the resolved principal (or a
  // falsy value when validation failed), and nothing else — `info` is never read.
  // The generic mirror keeps the override assignable to `AuthGuard('jwt')`'s
  // `<TUser>(err, user, info, ...) => TUser` while typing the inputs here.
  handleRequest<TUser>(err: unknown, user: TUser): TUser {
    if (err || !user) {
      throw err || new UnauthorizedException('Invalid or expired token');
    }
    return user;
  }
}
