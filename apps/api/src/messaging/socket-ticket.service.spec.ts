import { HttpException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  SOCKET_TICKET_ISSUE_LIMIT,
  SOCKET_TICKET_TTL_SECONDS,
  isWellFormedTicket,
  ticketKey,
} from './socket-ticket.protocol';
import { SocketTicketService } from './socket-ticket.service';

/**
 * The one-use ticket authority, unit-tested against a Redis DOUBLE.
 *
 * WHY A DOUBLE, AND WHAT IT MUST NOT HIDE
 * ---------------------------------------
 * What Redis itself guarantees — that one script runs atomically — cannot be tested from here, so
 * the double does not pretend to prove it. What it DOES prove is everything this service decides:
 * that the record is keyed by a hash and never by the ticket, that the key expires, that the spend
 * is expressed as ONE script rather than as a read followed by a delete, that a malformed offer
 * never reaches Redis at all, and that an unreachable Redis is a REFUSAL rather than a fallback.
 *
 * The one property the double DOES model is the script's own contract, because the service's
 * second-use behaviour depends on it: GET returns the value and DEL removes it, so the second call
 * finds nothing. A fake that returned the same value twice would let a real regression (a
 * read-then-delete, or a record that is never spent) pass unnoticed.
 */

/** A Redis double: the two scripts this service runs, against a store this suite can inspect. */
function fakeRedis() {
  const store = new Map<string, string>();
  const calls: { script: string; keys: string[]; args: unknown[] }[] = [];

  return {
    store,
    calls,
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    // Present so a regression to a non-atomic read-then-delete is visible: these must stay unused.
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    del: jest.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    eval: jest.fn(async (script: string, _keys: number, ...args: unknown[]) => {
      const key = String(args[0]);
      calls.push({ script, keys: [key], args: args.slice(1) });

      // The spend script: GET then DEL, exactly as the real one is written.
      if (script.includes("'DEL'")) {
        const value = store.get(key);
        if (value === undefined) return null;
        store.delete(key);
        return value;
      }

      // The issuance-budget script: INCR, with the window applied on the first write.
      const used = Number(store.get(key) ?? '0') + 1;
      store.set(key, String(used));
      return used;
    }),
  };
}

