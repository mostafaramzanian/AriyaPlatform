import { Controller, Header, HttpCode, Post, Request, UseGuards } from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { JwtSessionUser } from '../auth/auth.types';
import { IssuedSocketTicket, SocketTicketService } from './socket-ticket.service';

/**
 * One-use WebSocket ticket issuance — the only way a messaging socket may be authenticated.
 *
 * WHY THIS ROUTE IS AUTHENTICATED AND WHY IT TAKES NO BODY
 * -------------------------------------------------------
 * A ticket is a capability, so whoever mints one must already be authenticated. There is
 * deliberately NO request body: the identity the ticket is bound to comes from `req.user`,
 * which `JwtAuthGuard` resolved from a verified token. A caller cannot ask for a ticket
 * for someone else, for another tenant, or with a different credential version, because
 * there is nowhere in this contract to put such a request — the fields do not exist.
 *
 * The response carries `Cache-Control: no-store` because the body IS a credential: a
 * shared or intermediary cache must never be allowed to keep it, and the TTL starts
 * counting at issuance rather than at first use.
 *
 * Path convention: this lives under the same `messaging/` namespace the sockets serve, is
 * inside the global `/api/v1` prefix like every other route, and inherits the same guard
 * the messaging controller uses.
 */
type SocketTicketRequest = ExRequest & {
  user: JwtSessionUser & { readonly tokenVersion?: number; readonly tenantId?: string | null };
};

@Controller('messaging/socket-tickets')
@UseGuards(JwtAuthGuard)
export class SocketTicketController {
  constructor(private readonly tickets: SocketTicketService) {}

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async issue(@Request() req: ExRequest): Promise<IssuedSocketTicket> {
    // Single assertion, same shape MessagingController.subject uses: the guard has always
    // resolved the principal before a handler runs.
    const user = (req as SocketTicketRequest).user;

    return this.tickets.issue({
      sub: user.sub,
      tenantId: user.tenantId ?? null,
      tokenVersion: user.tokenVersion,
    });
  }
}
