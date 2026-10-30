import { PricingAdminService } from './pricing-admin.service';
import { PricingError } from './pricing.errors';
import type { PrismaService } from '../database/prisma.service';

/**
 * PHASE 8.2: the administrative surface's tests.
 *
 * These are the rules that keep a PUBLISHED price list from being edited under a quotation that has
 * already been shown to somebody, and that keep an incomplete or contradictory offer from ever
 * becoming priceable. Every refusal below is one of the checks `publish` performs.
 */

function createPrisma() {
  return {
    pricingCatalog: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn() },
    pricingCatalogVersion: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    pricingItem: { findMany: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
    pricingDiscount: { upsert: jest.fn(), deleteMany: jest.fn() },
    pricingTax: { upsert: jest.fn(), deleteMany: jest.fn() },
    pricingCurrency: { findUnique: jest.fn() },
    pricingEstimate: { findMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), create: jest.fn() },
  };
}

type MockPrisma = ReturnType<typeof createPrisma>;
const asPrisma = (mock: MockPrisma) => mock as unknown as PrismaService;

/** A version row as `requireDraftVersion` reads it. */
const versionRow = (over: Record<string, unknown> = {}) => ({
  id: 'version-1',
  version: 3,
  status: 'DRAFT',
  currencyCode: 'USD',
  roundingMode: 'HALF_UP',
  effectiveFrom: null,
  effectiveTo: null,
  catalogId: 'catalog-1',
  ...over,
});

/** The error code a refusal carries, whether it was thrown raw or mapped to HTTP. */
const codeOf = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof PricingError) return error.code;
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    if (response && typeof response === 'object' && 'code' in (response as Record<string, unknown>)) {
      return String((response as { code: string }).code);
    }
    throw error;
  }
  throw new Error('expected a refusal, but the call resolved');
};

const itemDto = (over: Record<string, unknown> = {}) => ({
  kind: 'BASE_PACKAGE',
  refCode: 'core',
  displayName: 'Aria ERP core',
  chargeModel: 'ONE_TIME',
  unitPrice: '100.0000',
  ...over,
});

