import { ConflictException, Injectable } from '@nestjs/common';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import type { FinancialActor } from '../financial-actor';
import { FinancialReferenceReaderService } from '../reference/financial-reference-reader.service';
import { FinancialSettingsRepository } from '../settings/settings.repository';
import type { FinancialConfigurationScope } from '../settings/settings';
import {
  FINANCIAL_POLICY_AREAS,
  FINANCIAL_POLICY_DEPENDENCIES,
  FINANCIAL_POLICY_DEPENDENCY,
  FINANCIAL_SOURCE_EVENTS,
  financialPolicyReadiness,
  findFinancialPolicyDependency,
  type FinancialPolicyArea,
  type FinancialPolicyDependencyEntry,
  type FinancialPolicyReadinessReport,
  type FinancialSourceEvent,
} from './financial-policy';
import {
  FINANCIAL_POSTING_SOURCE_BLOCKING_CODES,
  FINANCIAL_POSTING_SOURCE_EVENT,
  FINANCIAL_POSTING_SOURCE_FIELDS,
  type FinancialPostingSourceFieldVerdict,
} from './financial-posting-source.probe';
import {
  FinancialPolicyResolutionError,
  resolveApplicablePolicyVersion,
  type PolicyVersionDescriptor,
} from './financial-policy.resolution';
import {
  eventAccountMappingContextFromSnapshot,
  simulateEventAccountMapping,
  type EventAccountMappingContext,
  type EventAccountMappingSimulation,
} from './financial-policy.validation';
import { FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION } from './financial-policy';
import type { ValidateEventAccountMappingDto } from './financial-policy.dto';

/**
 * THE APPLICATION SURFACE of the policy engine: a dashboard a reviewer can trust, and a dry run
 * that posts nothing.
 *
 * WHAT IT COMPOSES RATHER THAN REIMPLEMENTS. Every fact comes from the component that already
 * owns it:
 *   * versions and their lifecycle → `FinancialSettingsRepository` (FS-1's own reader);
 *   * the published chart, its pinned dimension version and the rule matrix →
 *     `FinancialReferenceReaderService` (WP-D's source port over `financial-reference/v1`);
 *   * the posting-intent backlog → `finance_db` directly, because the intent lifecycle's module
 *     is deliberately NOT composed into this request path (`financial-posting-intent.module.ts`
 *     states that), and a count is a read rather than a second source of truth.
 *
 * WHAT IT DELIBERATELY CANNOT DO: write, validate-and-publish, approve, or store a mapping.
 * Those are the acts that need `§P§17-A` (`§12.2`); a service that quietly persisted them into
 * an unrelated column would be the "ungoverned JSON settings repository" `§3.1` forbids.
 *
 * FAIL CLOSED, ALWAYS. A tenant with no published chart or no in-force base configuration gets a
 * typed refusal — never a best-effort answer assembled from whatever rows happened to be
 * readable.
 */

/** One scope's lifecycle position, as the overview reports it. */
export interface FinancialPolicyScopeStatus {
  readonly scope: FinancialConfigurationScope;
  /** The version the resolver selected for the reference day, or `null`. */
  readonly inForce: {
    readonly versionId: string;
    readonly versionNumber: number;
    readonly effectiveFrom: string;
    readonly effectiveTo: string | null;
  } | null;
  /** The resolver's refusal for this scope, when it refused. */
  readonly refusal: { readonly code: string; readonly message: string } | null;
  readonly draftCount: number;
  readonly validatedCount: number;
  readonly publishedCount: number;
  readonly archivedCount: number;
}

