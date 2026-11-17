/**
 * WP-D — FINANCIAL'S SIDE OF THE NEUTRAL REFERENCE CONTRACT (§6): the reader.
 *
 * WHAT IT IS. The one implementation of `FinancialReferenceSourcePort`. It reads `finance_db` — and only
 * `finance_db` — through `FinancialPrismaService`, the module's own and only persistence handle, and it returns the
 * validated, frozen snapshot the neutral contract defines. It is FINANCIAL code, so it needs no permission to read
 * Financial's own tables; and it is the only party that ever reads them, because Accounting reaches them through
 * this port and through nothing else.
 *
 * WHICH VERSION IT READS. `FinancialConfigurationVersion`, whose lifecycle is the repository's four-state
 * `DRAFT → VALIDATED → APPROVED → PUBLISHED → ARCHIVED` with the partial unique index `FinancialConfigurationVersion_in_force_key`
 * making "exactly one PUBLISHED version with no `effectiveTo`" a DATABASE fact. Two entry points: the version in
 * force (no id given), or a NAMED version — which is still refused unless it is `PUBLISHED`, so an unpublished
 * draft can never travel as if it were authority.
 *
 * THE SNAPSHOT IS CONSISTENT, AND THE CONSISTENCY IS MEASURED RATHER THAN PROMISED (§6.3). Every read of one
 * snapshot runs in ONE interactive transaction, so chart, dimensions and rules belong to a single database
 * snapshot; and the version row is re-read as the transaction's LAST statement, so a publication that commits
 * during the read is DETECTED (`SOURCE_CHANGED_DURING_READ`) instead of producing a snapshot that mixes two
 * revisions. Reading immutable published versions directly is the strongest mechanism available, because a
 * PUBLISHED version's payload cannot be edited (`settings.service.ts` states the publish-immutability rule) — but
 * the re-read is what makes the claim checkable.
 *
 * WHAT IT DOES NOT DO: it does not touch `accounting_db`, it does not join across databases, and it never invents
 * a fact. A missing pin, a missing payload, a non-published dimension version and an invalid assembled snapshot are
 * all typed REFUSALS.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/financial-client';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import {
  validateFinancialReferenceSnapshot,
  type FinancialReferenceSnapshot,
} from '../../../bridges/financial-reference/financial-reference.contract';
import type {
  FinancialReferenceInForceVersion,
  FinancialReferenceReadRequest,
  FinancialReferenceSourcePort,
} from '../../../bridges/financial-reference/financial-reference.ports';

/** The reader's typed refusals. Each one names a fact about the SOURCE that makes a snapshot unauthoritative. */
export const FINANCIAL_REFERENCE_READ_FAILURE = {
  TENANT_REQUIRED: 'TENANT_REQUIRED',
  CHART_VERSION_NOT_FOUND: 'CHART_VERSION_NOT_FOUND',
  CHART_VERSION_NOT_PUBLISHED: 'CHART_VERSION_NOT_PUBLISHED',
  CHART_PAYLOAD_MISSING: 'CHART_PAYLOAD_MISSING',
  CHART_DIMENSION_PIN_MISSING: 'CHART_DIMENSION_PIN_MISSING',
  DIMENSION_VERSION_NOT_PUBLISHED: 'DIMENSION_VERSION_NOT_PUBLISHED',
  SOURCE_CHANGED_DURING_READ: 'SOURCE_CHANGED_DURING_READ',
  CONTRACT_INVALID: 'CONTRACT_INVALID',
} as const;
export type FinancialReferenceReadFailure =
  (typeof FINANCIAL_REFERENCE_READ_FAILURE)[keyof typeof FINANCIAL_REFERENCE_READ_FAILURE];

export class FinancialReferenceReadError extends Error {
  constructor(
    readonly code: FinancialReferenceReadFailure,
    message: string
  ) {
    super(message);
    this.name = 'FinancialReferenceReadError';
  }
}

