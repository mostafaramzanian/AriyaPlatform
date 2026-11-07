import 'reflect-metadata';
import { GUARDS_METADATA, HEADERS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SocketTicketController } from './socket-ticket.controller';
import type { IssuedSocketTicket } from './socket-ticket.service';

/**
 * The issuance ROUTE's contract, asserted off the decorators.
 *
 * These are the properties a future edit is most likely to break silently, and each one is a
 * security decision rather than a style choice:
 *
 *   * the route is authenticated — a ticket is a capability, so minting one requires a session;
 *   * the answer is `no-store` — the body IS a credential;
 *   * the identity comes from `req.user` (the guard) and from nothing else, so there is no
 *     request field through which a caller could ask for someone else's ticket.
 */
describe('SocketTicketController', () => {
  const ticket = {
    sub: 'u1',
    tenantId: 't1',
    tokenVersion: 4,
  };

  it('requires authentication on the route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SocketTicketController)).toContain(JwtAuthGuard);
  });

  it('is mounted under the messaging namespace as a POST, inside the global prefix', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SocketTicketController)).toBe(
      'messaging/socket-tickets',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, SocketTicketController.prototype.issue)).toBe(
      RequestMethod.POST,
    );
    // 201: the only thing this route can do is create a ticket.
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, SocketTicketController.prototype.issue)).toBe(201);
  });

  it('forbids any cache from storing the credential in the response', () => {
    const headers = Reflect.getMetadata(
      HEADERS_METADATA,
      SocketTicketController.prototype.issue,
    ) as { name: string; value: string }[];

    const cacheControl = headers.find((header) => header.name === 'Cache-Control');
    expect(cacheControl?.value).toContain('no-store');
  });

  it('binds the ticket to the guard-resolved principal and to nothing the caller sent', async () => {
    const issued: IssuedSocketTicket = { ticket: 'x'.repeat(43), expiresIn: 30 };
    const service = { issue: jest.fn().mockResolvedValue(issued) };
    const controller = new SocketTicketController(service as never);

    await expect(controller.issue({ user: ticket } as never)).resolves.toBe(issued);

    // EXACTLY the three fields the token carried. A caller cannot name a subject, a tenant or a
    // credential version because the handler never reads the request body at all.
    expect(service.issue).toHaveBeenCalledWith({
      sub: 'u1',
      tenantId: 't1',
      tokenVersion: 4,
    });
  });

  it('treats a token without a tenant as a tenant-less principal rather than inventing one', async () => {
    const service = { issue: jest.fn().mockResolvedValue({ ticket: 'y'.repeat(43), expiresIn: 30 }) };
    const controller = new SocketTicketController(service as never);

    await controller.issue({ user: { sub: 'u2' } } as never);

    expect(service.issue).toHaveBeenCalledWith({
      sub: 'u2',
      tenantId: null,
      tokenVersion: undefined,
    });
  });
});