/** The published reference facts the validation reads, with the pickers §8.2 requires. */
export type FinancialPolicyReferenceStatus =
  | {
      readonly available: true;
      readonly chartVersionId: string;
      readonly chartVersionNumber: number;
      readonly dimensionVersionId: string;
      readonly baseCurrencyCode: string;
      readonly counts: {
        readonly accounts: number;
        readonly levels: number;
        readonly values: number;
        readonly rules: number;
      };
      /**
       * The ACTIVE POSTING accounts of the published chart — what an account picker may offer.
       *
       * WHY THE IDS ARE ON THE OVERVIEW AND NOT ON A SECOND ENDPOINT: §8.2 forbids a free-text
       * account id, so a form needs the real list; the list is already read here from the one
       * authoritative snapshot, and a second route would be a second reader of the same data.
       * `truncated` says the cap was hit, so a caller can never mistake a short list for a short
       * chart.
       */
      readonly postingAccounts: readonly {
        readonly accountIdentityId: string;
        readonly code: string;
        readonly title: string;
        readonly nature: 'DEBIT' | 'CREDIT';
      }[];
      readonly dimensionLevels: readonly {
        readonly levelIdentityId: string;
        readonly ordinal: number;
        readonly code: string;
        readonly title: string;
      }[];
      readonly dimensionValues: readonly {
        readonly valueId: string;
        readonly levelIdentityId: string;
        readonly code: string;
        readonly title: string;
      }[];
      readonly truncated: boolean;
    }
  | { readonly available: false; readonly code: string; readonly message: string };

/** The cap on each picker list. Beyond it the answer is `truncated: true`, never a silent slice. */
const POLICY_PICKER_LIMIT = 500;

/** The overview: facts, plus the readiness verdict the engine alone may compute. */
export interface FinancialPolicyOverview {
  readonly tenantId: string;
  readonly asOf: string;
  readonly readiness: FinancialPolicyReadinessReport;
  readonly areas: readonly FinancialPolicyArea[];
  readonly dependencies: readonly FinancialPolicyDependencyEntry[];
  readonly scopes: readonly FinancialPolicyScopeStatus[];
  readonly reference: FinancialPolicyReferenceStatus;
  readonly postingIntents: {
    readonly pending: number;
    readonly posted: number;
    readonly failed: number;
    readonly oldestPendingAt: string | null;
  };
  readonly sourceEvents: readonly FinancialSourceEvent[];
}

/** Today as a `YYYY-MM-DD` day: the DATE columns compare against a day, never an instant. */
function todayUtcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}
@Injectable()
export class FinancialPolicyService {
  constructor(
    private readonly prisma: FinancialPrismaService,
    private readonly settings: FinancialSettingsRepository,
    private readonly reference: FinancialReferenceReaderService
  ) {}

  /**
   * The catalogue, with the readiness verdict. No database and no tenant: this is the contract a
   * screen renders before it knows anything about a tenant.
   */
  catalogue(): {
    areas: readonly FinancialPolicyArea[];
    dependencies: readonly FinancialPolicyDependencyEntry[];
    readiness: FinancialPolicyReadinessReport;
    sourceEvents: readonly FinancialSourceEvent[];
    /** The mapping contract version this runtime implements — what a candidate must state. */
    mappingSchemaVersion: string;
  } {
    return {
      areas: FINANCIAL_POLICY_AREAS,
      dependencies: FINANCIAL_POLICY_DEPENDENCIES,
      readiness: financialPolicyReadiness(),
      sourceEvents: FINANCIAL_SOURCE_EVENTS,
      mappingSchemaVersion: FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION,
    };
  }

  /**
   * THE FIRST SOURCE'S DERIVATION CONTRACT (`§B` of the owner packet), as data.
   *
   * WHY THIS IS A ROUTE AND NOT A PARAGRAPH. "No genuine Financial source can post" is the sort of
   * claim that quietly stops being true: somebody adds a column, somebody wires a caller, and the
   * sentence in a report keeps saying the same thing. Here the claim is a computed value with the
   * exact refusal set beside it, so a reviewer reads the CURRENT answer from the running service
   * rather than trusting a document. `producible` is computed, never stored.
   *
   * IT IS TENANT-INDEPENDENT, like `catalogue()`: what a source can state is a fact about the
   * schema and the port, not about one tenant's configuration. A tenant-specific version would be a
   * second answer to a question that has one.
   */
  postingSources(): {
    event: FinancialSourceEvent;
    dependency: FinancialPolicyDependencyEntry | null;
    fields: readonly FinancialPostingSourceFieldVerdict[];
    blockingCodes: readonly string[];
    producible: boolean;
  } {
    return {
      event: FINANCIAL_POSTING_SOURCE_EVENT,
      dependency:
        findFinancialPolicyDependency(FINANCIAL_POLICY_DEPENDENCY.GENUINE_SOURCE_ABSENT) ?? null,
      fields: FINANCIAL_POSTING_SOURCE_FIELDS,
      blockingCodes: FINANCIAL_POSTING_SOURCE_BLOCKING_CODES,
      producible: FINANCIAL_POSTING_SOURCE_BLOCKING_CODES.length === 0,
    };
  }