/** The version facts the reader needs, as the lifecycle stores them. */
interface VersionRow {
  readonly id: string;
  readonly versionNumber: number;
  readonly status: string;
  readonly effectiveTo: Date | null;
  readonly publishedAt: Date | null;
  readonly updatedAt: Date;
}

const VERSION_SELECT = {
  id: true,
  versionNumber: true,
  status: true,
  effectiveTo: true,
  publishedAt: true,
  updatedAt: true,
} as const;

/**
 * The rows one read produces, as this reader uses them.
 *
 * A NARROW INTERFACE ON PURPOSE: the transaction returns whole Prisma rows, and this shape states exactly which
 * fields the snapshot may be assembled from. A field that is not here cannot reach the contract.
 */
interface LoadedSnapshot {
  readonly version: VersionRow;
  readonly chart: { readonly id: string; readonly dimensionVersionId: string | null };
  readonly dimensionVersion: {
    readonly id: string;
    readonly versionNumber: number;
    readonly status: string;
  };
  readonly tiers: readonly { readonly id: string; readonly ordinal: number; readonly isPostingCapable: boolean }[];
  readonly accounts: readonly {
    readonly id: string;
    readonly accountIdentityId: string;
    readonly code: string;
    readonly title: string;
    readonly tierId: string;
    readonly nature: string;
    readonly isPosting: boolean;
    readonly isActive: boolean;
    readonly isControl: boolean;
  }[];
  readonly levels: readonly {
    readonly id: string;
    readonly levelIdentityId: string;
    readonly ordinal: number;
    readonly code: string;
    readonly title: string;
    readonly valueKind: string;
    readonly isActive: boolean;
  }[];
  readonly values: readonly {
    readonly id: string;
    readonly levelIdentityId: string;
    readonly code: string;
    readonly title: string;
    readonly isActive: boolean;
    readonly parentValueId: string | null;
  }[];
  readonly rules: readonly {
    readonly accountId: string;
    readonly dimensionLevelId: string;
    readonly requirement: string;
  }[];
  readonly reopened: unknown;
}

/** The chart scope, spelled once. `CHART_OF_ACCOUNTS` is the FS-2A scope of the version lifecycle. */
const CHART_SCOPE = 'CHART_OF_ACCOUNTS';
/** The dimension scope, spelled once. `ANALYTICAL_DIMENSIONS` is the FS-2B scope. */
const DIMENSION_SCOPE = 'ANALYTICAL_DIMENSIONS';

@Injectable()
export class FinancialReferenceReaderService implements FinancialReferenceSourcePort {
  constructor(private readonly prisma: FinancialPrismaService) {}

