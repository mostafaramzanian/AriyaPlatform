import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import type {
  FinancialAccountingRuleConfiguration,
  FinancialEventAccountMapping,
  FinancialEventAccountMappingDimension,
  FinancialEventAccountMappingLine,
  FinancialConfigurationVersion,
  FinancialDimensionConfiguration,
  FinancialDimensionLevel,
  FinancialEntityCurrency,
  FinancialEntitySettings,
  FinancialFiscalCalendarConfiguration,
  Prisma,
} from '../../../generated/financial-client';
// VALUES, not types: the refusal codes and the lifecycle table are the domain's own statements, and a
// write predicate derived from the table cannot drift from the lifecycle the service enforces.
import { FINANCIAL_CONFIGURATION_TRANSITIONS, FINANCIAL_SETTINGS_ERROR } from './settings';
import type {
  FinancialConfigurationScope,
  FinancialConfigurationStatus,
  FinancialEntitySettingsPayload,
  FinancialFiscalCalendarPayload,
} from './settings';
import type { AccountingRulesPayload, AccountingRulesWindow } from './accounting-rules';

/**
 * FS-1 — FINANCIAL SETTINGS: the ONLY writer of the configuration tables.
 *
 * ONE REPOSITORY, NO EXTERNAL CALLER. It is provided and NOT exported from `FinancialModule`,
 * so nothing outside this bounded context can read or write
 * `finance_db."FinancialConfigurationVersion"` — the rule `CheckRequestRepository` states for
 * the request aggregate.
 *
 * EVERY METHOD TAKES `tenantId` FIRST AND PUTS IT IN EVERY `where`. That is not decoration: the
 * child relations are COMPOSITE `(tenant_id, parent_id)` keys, so a write naming a foreign
 * tenant's version cannot match a row at all. A cross-tenant `:id` therefore resolves to "not
 * found" rather than to another tenant's configuration — the answer the check-request surface
 * gives for the same reason (a probe cannot distinguish "exists elsewhere" from "does not
 * exist").
 *
 * THE TRANSACTION BOUNDARIES ARE THE DESIGN, and there are exactly two:
 *   1. CREATE — `MAX(version_number) + 1` and the insert must be one atomic act, or two
 *      concurrent creators both compute the same number and one fails on the unique key
 *      `(tenant_id, scope, version_number, book_legal_entity_id, book_framework)`. The constraint is what
 *      makes that failure loud. ADR-0007 `§P§17-A` renamed it — `…_versionNumber_book_key`, with
 *      `NULLS NOT DISTINCT` — because the number is now per BOOK; the `CONSTRAINTS` table below carries
 *      the new name and the new column set, and nothing else in this file had to change.
 *   2. PUBLISH — closing the incumbent (`effective_to` + `superseded_by_id`) and flipping the
 *      successor to PUBLISHED must commit together, in THAT order, or the partial unique index
 *      `FinancialConfigurationVersion_in_force_key` refuses the second half. The database
 *      states the invariant; this file implements the only order that satisfies it.
 * A status stamp on a single row needs no transaction, and pretending otherwise would hide
 * that it does not.
 *
 * AND THE PUBLISH TRANSACTION NOW CARRIES A CALLER-SUPPLIED GATE (FS-2A / C4, §4.4.2). FS-1 still
 * owns the transaction — the close-then-flip order, the tenant predicate, the audit event — and a
 * scope that needs to re-assert its own rule at publication time contributes a function that runs
 * as the transaction's FIRST statement and throws to refuse. FS-1's two scopes pass none, so their
 * behaviour is unchanged; the chart passes the §5.8 pin-and-structure gate. The alternative the
 * plan refuses in as many words is a second publication path, and a gate is what makes one path
 * enough.
 */

/** A version with its typed payload loaded. */
export type FinancialConfigurationVersionWithPayload = FinancialConfigurationVersion & {
  entitySettings: (FinancialEntitySettings & { currencies: FinancialEntityCurrency[] }) | null;
  fiscalCalendar: FinancialFiscalCalendarConfiguration | null;
  /**
   * FS-2B — the `ANALYTICAL_DIMENSIONS` payload of a dimension version (decision D3).
   *
   * AN ARRAY, because the relation is carried by the child's 3-column scope key (one payload per version, but the
   * FK does not say "at most one" in the direction Prisma reads it) — so the view takes `[0]` and treats an empty
   * array as "no payload", exactly as the chart payload's relation works.
   */
  dimensionPayloads: (FinancialDimensionConfiguration & {
    levels: FinancialDimensionLevel[];
  })[];
  accountingRulePayloads: (FinancialAccountingRuleConfiguration & {
    mappings: (FinancialEventAccountMapping & {
      lines: (FinancialEventAccountMappingLine & {
        dimensions: FinancialEventAccountMappingDimension[];
      })[];
    })[];
  })[];
};

/**
 * The include clause that loads whichever payload the scope owns.
 *
 * FS-2B ADDS ONE ARM and changes nothing else: the dimension payload travels with its LADDER, ordered by ordinal,
 * so `GET /financial/settings/versions/:id` can answer "what does this dimension version say" without a second
 * round trip — and without this module having to reach the dimension repository, which it does not hold.
 */
export type FinancialConfigurationBookScope =
  | { readonly bookLegalEntityId: string; readonly bookFramework: string }
  | { readonly bookLegalEntityId: null; readonly bookFramework: null };

export const TENANT_CONFIGURATION_BOOK_SCOPE = {
  bookLegalEntityId: null,
  bookFramework: null,
} as const;

const VERSION_WITH_PAYLOAD = {
  entitySettings: { include: { currencies: { orderBy: { code: 'asc' } } } },
  fiscalCalendar: true,
  dimensionPayloads: { include: { levels: { orderBy: { ordinal: 'asc' } } } },
  // FL-015 — the `ACCOUNTING_RULES` payload with its full mapping tree, in a stable order so a digest
  // and a restart comparison read the same bytes.
  accountingRulePayloads: {
    include: {
      mappings: {
        orderBy: [
          { sourceContext: 'asc' },
          { sourceType: 'asc' },
          { sourceState: 'asc' },
          { effectiveFrom: 'asc' },
        ] as Prisma.FinancialEventAccountMappingOrderByWithRelationInput[],
        include: {
          lines: {
            orderBy: { ordinal: 'asc' },
            include: { dimensions: { orderBy: { levelIdentityId: 'asc' } } },
          },
        },
      },
    },
  },
} as const;