  /** §8.1's dashboard, assembled from what actually exists. */
  async overview(actor: FinancialActor, asOf?: string): Promise<FinancialPolicyOverview> {
    const day = asOf ?? todayUtcDay();
    const versions = await this.settings.listVersions(actor.tenantId);
    const descriptors: PolicyVersionDescriptor[] = versions.map((version) => ({
      id: version.id,
      scope: version.scope,
      versionNumber: version.versionNumber,
      status: version.status,
      effectiveFrom: version.effectiveFrom
        ? version.effectiveFrom.toISOString().slice(0, 10)
        : null,
      effectiveTo: version.effectiveTo ? version.effectiveTo.toISOString().slice(0, 10) : null,
    }));

    const scopes: FinancialPolicyScopeStatus[] = (
      /**
       * EVERY SCOPE THE DATABASE CAN HOLD, and `ACCOUNTING_RULES` is in the list for a reason that is
       * about honesty rather than features: the migration created the scope and `listVersions` returns
       * its versions, so a dashboard that omitted it would silently hide rows that exist. A scope with
       * no versions yet reports its own refusal (`POLICY_NO_APPLICABLE_VERSION`), which is the truthful
       * answer — "nothing governs this scope yet" — and not an absence of the row.
       *
       * THE SCOPE'S PAYLOAD IS NOT LOADED HERE. This screen reads versions and the resolver's verdict;
       * reading a rule payload is a separate deliverable, and with the rules unpublished the resolver
       * already refuses on them.
       */
      [
        'ENTITY_SETTINGS',
        'FISCAL_CALENDAR',
        'CHART_OF_ACCOUNTS',
        'ANALYTICAL_DIMENSIONS',
        'ACCOUNTING_RULES',
      ] as const
    ).map((scope) => {
      const ofScope = versions.filter((version) => version.scope === scope);
      let inForce: FinancialPolicyScopeStatus['inForce'] = null;
      let refusal: FinancialPolicyScopeStatus['refusal'] = null;
      try {
        const resolved = resolveApplicablePolicyVersion(
          { tenantId: actor.tenantId, scope, businessDate: day },
          descriptors
        );
        inForce = {
          versionId: resolved.versionId,
          versionNumber: resolved.versionNumber,
          effectiveFrom: resolved.effectiveFrom,
          effectiveTo: resolved.effectiveTo,
        };
      } catch (error) {
        // A refusal is DATA on this screen, not an exception: "nothing governs today" is a fact
        // the reviewer must see, and it is exactly what §8.1 asks the dashboard to report.
        if (!(error instanceof FinancialPolicyResolutionError)) throw error;
        refusal = { code: error.code, message: error.message };
      }
      return {
        scope,
        inForce,
        refusal,
        draftCount: ofScope.filter((version) => version.status === 'DRAFT').length,
        validatedCount: ofScope.filter((version) => version.status === 'VALIDATED').length,
        publishedCount: ofScope.filter((version) => version.status === 'PUBLISHED').length,
        archivedCount: ofScope.filter((version) => version.status === 'ARCHIVED').length,
      };
    });

    return {
      tenantId: actor.tenantId,
      asOf: day,
      readiness: financialPolicyReadiness(),
      areas: FINANCIAL_POLICY_AREAS,
      dependencies: FINANCIAL_POLICY_DEPENDENCIES,
      scopes,
      reference: await this.readReferenceStatus(actor.tenantId),
      postingIntents: await this.readPostingIntents(actor.tenantId),
      sourceEvents: FINANCIAL_SOURCE_EVENTS,
    };
  }
  /**
   * THE DRY RUN ROUTE (`§A.4`). Posts nothing, stores nothing, and says so twice: `persisted:
   * false` and a `persistence` block naming the schema change it would need.
   *
   * IT REFUSES RATHER THAN GUESSES when the tenant has no published chart or no in-force base
   * configuration: validating a rule against nothing would report "no findings" and read like
   * approval — the one outcome this engine must never produce.
   */
  async validateEventAccountMapping(
    actor: FinancialActor,
    dto: ValidateEventAccountMappingDto
  ): Promise<EventAccountMappingSimulation> {
    const context = await this.loadContext(actor.tenantId);
    return simulateEventAccountMapping(
      {
        candidate: {
          schemaVersion: dto.schemaVersion,
          sourceContext: dto.sourceContext,
          sourceType: dto.sourceType,
          sourceState: dto.sourceState,
          journalId: dto.journalId,
          ruleVersion: dto.ruleVersion,
          amountSource: dto.amountSource,
          effectiveFrom: dto.effectiveFrom,
          effectiveTo: dto.effectiveTo ?? null,
          rounding: dto.rounding
            ? {
                policy: dto.rounding.policy,
                currencyCode: dto.rounding.currencyCode,
                differenceAccountIdentityId: dto.rounding.differenceAccountIdentityId ?? null,
              }
            : null,
          lines: dto.lines.map((line) => ({
            role: line.role,
            accountIdentityId: line.accountIdentityId,
            dimensions: line.dimensions?.map((dimension) => ({
              levelIdentityId: dimension.levelIdentityId,
              valueId: dimension.valueId,
              levelOrdinal: dimension.levelOrdinal,
            })),
          })),
        },
        businessDate: dto.businessDate,
        amount: dto.amount,
        documentCurrencyCode: dto.documentCurrencyCode,
      },
      context
    );
  }

