/**
 * WP-04 — THE FIRST GENUINE PRODUCER: `financial/CHECK_ISSUE/ISSUED`.
 *
 * WHAT THIS FILE IS. `G-3` established that no Financial operation could produce a balanced posting
 * request; this service is the one that now can, for the one registered event. On `ISSUE` (stage 6,
 * `ISSUANCE`, where `issuedCheckConfirmed` is written) it resolves every fact the neutral dispatch
 * port needs from the tenant's own PUBLISHED configuration — never a default, never a wire field —
 * and hands the derived request to `FinancialPostingIntentService`, which owns the durable intent
 * lifecycle (`10` §E.4).
 *
 * THE SOURCE→BOOK BINDING, AND WHY IT NEEDS NO NEW TABLE. A Book-scoped `ACCOUNTING_RULES` version
 * carries its Book axis (`book_legal_entity_id`, `book_framework`) on the version row itself
 * (`§P§17-A`, migration `20261115120100`). Publishing such a version against a Book IS the explicit,
 * auditable binding the directive asks for: the Book that posts a `CHECK_ISSUE` is the Book whose
 * published mapping covers the event on the business date. Resolution is therefore:
 *   * ZERO Book axes cover the event → `POLICY_POSTING_BOOK_UNRESOLVED` (REQUIRES_CONFIGURATION);
 *   * MORE THAN ONE Book axis covers it → the same refusal, because two Books claiming one event
 *     without a document-level discriminator is an ambiguous configuration, not a guess to arbitrate;
 *   * EXACTLY ONE → `bookRef = {legalEntityId, framework}` from the version axis, which Accounting's
 *     writer re-validates against `accounting_book` (tenant, legal entity, framework, ACTIVE) before
 *     it writes anything. A Book that disappeared since publication is a typed refusal, not a write.
 *
 * A TENANT-SCOPE MAPPING CANNOT POST. `journalId` is NULL on a Tenant mapping by rule (FL-015/
 * FL-019: a register belongs to one Book), and this file refuses `JOURNAL_UNRESOLVED` rather than
 * inventing a fallback register — the `journal-register-mapping` Book policy is the ratified future
 * answer, not a default here.
 *
 * THE SUPPORTED MAPPING SHAPE FOR THIS EVENT is exactly one DEBIT line and one CREDIT line carrying
 * the allocation amount. Anything wider (multi-line splits, rounding parties, tax lines) is a later
 * rule contract, and this file refuses it as `ACCOUNTS_UNRESOLVED` instead of silently dropping
 * configured lines — posting a subset of a published mapping is a mis-statement, not a subset.
 *
 * ORDERING IS THE CONTRACT, NOT A DETAIL. `prepare` runs BEFORE the stage transaction (read-only
 * derivation: a refusal aborts the issuance with a typed 409, so no document can reach `ISSUED`
 * unpostable-by-configuration). `register` runs INSIDE the same transaction as the status move
 * (`10` §E.4 step 1 — business state and posting intent commit or roll back together). `dispatch`
 * runs AFTER commit, and a failure there never fails the issuance: the intent is durable `PENDING`
 * and the source sweeper re-dispatches with the same key (`W1`/`W4`/`W5`/`W9` close those windows).
 */

import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import { FinancialPostingIntentService } from '../posting-intent/financial-posting-intent.service';
import type {
  FinancialPostingIntentRow,
  FinancialPostingIntentTx,
} from '../posting-intent/financial-posting-intent.repository';
import {
  FINANCIAL_POSTING_INTENT_ERROR,
  isFinancialPostingIntentError,
} from '../posting-intent/financial-posting-intent.errors';
import {
  deriveFinancialCheckIssueRequest,
  FINANCIAL_POSTING_SOURCE_EVENT,
  FINANCIAL_POSTING_SOURCE_REFUSAL,
} from '../policy/financial-posting-source.probe';
import type { FinancialPostingDispatchRequest } from '../../../bridges/financial-accounting-posting/financial-accounting-posting.port';
import type { FinancialPostingDimension } from '../../../bridges/financial-accounting-posting/financial-accounting-posting.port';
import { CHECK_REQUEST_STATUS } from './check-request-status';

/** The owner-ratified trigger (`D-03`): stage 6 records `issuedCheckConfirmed` → `ISSUED`. */
const ISSUE_TRIGGER = { ordinal: CHECK_REQUEST_STATUS.ISSUANCE, state: 'ISSUED' } as const;