  /**
   * READ ONE COHERENT PUBLISHED SNAPSHOT.
   *
   * The transaction is `RepeatableRead` — the strongest isolation the source's PostgreSQL offers without
   * application-level locking — and the version row is re-read before the transaction closes, so a concurrent
   * publication cannot slip into the middle of a read unnoticed. Reading immutable published versions directly is
   * the strongest mechanism available, because a PUBLISHED version's payload cannot be edited
   * (`settings.service.ts` states that rule) — and the re-read is what makes the claim checkable.
   */
  async readPublishedSnapshot(
    request: FinancialReferenceReadRequest
  ): Promise<FinancialReferenceSnapshot> {
    const tenantId = request.tenantId;
    if (!tenantId) {
      throw new FinancialReferenceReadError(
        FINANCIAL_REFERENCE_READ_FAILURE.TENANT_REQUIRED,
        'A reference snapshot is read for one tenant; none was given.'
      );
    }
    const loaded = await this.prisma.$transaction(
      async (tx) => {
        const version = await this.resolveVersion(tx, tenantId, request.chartVersionId);
        const chart = await tx.financialChartOfAccountsConfiguration.findFirst({
          where: { tenantId, versionId: version.id },
        });
        if (!chart) {
          throw new FinancialReferenceReadError(
            FINANCIAL_REFERENCE_READ_FAILURE.CHART_PAYLOAD_MISSING,
            'The published chart version carries no chart payload, so it states no ladder and no accounts.'
          );
        }
        if (!chart.dimensionVersionId) {
          throw new FinancialReferenceReadError(
            FINANCIAL_REFERENCE_READ_FAILURE.CHART_DIMENSION_PIN_MISSING,
            'The published chart version pins no dimension version; a rule matrix cannot be stated without it.'
          );
        }
        const dimensionVersion = await tx.financialConfigurationVersion.findFirst({
          where: { tenantId, id: chart.dimensionVersionId, scope: DIMENSION_SCOPE },
          select: VERSION_SELECT,
        });
        if (!dimensionVersion || dimensionVersion.status !== 'PUBLISHED') {
          throw new FinancialReferenceReadError(
            FINANCIAL_REFERENCE_READ_FAILURE.DIMENSION_VERSION_NOT_PUBLISHED,
            'The chart version pins a dimension version that is absent or not PUBLISHED.'
          );
        }
        const dimension = await tx.financialDimensionConfiguration.findFirst({
          where: { tenantId, versionId: dimensionVersion.id },
        });
        const tiers = await tx.financialAccountTier.findMany({
          where: { tenantId, chartConfigurationId: chart.id },
        });
        const accounts = await tx.financialAccount.findMany({
          where: { tenantId, chartConfigurationId: chart.id },
        });
        const levels = dimension
          ? await tx.financialDimensionLevel.findMany({
              where: { tenantId, dimensionConfigurationId: dimension.id },
            })
          : [];
        const identityIds = levels.map((level) => level.levelIdentityId);
        const values = identityIds.length
          ? await tx.financialDimensionValue.findMany({
              where: { tenantId, levelIdentityId: { in: identityIds }, isActive: true },
            })
          : [];
        const rules = await tx.financialAccountDimensionRule.findMany({
          where: { tenantId, chartConfigurationId: chart.id },
        });
        // THE LAST STATEMENT OF THE TRANSACTION: the version as it stands NOW. A change in status or `updatedAt`
        // means a publication committed while this read was in flight, and the snapshot is refused below.
        const reopened = await tx.financialConfigurationVersion.findUnique({
          where: { id: version.id },
          select: VERSION_SELECT,
        });
        return { version, chart, dimensionVersion, tiers, accounts, levels, values, rules, reopened };
      },
      { isolationLevel: 'RepeatableRead' }
    );

    const after = loaded.reopened as VersionRow | null;
    if (
      !after ||
      after.status !== 'PUBLISHED' ||
      after.updatedAt.getTime() !== loaded.version.updatedAt.getTime()
    ) {
      throw new FinancialReferenceReadError(
        FINANCIAL_REFERENCE_READ_FAILURE.SOURCE_CHANGED_DURING_READ,
        'The published version changed while it was being read, so the snapshot would mix two revisions.'
      );
    }
    return this.assemble(tenantId, loaded as unknown as LoadedSnapshot);
  }

