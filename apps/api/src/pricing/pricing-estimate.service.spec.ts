import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { PricingEstimateService } from './pricing-estimate.service';
import { RequestContextService } from '../common/request-context.service';
import type { PrismaService } from '../database/prisma.service';

/**
 * PHASE 8.2: the application service's tests, with a mocked database.
 *
 * THE FIRST TEST IS THE MOST IMPORTANT ONE IN THE PHASE. It asserts that a deployment whose
 * `PUBLIC_PRICING_ENABLED` is not `true` refuses every public call BEFORE touching a table — so
 * "public pricing is off" cannot depend on whether a price row happens to exist, and there is no
 * code path through which a figure could leak. The rest are the boundaries: which catalogue a
 * caller may be priced from, whose tenant an estimate belongs to, and what a snapshot records.
 */

const decimal = (value: string) => ({ toFixed: () => value });

const publishedVersion = () => ({
  id: 'version-1',
  version: 3,
  roundingMode: 'HALF_UP',
  currencyCode: 'USD',
  items: [
    {
      refCode: 'core',
      kind: 'BASE_PACKAGE',
      displayName: 'Aria ERP core',
      chargeModel: 'PERPETUAL',
      recurrence: 'NONE',
      quantityBasis: 'PER_LICENSED_USER',
      unitPrice: decimal('100.0000'),
      includedUsers: 0,
      minUsers: null,
      maxUsers: null,
      unitLabel: null,
      requiresRefs: [],
      sortOrder: 0,
    },
  ],
  discounts: [],
  taxes: [],
});

function createPrisma() {
  return {
    pricingCatalog: { findFirst: jest.fn() },
    pricingCatalogVersion: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    pricingCurrency: { findUnique: jest.fn() },
    pricingEstimate: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
    },
  };
}

type MockPrisma = ReturnType<typeof createPrisma>;

const asPrisma = (mock: MockPrisma) => mock as unknown as PrismaService;

const selection = {
  packageCode: 'core',
  moduleCodes: [] as string[],
  serviceCodes: [] as string[],
  licensedUsers: 25,
  currencyCode: 'USD',
  contractMonths: 12,
};

/** A deployment that COULD serve a public estimate: switch on, catalogue named, rows available. */
function readyToPrice(prisma: MockPrisma, over: { currencyEnabled?: boolean } = {}) {
  process.env.PUBLIC_PRICING_ENABLED = 'true';
  process.env.PUBLIC_PRICING_CATALOG_CODE = 'aria-erp-standard';

  prisma.pricingCatalog.findFirst.mockResolvedValue({ id: 'catalog-1', code: 'aria-erp-standard' });
  prisma.pricingCatalogVersion.findMany.mockResolvedValue([
    {
      id: 'version-1',
      version: 3,
      status: 'PUBLISHED',
      currencyCode: 'USD',
      effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
      effectiveTo: null,
      roundingMode: 'HALF_UP',
    },
  ]);
  prisma.pricingCurrency.findUnique.mockResolvedValue({
    code: 'USD',
    scale: 2,
    enabled: over.currencyEnabled ?? true,
  });
  prisma.pricingCatalogVersion.findUniqueOrThrow.mockResolvedValue(publishedVersion());
  prisma.pricingEstimate.create.mockResolvedValue({
    id: 'estimate-1',
    createdAt: new Date('2026-06-01T12:00:00.000Z'),
  });
  prisma.pricingEstimate.findFirst.mockResolvedValue(null);
}