describe('PHASE 8.2 pricing administration', () => {
  it('refuses to edit anything but a DRAFT version', async () => {
    const prisma = createPrisma();
    const service = new PricingAdminService(asPrisma(prisma));

    for (const status of ['PUBLISHED', 'ARCHIVED']) {
      prisma.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow({ status }));
      expect(await codeOf(() => service.upsertItem('version-1', itemDto() as never))).toBe('PRICING_VERSION_NOT_EDITABLE');
    }

    prisma.pricingCatalogVersion.findUnique.mockResolvedValue(null);
    expect(await codeOf(() => service.upsertItem('version-1', itemDto() as never))).toBe('PRICING_VERSION_NOT_FOUND');

    // Nothing was written on any of those paths.
    expect(prisma.pricingItem.upsert).not.toHaveBeenCalled();
    expect(prisma.pricingItem.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses a subscription without a period, and a period on something that does not recur', async () => {
    const prisma = createPrisma();
    const service = new PricingAdminService(asPrisma(prisma));
    prisma.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow());

    expect(await codeOf(() => service.upsertItem('version-1', itemDto({ chargeModel: 'SUBSCRIPTION' }) as never))).toBe(
      'PRICING_VERSION_INCOMPLETE',
    );
    expect(
      await codeOf(() =>
        service.upsertItem('version-1', itemDto({ chargeModel: 'ONE_TIME', recurrence: 'MONTHLY' }) as never),
      ),
    ).toBe('PRICING_VERSION_INCOMPLETE');
    expect(prisma.pricingItem.upsert).not.toHaveBeenCalled();
  });

  it('refuses a negative price, a float price and an unordered user bound', async () => {
    const prisma = createPrisma();
    const service = new PricingAdminService(asPrisma(prisma));
    prisma.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow());

    expect(await codeOf(() => service.upsertItem('version-1', itemDto({ unitPrice: '-1.0000' }) as never))).toBe(
      'PRICING_AMOUNT_INVALID',
    );
    expect(await codeOf(() => service.upsertItem('version-1', itemDto({ unitPrice: 1000 as never }) as never))).toBe(
      'PRICING_PRECISION_VIOLATION',
    );
    expect(await codeOf(() => service.upsertItem('version-1', itemDto({ minUsers: 50, maxUsers: 10 }) as never))).toBe(
      'PRICING_VERSION_INCOMPLETE',
    );
    expect(prisma.pricingItem.upsert).not.toHaveBeenCalled();
  });

  it('writes the price as an exact decimal STRING and applies the documented defaults', async () => {
    const prisma = createPrisma();
    const service = new PricingAdminService(asPrisma(prisma));
    prisma.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow());
    prisma.pricingItem.upsert.mockResolvedValue({
      id: 'item-1',
      refCode: 'hr',
      kind: 'MODULE',
      chargeModel: 'SUBSCRIPTION',
      recurrence: 'MONTHLY',
      unitPrice: { toFixed: () => '1250000.0000' },
    });

    const saved = await service.upsertItem(
      'version-1',
      itemDto({
        kind: 'MODULE',
        refCode: 'hr',
        chargeModel: 'SUBSCRIPTION',
        recurrence: 'MONTHLY',
        unitPrice: '1250000',
      }) as never,
    );

    const call = prisma.pricingItem.upsert.mock.calls[0][0];
    expect(call.where).toEqual({ versionId_refCode: { versionId: 'version-1', refCode: 'hr' } });
    expect(call.create).toMatchObject({
      versionId: 'version-1',
      refCode: 'hr',
      unitPrice: '1250000.0000',
      recurrence: 'MONTHLY',
      quantityBasis: 'FLAT',
      includedUsers: 0,
      minUsers: null,
      maxUsers: null,
      requiresRefs: [],
      sortOrder: 0,
    });
    // The update branch carries the priced fields and nothing that identifies the row: the unique
    // key already names it.
    expect(call.update).not.toHaveProperty('versionId');
    expect(call.update).not.toHaveProperty('refCode');
    expect(saved).toMatchObject({ refCode: 'hr', unitPrice: '1250000.0000' });
  });

  it('refuses an out-of-range discount or tax before it reaches the database', async () => {
    const prisma = createPrisma();
    const service = new PricingAdminService(asPrisma(prisma));
    prisma.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow());

    expect(
      await codeOf(() =>
        service.upsertDiscount('version-1', {
          code: 'bad',
          displayName: 'Bad',
          kind: 'PERCENT',
          value: '12.5000',
        } as never),
      ),
    ).toBe('PRICING_DISCOUNT_INVALID');
    expect(
      await codeOf(() =>
        service.upsertDiscount('version-1', {
          code: 'bad',
          displayName: 'Bad',
          kind: 'FIXED',
          value: '-1.0000',
        } as never),
      ),
    ).toBe('PRICING_DISCOUNT_INVALID');
    expect(
      await codeOf(() => service.upsertTax('version-1', { code: 'bad', displayName: 'Bad', rate: '1.000000' } as never)),
    ).toBe('PRICING_TAX_INVALID');

    expect(prisma.pricingDiscount.upsert).not.toHaveBeenCalled();
    expect(prisma.pricingTax.upsert).not.toHaveBeenCalled();
  });

  describe('publication', () => {
    /** A draft that is otherwise ready, plus an enabled currency. */
    function readyDraft(prisma: MockPrisma, over: { items?: unknown[]; currencyEnabled?: boolean } = {}) {
      prisma.pricingCatalogVersion.findUnique.mockResolvedValue(
        versionRow({ effectiveFrom: new Date('2026-11-01T00:00:00.000Z') }),
      );
      prisma.pricingCurrency.findUnique.mockResolvedValue({ enabled: over.currencyEnabled ?? true });
      prisma.pricingItem.findMany.mockResolvedValue(
        over.items ?? [
          { kind: 'BASE_PACKAGE', chargeModel: 'ONE_TIME', recurrence: 'NONE' },
          { kind: 'MODULE', chargeModel: 'SUBSCRIPTION', recurrence: 'MONTHLY' },
        ],
      );
      prisma.pricingCatalogVersion.findFirst.mockResolvedValue(null);
      prisma.pricingCatalogVersion.update.mockResolvedValue({
        id: 'version-1',
        version: 3,
        status: 'PUBLISHED',
        effectiveFrom: new Date('2026-11-01T00:00:00.000Z'),
        effectiveTo: null,
        publishedAt: new Date('2026-10-30T00:00:00.000Z'),
        publishedBy: 'admin-1',
      });
    }

    it('refuses a version that prices nothing, or that prices the wrong number of base packages', async () => {
      const empty = createPrisma();
      readyDraft(empty, { items: [] });
      expect(await codeOf(() => new PricingAdminService(asPrisma(empty)).publish('version-1', {}, 'admin-1'))).toBe(
        'PRICING_VERSION_INCOMPLETE',
      );

      const none = createPrisma();
      readyDraft(none, { items: [{ kind: 'MODULE', chargeModel: 'ONE_TIME', recurrence: 'NONE' }] });
      expect(await codeOf(() => new PricingAdminService(asPrisma(none)).publish('version-1', {}, 'admin-1'))).toBe(
        'PRICING_VERSION_INCOMPLETE',
      );

      const two = createPrisma();
      readyDraft(two, {
        items: [
          { kind: 'BASE_PACKAGE', chargeModel: 'ONE_TIME', recurrence: 'NONE' },
          { kind: 'BASE_PACKAGE', chargeModel: 'ONE_TIME', recurrence: 'NONE' },
        ],
      });
      expect(await codeOf(() => new PricingAdminService(asPrisma(two)).publish('version-1', {}, 'admin-1'))).toBe(
        'PRICING_VERSION_INCOMPLETE',
      );

      expect(empty.pricingCatalogVersion.update).not.toHaveBeenCalled();
      expect(none.pricingCatalogVersion.update).not.toHaveBeenCalled();
      expect(two.pricingCatalogVersion.update).not.toHaveBeenCalled();
    });

    it('refuses a mixed-recurrence version, a disabled currency and a missing start date', async () => {
      const mixed = createPrisma();
      readyDraft(mixed, {
        items: [
          { kind: 'BASE_PACKAGE', chargeModel: 'SUBSCRIPTION', recurrence: 'MONTHLY' },
          { kind: 'MODULE', chargeModel: 'SUBSCRIPTION', recurrence: 'ANNUAL' },
        ],
      });
      expect(await codeOf(() => new PricingAdminService(asPrisma(mixed)).publish('version-1', {}, 'admin-1'))).toBe(
        'PRICING_MIXED_RECURRENCE',
      );

      const disabled = createPrisma();
      readyDraft(disabled, { currencyEnabled: false });
      expect(await codeOf(() => new PricingAdminService(asPrisma(disabled)).publish('version-1', {}, 'admin-1'))).toBe(
        'PRICING_CURRENCY_DISABLED',
      );

      const undated = createPrisma();
      undated.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow({ effectiveFrom: null }));
      undated.pricingCurrency.findUnique.mockResolvedValue({ enabled: true });
      expect(await codeOf(() => new PricingAdminService(asPrisma(undated)).publish('version-1', {}, 'admin-1'))).toBe(
        'PRICING_VERSION_INCOMPLETE',
      );

      expect(mixed.pricingCatalogVersion.update).not.toHaveBeenCalled();
      expect(disabled.pricingCatalogVersion.update).not.toHaveBeenCalled();
      expect(undated.pricingCatalogVersion.update).not.toHaveBeenCalled();
    });

    it('refuses an effective window that overlaps an already published version', async () => {
      const prisma = createPrisma();
      readyDraft(prisma);
      prisma.pricingCatalogVersion.findFirst.mockResolvedValue({
        id: 'version-2',
        version: 2,
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        effectiveTo: null,
      });

      const service = new PricingAdminService(asPrisma(prisma));
      expect(await codeOf(() => service.publish('version-1', {}, 'admin-1'))).toBe('PRICING_VERSION_OVERLAP');
      expect(prisma.pricingCatalogVersion.update).not.toHaveBeenCalled();
    });

    it('publishes a complete draft and records WHO approved it and WHEN', async () => {
      const prisma = createPrisma();
      readyDraft(prisma);
      const service = new PricingAdminService(asPrisma(prisma));

      const published = await service.publish('version-1', { notes: 'approved 2026-10-30' }, 'admin-1');

      expect(published).toMatchObject({ status: 'PUBLISHED', publishedBy: 'admin-1' });
      const data = prisma.pricingCatalogVersion.update.mock.calls[0][0].data;
      expect(data).toMatchObject({ status: 'PUBLISHED', publishedBy: 'admin-1', notes: 'approved 2026-10-30' });
      expect(data.publishedAt).toBeInstanceOf(Date);
    });

    it('archives a version once, and reports an already-archived one instead of failing', async () => {
      const prisma = createPrisma();
      const service = new PricingAdminService(asPrisma(prisma));
      prisma.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow({ status: 'PUBLISHED' }));
      prisma.pricingCatalogVersion.update.mockResolvedValue({
        id: 'version-1',
        version: 3,
        status: 'ARCHIVED',
        archivedAt: new Date('2026-10-30T00:00:00.000Z'),
      });

      expect(await service.archive('version-1', 'admin-1')).toMatchObject({ status: 'ARCHIVED', alreadyArchived: false });

      prisma.pricingCatalogVersion.findUnique.mockResolvedValue(versionRow({ status: 'ARCHIVED' }));
      expect(await service.archive('version-1', 'admin-1')).toMatchObject({ status: 'ARCHIVED', alreadyArchived: true });

      prisma.pricingCatalogVersion.findUnique.mockResolvedValue(null);
      expect(await codeOf(() => service.archive('nope', 'admin-1'))).toBe('PRICING_VERSION_NOT_FOUND');
    });
  });

  describe('catalogue and version creation', () => {
    it('refuses a TENANT list without a tenant and a GLOBAL list with one', async () => {
      const prisma = createPrisma();
      const service = new PricingAdminService(asPrisma(prisma));

      expect(await codeOf(() => service.createCatalog({ code: 'x-list', displayName: 'X', scope: 'TENANT' }))).toBe(
        'PRICING_VERSION_INCOMPLETE',
      );
      expect(
        await codeOf(() => service.createCatalog({ code: 'x-list', displayName: 'X', scope: 'GLOBAL', tenantId: 't1' })),
      ).toBe('PRICING_VERSION_INCOMPLETE');
      expect(prisma.pricingCatalog.create).not.toHaveBeenCalled();
    });

    it('refuses a duplicate catalogue code', async () => {
      const prisma = createPrisma();
      const service = new PricingAdminService(asPrisma(prisma));
      prisma.pricingCatalog.findUnique.mockResolvedValue({ id: 'catalog-1' });

      expect(await codeOf(() => service.createCatalog({ code: 'aria', displayName: 'Aria' }))).toBe(
        'PRICING_REVISION_CONFLICT',
      );
    });

    it('numbers the next draft version one above the highest, and refuses an unknown currency', async () => {
      const prisma = createPrisma();
      const service = new PricingAdminService(asPrisma(prisma));
      prisma.pricingCatalog.findUnique.mockResolvedValue({ id: 'catalog-1', code: 'aria' });
      prisma.pricingCurrency.findUnique.mockResolvedValue({ code: 'USD', enabled: true });
      prisma.pricingCatalogVersion.findFirst.mockResolvedValue({ version: 7 });
      prisma.pricingCatalogVersion.create.mockImplementation((args: { data: unknown }) => Promise.resolve(args.data));

      await service.createVersion('aria', { currencyCode: 'USD' });
      expect(prisma.pricingCatalogVersion.create.mock.calls[0][0].data).toMatchObject({
        version: 8,
        status: 'DRAFT',
        currencyCode: 'USD',
        roundingMode: 'HALF_UP',
      });

      prisma.pricingCurrency.findUnique.mockResolvedValue(null);
      expect(await codeOf(() => service.createVersion('aria', { currencyCode: 'XYZ' }))).toBe('PRICING_CURRENCY_UNSUPPORTED');

      prisma.pricingCurrency.findUnique.mockResolvedValue({ code: 'USD', enabled: true });
      expect(await codeOf(() => service.createVersion('aria', { currencyCode: 'USD', roundingMode: 'NOPE' }))).toBe(
        'PRICING_ROUNDING_UNSUPPORTED',
      );
    });
  });
});