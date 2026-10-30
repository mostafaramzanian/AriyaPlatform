import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PricingError, toHttpException } from './pricing.errors';
import { DEFAULT_ROUNDING_MODE } from './pricing-constants';
import { ROUNDING_MODES, isRoundingMode, toMoney, toRate } from './pricing-money';
import type { UpsertPricingDiscountDto, UpsertPricingTaxDto, PublishPricingVersionDto } from './dto/pricing-rules.dto';
import type { UpsertPricingItemDto } from './dto/pricing-item.dto';
import type { CreatePricingCatalogDto, CreatePricingVersionDto } from './dto/pricing-admin.dto';

/**
 * PHASE 8.2: the ADMINISTRATIVE pricing surface — drafting, publishing, archiving.
 *
 * WHAT THIS SERVICE WILL NOT DO:
 *   - it will not edit a published version. A published version is what priced a customer's
 *     estimate; the way to change a price is to publish the NEXT version, which is what keeps
 *     every existing snapshot explicable (§7);
 *   - it will not publish an incomplete or contradictory offer: no base package, two base
 *     packages, no items, a subscription without a period, two subscriptions on different
 *     periods, a currency that is not enabled, or a period overlapping another published
 *     version's — each is a refusal with its own code (§5);
 *   - it will not guess an approval: `publishedBy` is the authenticated actor and
 *     `publishedAt` is the moment of publication, written together because the database CHECK
 *     `PricingCatalogVersion_published_has_approval` requires both;
 *   - it never enables a currency. Which currencies this business invoices in is a commercial
 *     decision this phase deliberately leaves open (§19).
 */

/** The end of time, for comparing an open-ended effective window. */
const OPEN_ENDED = new Date('9999-12-31T00:00:00.000Z');

function instant(value: string | undefined, field: string): Date | null {
  if (value === undefined) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw toHttpException(new PricingError('PRICING_VERSION_INCOMPLETE', `${field} is not a valid instant.`, { field }));
  }
  return parsed;
}

@Injectable()
export class PricingAdminService {
  private readonly logger = new Logger(PricingAdminService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Every catalogue with every version, draft ones included: this is the operator's view. */
  async listCatalogs() {
    const rows = await this.prisma.pricingCatalog.findMany({
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        displayName: true,
        scope: true,
        tenantId: true,
        versions: {
          orderBy: { version: 'desc' },
          select: {
            id: true,
            version: true,
            status: true,
            currencyCode: true,
            roundingMode: true,
            effectiveFrom: true,
            effectiveTo: true,
            publishedAt: true,
            publishedBy: true,
            archivedAt: true,
            _count: { select: { items: true, discounts: true, taxes: true, estimates: true } },
          },
        },
      },
    });

    return {
      items: rows.map((row) => ({
        catalogId: row.id,
        code: row.code,
        displayName: row.displayName,
        scope: row.scope,
        tenantId: row.tenantId,
        versions: row.versions.map((version) => ({
          versionId: version.id,
          version: version.version,
          status: version.status,
          currencyCode: version.currencyCode,
          roundingMode: version.roundingMode,
          effectiveFrom: version.effectiveFrom?.toISOString() ?? null,
          effectiveTo: version.effectiveTo?.toISOString() ?? null,
          publishedAt: version.publishedAt?.toISOString() ?? null,
          publishedBy: version.publishedBy,
          archivedAt: version.archivedAt?.toISOString() ?? null,
          itemCount: version._count.items,
          discountCount: version._count.discounts,
          taxCount: version._count.taxes,
          estimateCount: version._count.estimates,
        })),
      })),
    };
  }