  /** The published facts, or a typed refusal naming why validation cannot run. */
  private async loadContext(tenantId: string): Promise<EventAccountMappingContext> {
    const baseCurrencyCode = await this.readBaseCurrency(tenantId);
    let snapshot;
    try {
      snapshot = await this.reference.readPublishedSnapshot({ tenantId });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      throw new ConflictException({
        statusCode: 409,
        code: typeof code === 'string' ? code : 'POLICY_REFERENCE_UNAVAILABLE',
        message:
          error instanceof Error
            ? error.message
            : 'The published reference snapshot could not be read.',
      });
    }
    return eventAccountMappingContextFromSnapshot(snapshot, baseCurrencyCode);
  }
  /**
   * The tenant's base currency, from the `ENTITY_SETTINGS` version IN FORCE.
   *
   * REQUIRED, NOT DEFAULTED. `§D.2` forbids designating a default currency or rounding policy,
   * and a validation that assumed `IRR` would be inventing the tenant's books. The repository's
   * `findInForce` is the SQL form of the resolver's rule, so its answer matches
   * `resolveApplicablePolicyVersion` for the same day.
   */
  private async readBaseCurrency(tenantId: string): Promise<string> {
    const inForce = await this.settings.findInForce(
      tenantId,
      'ENTITY_SETTINGS',
      new Date(`${todayUtcDay()}T00:00:00.000Z`)
    );
    const baseCurrency = inForce?.entitySettings?.baseCurrency ?? null;
    if (!baseCurrency) {
      throw new ConflictException({
        statusCode: 409,
        code: 'POLICY_NO_APPLICABLE_VERSION',
        field: 'scope',
        message:
          'No ENTITY_SETTINGS version is in force, so the tenant states no base currency and no mapping can be validated against a currency.',
      });
    }
    return baseCurrency;
  }

