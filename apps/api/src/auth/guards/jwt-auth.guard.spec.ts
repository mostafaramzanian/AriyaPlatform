/**
 * JwtAuthGuard — the GLOBAL authentication guard.
 *
 * WHY THIS SPEC EXISTS
 * --------------------
 * `JwtAuthGuard` is registered as an `APP_GUARD`, so Nest runs it for WebSocket message
 * handlers as well as HTTP routes. Passport's JWT strategies read `request.headers`; a WS
 * message context has no HTTP request, so the guard threw
 * `TypeError: Cannot read properties of undefined (reading 'authorization')` on every
 * inbound frame in the running process. `conversation.subscribe` was answered with an
 * `exception` frame instead of `conversation.subscribed`, which silently disabled
 * subscriptions, socket read receipts, typing and the reconnect recovery anchor — the
 * client fell back to HTTP for every write, so nothing looked broken from the UI.
 *
 * The gateway specs invoke handlers directly and never pass through the guard chain, which
 * is exactly why they stayed green. These tests assert the guard's CONTEXT contract: HTTP is
 * authenticated, every other transport is not this guard's layer.
 */

import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';

/** A context of `type`, with the minimum surface `canActivate` touches. */
function contextOf(type: 'http' | 'ws' | 'rpc'): {
  context: ExecutionContext;
  switchToHttp: jest.Mock;
} {
  const switchToHttp = jest.fn().mockReturnValue({
    getRequest: () => ({ headers: {}, user: null }),
    getResponse: () => ({}),
  });

  const context = {
    getType: () => type,
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp,
    getArgs: () => [],
    getArgByIndex: () => undefined,
    switchToRpc: () => ({ getData: () => undefined, getContext: () => undefined }),
    switchToWs: () => ({ getClient: () => undefined, getData: () => undefined }),
  } as unknown as ExecutionContext;

  return { context, switchToHttp };
}

function guardWith(reflector: Partial<Reflector>): JwtAuthGuard {
  return new JwtAuthGuard(reflector as Reflector);
}

describe('JwtAuthGuard', () => {
  describe('non-HTTP transports', () => {
    it('passes a WS message through without touching passport', () => {
      // `canActivate` must decide BEFORE `super.canActivate`: the passport strategy is the
      // thing that throws on a context with no HTTP request.
      const superSpy = jest.spyOn(
        Object.getPrototypeOf(JwtAuthGuard.prototype) as { canActivate: () => boolean },
        'canActivate',
      );
      const { context, switchToHttp } = contextOf('ws');

      expect(guardWith({ getAllAndOverride: jest.fn() }).canActivate(context)).toBe(true);

      expect(switchToHttp).not.toHaveBeenCalled();
      expect(superSpy).not.toHaveBeenCalled();
      superSpy.mockRestore();
    });

    it('passes an RPC context through as well', () => {
      const { context } = contextOf('rpc');

      expect(guardWith({ getAllAndOverride: jest.fn() }).canActivate(context)).toBe(true);
    });

    it('answers without consulting the @Public() metadata', () => {
      // A WS frame is not "public"; it is authenticated at the handshake. Reading metadata
      // here would only invite a later reader to think this guard authorizes sockets.
      const getAllAndOverride = jest.fn();
      const { context } = contextOf('ws');

      guardWith({ getAllAndOverride }).canActivate(context);

      expect(getAllAndOverride).not.toHaveBeenCalled();
    });
  });

  describe('HTTP transport', () => {
    it('still bypasses authentication for @Public() routes', () => {
      const { context } = contextOf('http');
      const guard = guardWith({ getAllAndOverride: jest.fn().mockReturnValue(true) });

      expect(guard.canActivate(context)).toBe(true);
    });

    it('delegates a non-public route to the passport strategy', async () => {
      const { context, switchToHttp } = contextOf('http');
      const guard = guardWith({ getAllAndOverride: jest.fn().mockReturnValue(false) });

      // Passport refuses here (no strategy is registered in a unit test, and there is no
      // Authorization header). The assertions that matter are that the guard REACHED
      // passport — `switchToHttp` touched, promise rejected — instead of treating an HTTP
      // request like a socket and short-circuiting.
      await expect(guard.canActivate(context) as Promise<boolean>).rejects.toBeDefined();
      expect(switchToHttp).toHaveBeenCalled();
    });
  });
});