describe('SocketTicketService', () => {
  let redis: ReturnType<typeof fakeRedis>;
  let prisma: { user: { findUnique: jest.Mock } };
  let service: SocketTicketService;

  const userId = '11111111-1111-4111-8111-111111111111';
  const tenantId = '33333333-3333-4333-8333-333333333333';

  /**
   * The record Redis holds for `ticket`, decoded — the identity a spent ticket yields.
   *
   * Read by KEY, not by position: the store also carries the per-principal issuance counter, and a
   * test that grabbed "the first value" would be asserting on whichever key happened to be written
   * first.
   */
  const storedGrant = (ticket: string): unknown => {
    const raw = redis.store.get(ticketKey(ticket));
    return raw === undefined ? null : JSON.parse(raw);
  };

  beforeEach(() => {
    redis = fakeRedis();
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: userId, tenantId, tokenVersion: 1 }),
      },
    };
    service = new SocketTicketService(redis as never, prisma as unknown as PrismaService);
  });

  describe('issuance', () => {
    it('mints a well-formed ticket keyed by its HASH and expiring on its own', async () => {
      const issued = await service.issue({ sub: userId, tenantId, tokenVersion: 1 });

      expect(isWellFormedTicket(issued.ticket)).toBe(true);
      expect(issued.expiresIn).toBe(SOCKET_TICKET_TTL_SECONDS);

      // The RAW ticket never reaches Redis: a dump, a `KEYS` from a shell or a slow-query log
      // yields a key that is useless as a credential, while the handshake still finds it in one get.
      expect([...redis.store.keys()]).toContain(ticketKey(issued.ticket));
      expect([...redis.store.keys()].join()).not.toContain(issued.ticket);

      // The TTL is the ticket's whole life: Redis removes an unspent one with no reaper, which is
      // what stops "issued" from ever meaning "outstanding indefinitely".
      expect(redis.store.get(ticketKey(issued.ticket))).toBeDefined();
      expect(redis.set).toHaveBeenCalledWith(
        ticketKey(issued.ticket),
        expect.any(String),
        'EX',
        SOCKET_TICKET_TTL_SECONDS,
      );
    });

    it('mints a DIFFERENT ticket every time, so one capture is one handshake', async () => {
      const first = await service.issue({ sub: userId, tenantId, tokenVersion: 1 });
      const second = await service.issue({ sub: userId, tenantId, tokenVersion: 1 });

      expect(first.ticket).not.toBe(second.ticket);
      expect(redis.set).toHaveBeenCalledTimes(2);
    });

    it('binds the ticket to claims that carry a tenant, without reading Core', async () => {
      const issued = await service.issue({ sub: userId, tenantId, tokenVersion: 7 });

      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(storedGrant(issued.ticket)).toEqual({ sub: userId, ver: 7, tid: tenantId });
    });

    it('reads Core when the principal carries no tenant, as the legacy bridge does', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: userId, tenantId, tokenVersion: 3 });

      const issued = await service.issue({ sub: userId, tokenVersion: 3 });

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: userId },
        select: { id: true, tenantId: true, tokenVersion: true },
      });
      // Without this read the socket could not be scoped to a tenant at all.
      expect(storedGrant(issued.ticket)).toEqual({ sub: userId, ver: 3, tid: tenantId });
    });

    it('refuses to mint for an account that no longer exists', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.issue({ sub: userId })).rejects.toBeInstanceOf(UnauthorizedException);
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('refuses to mint when the presented version has moved on', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: userId, tenantId, tokenVersion: 9 });

      await expect(service.issue({ sub: userId, tokenVersion: 1 })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('refuses to mint without a verified subject', async () => {
      await expect(service.issue({ sub: '' })).rejects.toBeInstanceOf(UnauthorizedException);
      expect(redis.set).not.toHaveBeenCalled();
    });
  });

  describe('issuance budget and outages', () => {
    it('bounds issuance per principal, so a ticket loop cannot mint forever', async () => {
      for (let i = 0; i < SOCKET_TICKET_ISSUE_LIMIT; i++) {
        await service.issue({ sub: userId, tenantId, tokenVersion: 1 });
      }

      await expect(service.issue({ sub: userId, tenantId, tokenVersion: 1 })).rejects.toBeInstanceOf(
        HttpException,
      );
    });

    it('fails CLOSED when the shared issuance counter is unreachable', async () => {
      redis.eval.mockRejectedValue(new Error('redis is down'));

      // 503, not a per-process counter: a limit only one instance can see is not a limit, and
      // minting tickets this process could never verify would be worse than refusing to mint.
      await expect(service.issue({ sub: userId, tenantId, tokenVersion: 1 })).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(redis.set).not.toHaveBeenCalled();
    });
  });

  describe('consumption', () => {
    it('grants once and refuses the same ticket afterwards', async () => {
      const issued = await service.issue({ sub: userId, tenantId, tokenVersion: 1 });

      await expect(service.consume(issued.ticket)).resolves.toEqual({
        outcome: 'granted',
        grant: { sub: userId, ver: 1, tid: tenantId },
      });

      // The record is gone, so the SECOND handshake offering the same string finds nothing. This
      // is the whole reason the credential is a ticket: a captured handshake opens nothing.
      await expect(service.consume(issued.ticket)).resolves.toEqual({ outcome: 'refused' });
    });

    it('spends with ONE atomic script, never a read followed by a delete', async () => {
      const issued = await service.issue({ sub: userId, tenantId, tokenVersion: 1 });

      await service.consume(issued.ticket);

      const spend = redis.calls.find((call) => call.script.includes("'DEL'"));
      expect(spend).toBeDefined();
      // GET and DEL inside ONE script is what makes "first use wins" a property of Redis rather
      // than of this process's timing: between two separate commands a second handshake could read
      // the same ticket, and both would be accepted.
      expect(spend!.script).toMatch(/GET/);
      expect(spend!.script).toMatch(/DEL/);
      expect(redis.get).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
      expect(spend!.keys).toEqual([ticketKey(issued.ticket)]);
    });

    it('refuses a ticket it never issued, whether expired or invented', async () => {
      await expect(service.consume('a'.repeat(43))).resolves.toEqual({ outcome: 'refused' });
    });

    it('refuses a malformed offer WITHOUT asking Redis at all', async () => {
      for (const value of [null, undefined, '', 'too-short', 'a'.repeat(44), '!!!!'.repeat(11)]) {
        await expect(service.consume(value)).resolves.toEqual({ outcome: 'refused' });
      }

      // Nothing shaped like a ticket means nothing to look up: a malformed offer is not a near miss.
      expect(redis.eval).not.toHaveBeenCalled();
    });

    it('refuses a record it cannot interpret rather than guessing at it', async () => {
      const ticket = 'a'.repeat(43);
      redis.store.set(ticketKey(ticket), JSON.stringify({ ver: 1, tid: null }));

      await expect(service.consume(ticket)).resolves.toEqual({ outcome: 'refused' });
    });

    it('answers `unavailable`, and never `granted`, when Redis cannot be reached', async () => {
      const issued = await service.issue({ sub: userId, tenantId, tokenVersion: 1 });
      redis.eval.mockRejectedValue(new Error('connection refused'));

      // FAIL CLOSED. The distinction matters to the caller: 'unavailable' closes with 4503, so a
      // client does not read a dependency outage as a rejected credential and refresh a session
      // that was never the problem.
      await expect(service.consume(issued.ticket)).resolves.toEqual({ outcome: 'unavailable' });
    });

    it('never returns the raw ticket, the Redis key or a reason in the grant', async () => {
      const issued = await service.issue({ sub: userId, tenantId, tokenVersion: 1 });

      const result = await service.consume(issued.ticket);
      const raw = JSON.stringify(result);

      expect(raw).not.toContain(issued.ticket);
      expect(raw).not.toContain(ticketKey(issued.ticket));
      expect(raw).not.toContain('reason');
    });
  });
});


