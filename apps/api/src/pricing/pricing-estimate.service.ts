import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from '../database/prisma.service';
import { RequestContextService } from '../common/request-context.service';
import { calculatePricingEstimate, type EngineResult, type EngineVersion } from './pricing-engine';
import { selectEffectiveVersion } from './pricing-version-selection';
import { PricingError, toHttpException } from './pricing.errors';
import { MONTHS_PER_YEAR, PUBLIC_ESTIMATE_DEDUPE_WINDOW_MS, isPublicPricingEnabled, publicPricingCatalogCode } from './pricing-constants';
import { MONEY_SCALE, amountString } from './pricing-money';
import { reconstructEstimate } from './pricing-snapshot';
import type { Prisma } from '../generated/core-client';

/**
 * PHASE 8.2: the pricing APPLICATION service — the only place a request meets a price
 * list.
 *
 * THE ORDER OF ITS WORK IS THE SECURITY MODEL, and every step is load-bearing:
 *
 *   1. for a PUBLIC call, the SWITCH is read first — before the database and before
 *      the body is looked at. A disabled deployment therefore cannot leak a price
 *      through an unexpected path, because there is no path;
 *   2. the CATALOGUE comes from CONFIGURATION for a public call, and from the caller
 *      only for an authenticated one; a tenant-scoped list is readable only by its own
 *      tenant;
 *   3. the VERSION is chosen by `selectEffectiveVersion`, which refuses ambiguity,
 *      drafts, archived versions, expired ones and currency mismatches rather than
 *      picking something;
 *   4. the ENGINE is pure, and takes no amount from the request;
 *   5. the SNAPSHOT is written once and never updated.
 *
 * IT DOES NOT READ A TENANT FROM THE REQUEST. An internal estimate's tenant comes
 * from `RequestContextService`, which the authentication stack populated. Another
 * tenant's catalogue code answers `PRICING_CATALOG_NOT_FOUND` — the same answer as a
 * code that does not exist, because the difference is not the caller's business (§10).
 */

export interface PricingSelectionInput {
  packageCode: string;
  moduleCodes?: string[];
  serviceCodes?: string[];
  supportCode?: string;
  licensedUsers: number;
  currencyCode: string;
  contractMonths?: number;
}

export interface PublicEstimateInput extends PricingSelectionInput {
  leadReference?: string;
}

export interface InternalEstimateInput extends PricingSelectionInput {
  catalogCode: string;
  leadReference?: string;
}

export interface PricingEstimateResponse extends EngineResult {
  estimateId: string;
  storedAt: string;
  source: 'PUBLIC' | 'INTERNAL';
  /** True when an identical public request inside the dedupe window was reused. */
  reused: boolean;
}

interface ResolvedVersion {
  engineVersion: EngineVersion;
}

