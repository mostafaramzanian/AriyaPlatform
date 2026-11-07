import { Prisma } from '../../../generated/financial-client';
import { CheckRequestRepository } from './check-request.repository';
import type { FinancialPrismaService } from '../database/financial-prisma.service';

function build(
  counts: Array<{ status: number; _count: { status: number } }> = [],
  amount: string | null = null
) {
  const prisma = {
    checkRequest: {
      groupBy: jest.fn().mockResolvedValue(counts),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    checkAllocation: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: { checkAmount: amount === null ? null : new Prisma.Decimal(amount) },
      }),
    },
    $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  return {
    prisma,
    repository: new CheckRequestRepository(prisma as unknown as FinancialPrismaService),
  };
}

describe('check-request register queries', () => {
  it('aggregates the entire tenant, not a page, at one repeatable-read snapshot', async () => {
    const { repository, prisma } = build(
      [
        { status: 0, _count: { status: 3 } },
        { status: 1, _count: { status: 2 } },
        { status: 2, _count: { status: 7 } },
        { status: 3, _count: { status: 4 } },
        { status: 6, _count: { status: 12 } },
        { status: 8, _count: { status: 1 } },
      ],
      '999999999999999999'
    );
    await expect(repository.registerSummary('tenant-a')).resolves.toEqual({
      total: 29,
      drafts: 5,
      waitingManager: 7,
      readyToIssue: 12,
      readyAmount: '999999999999999999',
    });
    expect(prisma.checkRequest.groupBy).toHaveBeenCalledWith({
      by: ['status'],
      where: { tenantId: 'tenant-a' },
      _count: { status: true },
    });
    expect(prisma.checkAllocation.aggregate).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', checkRequest: { tenantId: 'tenant-a', status: 6 } },
      _sum: { checkAmount: true },
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Array), {
      isolationLevel: 'RepeatableRead',
    });
    expect(prisma.checkRequest.findMany).not.toHaveBeenCalled();
  });

  it('serializes large aggregated totals without exponent notation or precision loss', async () => {
    const { repository } = build([], '999999999999999999999999');
    expect((await repository.registerSummary('tenant-a')).readyAmount).toBe(
      '999999999999999999999999'
    );
  });

  it('returns real zeroes for an empty tenant', async () => {
    const { repository } = build();
    await expect(repository.registerSummary('empty')).resolves.toEqual({
      total: 0,
      drafts: 0,
      waitingManager: 0,
      readyToIssue: 0,
      readyAmount: '0',
    });
  });

  it('uses the same tenant and issue-type predicate for the page and count', async () => {
    const { repository, prisma } = build();
    await repository.list('tenant-b', {
      skip: 20,
      take: 10,
      status: 2,
      checkIssueType: 'SALARY',
      search: 'حقوق',
    });
    const where = {
      tenantId: 'tenant-b',
      status: 2,
      checkIssueType: 'SALARY',
      title: { contains: 'حقوق', mode: 'insensitive' },
    };
    expect(prisma.checkRequest.count).toHaveBeenCalledWith({ where });
    expect(prisma.checkRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where,
        skip: 20,
        take: 10,
        include: {
          allocation: { select: { checkAmount: true, payableTo: true, checkDescription: true } },
        },
      })
    );
  });

  it('rejects aggregate failures instead of fabricating a zero summary', async () => {
    const { repository, prisma } = build();
    prisma.checkAllocation.aggregate.mockRejectedValueOnce(new Error('unavailable'));
    await expect(repository.registerSummary('tenant-a')).rejects.toThrow('unavailable');
  });
});
