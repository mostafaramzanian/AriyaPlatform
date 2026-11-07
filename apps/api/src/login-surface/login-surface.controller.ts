import { Controller, Get, MessageEvent, Req, Sse } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../auth/decorators/public.decorator';
import {
  LOGIN_SURFACE_ROUTE,
  LoginSurfaceStatusView,
  LoginSurfaceView,
  TransportEvidence,
} from './login-surface.contract';
import { LoginSurfaceService } from './login-surface.service';

/**
 * THE PUBLIC SIGN-IN SURFACE.
 *
 * Everything here is `@Public()` and must stay that way: it is read by the ONE page whose
 * visitors have no session yet. Nothing in it is per-user — no id, no tenant, no credential
 * except the demo account, which is offered only outside production (see the service) — so a
 * leaked response reveals what any visitor of the sign-in page can already see.
 *
 * THE TRANSPORT EVIDENCE IS READ FROM THE REQUEST, not assumed: the page states what the
 * connection is, so the controller hands the service the request's own facts (`req.secure`,
 * `x-forwarded-proto`, the TLS socket's cipher) instead of a configured claim.
 */
@ApiTags('LoginSurface')
@Controller(LOGIN_SURFACE_ROUTE)
export class LoginSurfaceController {
  constructor(private readonly loginSurface: LoginSurfaceService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Bootstrap data for the public sign-in page' })
  surface(@Req() req: Request): Promise<LoginSurfaceView> {
    return this.loginSurface.getSurface(transportEvidence(req));
  }

  @Public()
  @Get('status')
  @ApiOperation({ summary: 'Current service state behind the sign-in page' })
  status(): Promise<LoginSurfaceStatusView> {
    return this.loginSurface.getStatus();
  }

  /**
   * The same state, pushed.
   *
   * The stream carries ONLY the status: it is the one value that changes while the page is open,
   * and the rest of the payload is fetched once. Every frame is re-measured server-side, so a
   * client cannot hold a stale badge just because its fetch happened before a failure.
   */
  @Public()
  @Sse('status/stream')
  @ApiOperation({ summary: 'Server-sent service state for the public sign-in page' })
  statusStream(): Observable<MessageEvent> {
    return this.loginSurface.streamStatus();
  }
}

/**
 * The request's transport facts, in the shape the contract's pure builder expects.
 *
 * `x-forwarded-proto` is honoured because a reverse proxy typically terminates TLS and this
 * process then sees plain HTTP on its own socket — while `getCipher()` only exists when the
 * socket really is a TLS socket.
 */
export function transportEvidence(req: Request): TransportEvidence {
  const forwarded = req.headers['x-forwarded-proto'];
  const cipher = (
    req.socket as unknown as { getCipher?: () => { name?: string } | null }
  ).getCipher?.();

  return {
    secure: req.secure === true,
    forwardedProto: Array.isArray(forwarded) ? (forwarded[0] ?? null) : (forwarded ?? null),
    cipherName: cipher?.name ?? null,
  };
}