@Injectable()
export class PricingEstimateService {
  private readonly logger = new Logger(PricingEstimateService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * The PUBLIC estimate: tenant-less, catalogue-from-configuration, and refused
   * outright unless the deployment has switched public numerical pricing on.
   */
  async estimatePublic(input: PublicEstimateInput): Promise<PricingEstimateResponse> {
    if (!isPublicPricingEnabled()) {
      throw toHttpException(
        new PricingError(
          'PRICING_DISABLED',
          'Public numerical pricing is switched off on this deployment; a commercial proposal can be requested instead.',
        ),
      );
    }

    const catalogCode = publicPricingCatalogCode();
    if (!catalogCode) {
      throw toHttpException(
        new PricingError(
          'PRICING_NOT_CONFIGURED',
          'Public pricing is enabled but this deployment names no price list (PUBLIC_PRICING_CATALOG_CODE is unset).',
        ),
      );
    }

    return this.estimate('PUBLIC', null, catalogCode, input, input.leadReference ?? null);
  }

  /**
   * The INTERNAL estimate: an authenticated operator pricing a selection from a named
   * price list. The tenancy is the actor's, never the body's.
   */
  async estimateInternal(input: InternalEstimateInput): Promise<PricingEstimateResponse> {
    const tenantId = RequestContextService.get()?.tenantId;
    if (!tenantId) {
      throw new ForbiddenException('Tenant context is required');
    }
    return this.estimate('INTERNAL', tenantId, input.catalogCode, input, input.leadReference ?? null);
  }

  /**
   * Which version prices this, or a refusal. Nothing is cached: a price that changed
   * must change here, and what this reads is a catalogue's own version rows.
   */
  private async resolveVersion(
    catalogCode: string,
    currencyCode: string,
    actorTenantId: string | null,
  ): Promise<ResolvedVersion> {
    const catalog = await this.prisma.pricingCatalog.findFirst({
      // A GLOBAL list is the operator's own; a TENANT list is readable only by the
      // tenant it was negotiated with. `actorTenantId === null` (a PUBLIC call) matches
      // GLOBAL rows only, which is exactly the intent.
      where: {
        code: catalogCode,
        OR: [{ scope: 'GLOBAL' }, { scope: 'TENANT', tenantId: actorTenantId ?? '__no_tenant__' }],
      },
      select: { id: true, code: true },
    });

    if (!catalog) {
      // Deliberately the same answer for "no such list" and "not yours": whether another
      // tenant has a price list is not something a caller is owed.
      throw toHttpException(new PricingError('PRICING_CATALOG_NOT_FOUND', 'No such price list.', { catalogCode }));
    }

    const rows = await this.prisma.pricingCatalogVersion.findMany({
      where: { catalogId: catalog.id },
      select: {
        id: true,
        version: true,
        status: true,
        currencyCode: true,
        effectiveFrom: true,
        effectiveTo: true,
        roundingMode: true,
      },
    });

    const candidate = selectEffectiveVersion(
      rows.map((row) => ({
        id: row.id,
        version: row.version,
        status: row.status,
        currencyCode: row.currencyCode,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
        roundingMode: row.roundingMode,
      })),
      { catalogCode, currencyCode, at: new Date() },
    );

    const currency = await this.prisma.pricingCurrency.findUnique({
      where: { code: candidate.currencyCode },
      select: { code: true, scale: true, enabled: true },
    });
    if (!currency) {
      throw toHttpException(
        new PricingError(
          'PRICING_CURRENCY_UNSUPPORTED',
          `This deployment does not define the currency ${candidate.currencyCode}.`,
          { currencyCode: candidate.currencyCode },
        ),
      );
    }
    if (!currency.enabled) {
      // Fail-closed at the CURRENCY as well as at the switch: which currencies this
      // business invoices in is a commercial decision (§19), and a price list that exists
      // in a currency nobody has enabled prices nothing.
      throw toHttpException(
        new PricingError('PRICING_CURRENCY_DISABLED', `The currency ${currency.code} is not enabled on this deployment.`, {
          currencyCode: currency.code,
        }),
      );
    }

    const version = await this.prisma.pricingCatalogVersion.findUniqueOrThrow({
      where: { id: candidate.id },
      select: {
        id: true,
        version: true,
        roundingMode: true,
        currencyCode: true,
        items: {
          select: {
            refCode: true,
            kind: true,
            displayName: true,
            chargeModel: true,
            recurrence: true,
            quantityBasis: true,
            unitPrice: true,
            includedUsers: true,
            minUsers: true,
            maxUsers: true,
            unitLabel: true,
            requiresRefs: true,
            sortOrder: true,
          },
          orderBy: [{ sortOrder: 'asc' }, { refCode: 'asc' }],
        },
        discounts: {
          select: {
            code: true,
            displayName: true,
            kind: true,
            value: true,
            appliesTo: true,
            minUsers: true,
            appliesToRefs: true,
          },
          orderBy: { code: 'asc' },
        },
        taxes: { select: { code: true, displayName: true, rate: true, appliesTo: true }, orderBy: { code: 'asc' } },
      },
    });

    return {
      engineVersion: {
        id: version.id,
        catalogCode,
        version: version.version,
        currencyCode: version.currencyCode,
        currencyScale: currency.scale,
        roundingMode: version.roundingMode,
        items: version.items.map((item) => ({
          ...item,
          // The column is `Decimal(18, 4)`, so this is the price EXACTLY as stored:
          // `toFixed(4)` neither adds nor removes a digit that was there.
          unitPrice: amountString(item.unitPrice, MONEY_SCALE),
          requiresRefs: [...item.requiresRefs],
        })),
        discounts: version.discounts.map((discount) => ({
          ...discount,
          value: amountString(discount.value, MONEY_SCALE),
          appliesToRefs: [...discount.appliesToRefs],
        })),
        taxes: version.taxes.map((tax) => ({ ...tax, rate: tax.rate.toFixed(6) })),
      },
    };
  }

  /**
   * The ONE path from a selection to a stored estimate.
   *
   * A PUBLIC call is deduplicated by fingerprint inside a ten-minute window: the same
   * configuration gets the same answer, so it gets the same ROW. An INTERNAL call is never
   * deduplicated — an operator who re-runs a calculation meant to re-run it, and a second
   * snapshot is the correct record of that.
   */
  private async estimate(
    source: 'PUBLIC' | 'INTERNAL',
    tenantId: string | null,
    catalogCode: string,
    selection: PricingSelectionInput,
    leadReference: string | null,
  ): Promise<PricingEstimateResponse> {
    const { engineVersion } = await this.resolveVersion(catalogCode, selection.currencyCode, tenantId);

    const normalized = {
      packageCode: selection.packageCode,
      moduleCodes: [...(selection.moduleCodes ?? [])],
      serviceCodes: [...(selection.serviceCodes ?? [])],
      supportCode: selection.supportCode ?? null,
      licensedUsers: selection.licensedUsers,
      contractMonths: selection.contractMonths ?? MONTHS_PER_YEAR,
      currencyCode: selection.currencyCode,
    };
    const fingerprint = PricingEstimateService.fingerprintOf(engineVersion.id, normalized);

    if (source === 'PUBLIC') {
      const existing = await this.prisma.pricingEstimate.findFirst({
        where: {
          requestFingerprint: fingerprint,
          source: 'PUBLIC',
          createdAt: { gte: new Date(Date.now() - PUBLIC_ESTIMATE_DEDUPE_WINDOW_MS) },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (existing) {
        return this.fromSnapshot(existing, 'PUBLIC', true);
      }
    }

    const result = calculatePricingEstimate(engineVersion, normalized);

    const created = await this.prisma.pricingEstimate.create({
      data: {
        source,
        tenantId,
        leadReference,
        catalogCode: engineVersion.catalogCode,
        catalogVersion: engineVersion.version,
        catalogVersionId: engineVersion.id,
        currencyCode: engineVersion.currencyCode,
        currencyScale: engineVersion.currencyScale,
        roundingMode: engineVersion.roundingMode,
        engineVersion: result.engineVersion,
        formulaVersion: result.formulaVersion,
        requestFingerprint: fingerprint,
        input: asJson(normalized),
        lines: asJson(result.lines),
        adjustments: asJson(result.adjustments),
        assumptions: [...result.assumptions],
        // Exact decimal STRINGS go straight into `Decimal(18, 4)` columns: PostgreSQL
        // parses them exactly, so nothing is re-derived from a float on the way in.
        subtotalAmount: result.totals.subtotalAmount,
        discountAmount: result.totals.discountTotal,
        taxAmount: result.totals.taxTotal,
        oneTimeTotal: result.totals.oneTimeTotal,
        recurringMonthlyTotal: result.totals.monthlyRecurringTotal,
        recurringAnnualTotal: result.totals.annualRecurringTotal,
        firstYearTotal: result.totals.firstYearTotal,
      },
      select: { id: true, createdAt: true },
    });

    return {
      ...result,
      estimateId: created.id,
      storedAt: created.createdAt.toISOString(),
      source,
      reused: false,
    };
  }

  /**
   * The identity of a REQUEST: the version that priced it, plus the selection, canonicalised.
   *
   * The lists are SORTED, so choosing the same modules in a different order is the same
   * request — which it is, because the calculation sorts them too (`sortOrder`, then
   * `refCode`). Two callers asking the same question therefore share one answer.
   */
  private static fingerprintOf(
    catalogVersionId: string,
    selection: {
      packageCode: string;
      moduleCodes: string[];
      serviceCodes: string[];
      supportCode: string | null;
      licensedUsers: number;
      contractMonths: number;
      currencyCode: string;
    },
  ): string {
    const canonical = JSON.stringify({
      catalogVersionId,
      packageCode: selection.packageCode,
      moduleCodes: [...selection.moduleCodes].sort(),
      serviceCodes: [...selection.serviceCodes].sort(),
      supportCode: selection.supportCode,
      licensedUsers: selection.licensedUsers,
      contractMonths: selection.contractMonths,
      currencyCode: selection.currencyCode,
    });
    return createHash('sha256').update(canonical).digest('hex');
  }

  /**
   * Read ONE stored estimate, with the caller's tenancy enforced.
   *
   * A PUBLIC estimate is tenant-less and readable by an administrator. An INTERNAL one
   * belongs to the tenant that ran it, and any other tenant receives the SAME answer as a
   * missing id — 404 `PRICING_ESTIMATE_NOT_FOUND` — so this route cannot be used to learn
   * that another tenant's estimate exists (§10).
   */
  async findEstimate(
    id: string,
    actor: { tenantId: string | null; platformAdmin: boolean },
  ): Promise<PricingEstimateResponse> {
    const row = await this.prisma.pricingEstimate.findUnique({ where: { id } });
    if (!row) {
      throw toHttpException(new PricingError('PRICING_ESTIMATE_NOT_FOUND', 'No such estimate.', { estimateId: id }));
    }

    const ownedByActor = row.tenantId !== null && row.tenantId === actor.tenantId;
    const readable = actor.platformAdmin || row.source === 'PUBLIC' || ownedByActor;
    if (!readable) {
      throw toHttpException(new PricingError('PRICING_ESTIMATE_NOT_FOUND', 'No such estimate.', { estimateId: id }));
    }

    return this.fromSnapshot(row, row.source, true);
  }

  /** The most recent snapshots, for an administrator. Public and internal both appear. */
  async listEstimates(query: { limit?: number; source?: 'PUBLIC' | 'INTERNAL' }) {
    const take = query.limit ?? 25;
    const rows = await this.prisma.pricingEstimate.findMany({
      where: query.source ? { source: query.source } : undefined,
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        source: true,
        tenantId: true,
        leadReference: true,
        catalogCode: true,
        catalogVersion: true,
        currencyCode: true,
        currencyScale: true,
        engineVersion: true,
        formulaVersion: true,
        oneTimeTotal: true,
        recurringMonthlyTotal: true,
        recurringAnnualTotal: true,
        firstYearTotal: true,
        createdAt: true,
      },
    });

    return {
      items: rows.map((row) => ({
        estimateId: row.id,
        source: row.source,
        tenantId: row.tenantId,
        leadReference: row.leadReference,
        catalogCode: row.catalogCode,
        catalogVersion: row.catalogVersion,
        currencyCode: row.currencyCode,
        engineVersion: row.engineVersion,
        formulaVersion: row.formulaVersion,
        oneTimeTotal: amountString(row.oneTimeTotal, row.currencyScale),
        recurringMonthlyTotal: amountString(row.recurringMonthlyTotal, row.currencyScale),
        recurringAnnualTotal: amountString(row.recurringAnnualTotal, row.currencyScale),
        firstYearTotal: amountString(row.firstYearTotal, row.currencyScale),
        createdAt: row.createdAt.toISOString(),
      })),
      hasMore: rows.length === take,
    };
  }

  /**
   * A stored row, back as an estimate — from the snapshot alone (`pricing-snapshot.ts`).
   *
   * `reused` therefore means "this answer was not calculated now": true for a public
   * request that matched an existing snapshot inside the dedupe window, and true for a
   * direct read of one. Both are the same claim: the number came from the record.
   */
  private fromSnapshot(
    row: Parameters<typeof reconstructEstimate>[0],
    source: 'PUBLIC' | 'INTERNAL',
    reused: boolean,
  ): PricingEstimateResponse {
    return {
      ...reconstructEstimate(row),
      estimateId: row.id,
      storedAt: row.createdAt.toISOString(),
      source,
      reused,
    };
  }
}

/**
 * The engine's documents are JSON by construction (strings, numbers, booleans, null, arrays
 * and plain objects — no Decimal ever leaves `pricing-money` as anything but a string). The
 * cast records that the compiler cannot see it; the snapshot spec asserts the stored
 * document round-trips.
 */
const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;