/** The lifecycle stamps one transition writes. */
export interface FinancialConfigurationStamps {
  validatedAt?: Date;
  validatedByUserId?: string | null;
  /**
   * `§P§17-E` — the approval surface. `stampTransition` writes them together and the write is
   * guarded twice: the service refuses a self-approval readably, and
   * `FinancialConfigurationVersion_approved_four_eyes_check` refuses it at the row.
   */
  approvedAt?: Date;
  approvedByUserId?: string | null;
  publishedAt?: Date;
  publishedByUserId?: string | null;
  archivedAt?: Date;
  archivedByUserId?: string | null;
}

/**
 * FS-2A / C4 — §4.4.2's scope gate, run INSIDE the publish transaction.
 *
 * THE SIGNATURE IS THE CONTRACT, and every part of it is deliberate:
 *
 *   * It takes the TRANSACTION CLIENT, not a repository and not a service. Whatever the gate
 *     reads, it reads from the same transaction the publish writes through, so the state it
 *     judged is the state the publish commits against — which is the whole difference between
 *     §4.4.2's "re-asserted inside the publish transaction" and a check that ran a moment
 *     earlier in another connection.
 *   * It is a `Promise<void>` that THROWS to refuse. There is no return value to ignore, no
 *     boolean a caller might invert, and no report a caller might forget to read: refusal is
 *     the exception, and an exception inside `$transaction` is a rollback.
 *   * It is OPTIONAL on `publish`, and `undefined` for every scope that has no gate. FS-1's
 *     two scopes pass nothing, so their transaction is byte-for-byte what it was; FS-2's
 *     `CHART_OF_ACCOUNTS` passes its pin-and-structure gate. That is how one lifecycle serves
 *     two scopes without either one owning the other.
 *
 * WHY FS-1 OWNS THE TRANSACTION AND THE SCOPE ONLY SUPPLIES THE GATE: a scope that opened its
 * own transaction would be a second publication path (§5.8 forbids one), and it would have to
 * re-implement the close-then-flip order the `in_force` partial index demands. The gate is the
 * smallest thing a scope can contribute to somebody else's transaction: a function that either
 * returns or throws.
 */
export type FinancialConfigurationPublishGate = (tx: Prisma.TransactionClient) => Promise<void>;

@Injectable()
export class FinancialSettingsRepository {
  constructor(private readonly prisma: FinancialPrismaService) {}