/** A derivation that cannot produce a request is a typed 409 — never a silent default. */
function refuse(code: string, message: string, extra: Record<string, unknown> = {}): never {
  throw new ConflictException({ statusCode: 409, code, message, ...extra });
}

const asDay = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** What `prepare` resolved: the complete neutral request plus the version that produced it. */
export interface PreparedCheckIssuePosting {
  readonly request: FinancialPostingDispatchRequest;
  readonly ruleVersionId: string;
  readonly bookRef: { readonly legalEntityId: string; readonly framework: string };
}

@Injectable()
export class CheckIssuePostingService {
  private readonly logger = new Logger(CheckIssuePostingService.name);

  constructor(
    private readonly prisma: FinancialPrismaService,
    private readonly intents: FinancialPostingIntentService
  ) {}

  /**
   * E.4 STEP 0 — derive the complete request from the document plus PUBLISHED configuration.
   *
   * Runs BEFORE the stage transaction; any gap is a typed `ConflictException`, so the caller
   * (CheckRequestService.issue) aborts the transition and no unpostable `ISSUED` document exists.
   */
  async prepare(tenantId: string, checkRequestId: string): Promise<PreparedCheckIssuePosting> {
    const row = await this.prisma.checkRequest.findFirst({
      where: { id: checkRequestId, tenantId, deletedAt: null },
      select: {
        id: true,
        status: true,
        allocation: { select: { checkAmount: true, checkDate: true } },
      },
    });
    if (!row) {
      refuse('CHECK_REQUEST_NOT_FOUND', `Check request ${checkRequestId} does not exist.`);
    }

    const allocation = row.allocation;
    const snapshot = {
      tenantId,
      checkRequestId: row.id,
      status: row.status,
      allocation: allocation
        ? {
            checkAmount: allocation.checkAmount.toFixed(0),
            checkDate: allocation.checkDate ? isoDay(allocation.checkDate) : null,
          }
        : null,
    };

    const businessDate = snapshot.allocation === null ? null : snapshot.allocation.checkDate;
    if (businessDate === null) {
      refuse(
        FINANCIAL_POSTING_SOURCE_REFUSAL.BUSINESS_DATE_UNRESOLVED,
        'The allocation carries no check date; no dating rule may guess one.'
      );
    }
    const day = asDay(businessDate);
    const event = FINANCIAL_POSTING_SOURCE_EVENT;

    /**
     * THE BINDING READ: every Book-scoped PUBLISHED `ACCOUNTING_RULES` version in force on the
     * business date whose payload maps this event within the mapping's own window. Grouping by the
     * Book axis yields the candidate Books; the axis count decides resolvable vs refused.
     */
    const candidates = await this.prisma.financialConfigurationVersion.findMany({
      where: {
        tenantId,
        scope: 'ACCOUNTING_RULES',
        status: 'PUBLISHED',
        bookLegalEntityId: { not: null },
        effectiveFrom: { lte: day },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }],
        accountingRulePayloads: {
          some: {
            mappings: {
              some: {
                sourceContext: event.sourceContext,
                sourceType: event.sourceType,
                sourceState: event.sourceState,
                effectiveFrom: { lte: day },
                OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }],
              },
            },
          },
        },
      },
      include: {
        accountingRulePayloads: {
          include: {
            mappings: {
              where: {
                sourceContext: event.sourceContext,
                sourceType: event.sourceType,
                sourceState: event.sourceState,
                effectiveFrom: { lte: day },
                OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }],
              },
              include: {
                lines: { orderBy: { ordinal: 'asc' }, include: { dimensions: true } },
              },
              orderBy: { effectiveFrom: 'desc' },
            },
          },
        },
      },
      orderBy: [{ effectiveFrom: 'desc' }, { versionNumber: 'desc' }],
    });

    const axes = new Map<string, (typeof candidates)[number]>();
    for (const version of candidates) {
      const key = `${String(version.bookLegalEntityId).toLowerCase()}|${version.bookFramework}`;
      if (!axes.has(key)) axes.set(key, version);
    }
    if (axes.size === 0) {
      refuse(
        FINANCIAL_POSTING_SOURCE_REFUSAL.BOOK_UNRESOLVED,
        'No Book has a published event-account mapping covering financial/CHECK_ISSUE/ISSUED on this date.',
        { hint: 'REQUIRES_CONFIGURATION' }
      );
    }
    if (axes.size > 1) {
      refuse(
        FINANCIAL_POSTING_SOURCE_REFUSAL.BOOK_UNRESOLVED,
        `${axes.size} Books publish a mapping for this event on this date; with no document-level discriminator the binding is ambiguous.`,
        { hint: 'REQUIRES_CONFIGURATION', candidateBooks: axes.size }
      );
    }

    const version = [...axes.values()][0];
    const payload = version.accountingRulePayloads[0];
    const mapping = payload?.mappings[0];
    if (!payload || !mapping) {
      refuse(
        FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
        'The governing version holds no mapping row for this event.'
      );
    }
    if (!mapping.journalId) {
      refuse(
        FINANCIAL_POSTING_SOURCE_REFUSAL.JOURNAL_UNRESOLVED,
        'The governing mapping names no journal register; a register belongs to a Book and none is stated.',
        { hint: 'REQUIRES_CONFIGURATION' }
      );
    }

    const debit = mapping.lines.find((line) => line.role === 'DEBIT') ?? null;
    const credit = mapping.lines.find((line) => line.role === 'CREDIT') ?? null;
    if (!debit || !credit || mapping.lines.length !== 2) {
      refuse(
        FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
        'This producer supports exactly one DEBIT and one CREDIT line; the governing mapping is shaped differently.',
        { lineCount: mapping.lines.length }
      );
    }

    const dimensionsOf = async (line: typeof debit): Promise<FinancialPostingDimension[]> => {
      const result: FinancialPostingDimension[] = [];
      for (const dimension of line.dimensions) {
        const levels = await this.prisma.financialDimensionLevel.findMany({
          where: { tenantId, levelIdentityId: dimension.levelIdentityId, isActive: true },
          select: { ordinal: true },
        });
        const ordinals = [...new Set(levels.map((level) => level.ordinal))];
        if (ordinals.length !== 1) {
          refuse(
            FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
            `Dimension level ${dimension.levelIdentityId} resolves to ${ordinals.length} ordinals; the posting level is ambiguous.`
          );
        }
        result.push({
          levelIdentityId: dimension.levelIdentityId,
          valueId: dimension.valueId,
          levelOrdinal: ordinals[0],
        });
      }
      return result;
    };

    const bookRef = {
      legalEntityId: String(version.bookLegalEntityId),
      framework: String(version.bookFramework),
    };
    const derived = deriveFinancialCheckIssueRequest({
      snapshot,
      bookRef,
      businessDate,
      journalId: mapping.journalId,
      accounts: {
        debitAccountIdentityId: debit.accountIdentityId,
        creditAccountIdentityId: credit.accountIdentityId,
      },
      dimensions: {
        debit: await dimensionsOf(debit),
        credit: await dimensionsOf(credit),
      },
      ruleVersion: version.id,
      trigger: ISSUE_TRIGGER,
    });
    if (!derived.ok) {
      refuse(
        derived.gaps[0]?.code ?? FINANCIAL_POSTING_SOURCE_REFUSAL.ACCOUNTS_UNRESOLVED,
        'The check issue cannot be read as a posting request; every missing fact is listed.',
        { gaps: derived.gaps, hint: 'REQUIRES_CONFIGURATION' }
      );
    }
    return { request: derived.request, ruleVersionId: version.id, bookRef };
  }

  /**
   * E.4 STEP 1 — write the intent INSIDE the stage transaction, so the issuance and its posting
   * intent commit or roll back together (`C1`). Returns the registered (or adopted) intent row.
   */
  async register(
    tx: FinancialPostingIntentTx,
    prepared: PreparedCheckIssuePosting
  ): Promise<FinancialPostingIntentRow> {
    return (await this.intents.register({ request: prepared.request }, tx)).intent;
  }

  /**
   * E.4 STEP 3 — dispatch AFTER the stage transaction committed. A failure here MUST NOT fail the
   * issuance: `PENDING` is durable, and the sweeper replays the same key. Only the dispatch call's
   * own failure is swallowed; the intent row's state is the observable truth.
   */
  async dispatchAfterCommit(tenantId: string, intentId: string): Promise<void> {
    try {
      await this.intents.dispatch(tenantId, intentId);
    } catch (error) {
      if (
        isFinancialPostingIntentError(error) &&
        error.code === FINANCIAL_POSTING_INTENT_ERROR.POSTING_UNAVAILABLE
      ) {
        this.logger.warn(
          `Posting intent ${intentId} stays PENDING: ledger unreachable; the sweeper will retry.`
        );
        return;
      }
      this.logger.error(
        `Posting intent ${intentId} dispatch failed after commit; the intent row carries the truth.`,
        error instanceof Error ? error.stack : String(error)
      );
    }
  }
}