  /** The chart/dimension facts the validation reads, summarised for the dashboard. */
  private async readReferenceStatus(tenantId: string): Promise<FinancialPolicyReferenceStatus> {
    let baseCurrencyCode: string;
    try {
      baseCurrencyCode = await this.readBaseCurrency(tenantId);
    } catch (error) {
      const body = (error as { getResponse?: () => unknown }).getResponse?.();
      const code =
        typeof body === 'object' && body !== null && 'code' in body
          ? String((body as { code: unknown }).code)
          : 'POLICY_NO_APPLICABLE_VERSION';
      return {
        available: false,
        code,
        message: error instanceof Error ? error.message : 'Base configuration is not in force.',
      };
    }

    try {
      const snapshot = await this.reference.readPublishedSnapshot({ tenantId });
      const postingAccounts = snapshot.accounts
        .filter((account) => account.isPosting && account.isActive)
        .slice(0, POLICY_PICKER_LIMIT)
        .map((account) => ({
          accountIdentityId: account.accountIdentityId,
          code: account.code,
          title: account.title,
          nature: account.nature,
        }));
      const dimensionLevels = snapshot.levels
        .filter((level) => level.isActive)
        .slice(0, POLICY_PICKER_LIMIT)
        .map((level) => ({
          levelIdentityId: level.levelIdentityId,
          ordinal: level.ordinal,
          code: level.code,
          title: level.title,
        }));
      const dimensionValues = snapshot.values
        .filter((value) => value.isActive)
        .slice(0, POLICY_PICKER_LIMIT)
        .map((value) => ({
          valueId: value.valueId,
          levelIdentityId: value.levelIdentityId,
          code: value.code,
          title: value.title,
        }));
      const postingAccountCount = snapshot.accounts.filter(
        (account) => account.isPosting && account.isActive
      ).length;
      const activeValueCount = snapshot.values.filter((value) => value.isActive).length;
      return {
        available: true,
        chartVersionId: snapshot.chartVersionId,
        chartVersionNumber: snapshot.chartVersionNumber,
        dimensionVersionId: snapshot.dimensionVersionId,
        baseCurrencyCode,
        counts: {
          accounts: snapshot.accounts.length,
          levels: snapshot.levels.length,
          values: snapshot.values.length,
          rules: snapshot.rules.length,
        },
        postingAccounts,
        dimensionLevels,
        dimensionValues,
        truncated:
          postingAccountCount > postingAccounts.length ||
          snapshot.levels.length > dimensionLevels.length ||
          activeValueCount > dimensionValues.length,
      };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      return {
        available: false,
        code: typeof code === 'string' ? code : 'POLICY_REFERENCE_UNAVAILABLE',
        message:
          error instanceof Error
            ? error.message
            : 'The published reference snapshot could not be read.',
      };
    }
  }

  /**
   * THE POSTING BACKLOG (`§8.1`: "Posting Intent pending count, oldest pending age").
   *
   * TWO AGGREGATES OVER `finance_db`, not a second implementation of the intent lifecycle: these
   * are the same numbers `FinancialPostingIntentService.reconcile` reports, and the reason this
   * is not that call is that its module is deliberately not composed into this request path
   * (`financial-posting-intent.module.ts`). If it is ever composed here, this collapses into a
   * delegation; until then it stays two queries rather than a duplicated decision.
   */
  private async readPostingIntents(tenantId: string): Promise<{
    pending: number;
    posted: number;
    failed: number;
    oldestPendingAt: string | null;
  }> {
    const grouped = await this.prisma.financialAccountingPostingIntent.groupBy({
      by: ['status'],
      where: { tenantId },
      _count: { _all: true },
    });
    const oldest = await this.prisma.financialAccountingPostingIntent.findFirst({
      where: { tenantId, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    const countOf = (status: 'PENDING' | 'POSTED' | 'FAILED'): number =>
      grouped.find((row) => row.status === status)?._count._all ?? 0;
    return {
      pending: countOf('PENDING'),
      posted: countOf('POSTED'),
      failed: countOf('FAILED'),
      oldestPendingAt: oldest?.createdAt.toISOString() ?? null,
    };
  }
}