  /**
   * Runs one mutating transaction and answers a refused write in the domain's own words.
   *
   * WHY EVERY MUTATION GOES THROUGH HERE. Two properties are wanted of all of them, and stating them
   * once is what keeps them true of all of them: the work is ONE transaction, and a failure that the
   * database attributes to a declared conflict is a typed `409`/`404` rather than an unmapped driver
   * error. `translateSettingsWriteError` rethrows anything it cannot attribute, so an unexpected
   * failure stays visible with its constraint name intact — the property that makes this safe.
   *
   * `scopeOf` IS A THUNK ON PURPOSE: the scope a refusal names is the ROW's scope, which is only known
   * once the row is locked inside the transaction. A refusal that could not be attributed to a scope
   * (a create that failed before any row existed) passes the literal scope it was creating.
   */
  private async guardedWrite<T>(
    run: (tx: Prisma.TransactionClient) => Promise<T>,
    context: { operation: WriteOperation; scopeOf: () => string; versionId: string | null }
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(run);
    } catch (error) {
      return translateSettingsWriteError(error, {
        operation: context.operation,
        scope: context.scopeOf(),
        versionId: context.versionId,
      });
    }
  }

  /**
   * The `CREATE` arm of `guardedWrite`, stated once so both create paths read the same.
   *
   * `versionId` IS `null` HERE, and that is the honest answer rather than a placeholder: a create does
   * not address a version that exists, so a failure it cannot attribute to a declared unique index is
   * rethrown instead of being answered as a `404` about a row nobody named.
   */
  private async createWrite<T>(
    scope: FinancialConfigurationScope,
    run: (tx: Prisma.TransactionClient) => Promise<T>
  ): Promise<T> {
    return this.guardedWrite(run, {
      operation: 'create',
      scopeOf: () => scope,
      versionId: null,
    });
  }

  /** Every version of the tenant, newest first within each scope. */
  async listVersions(
    tenantId: string,
    filter: { scope?: FinancialConfigurationScope; status?: FinancialConfigurationStatus } = {},
    bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
  ): Promise<FinancialConfigurationVersionWithPayload[]> {
    return this.prisma.financialConfigurationVersion.findMany({
      where: {
        tenantId,
        ...bookScope,
        ...(filter.scope ? { scope: filter.scope } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      include: VERSION_WITH_PAYLOAD,
      orderBy: [{ scope: 'asc' }, { versionNumber: 'desc' }],
    });
  }

  /** One version of THIS tenant, or `null`. The `tenantId` predicate is the isolation. */
  async findVersion(
    tenantId: string,
    id: string,
    bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
  ): Promise<FinancialConfigurationVersionWithPayload | null> {
    return this.prisma.financialConfigurationVersion.findFirst({
      where: { tenantId, id, ...bookScope },
      include: VERSION_WITH_PAYLOAD,
    });
  }

  /**
   * The version governing a DAY for a scope: PUBLISHED with an open end.
   *
   * `effectiveTo` is EXCLUSIVE — the first day the SUCCESSOR governs — so the predicate is
   * `effective_from <= day AND (effective_to IS NULL OR effective_to > day)`. The partial
   * unique index guarantees at most one such row per `(tenant, scope)`, which is why this is a
   * `findFirst` and not a "newest wins" sort: there is nothing to sort.
   */
  async findInForce(
    tenantId: string,
    scope: FinancialConfigurationScope,
    day: Date,
    bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
  ): Promise<FinancialConfigurationVersionWithPayload | null> {
    return this.prisma.financialConfigurationVersion.findFirst({
      where: {
        tenantId,
        scope,
        ...bookScope,
        status: 'PUBLISHED',
        effectiveFrom: { lte: day },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }],
      },
      include: VERSION_WITH_PAYLOAD,
    });
  }

  /** The ONE open draft of a scope, if any — the service refuses a second. */
  async findDraft(
    tenantId: string,
    scope: FinancialConfigurationScope,
    bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
  ): Promise<FinancialConfigurationVersion | null> {
    return this.prisma.financialConfigurationVersion.findFirst({
      where: { tenantId, scope, status: 'DRAFT', ...bookScope },
      orderBy: { versionNumber: 'desc' },
    });
  }

  /**
   * The PUBLISHED version with an open end — the one currently in force, whatever day it
   * started, or `null` when nothing is in force yet.
   *
   * `findInForce` answers "what governs THIS day"; this answers "what would a successor
   * replace", which is the question the publish act asks before it dates the closure. The two
   * are deliberately separate: a version effective from next month is in force on no day yet,
   * but it is still the row a later publish would have to close.
   */
  async findOpenPublished(
    tenantId: string,
    scope: FinancialConfigurationScope,
    bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
  ): Promise<FinancialConfigurationVersion | null> {
    return this.prisma.financialConfigurationVersion.findFirst({
      where: { tenantId, scope, status: 'PUBLISHED', effectiveTo: null, ...bookScope },
    });
  }

  /**
   * Creates an `ENTITY_SETTINGS` draft version and its payload in ONE transaction.
   *
   * The payload is created NESTED inside the version insert, so a version can never exist
   * without the payload its `scope` promises — the pairing the database cannot express is at
   * least guaranteed by its only writer.
   */
  async createEntitySettingsVersion(
    tenantId: string,
    createdByUserId: string | null,
    payload: FinancialEntitySettingsPayload,
    notes: string | null
  ): Promise<FinancialConfigurationVersionWithPayload> {
    return this.createWrite('ENTITY_SETTINGS', async (tx) => {
      const versionNumber = await nextVersionNumber(tx, tenantId, 'ENTITY_SETTINGS');
      const version = await tx.financialConfigurationVersion.create({
        data: {
          tenantId,
          scope: 'ENTITY_SETTINGS',
          versionNumber,
          status: 'DRAFT',
          notes,
          createdByUserId,
        },
      });

      // The payload is written as TOP-LEVEL rows, not as a nested `create`: `tenantId` is part
      // of the composite `(tenant_id, version_id)` foreign key, and Prisma excludes relation
      // scalar fields from the nested-create input types. Writing the child separately states the
      // same pair explicitly, and the transaction is what keeps the two halves together.
      const settings = await tx.financialEntitySettings.create({
        data: {
          tenantId,
          versionId: version.id,
          legalName: payload.legalName,
          baseCurrency: payload.baseCurrency,
          displayCurrency: payload.displayCurrency,
          currencyDisplayPolicy: payload.currencyDisplayPolicy,
          decimalPrecision: payload.decimalPrecision,
          numberFormat: payload.numberFormat,
          calendarSystem: payload.calendarSystem,
          exchangeRateEntryMode: payload.exchangeRateEntryMode,
          activeBranchName: payload.activeBranchName,
        },
      });

      await tx.financialEntityCurrency.createMany({
        data: payload.currencies.map((row) => ({
          tenantId,
          entitySettingsId: settings.id,
          code: row.code,
          label: row.label,
          isBase: row.isBase,
        })),
      });

      return tx.financialConfigurationVersion.findFirstOrThrow({
        where: { tenantId, id: version.id },
        include: VERSION_WITH_PAYLOAD,
      });
    });
  }

  /**
   * FL-015 — creates an `ACCOUNTING_RULES` draft (Tenant or Book) with its whole mapping tree in ONE
   * transaction. The Book pair arrives already resolved by Accounting; this method never derives it.
   */
  async createAccountingRulesVersion(
    tenantId: string,
    createdByUserId: string | null,
    bookScope: FinancialConfigurationBookScope,
    payload: AccountingRulesPayload,
    window: AccountingRulesWindow,
    notes: string | null
  ): Promise<FinancialConfigurationVersionWithPayload> {
    return this.createWrite('ACCOUNTING_RULES', async (tx) => {
      const versionNumber = await nextVersionNumber(tx, tenantId, 'ACCOUNTING_RULES', bookScope);
      const version = await tx.financialConfigurationVersion.create({
        data: {
          tenantId,
          scope: 'ACCOUNTING_RULES',
          versionNumber,
          status: 'DRAFT',
          notes,
          createdByUserId,
          ...bookScope,
          effectiveTo: window.effectiveTo,
          returnToTenantFrom: window.returnToTenantFrom,
        },
      });
      await writeAccountingRulesPayload(tx, tenantId, version.id, payload);
      return tx.financialConfigurationVersion.findFirstOrThrow({
        where: { tenantId, id: version.id },
        include: VERSION_WITH_PAYLOAD,
      });
    });
  }

  /** FL-015 — full replacement of an `ACCOUNTING_RULES` DRAFT payload, under the version lock. */
  async replaceAccountingRulesPayload(
    tenantId: string,
    versionId: string,
    bookScope: FinancialConfigurationBookScope,
    payload: AccountingRulesPayload,
    window: AccountingRulesWindow,
    notes: string | null
  ): Promise<FinancialConfigurationVersionWithPayload | null> {
    let scope = '';
    return this.guardedWrite(
      async (tx) => {
        const held = await lockVersion(tx, tenantId, versionId, bookScope);
        if (held === undefined) return null;
        scope = held.scope;
        if (held.status !== 'DRAFT') throw notEditableVersion(held.status);
        if (held.scope !== 'ACCOUNTING_RULES') return null;

        await tx.financialAccountingRuleConfiguration.deleteMany({
          where: { tenantId, versionId },
        });
        await writeAccountingRulesPayload(tx, tenantId, versionId, payload);
        const annotated = await tx.financialConfigurationVersion.updateMany({
          where: { tenantId, id: versionId, status: 'DRAFT' },
          data: {
            notes,
            effectiveTo: window.effectiveTo,
            returnToTenantFrom: window.returnToTenantFrom,
          },
        });
        if (annotated.count !== 1) return null;
        return tx.financialConfigurationVersion.findFirstOrThrow({
          where: { tenantId, id: versionId },
          include: VERSION_WITH_PAYLOAD,
        });
      },
      { operation: 'replace', scopeOf: () => scope, versionId }
    );
  }

  /** FL-015 — every `ACCOUNTING_RULES` version of one exact scope (Tenant or one Book), newest first. */
  async listAccountingRuleVersions(
    tenantId: string,
    bookScope: FinancialConfigurationBookScope
  ): Promise<FinancialConfigurationVersionWithPayload[]> {
    return this.prisma.financialConfigurationVersion.findMany({
      where: { tenantId, scope: 'ACCOUNTING_RULES', ...bookScope },
      include: VERSION_WITH_PAYLOAD,
      orderBy: { versionNumber: 'desc' },
    });
  }

  /** Creates a `FISCAL_CALENDAR` draft version and its payload in ONE transaction. */
  async createFiscalCalendarVersion(
    tenantId: string,
    createdByUserId: string | null,
    payload: FinancialFiscalCalendarPayload,
    notes: string | null
  ): Promise<FinancialConfigurationVersionWithPayload> {
    return this.createWrite('FISCAL_CALENDAR', async (tx) => {
      const versionNumber = await nextVersionNumber(tx, tenantId, 'FISCAL_CALENDAR');
      const version = await tx.financialConfigurationVersion.create({
        data: {
          tenantId,
          scope: 'FISCAL_CALENDAR',
          versionNumber,
          status: 'DRAFT',
          notes,
          createdByUserId,
        },
      });

      await tx.financialFiscalCalendarConfiguration.create({
        data: { tenantId, versionId: version.id, ...payload },
      });

      return tx.financialConfigurationVersion.findFirstOrThrow({
        where: { tenantId, id: version.id },
        include: VERSION_WITH_PAYLOAD,
      });
    });
  }

  /**
   * Replaces an `ENTITY_SETTINGS` draft payload — a FULL replacement, in one transaction.
   *
   * The currency rows are DELETED and re-created rather than diffed: the list is a set the
   * owner states in full, and a merge would leave a stale row behind whenever a currency was
   * removed. `deleteMany` is tenant-scoped, so a foreign settings id matches nothing.
   *
   * Returns `null` when the draft has no payload row, which the service reports as a missing
   * version: the only way to reach it is a corrupted row, and a silent create would hide that.
   */
  async replaceEntitySettingsPayload(
    tenantId: string,
    versionId: string,
    payload: FinancialEntitySettingsPayload,
    notes: string | null
  ): Promise<FinancialConfigurationVersionWithPayload | null> {
    let scope = '';
    return this.guardedWrite(
      async (tx) => {
        /**
         * F-001 — THE LOCK AND THE STATE RE-READ COME FIRST. Nothing is written until the version is
         * known to be a DRAFT at the moment the database performs the write, and the row is held until
         * this transaction ends, so a concurrent transition has to WAIT rather than commit beside it.
         */
        const held = await lockVersion(tx, tenantId, versionId);
        if (held === undefined) return null;
        scope = held.scope;
        if (held.status !== 'DRAFT') throw notEditableVersion(held.status);

        const existing = await tx.financialEntitySettings.findFirst({
          where: { tenantId, versionId },
        });
        if (!existing) return null;

        /**
         * THE CLAIM, AND IT NAMES THE STATE. The metadata write is the FIRST statement that changes a
         * payload row, and its predicate carries the version relation's status, so the guarantee lives
         * in the statement that writes rather than only in the lock around it. A zero count can now mean
         * only one thing — the payload row is gone — because the lock removed the other cause.
         */
        const claimed = await tx.financialEntitySettings.updateMany({
          where: { tenantId, versionId, version: { is: { status: 'DRAFT' } } },
          data: {
            legalName: payload.legalName,
            baseCurrency: payload.baseCurrency,
            displayCurrency: payload.displayCurrency,
            currencyDisplayPolicy: payload.currencyDisplayPolicy,
            decimalPrecision: payload.decimalPrecision,
            numberFormat: payload.numberFormat,
            calendarSystem: payload.calendarSystem,
            exchangeRateEntryMode: payload.exchangeRateEntryMode,
            activeBranchName: payload.activeBranchName,
          },
        });
        if (claimed.count !== 1) return null;

        await tx.financialEntityCurrency.deleteMany({
          where: { tenantId, entitySettingsId: existing.id },
        });
        await tx.financialEntityCurrency.createMany({
          data: payload.currencies.map((row) => ({
            tenantId,
            entitySettingsId: existing.id,
            code: row.code,
            label: row.label,
            isBase: row.isBase,
          })),
        });

        // The version's own note, written under the same state predicate as everything else here.
        const annotated = await tx.financialConfigurationVersion.updateMany({
          where: { tenantId, id: versionId, status: 'DRAFT' },
          data: { notes },
        });
        if (annotated.count !== 1) return null;

        return tx.financialConfigurationVersion.findFirstOrThrow({
          where: { tenantId, id: versionId },
          include: VERSION_WITH_PAYLOAD,
        });
      },
      { operation: 'replace', scopeOf: () => scope, versionId }
    );
  }

  /** Replaces a `FISCAL_CALENDAR` draft payload. One row, one update, one transaction. */
  async replaceFiscalCalendarPayload(
    tenantId: string,
    versionId: string,
    payload: FinancialFiscalCalendarPayload,
    notes: string | null
  ): Promise<FinancialConfigurationVersionWithPayload | null> {
    let scope = '';
    return this.guardedWrite(
      async (tx) => {
        // F-001 — the same lock-then-judge opening the entity payload uses: one rule, stated once per
        // write path rather than once per service method.
        const held = await lockVersion(tx, tenantId, versionId);
        if (held === undefined) return null;
        scope = held.scope;
        if (held.status !== 'DRAFT') throw notEditableVersion(held.status);

        const existing = await tx.financialFiscalCalendarConfiguration.findFirst({
          where: { tenantId, versionId },
        });
        if (!existing) return null;

        // The claim, state-conditioned: the payload write names the version's status.
        const claimed = await tx.financialFiscalCalendarConfiguration.updateMany({
          where: { tenantId, versionId, version: { is: { status: 'DRAFT' } } },
          data: { ...payload },
        });
        if (claimed.count !== 1) return null;

        const annotated = await tx.financialConfigurationVersion.updateMany({
          where: { tenantId, id: versionId, status: 'DRAFT' },
          data: { notes },
        });
        if (annotated.count !== 1) return null;

        return tx.financialConfigurationVersion.findFirstOrThrow({
          where: { tenantId, id: versionId },
          include: VERSION_WITH_PAYLOAD,
        });
      },
      { operation: 'replace', scopeOf: () => scope, versionId }
    );
  }

  /**
   * Writes one lifecycle stamp: VALIDATED, APPROVED or ARCHIVED.
   *
   * The `where` is the compound `tenantId_id` key, not the bare `id`: a version id from another
   * tenant must not be updatable by a caller that guessed it, even though the service already
   * resolved the row tenant-scoped. Two bounds, one contract.
   */
  async stampTransition(
    tenantId: string,
    versionId: string,
    status: FinancialConfigurationStatus,
    stamps: FinancialConfigurationStamps,
    bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
  ): Promise<FinancialConfigurationVersionWithPayload> {
    let scope = '';
    return this.guardedWrite(
      async (tx) => {
        /**
         * F-003 — THE FROM-STATE IS ENFORCED BY THE STATEMENT, NOT BY THE CALLER'S READ. The service
         * still refuses an illegal transition before it gets here (that is where a human reads the
         * reason); this refuses it again at the write, which is where the answer stops being a race. The
         * held row also SERIALISES two transitions of one version, so `DRAFT -> ARCHIVED -> VALIDATED`
         * cannot be produced by two requests that each looked legal on their own.
         */
        const held = await lockVersion(tx, tenantId, versionId, bookScope);
        if (held === undefined) throw versionNotFound(versionId);
        scope = held.scope;

        const from = sourcesFor(status);
        if (!from.includes(held.status)) {
          throw notEditableVersion(held.status);
        }

        const stamped = await tx.financialConfigurationVersion.updateMany({
          where: { tenantId, id: versionId, status: { in: from } },
          data: { status, ...stamps },
        });
        // A zero count here can only be "the row is gone": the lock removed the status as a cause.
        if (stamped.count !== 1) throw versionNotFound(versionId);

        return tx.financialConfigurationVersion.findFirstOrThrow({
          where: { tenantId, id: versionId },
          include: VERSION_WITH_PAYLOAD,
        });
      },
      { operation: 'replace', scopeOf: () => scope, versionId }
    );
  }

  /**
   * PUBLISHES a version: closes the incumbent, THEN puts the successor in force — one
   * transaction, in that order.
   *
   * THE ORDER IS THE INVARIANT. `FinancialConfigurationVersion_in_force_key` is a partial
   * unique index on `(tenant_id, scope) WHERE status = 'PUBLISHED' AND effective_to IS NULL`,
   * so flipping the successor first would leave two in-force rows for an instant and the
   * database would refuse the statement — which is what makes "a supersession is one
   * indivisible act" true rather than merely documented.
   *
   * The incumbent's `effectiveTo` is set to the SUCCESSOR'S `effectiveFrom` because that column
   * is EXCLUSIVE: the first day the successor governs is the incumbent's first day of
   * non-governance. `supersededById` records the replacement explicitly, so "what replaced
   * what" never has to be inferred from two date comparisons.
   *
   * FS-2A / C4 ADDS ONE STATEMENT TO THIS TRANSACTION AND NOTHING ELSE: the caller's scope GATE
   * (§4.4.2), which runs FIRST — before the target is read, before the incumbent is closed, before
   * anything is written. Three facts explain that placement, and each one removes a different
   * failure:
   *
   *   1. INSIDE, NOT BEFORE. A gate evaluated before `$transaction` would decide about a state no
   *      transaction has locked: between the check and the commit the pinned dimension version can
   *      be archived and the payload can be re-written, and the publish would then commit against a
   *      structure it never re-checked. `test/financial-chart-lifecycle.e2e-spec.ts` measures the
   *      difference against a real database.
   *   2. FIRST, NOT AFTER THE INCUMBENT IS CLOSED. §4.4.2 and §5.8 put the pin re-assertion
   *      "before the incumbent is closed". With the gate as statement one, a refused publish has
   *      executed nothing but the gate's own read — the incumbent's `effectiveTo` window is not
   *      merely rolled back, it is never opened, which is what makes a refused publish leave no gap
   *      for a reader of "what is in force today".
   *   3. THROWING IS THE ONLY REFUSAL CHANNEL. The gate throws, `$transaction` rolls back, and the
   *      caller receives the domain refusal. There is no partial state to reconcile and no
   *      "published but invalid" outcome this code could produce.
   */
  async publish(
    tenantId: string,
    versionId: string,
    effectiveFrom: Date,
    publishedByUserId: string | null,
    publishedAt: Date,
    gate?: FinancialConfigurationPublishGate,
    bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
  ): Promise<FinancialConfigurationVersionWithPayload | null> {
    let scope = '';
    return this.guardedWrite(
      async (tx) => {
        // §4.4.2 — the scope gate is this transaction's FIRST statement, on purpose. See the doc
        // above: it is what makes a refusal leave the incumbent's window unopened rather than undone.
        if (gate) await gate(tx);

        /**
         * F-003 — THE TARGET IS LOCKED AND ITS FROM-STATE IS ENFORCED HERE. `findFirst` told us the row
         * existed, not that it may be published: a version archived between the service's read and this
         * transaction would otherwise be published from ARCHIVED, which the lifecycle does not allow and
         * the in-force index would notice only in the cases where somebody else is already in force.
         */
        const target = await lockVersion(tx, tenantId, versionId, bookScope);
        if (target === undefined) return null;
        scope = target.scope;

        const publishable = sourcesFor('PUBLISHED');
        if (!publishable.includes(target.status)) {
          throw notEditableVersion(target.status);
        }

        if (bookScope.bookLegalEntityId !== null) {
          /**
           * FL-015 — A BOUNDED BOOK OVERRIDE HAS NO "IN FORCE" INDEX TO PROTECT IT: `effective_to` is never
           * NULL, so `…_in_force_key` cannot see it. Two overlapping overrides would make the resolver's
           * answer ambiguous. A transaction-scoped advisory lock on the (tenant, scope, Book) key serialises
           * every Book publication of that key, and the overlap read below then runs against committed state.
           */
          await tx.$queryRaw`
            SELECT 1 AS held FROM (
              SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}|${target.scope}|${bookScope.bookLegalEntityId}|${bookScope.bookFramework}`}, 0))
            ) AS lock_taken
          `;
          const row = await tx.financialConfigurationVersion.findFirstOrThrow({
            where: { tenantId, id: target.id },
            select: { effectiveTo: true },
          });
          if (row.effectiveTo === null || row.effectiveTo.getTime() <= effectiveFrom.getTime()) {
            throw new ConflictException({
              statusCode: 409,
              code: FINANCIAL_SETTINGS_ERROR.EFFECTIVE_DATE,
              field: 'effectiveFrom',
              message: 'A Book override must start before its stated end date.',
            });
          }
          const overlapping = await tx.financialConfigurationVersion.count({
            where: {
              tenantId,
              scope: target.scope,
              ...bookScope,
              status: 'PUBLISHED',
              id: { not: target.id },
              effectiveFrom: { lt: row.effectiveTo },
              OR: [{ effectiveTo: null }, { effectiveTo: { gt: effectiveFrom } }],
            },
          });
          if (overlapping > 0) {
            throw new ConflictException({
              statusCode: 409,
              code: FINANCIAL_SETTINGS_ERROR.BOOK_OVERRIDE_OVERLAP,
              message:
                'Another published override of this Book already covers part of this window.',
            });
          }
        }

        const incumbent = await tx.financialConfigurationVersion.findFirst({
          where: {
            tenantId,
            scope: target.scope,
            ...bookScope,
            status: 'PUBLISHED',
            effectiveTo: null,
          },
        });

        if (incumbent && incumbent.id !== target.id) {
          await tx.financialConfigurationVersion.update({
            where: { tenantId_id: { tenantId, id: incumbent.id } },
            data: { effectiveTo: effectiveFrom, supersededById: target.id },
          });
        }

        const flipped = await tx.financialConfigurationVersion.updateMany({
          where: { tenantId, id: target.id, status: { in: publishable } },
          data: {
            status: 'PUBLISHED',
            effectiveFrom,
            publishedAt,
            publishedByUserId,
          },
        });
        if (flipped.count !== 1) throw versionNotFound(target.id);

        return tx.financialConfigurationVersion.findFirstOrThrow({
          where: { tenantId, id: target.id },
          include: VERSION_WITH_PAYLOAD,
        });
      },
      { operation: 'publish', scopeOf: () => scope, versionId }
    );
  }
}

/**
 * `MAX(version_number) + 1` for one `(tenant, scope)`, read inside the caller's transaction.
 *
 * WHY NOT A SEQUENCE: the number is per scope, not global — an `ENTITY_SETTINGS` v3 and a
 * `FISCAL_CALENDAR` v3 coexist and both are "version 3". A Postgres sequence cannot express
 * that, and a global counter would make the numbers look like gaps.
 */
async function nextVersionNumber(
  tx: Prisma.TransactionClient,
  tenantId: string,
  scope: FinancialConfigurationScope,
  bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
): Promise<number> {
  // Per (tenant, scope, BOOK) — the column set of `…_versionNumber_book_key`. A concurrent creator that
  // computes the same number fails on that key and is answered as a typed conflict.
  const aggregate = await tx.financialConfigurationVersion.aggregate({
    where: { tenantId, scope, ...bookScope },
    _max: { versionNumber: true },
  });
  return (aggregate._max.versionNumber ?? 0) + 1;
}

/**
 * FL-015 — writes one `ACCOUNTING_RULES` payload tree: config → mappings → lines → dimensions. Every row
 * carries `tenantId` so each composite FK proves the parent belongs to the same tenant; the dimension FK
 * additionally proves the value belongs to its level, and Migration F's trigger proves the register rule.
 */
async function writeAccountingRulesPayload(
  tx: Prisma.TransactionClient,
  tenantId: string,
  versionId: string,
  payload: AccountingRulesPayload
): Promise<void> {
  const config = await tx.financialAccountingRuleConfiguration.create({
    data: {
      tenantId,
      versionId,
      ruleContractVersion: payload.ruleContractVersion,
      chartVersionId: payload.chartVersionId,
    },
  });
  for (const mapping of payload.mappings) {
    const row = await tx.financialEventAccountMapping.create({
      data: {
        tenantId,
        ruleConfigurationId: config.id,
        sourceContext: mapping.sourceContext,
        sourceType: mapping.sourceType,
        sourceState: mapping.sourceState,
        journalId: mapping.journalId,
        ruleVersion: mapping.ruleVersion,
        amountSource: mapping.amountSource,
        effectiveFrom: mapping.effectiveFrom,
        effectiveTo: mapping.effectiveTo,
      },
    });
    for (const line of mapping.lines) {
      const created = await tx.financialEventAccountMappingLine.create({
        data: {
          tenantId,
          mappingId: row.id,
          role: line.role,
          accountIdentityId: line.accountIdentityId,
          ordinal: line.ordinal,
        },
      });
      if (line.dimensions.length > 0) {
        await tx.financialEventAccountMappingDimension.createMany({
          data: line.dimensions.map((dimension) => ({
            tenantId,
            lineId: created.id,
            levelIdentityId: dimension.levelIdentityId,
            valueId: dimension.valueId,
          })),
        });
      }
    }
  }
}

/* ------------------------------------------------------------------------------------------------
 * F-001 / F-003 — THE WRITE-BOUNDARY GUARD
 *
 * WHY THIS EXISTS AT ALL. The lifecycle rule "only a DRAFT may be written" was enforced in exactly one
 * place: `assertDraft` in the service, BEFORE the transaction opened. Between that read and the
 * statement that writes, another request can certify or publish the version — and with no `status` in
 * the writing statement itself, the write commits anyway. The rule has to be re-asserted by the
 * DBMS, at the moment and on the row the write happens to.
 *
 * THREE STATEMENTS, AND EACH ONE ANSWERS A QUESTION THE OTHERS CANNOT:
 *
 *   1. THE LOCK — `SELECT ... FOR UPDATE` on the version row. Prisma has no row-lock primitive, so this
 *      is the one raw statement in this file, and it is what makes two FS-1 writes to one version
 *      SERIALISE rather than race: the second waits. Every mutating path below takes it first,
 *      including `stampTransition`, so a transition and a payload replace cannot interleave.
 *   2. THE RE-READ UNDER THE LOCK — the `status` the guard judges is the COMMITTED one, not one read a
 *      moment earlier in another connection. `::text` keeps the enum out of the JS comparison; the
 *      `::uuid` cast is explicit because a bound parameter arrives as text.
 *   3. THE STATE-CONDITIONED WRITE — the write itself names `status`, so the guarantee is visible in
 *      the statement that performs the write rather than only in the transaction around it. A zero
 *      count is then NOT a status failure (the lock removed that cause) but a missing row.
 *
 * A REFUSAL THROWS rather than returning, so the transaction rolls back whole: no half-replaced
 * currency list, no stamp, and no audit event — the service records the event only after this method
 * returns, which is what makes "a refused write leaves no trail" true by construction.
 * ---------------------------------------------------------------------------------------------- */

/**
 * The `409` a write receives when the version it addresses is not a DRAFT.
 *
 * ONE DEFINITION, TWO CALLERS, AND THE BODY IS UNCHANGED: this is the same object the service's
 * `assertDraft` has always thrown — same code, same `status` detail, same sentence — because the
 * refusal a caller reads must not depend on WHICH layer noticed the state. The service still refuses
 * first (that is where a human gets the readable answer); this file refuses again at the write, which
 * is where the answer stops being a race.
 */
export function notEditableVersion(status: string): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.NOT_EDITABLE,
    status,
    message: 'Only a DRAFT version can be edited; a correction is a new version.',
  });
}

/**
 * The `404` for a version id that resolves to no row of this tenant — the same answer a foreign id and
 * an absent id share, which is the whole point: the error must not become the cross-tenant oracle the
 * isolation design exists to deny. Identical in shape to the service's `missingVersion`.
 */
export function versionNotFound(id: string): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND',
    id,
    message: 'That configuration version does not exist.',
  });
}

/**
 * Takes the version row's lock and reports the state it is in, both in ONE statement.
 *
 * `undefined` MEANS "NOT THIS TENANT'S, OR NOT THERE" — one answer for both causes, as everywhere else
 * in this file. The caller turns that into `null`, which the service reports as a 404.
 */
async function lockVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  versionId: string,
  bookScope: FinancialConfigurationBookScope = TENANT_CONFIGURATION_BOOK_SCOPE
): Promise<
  | { id: string; status: FinancialConfigurationStatus; scope: FinancialConfigurationScope }
  | undefined
> {
  // The Book pair is part of the lock's identity: a Tenant route can never lock a Book row and a
  // Book route can never lock another Book's (or the Tenant's) row. `IS NOT DISTINCT FROM` makes the
  // Tenant pair `(NULL, NULL)` a value, exactly as the `NULLS NOT DISTINCT` indexes treat it.
  const held = await tx.$queryRaw<Array<{ id: string; status: string; scope: string }>>`
    SELECT "id", "status"::text AS status, "scope"::text AS scope
      FROM "FinancialConfigurationVersion"
     WHERE "tenant_id" = ${tenantId}
       AND "id" = ${versionId}::uuid
       AND "book_legal_entity_id" IS NOT DISTINCT FROM ${bookScope.bookLegalEntityId}::uuid
       AND "book_framework" IS NOT DISTINCT FROM ${bookScope.bookFramework}::text
       FOR UPDATE
  `;
  const row = held[0];
  if (row === undefined) return undefined;
  /**
   * THE TWO CASTS ARE THE DATABASE TALKING, NOT A GUESS: `status` and `scope` are enum columns of
   * `FinancialConfigurationVersion`, selected as text precisely so the comparison in JavaScript is
   * against a string this code can read. The values can only be members of those enums.
   */
  return {
    id: row.id,
    status: row.status as FinancialConfigurationStatus,
    scope: row.scope as FinancialConfigurationScope,
  };
}

/**
 * The from-states the lifecycle permits for a given target status, DERIVED from the one transition
 * table the service also enforces.
 *
 * A literal list here would be a second copy of the lifecycle, and the second copy is the one that
 * drifts. `VALIDATED` comes back as `['DRAFT']`; `APPROVED` as `['VALIDATED']`; `ARCHIVED` as
 * `['DRAFT','VALIDATED','APPROVED','PUBLISHED']`; `PUBLISHED` as `['APPROVED']` — exactly what
 * `FINANCIAL_CONFIGURATION_TRANSITIONS` states, read rather than retyped.
 */
export function sourcesFor(status: FinancialConfigurationStatus): FinancialConfigurationStatus[] {
  const from = Object.keys(FINANCIAL_CONFIGURATION_TRANSITIONS) as FinancialConfigurationStatus[];
  return from.filter((source) => FINANCIAL_CONFIGURATION_TRANSITIONS[source].includes(status));
}

/* ------------------------------------------------------------------------------------------------
 * F-003 — CONSTRAINT VIOLATIONS, TRANSLATED BY NAME RATHER THAN BY HOPE
 *
 * FS-1 was the only financial family that mapped NOTHING: a race that reached one of the partial
 * unique indexes came back as an unmapped driver error — an HTTP 500 for a state the product has a
 * word for. The indexes below are the ones FS-1 can actually reach, and each already has a code in
 * `FINANCIAL_SETTINGS_ERROR`; nothing new is invented.
 *
 * THE FALLBACK IS THE DESIGN. An unrecognised violation is RETHROWN UNCHANGED, because relabelling it
 * would hide a failure nobody declared — the exact class of statement this project removes. Only a
 * failure whose cause IS a recognised conflict is translated.
 * ---------------------------------------------------------------------------------------------- */

/** What the driver said about a refusal: which columns, which constraint — as reported, never guessed. */
interface ConstraintViolation {
  code: string | null;
  columns: readonly string[] | null;
  constraint: string | null;
}

/**
 * Reads a Prisma error the way the engine reported it.
 *
 * TWO FORMS ARE PARSED, both of which this project's driver really produces (measured by the Stage 3
 * lab, §10.6/F5): the CONSTRAINT NAME, when Prisma quotes the index PostgreSQL refused — the only form
 * a HAND-WRITTEN partial index can yield — and the COLUMN SET, when it reports fields instead.
 */
function constraintViolationOf(error: unknown): ConstraintViolation {
  if (typeof error !== 'object' || error === null) {
    return { code: null, columns: null, constraint: null };
  }
  const candidate = error as {
    code?: unknown;
    meta?: { target?: unknown };
    message?: unknown;
  };
  const code = typeof candidate.code === 'string' ? candidate.code : null;
  const target = candidate.meta?.target;
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  const byFields = /fields: \(`?([^`)]+)`?\)/.exec(message);
  /**
   * A message that STATES FIELDS states no constraint name, so the two forms are mutually exclusive
   * rather than both applied: `"Unique constraint failed on the fields: (\`tenant_id\`,\`scope\`)"`
   * would otherwise yield the nonsense constraint name `"tenant_id"`.
   */
  const byConstraint =
    byFields === null ? /constraint(?:\s+\w+)*:\s*`([^`(]+)/.exec(message) : null;
  const columns = Array.isArray(target)
    ? target.map((value) => String(value))
    : byFields === null
      ? null
      : byFields[1].split(',').map((value) => value.replace(/[`'"]/g, '').trim());

  return {
    code,
    columns,
    constraint: byConstraint === null ? null : byConstraint[1],
  };
}

/** `FINANCIAL_SETTINGS_DRAFT_EXISTS` — the one-open-draft-per-(tenant, scope) rule, FS-1's own code. */
function draftExists(scope: string): never {
  throw new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS,
    scope,
    message:
      'This tenant already has an open draft of this configuration scope. One draft per scope is open at a time: continue editing it, or publish or archive it first.',
  });
}

/** `FINANCIAL_SETTINGS_IN_FORCE` — two versions of one scope cannot be in force at once. */
function alreadyInForce(scope: string): never {
  throw new ConflictException({
    statusCode: 409,
    code: FINANCIAL_SETTINGS_ERROR.IN_FORCE,
    scope,
    message:
      'Another version of this configuration scope is already in force; close it by publishing this version against it rather than beside it.',
  });
}

/** Which act a violation is attributed FOR — the context that disambiguates two indexes of one table. */
type WriteOperation = 'create' | 'publish' | 'replace';

/** One index FS-1 can reach, what it means, and the acts it can mean it for. */
interface ConstraintMeaning {
  constraint: string;
  columns: readonly string[];
  operations: readonly WriteOperation[];
  refuse: (scope: string) => never;
}

/**
 * THE TABLE. Every entry names an index that EXISTS — in `prisma/financial/schema.prisma` or in the
 * hand-written migration tail — and none is speculative.
 *
 * WHY `operations` IS PART OF AN ENTRY RATHER THAN DECORATION: `open_draft_key` and `in_force_key` are
 * BOTH partial indexes on `(tenant_id, scope)` of the SAME table. When the driver reports columns
 * without the index name, the column set alone is ambiguous — and an ambiguous violation must not be
 * attributed. The act being performed is the missing fact that resolves it: a CREATE can only be
 * refused by the open-draft key, a PUBLISH only by the in-force key. Name-based attribution needs no
 * such help and is applied for every act.
 */
const CONSTRAINTS: readonly ConstraintMeaning[] = [
  {
    constraint: 'FinancialConfigurationVersion_open_draft_key',
    /// ADR-0007 `§P§17-A` — FOUR columns, not two: the key was dropped and recreated book-aware with
    /// `NULLS NOT DISTINCT`, so the driver now reports `(tenant_id, scope, book_legal_entity_id,
    /// book_framework)`. The ACT still disambiguates it from `in_force_key`, which covers the SAME four
    /// columns and a different predicate, because during a CREATE the row being written is a DRAFT.
    columns: ['scope', 'tenant_id', 'book_legal_entity_id', 'book_framework'],
    operations: ['create'],
    refuse: draftExists,
  },
  {
    // Two creators computed the same next number. The loser is refused by the version key, and the
    // answer is the same one the open-draft rule gives: this scope already has a draft in the making.
    //
    // THE NAME AND THE COLUMNS BOTH CHANGED with `20261115120100`: the old
    // `…_tenantId_scope_versionNumber_key` was dropped and replaced by the book-aware
    // `…_versionNumber_book_key` over five columns. Keeping the old string here would have turned a
    // concurrent duplicate from this typed `409` into an unattributable `500` — the failure mode this
    // table exists to prevent, and the reason `schema.prisma` documents the rename next to the key.
    constraint: 'FinancialConfigurationVersion_versionNumber_book_key',
    columns: ['scope', 'tenant_id', 'version_number', 'book_legal_entity_id', 'book_framework'],
    operations: ['create'],
    refuse: draftExists,
  },
  {
    // One payload per version, so this can only be two racing creates of the SAME version.
    constraint: 'FinancialEntitySettings_tenantId_versionId_key',
    columns: ['tenant_id', 'version_id'],
    operations: ['create'],
    refuse: draftExists,
  },
  {
    constraint: 'FinancialFiscalCalendarConfiguration_tenantId_versionId_key',
    columns: ['tenant_id', 'version_id'],
    operations: ['create'],
    refuse: draftExists,
  },
  {
    // `(tenant_id, scope) WHERE status = 'PUBLISHED' AND effective_to IS NULL` — two publishes, each
    // having closed a different incumbent.
    /// ADR-0007 `§P§17-A` — the same four columns as `open_draft_key`, and the ACT is what separates
    /// them: this index can only fire during a PUBLISH. Book-aware now, like the draft key.
    constraint: 'FinancialConfigurationVersion_in_force_key',
    columns: ['scope', 'tenant_id', 'book_legal_entity_id', 'book_framework'],
    operations: ['publish'],
    refuse: alreadyInForce,
  },
];

/**
 * The foreign keys whose only failure mode is "the version, or the payload, is no longer there".
 *
 * A `P2003` on one of these IS the 404 answer, said in SQL: the row the write pointed at was removed
 * between the caller's read and the write. A `P2003` anywhere else is NOT translated.
 */
const VANISHED_FOREIGN_KEYS: readonly string[] = [
  'FinancialEntitySettings_tenantId_versionId_fkey',
  'FinancialEntityCurrency_tenantId_entitySettingsId_fkey',
  'FinancialFiscalCalendarConfiguration_tenantId_versionId_fkey',
];

/**
 * Turns a refused write into the typed answer a client branches on — or RETHROWS IT UNCHANGED.
 *
 * THREE ANSWERS, AND EACH ONE HAS A CAUSE THAT EARNS IT:
 *   * `P2002` on an index in the table above → the domain's own `409`;
 *   * `P2003` on a version/payload foreign key → the `404` a vanished row deserves;
 *   * `P2025` (the row a statement addressed is gone) → the same `404`.
 * Anything else keeps travelling as itself, driver message included — because an unattributable
 * failure is evidence, and evidence must not be rewritten into a plausible-looking business refusal.
 */
export function translateSettingsWriteError(
  error: unknown,
  context: { operation: WriteOperation; scope: string; versionId: string | null }
): never {
  const violation = constraintViolationOf(error);

  /**
   * A "row is gone" answer may only become a `404` when this write NAMED a version: a create that fails
   * this way is not attributable to a version that does not exist yet, so it travels as itself rather
   * than being dressed up as one.
   */
  if (context.versionId !== null) {
    if (violation.code === 'P2025') throw versionNotFound(context.versionId);
    if (
      violation.code === 'P2003' &&
      violation.constraint !== null &&
      VANISHED_FOREIGN_KEYS.includes(violation.constraint)
    ) {
      throw versionNotFound(context.versionId);
    }
  }

  if (violation.code === 'P2002') {
    const columns = violation.columns === null ? null : [...violation.columns].sort().join(',');
    for (const meaning of CONSTRAINTS) {
      const named = violation.constraint === meaning.constraint;
      const attributed =
        !named &&
        columns !== null &&
        columns === [...meaning.columns].sort().join(',') &&
        meaning.operations.includes(context.operation);
      if (named || attributed) meaning.refuse(context.scope);
    }
  }

  throw error;
}