  /**
   * ASSEMBLE AND VALIDATE. The assembled object is handed to the CONTRACT'S OWN validator, so the reader cannot
   * publish a snapshot that the contract's rules would refuse — there is exactly one definition of "a valid
   * snapshot" and it lives in the neutral module, not here.
   */
  private assemble(tenantId: string, loaded: LoadedSnapshot): FinancialReferenceSnapshot {
    const tierById = new Map(loaded.tiers.map((tier) => [tier.id, tier]));
    const levelById = new Map(loaded.levels.map((level) => [level.id, level]));
    const candidate = {
      contractVersion: 'financial-reference/v1',
      tenantId,
      chartVersionId: loaded.version.id,
      chartVersionStatus: loaded.version.status,
      chartVersionNumber: loaded.version.versionNumber,
      chartPublishedAt: (loaded.version.publishedAt ?? loaded.version.updatedAt).toISOString(),
      dimensionVersionId: loaded.dimensionVersion.id,
      dimensionVersionStatus: loaded.dimensionVersion.status,
      dimensionVersionNumber: loaded.dimensionVersion.versionNumber,
      accounts: loaded.accounts.map((account) => ({
        accountIdentityId: account.accountIdentityId,
        code: account.code,
        title: account.title,
        tierOrdinal: tierById.get(account.tierId)?.ordinal ?? 0,
        nature: account.nature,
        isPosting: account.isPosting,
        isActive: account.isActive,
        isControl: account.isControl,
        tierIsPostingCapable: tierById.get(account.tierId)?.isPostingCapable ?? false,
      })),
      levels: loaded.levels.map((level) => ({
        levelIdentityId: level.levelIdentityId,
        ordinal: level.ordinal,
        code: level.code,
        title: level.title,
        valueKind: level.valueKind,
        isActive: level.isActive,
      })),
      values: loaded.values.map((value) => ({
        valueId: value.id,
        levelIdentityId: value.levelIdentityId,
        code: value.code,
        title: value.title,
        isActive: value.isActive,
        parentValueId: value.parentValueId,
      })),
      // A rule names a LEVEL ROW of the pinned dimension version; the contract carries the permanent level
      // IDENTITY, because that is what a ledger line stores (`accounting_journal_line_dimension`).
      rules: loaded.rules.map((rule) => ({
        accountIdentityId:
          loaded.accounts.find((account) => account.id === rule.accountId)?.accountIdentityId ?? '',
        levelIdentityId: levelById.get(rule.dimensionLevelId)?.levelIdentityId ?? '',
        requirement: rule.requirement,
      })),
    };

    const validation = validateFinancialReferenceSnapshot(candidate);
    if (!validation.ok) {
      throw new FinancialReferenceReadError(
        FINANCIAL_REFERENCE_READ_FAILURE.CONTRACT_INVALID,
        `The source rows do not form a valid reference contract: ${validation.code} — ${validation.detail}`
      );
    }
    return validation.snapshot;
  }

  /** The version in force, as the SOURCE states it: the ordered `versionNumber` is the revision identity. */
  async readInForceVersion(request: {
    readonly tenantId: string;
  }): Promise<FinancialReferenceInForceVersion | null> {
    if (!request.tenantId) return null;
    const row = await this.prisma.financialConfigurationVersion.findFirst({
      where: {
        tenantId: request.tenantId,
        scope: CHART_SCOPE,
        status: 'PUBLISHED',
        effectiveTo: null,
      },
      orderBy: { versionNumber: 'desc' },
      select: VERSION_SELECT,
    });
    if (!row) return null;
    return {
      chartVersionId: row.id,
      chartVersionNumber: row.versionNumber,
      publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    };
  }

  /** The named or in-force version, refused unless it is genuinely `PUBLISHED`. */
  private async resolveVersion(
    tx: Prisma.TransactionClient,
    tenantId: string,
    chartVersionId?: string
  ): Promise<VersionRow> {
    const row = chartVersionId
      ? await tx.financialConfigurationVersion.findFirst({
          where: { tenantId, id: chartVersionId, scope: CHART_SCOPE },
          select: VERSION_SELECT,
        })
      : await tx.financialConfigurationVersion.findFirst({
          where: { tenantId, scope: CHART_SCOPE, status: 'PUBLISHED', effectiveTo: null },
          orderBy: { versionNumber: 'desc' },
          select: VERSION_SELECT,
        });
    if (!row) {
      throw new FinancialReferenceReadError(
        FINANCIAL_REFERENCE_READ_FAILURE.CHART_VERSION_NOT_FOUND,
        'This tenant has no such chart version, and no published chart version is in force.'
      );
    }
    if (row.status !== 'PUBLISHED') {
      throw new FinancialReferenceReadError(
        FINANCIAL_REFERENCE_READ_FAILURE.CHART_VERSION_NOT_PUBLISHED,
        `The chart version is ${row.status}, and only a PUBLISHED version is authoritative.`
      );
    }
    return row as VersionRow;
  }
}