describe('PHASE 8.2 pricing estimate service', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    RequestContextService.patch({ tenantId: null });
  });

  it('refuses EVERY public call unless the switch says true — WITHOUT touching a table', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    // The catalogue is named, so the ONLY thing under test is the switch: if it were on, this call
    // would proceed to the database and fail differently.
    process.env.PUBLIC_PRICING_CATALOG_CODE = 'aria-erp-standard';

    for (const value of [undefined, '', ' ', 'false', 'False', 'yes', 'on', '1', '0']) {
      if (value === undefined) delete process.env.PUBLIC_PRICING_ENABLED;
      else process.env.PUBLIC_PRICING_ENABLED = value;

      const error = await service.estimatePublic(selection).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: 'PRICING_DISABLED' });
    }

    expect(prisma.pricingCatalog.findFirst).not.toHaveBeenCalled();
    expect(prisma.pricingCatalogVersion.findMany).not.toHaveBeenCalled();
    expect(prisma.pricingEstimate.create).not.toHaveBeenCalled();
  });

  it('accepts the spellings of true an operator actually types', async () => {
    for (const value of ['true', 'TRUE', ' True ']) {
      const prisma = createPrisma();
      const service = new PricingEstimateService(asPrisma(prisma));
      readyToPrice(prisma);
      process.env.PUBLIC_PRICING_ENABLED = value;

      const estimate = await service.estimatePublic(selection);
      expect(estimate.totals.oneTimeTotal).toBe('2500.00');
    }
  });

  it('says it is unconfigured when the switch is on but no price list is named', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    process.env.PUBLIC_PRICING_ENABLED = 'true';
    delete process.env.PUBLIC_PRICING_CATALOG_CODE;

    const error = await service.estimatePublic(selection).catch((thrown: unknown) => thrown);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: 'PRICING_NOT_CONFIGURED' });
    expect(prisma.pricingCatalog.findFirst).not.toHaveBeenCalled();
  });

  it('prices a public selection and stores ONE snapshot: tenant-less, amounts as strings', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    readyToPrice(prisma);

    const estimate = await service.estimatePublic(selection);

    expect(estimate).toMatchObject({ source: 'PUBLIC', reused: false, estimateId: 'estimate-1' });
    expect(estimate.totals.oneTimeTotal).toBe('2500.00');
    expect(estimate.totals.firstYearTotal).toBe('2500.00');
    expect(estimate.lines[0].lineTotal).toBe('2500.00');

    expect(prisma.pricingEstimate.create).toHaveBeenCalledTimes(1);
    const stored = prisma.pricingEstimate.create.mock.calls[0][0].data;
    expect(stored).toMatchObject({
      source: 'PUBLIC',
      tenantId: null,
      catalogCode: 'aria-erp-standard',
      catalogVersion: 3,
      currencyCode: 'USD',
      currencyScale: 2,
      subtotalAmount: '2500.00',
      firstYearTotal: '2500.00',
    });
    // Every amount inside the stored document is a STRING, so the column cannot acquire a float.
    expect(typeof (stored.lines as { lineTotal: string }[])[0].lineTotal).toBe('string');
  });

  it('cannot be told whose price list to use: a PUBLIC call names only GLOBAL catalogues', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    readyToPrice(prisma);
    // Even with a tenant in the ambient context, a public estimate is not priced as anybody.
    RequestContextService.patch({ tenantId: 'tenant-from-somewhere' });

    await service.estimatePublic(selection);

    expect(prisma.pricingCatalog.findFirst.mock.calls[0][0].where).toEqual({
      code: 'aria-erp-standard',
      OR: [{ scope: 'GLOBAL' }, { scope: 'TENANT', tenantId: '__no_tenant__' }],
    });
  });

  it('answers an identical public request from the stored snapshot instead of a second one', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    readyToPrice(prisma);

    const first = await service.estimatePublic(selection);
    expect(first.reused).toBe(false);
    expect(prisma.pricingEstimate.create).toHaveBeenCalledTimes(1);

    // The next identical request finds the row the previous one wrote.
    prisma.pricingEstimate.findFirst.mockResolvedValue({
      id: 'estimate-1',
      source: 'PUBLIC',
      catalogCode: 'aria-erp-standard',
      catalogVersion: 3,
      catalogVersionId: 'version-1',
      currencyCode: 'USD',
      currencyScale: 2,
      roundingMode: 'HALF_UP',
      engineVersion: first.engineVersion,
      formulaVersion: first.formulaVersion,
      input: { ...selection, supportCode: null },
      lines: JSON.parse(JSON.stringify(first.lines)),
      adjustments: JSON.parse(JSON.stringify(first.adjustments)),
      assumptions: [...first.assumptions],
      subtotalAmount: first.totals.subtotalAmount,
      discountAmount: first.totals.discountTotal,
      taxAmount: first.totals.taxTotal,
      oneTimeTotal: first.totals.oneTimeTotal,
      recurringMonthlyTotal: first.totals.monthlyRecurringTotal,
      recurringAnnualTotal: first.totals.annualRecurringTotal,
      firstYearTotal: first.totals.firstYearTotal,
      createdAt: new Date('2026-06-01T12:00:00.000Z'),
    });

    const second = await service.estimatePublic(selection);

    expect(second.reused).toBe(true);
    expect(second.estimateId).toBe('estimate-1');
    expect(second.totals.oneTimeTotal).toBe('2500.00');
    expect(prisma.pricingEstimate.create).toHaveBeenCalledTimes(1);
  });

  it('prices an INTERNAL estimate as the ACTOR\u2019S tenant, and refuses without one', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    readyToPrice(prisma);

    RequestContextService.patch({ tenantId: null });
    const refused = await service
      .estimateInternal({ ...selection, catalogCode: 'aria-erp-standard' })
      .catch((thrown: unknown) => thrown);
    expect(refused).toBeInstanceOf(ForbiddenException);
    expect(prisma.pricingCatalog.findFirst).not.toHaveBeenCalled();

    RequestContextService.patch({ tenantId: 'tenant-1' });
    const estimate = await service.estimateInternal({ ...selection, catalogCode: 'aria-erp-standard' });

    expect(estimate.source).toBe('INTERNAL');
    // The tenant comes from the ambient context, and the catalogue query is scoped to it.
    expect(prisma.pricingCatalog.findFirst.mock.calls[0][0].where.OR[1]).toEqual({
      scope: 'TENANT',
      tenantId: 'tenant-1',
    });
    expect(prisma.pricingEstimate.create.mock.calls[0][0].data.tenantId).toBe('tenant-1');
  });

  it('refuses a currency the deployment has not enabled, before it prices anything', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    readyToPrice(prisma, { currencyEnabled: false });

    const error = await service.estimatePublic(selection).catch((thrown: unknown) => thrown);

    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: 'PRICING_CURRENCY_DISABLED' });
    expect(prisma.pricingCatalogVersion.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(prisma.pricingEstimate.create).not.toHaveBeenCalled();
  });

  it('scopes a stored estimate to its tenant, and answers another tenant exactly like a missing id', async () => {
    const prisma = createPrisma();
    const service = new PricingEstimateService(asPrisma(prisma));
    const row = {
      id: 'estimate-9',
      source: 'INTERNAL',
      tenantId: 'tenant-1',
      catalogCode: 'aria-erp-standard',
      catalogVersion: 3,
      catalogVersionId: 'version-1',
      currencyCode: 'USD',
      currencyScale: 2,
      roundingMode: 'HALF_UP',
      engineVersion: '8.2.0',
      formulaVersion: 'ONE_TIME_PLUS_12X_RECURRING',
      input: { ...selection, supportCode: null },
      lines: [],
      adjustments: [],
      assumptions: [],
      subtotalAmount: '0.00',
      discountAmount: '0.00',
      taxAmount: '0.00',
      oneTimeTotal: '0.00',
      recurringMonthlyTotal: '0.00',
      recurringAnnualTotal: '0.00',
      firstYearTotal: '0.00',
      createdAt: new Date('2026-06-01T12:00:00.000Z'),
    };

    prisma.pricingEstimate.findUnique.mockResolvedValue(null);
    const missing = await service
      .findEstimate('nope', { tenantId: 'tenant-1', platformAdmin: false })
      .catch((thrown: unknown) => thrown);
    expect(missing).toBeTruthy();

    prisma.pricingEstimate.findUnique.mockResolvedValue(row);

    // The owning tenant may read it.
    await expect(service.findEstimate('estimate-9', { tenantId: 'tenant-1', platformAdmin: false })).resolves.toMatchObject(
      { estimateId: 'estimate-9', reused: true },
    );

    // Another tenant may NOT — and learns nothing about its existence.
    const foreign = await service
      .findEstimate('estimate-9', { tenantId: 'tenant-2', platformAdmin: false })
      .catch((thrown: unknown) => thrown);
    expect((foreign as { getResponse: () => unknown }).getResponse()).toEqual({
      code: 'PRICING_ESTIMATE_NOT_FOUND',
      message: 'No such estimate.',
      details: { estimateId: 'estimate-9' },
    });

    // An administrator reads it as the platform's own record.
    await expect(service.findEstimate('estimate-9', { tenantId: null, platformAdmin: true })).resolves.toMatchObject({
      estimateId: 'estimate-9',
    });
  });
});