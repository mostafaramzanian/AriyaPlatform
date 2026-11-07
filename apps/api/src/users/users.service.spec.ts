import { PHONE_LOOKUP_CANDIDATE_LIMIT } from '../common/phone-identity';
import { UsersService } from './users.service';

/**
 * `findByPhone` — the lookup the SMS recovery channel is built on.
 *
 * WHAT THESE TESTS PIN:
 *  1. the QUERY is the narrow one the column can answer (a trailing-digit filter, capped), and the
 *     DECISION is made by the pure matcher — so a number stored as «0912 345 6789» is still found by
 *     someone typing «+989123456789»;
 *  2. a number that identifies two accounts resolves to NOTHING. This is the case a code would leak
 *     through, so it is asserted rather than assumed;
 *  3. too many candidates is a refusal, not a truncation: answering `null` reaches the caller as the
 *     same neutral sentence as "unknown number", which is the only safe answer when the platform
 *     cannot tell which account owns the number.
 */
describe('UsersService.findByPhone', () => {
  const prisma = { user: { findMany: jest.fn() } };
  const service = new UsersService(prisma as never, {} as never, {} as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findMany.mockResolvedValue([]);
  });

  it('narrows on the trailing digits and returns the single matching account', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 'u-1', phone: '0912 345 6789' },
      { id: 'u-2', phone: '0935 000 0000' },
    ]);

    const found = await service.findByPhone('+989123456789');

    expect(found).toEqual({ id: 'u-1', phone: '0912 345 6789' });
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { phone: { endsWith: '6789' } },
      take: PHONE_LOOKUP_CANDIDATE_LIMIT + 1,
    });
  });

  it('returns nothing when two accounts share the number', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 'u-1', phone: '09123456789' },
      { id: 'u-2', phone: '+98 912 345 6789' },
    ]);

    await expect(service.findByPhone('09123456789')).resolves.toBeNull();
  });

  it('refuses when the narrowing returned more rows than the cap', async () => {
    prisma.user.findMany.mockResolvedValue(
      Array.from({ length: PHONE_LOOKUP_CANDIDATE_LIMIT + 1 }, (_, index) => ({
        id: `u-${index}`,
        phone: `0912345678${index}`,
      }))
    );

    await expect(service.findByPhone('09123456789')).resolves.toBeNull();
  });

  it('does not touch the database for a value that cannot be a number', async () => {
    await expect(service.findByPhone('not-a-number')).resolves.toBeNull();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});