  /** A new price list. Always EMPTY: it prices nothing until a version is published. */
  async createCatalog(dto: CreatePricingCatalogDto) {
    const scope = dto.scope ?? 'GLOBAL';
    if (scope === 'TENANT' && !dto.tenantId) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'A TENANT-scoped price list must name its tenant.', { scope }),
      );
    }
    if (scope === 'GLOBAL' && dto.tenantId) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'A GLOBAL price list cannot name a tenant.', { scope }),
      );
    }

    const existing = await this.prisma.pricingCatalog.findUnique({ where: { code: dto.code }, select: { id: true } });
    if (existing) {
      throw toHttpException(
        new PricingError('PRICING_REVISION_CONFLICT', 'A price list with this code already exists.', { code: dto.code }),
      );
    }

    const created = await this.prisma.pricingCatalog.create({
      data: { code: dto.code, displayName: dto.displayName, scope, tenantId: dto.tenantId ?? null },
      select: { id: true, code: true, scope: true, tenantId: true },
    });

    this.logger.log({ catalogId: created.id, code: created.code }, 'Pricing catalogue drafted');
    return created;
  }

  /** The next DRAFT version of a catalogue, in one currency. */
  async createVersion(catalogCode: string, dto: CreatePricingVersionDto) {
    const catalog = await this.prisma.pricingCatalog.findUnique({
      where: { code: catalogCode },
      select: { id: true, code: true },
    });
    if (!catalog) {
      throw toHttpException(new PricingError('PRICING_CATALOG_NOT_FOUND', 'No such price list.', { catalogCode }));
    }

    const currency = await this.prisma.pricingCurrency.findUnique({
      where: { code: dto.currencyCode },
      select: { code: true, enabled: true },
    });
    if (!currency) {
      // A draft in a DISABLED currency is allowed — that is how an operator gets ready for a
      // commercial decision — but publish() refuses to make it priceable.
      throw toHttpException(
        new PricingError(
          'PRICING_CURRENCY_UNSUPPORTED',
          `This deployment does not define the currency ${dto.currencyCode}.`,
          { currencyCode: dto.currencyCode },
        ),
      );
    }

    const roundingMode = dto.roundingMode ?? DEFAULT_ROUNDING_MODE;
    if (!isRoundingMode(roundingMode)) {
      throw toHttpException(
        new PricingError('PRICING_ROUNDING_UNSUPPORTED', `Unsupported rounding mode: ${roundingMode}`, {
          supported: [...ROUNDING_MODES],
        }),
      );
    }

    const effectiveFrom = instant(dto.effectiveFrom, 'effectiveFrom');
    const effectiveTo = instant(dto.effectiveTo, 'effectiveTo');
    if (effectiveFrom && effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'effectiveTo must be after effectiveFrom.', {}),
      );
    }

    const highest = await this.prisma.pricingCatalogVersion.findFirst({
      where: { catalogId: catalog.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    const created = await this.prisma.pricingCatalogVersion.create({
      data: {
        catalogId: catalog.id,
        version: (highest?.version ?? 0) + 1,
        status: 'DRAFT',
        currencyCode: dto.currencyCode,
        roundingMode,
        effectiveFrom,
        effectiveTo,
        notes: dto.notes ?? null,
      },
      select: { id: true, version: true, status: true, currencyCode: true, roundingMode: true },
    });

    this.logger.log({ catalogCode, versionId: created.id, version: created.version }, 'Pricing version drafted');
    return created;
  }

  /**
   * The version a mutation may touch: a DRAFT, or a refusal.
   *
   * THIS IS WHERE "PUBLISHED IS IMMUTABLE" IS ENFORCED, and it is enforced for every
   * mutation rather than for the ones someone remembered: an item, a discount, a tax and a
   * publication all come through here first.
   */
  private async requireDraftVersion(versionId: string) {
    const version = await this.prisma.pricingCatalogVersion.findUnique({
      where: { id: versionId },
      select: {
        id: true,
        version: true,
        status: true,
        currencyCode: true,
        roundingMode: true,
        effectiveFrom: true,
        effectiveTo: true,
        catalogId: true,
      },
    });
    if (!version) {
      throw toHttpException(new PricingError('PRICING_VERSION_NOT_FOUND', 'No such price version.', { versionId }));
    }
    if (version.status !== 'DRAFT') {
      throw toHttpException(
        new PricingError(
          'PRICING_VERSION_NOT_EDITABLE',
          `A ${version.status} version cannot be edited; publish the next version instead.`,
          { versionId, status: version.status },
        ),
      );
    }
    return version;
  }

  /**
   * The period a row recurs on, or a refusal.
   *
   * The pairing is a database CHECK as well; validating here is what turns a 500 from
   * PostgreSQL into a structured refusal that says which field to fix.
   */
  private recurrenceFor(dto: UpsertPricingItemDto): 'NONE' | 'MONTHLY' | 'ANNUAL' {
    if (dto.chargeModel === 'SUBSCRIPTION') {
      if (!dto.recurrence) {
        throw toHttpException(
          new PricingError('PRICING_VERSION_INCOMPLETE', 'A SUBSCRIPTION row must declare its period.', {
            refCode: dto.refCode,
            expected: ['MONTHLY', 'ANNUAL'],
          }),
        );
      }
      return dto.recurrence;
    }
    if (dto.recurrence) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', `A ${dto.chargeModel} row cannot recur.`, {
          refCode: dto.refCode,
        }),
      );
    }
    return 'NONE';
  }

  /** Add or replace one priced row of a draft version. */
  async upsertItem(versionId: string, dto: UpsertPricingItemDto) {
    await this.requireDraftVersion(versionId);

    // The DEFAULT code here is `PRICING_PRECISION_VIOLATION`, the same one the engine raises: a
    // price that arrived as a JSON number is a precision problem, not a range problem, and the two
    // are worth telling apart.
    const unitPrice = toMoney(dto.unitPrice, 'unitPrice');
    if (unitPrice.isNegative()) {
      throw toHttpException(
        new PricingError('PRICING_AMOUNT_INVALID', 'A unit price cannot be negative.', { refCode: dto.refCode }),
      );
    }
    if (dto.minUsers !== undefined && dto.maxUsers !== undefined && dto.maxUsers < dto.minUsers) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'maxUsers cannot be below minUsers.', { refCode: dto.refCode }),
      );
    }

    const recurrence = this.recurrenceFor(dto);
    const data = {
      kind: dto.kind,
      displayName: dto.displayName,
      chargeModel: dto.chargeModel,
      recurrence,
      quantityBasis: dto.quantityBasis ?? 'FLAT',
      // An exact decimal string goes straight into the `Decimal(18, 4)` column.
      unitPrice: unitPrice.toFixed(4),
      includedUsers: dto.includedUsers ?? 0,
      minUsers: dto.minUsers ?? null,
      maxUsers: dto.maxUsers ?? null,
      unitLabel: dto.unitLabel ?? null,
      requiresRefs: dto.requiresRefs ?? [],
      sortOrder: dto.sortOrder ?? 0,
    };

    const saved = await this.prisma.pricingItem.upsert({
      where: { versionId_refCode: { versionId, refCode: dto.refCode } },
      create: { versionId, refCode: dto.refCode, ...data },
      update: data,
      select: { id: true, refCode: true, kind: true, unitPrice: true, chargeModel: true, recurrence: true },
    });

    return {
      itemId: saved.id,
      refCode: saved.refCode,
      kind: saved.kind,
      chargeModel: saved.chargeModel,
      recurrence: saved.recurrence,
      unitPrice: saved.unitPrice.toFixed(4),
    };
  }

  /** Remove a priced row from a draft version. */
  async deleteItem(versionId: string, refCode: string) {
    await this.requireDraftVersion(versionId);
    const deleted = await this.prisma.pricingItem.deleteMany({ where: { versionId, refCode } });
    if (deleted.count === 0) {
      throw toHttpException(new PricingError('PRICING_ITEM_NOT_FOUND', 'This draft prices no such row.', { refCode }));
    }
    return { deleted: true, refCode };
  }

  /** Add or replace a discount rule on a draft version. */
  async upsertDiscount(versionId: string, dto: UpsertPricingDiscountDto) {
    await this.requireDraftVersion(versionId);

    const value = toMoney(dto.value, 'value', 'PRICING_DISCOUNT_INVALID');
    if (value.isNegative()) {
      throw toHttpException(
        new PricingError('PRICING_DISCOUNT_INVALID', 'A discount cannot be negative.', { code: dto.code }),
      );
    }
    if (dto.kind === 'PERCENT' && value.greaterThan(1)) {
      throw toHttpException(
        new PricingError('PRICING_DISCOUNT_INVALID', 'A PERCENT discount is a fraction and cannot exceed 1.', {
          code: dto.code,
          example: '0.1250 means 12.5%',
        }),
      );
    }

    const data = {
      displayName: dto.displayName,
      kind: dto.kind,
      value: value.toFixed(4),
      appliesTo: dto.appliesTo ?? 'ALL',
      minUsers: dto.minUsers ?? null,
      appliesToRefs: dto.appliesToRefs ?? [],
    };

    const saved = await this.prisma.pricingDiscount.upsert({
      where: { versionId_code: { versionId, code: dto.code } },
      create: { versionId, code: dto.code, ...data },
      update: data,
      select: { id: true, code: true, kind: true, value: true, appliesTo: true },
    });

    return {
      discountId: saved.id,
      code: saved.code,
      kind: saved.kind,
      value: saved.value.toFixed(4),
      appliesTo: saved.appliesTo,
    };
  }

  async deleteDiscount(versionId: string, code: string) {
    await this.requireDraftVersion(versionId);
    const deleted = await this.prisma.pricingDiscount.deleteMany({ where: { versionId, code } });
    if (deleted.count === 0) {
      throw toHttpException(new PricingError('PRICING_ITEM_NOT_FOUND', 'This draft has no such discount.', { code }));
    }
    return { deleted: true, code, kind: 'DISCOUNT' as const };
  }

  /** Add or replace a tax rule on a draft version. */
  async upsertTax(versionId: string, dto: UpsertPricingTaxDto) {
    await this.requireDraftVersion(versionId);

    const rate = toRate(dto.rate, 'rate');
    if (rate.isNegative() || rate.greaterThanOrEqualTo(1)) {
      throw toHttpException(
        new PricingError('PRICING_TAX_INVALID', 'A tax rate is a fraction in [0, 1): 0.090000 means 9%.', {
          code: dto.code,
        }),
      );
    }

    const data = { displayName: dto.displayName, rate: rate.toFixed(6), appliesTo: dto.appliesTo ?? 'ALL' };
    const saved = await this.prisma.pricingTax.upsert({
      where: { versionId_code: { versionId, code: dto.code } },
      create: { versionId, code: dto.code, ...data },
      update: data,
      select: { id: true, code: true, rate: true, appliesTo: true },
    });

    return { taxId: saved.id, code: saved.code, rate: saved.rate.toFixed(6), appliesTo: saved.appliesTo };
  }

  async deleteTax(versionId: string, code: string) {
    await this.requireDraftVersion(versionId);
    const deleted = await this.prisma.pricingTax.deleteMany({ where: { versionId, code } });
    if (deleted.count === 0) {
      throw toHttpException(new PricingError('PRICING_ITEM_NOT_FOUND', 'This draft has no such tax.', { code }));
    }
    return { deleted: true, code, kind: 'TAX' as const };
  }

  /**
   * Make a draft priceable — IF IT IS A COMPLETE, COHERENT OFFER.
   *
   * The refusals below are the difference between "the operator filled the form in" and "this
   * version can price a customer". Each is checked here AND, where PostgreSQL can express it,
   * enforced by a CHECK as well.
   */
  async publish(versionId: string, dto: PublishPricingVersionDto, actor: string) {
    const version = await this.requireDraftVersion(versionId);

    const effectiveFrom = instant(dto.effectiveFrom, 'effectiveFrom') ?? version.effectiveFrom;
    if (!effectiveFrom) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'A published version must state when it starts.', { versionId }),
      );
    }
    const effectiveTo = instant(dto.effectiveTo, 'effectiveTo') ?? version.effectiveTo;
    if (effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'effectiveTo must be after effectiveFrom.', {}),
      );
    }

    const currency = await this.prisma.pricingCurrency.findUnique({
      where: { code: version.currencyCode },
      select: { enabled: true },
    });
    if (!currency?.enabled) {
      throw toHttpException(
        new PricingError(
          'PRICING_CURRENCY_DISABLED',
          `The currency ${version.currencyCode} is not enabled, so a version in it cannot be made priceable.`,
          { currencyCode: version.currencyCode },
        ),
      );
    }

    const items = await this.prisma.pricingItem.findMany({
      where: { versionId },
      select: { kind: true, chargeModel: true, recurrence: true },
    });
    if (items.length === 0) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'A version that prices nothing cannot be published.', { versionId }),
      );
    }
    const basePackages = items.filter((item) => item.kind === 'BASE_PACKAGE');
    if (basePackages.length !== 1) {
      throw toHttpException(
        new PricingError('PRICING_VERSION_INCOMPLETE', 'A version must price exactly one base package.', {
          basePackageCount: basePackages.length,
        }),
      );
    }
    const recurrences = new Set(
      items.filter((item) => item.chargeModel === 'SUBSCRIPTION').map((item) => item.recurrence),
    );
    if (recurrences.size > 1) {
      throw toHttpException(
        new PricingError('PRICING_MIXED_RECURRENCE', 'A version cannot mix monthly and annual subscriptions.', {
          recurrences: [...recurrences].sort(),
        }),
      );
    }

    const overlap = await this.prisma.pricingCatalogVersion.findFirst({
      where: {
        catalogId: version.catalogId,
        currencyCode: version.currencyCode,
        status: 'PUBLISHED',
        id: { not: versionId },
        AND: [
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: effectiveFrom } }] },
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: effectiveTo ?? OPEN_ENDED } }] },
        ],
      },
      select: { id: true, version: true, effectiveFrom: true, effectiveTo: true },
    });
    if (overlap) {
      // Two published versions in one currency over one instant would make selection ambiguous,
      // and the selector refuses rather than choosing. Refusing HERE is the operator's chance to
      // fix it before a customer sees it.
      throw toHttpException(
        new PricingError('PRICING_VERSION_OVERLAP', 'This effective period overlaps an already published version.', {
          overlappingVersion: overlap.version,
          effectiveFrom: overlap.effectiveFrom?.toISOString() ?? null,
          effectiveTo: overlap.effectiveTo?.toISOString() ?? null,
        }),
      );
    }

    const published = await this.prisma.pricingCatalogVersion.update({
      where: { id: versionId },
      data: {
        status: 'PUBLISHED',
        effectiveFrom,
        effectiveTo,
        publishedAt: new Date(),
        publishedBy: actor,
        notes: dto.notes ?? undefined,
      },
      select: {
        id: true,
        version: true,
        status: true,
        effectiveFrom: true,
        effectiveTo: true,
        publishedAt: true,
        publishedBy: true,
      },
    });

    this.logger.log({ versionId, actor, catalogId: version.catalogId }, 'Pricing version published');
    return {
      versionId: published.id,
      version: published.version,
      status: published.status,
      effectiveFrom: published.effectiveFrom?.toISOString() ?? null,
      effectiveTo: published.effectiveTo?.toISOString() ?? null,
      publishedAt: published.publishedAt?.toISOString() ?? null,
      publishedBy: published.publishedBy,
    };
  }

  /**
   * Retire a version. An ARCHIVED version is never selected again — while every estimate it
   * priced keeps its numbers, because those live in the snapshot rather than here.
   */
  async archive(versionId: string, actor: string) {
    const version = await this.prisma.pricingCatalogVersion.findUnique({
      where: { id: versionId },
      select: { id: true, status: true, version: true },
    });
    if (!version) {
      throw toHttpException(new PricingError('PRICING_VERSION_NOT_FOUND', 'No such price version.', { versionId }));
    }
    if (version.status === 'ARCHIVED') {
      return { versionId, version: version.version, status: version.status, alreadyArchived: true };
    }

    const archived = await this.prisma.pricingCatalogVersion.update({
      where: { id: versionId },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
      select: { id: true, version: true, status: true, archivedAt: true },
    });

    this.logger.log({ versionId, actor, previousStatus: version.status }, 'Pricing version archived');
    return {
      versionId: archived.id,
      version: archived.version,
      status: archived.status,
      archivedAt: archived.archivedAt?.toISOString() ?? null,
      alreadyArchived: false,
    };
  }
}