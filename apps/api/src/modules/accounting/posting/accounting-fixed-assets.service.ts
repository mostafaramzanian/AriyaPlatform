/**
 * PHASE 7B — FIXED ASSETS ENGINE (FL-033).
 *
 * OWNERSHIP. `FixedAsset` is the tenant-scoped physical identity; every money
 * fact lives on `FixedAssetBook` — one valuation per (asset, book). Nothing
 * here duplicates Book/Party/LegalEntity, and no journal is ever written
 * outside `AccountingPostingWriter` (AC-ARCH-05).
 *
 * THE PIPELINES. Acquisition and adjustments ride `FixedAssetEvent`
 * DRAFT → APPROVED → POSTED; depreciation rides `FixedAssetDepreciationRun`
 * DRAFT → CALCULATED → VALIDATED → APPROVED → POSTED (REVERSED via a
 * compensating journal — posted rows are never rewritten). Self-approval is
 * refused in the service before the `accounting_approval` CHECK is ever
 * reached; every transition is a guarded `updateMany`.
 *
 * THE MATH. `basis = acquisitionCost + revaluationTotal − impairmentTotal`;
 * `depreciableBase = basis − residualValue`.
 *   STRAIGHT_LINE      → period = round4(base/lifeMonths);  amount = min(period, remaining)
 *   DECLINING_BALANCE  → period = round4(NBV·factor/lifeMonths); amount = min(period, remaining)
 * `remaining = depreciableBase − accumulatedDepreciation` — an asset NEVER
 * depreciates below its permitted residual, and the final period absorbs the
 * rounding residue by construction. Monthly convention: an asset in service
 * on the run's business date earns that period; a disposal before the period
 * ends the accrual (no half-month proration — FL-033).
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingUnitOfWork,
  AccountingTransactionHandle,
} from '../database/accounting-transaction';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingApprovalsService } from './accounting-approvals.service';
import {
  AccountingFixedAssetsRepository,
  type AssetBookRow,
  type EventRow,
  type RunRow,
} from './accounting-fixed-assets.repository';
import {
  ACCOUNTING_POSTING_ERROR,
  isAccountingPostingError,
  postingError,
} from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { ZERO } from './accounting-decimal';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

const DEC4 = new Prisma.Decimal('0.0001');
const round4 = (d: Prisma.Decimal) => d.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

export interface AssetInput {
  readonly assetNumber: string;
  readonly name: string;
  readonly description?: string | null;
  readonly categoryId?: string | null;
  readonly serialNumber?: string | null;
  readonly location?: string | null;
  readonly custodianRef?: string | null;
  readonly costCenterValueId?: string | null;
}

export interface AcquisitionInput {
  readonly assetId: string;
  readonly assetAccountId: string;
  readonly accumDepAccountId: string;
  readonly depExpenseAccountId: string;
  readonly clearingAccountId: string;
  readonly sourceApInvoiceId?: string | null;
  readonly acquisitionCost: string;
  readonly residualValue: string;
  readonly usefulLifeMonths: number;
  readonly method?: 'STRAIGHT_LINE' | 'DECLINING_BALANCE';
  readonly decliningFactor?: string | null;
  readonly inServiceDate: string;
}

export interface TransferInput {
  readonly toLocation?: string | null;
  readonly toCostCenterValueId?: string | null;
  readonly toCustodianRef?: string | null;
  readonly reason?: string | null;
}

export interface ImpairmentInput {
  readonly assetBookId: string;
  readonly amount: string;
  readonly lossAccountId: string;
  readonly reason?: string | null;
}

export interface RevaluationInput {
  readonly assetBookId: string;
  readonly amount: string;
  readonly surplusAccountId: string;
  readonly reason?: string | null;
}

export interface DisposalInput {
  readonly assetBookId: string;
  /** (0, 1] — 1 = full disposal. */
  readonly fraction?: string | null;
  readonly proceeds: string;
  readonly proceedsAccountId: string;
  readonly gainAccountId?: string | null;
  readonly lossAccountId?: string | null;
  readonly reason?: string | null;
}

type PostingKind = 'ACQUISITION' | 'IMPAIRMENT' | 'REVALUATION' | 'DISPOSAL';
const POSTING_KINDS: readonly string[] = ['ACQUISITION', 'IMPAIRMENT', 'REVALUATION', 'DISPOSAL'];

@Injectable()
export class AccountingFixedAssetsService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repo: AccountingFixedAssetsRepository,
    private readonly writer: AccountingPostingWriter,
    private readonly approvals: AccountingApprovalsService
  ) {}

  /* ================================================== categories + assets */

  async createCategory(
    actor: AccountingActor,
    bookId: string,
    input: { code: string; title: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!input.code.trim() || !input.title.trim()) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'A category needs a code and a title.',
        {}
      );
    }
    const row = await this.unitOfWork.run((h) => this.repo.createCategory(h, a.tenantId, input));
    return { categoryId: row.id };
  }

  async listCategories(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return { items: await this.unitOfWork.run((h) => this.repo.listCategories(h, a.tenantId)) };
  }

  async createAsset(actor: AccountingActor, bookId: string, input: AssetInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!input.assetNumber.trim() || !input.name.trim()) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'An asset needs a number and a name.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      if (await this.repo.findAssetByNumber(h, a.tenantId, input.assetNumber)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_DUPLICATE,
          'That asset number is already used in this tenant.',
          {}
        );
      }
      const asset = await this.repo.createAsset(h, a.tenantId, {
        tenantId: a.tenantId,
        assetNumber: input.assetNumber.trim(),
        name: input.name.trim(),
        description: input.description ?? null,
        categoryId: input.categoryId ?? null,
        serialNumber: input.serialNumber ?? null,
        location: input.location ?? null,
        custodianRef: input.custodianRef ?? null,
        costCenterValueId: input.costCenterValueId ?? null,
        createdBy: a.userId,
      });
      return { assetId: asset.id };
    });
  }

  async listAssets(actor: AccountingActor, bookId: string, filter: { status?: string }) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return {
      items: await this.unitOfWork.run((h) => this.repo.listAssets(h, a.tenantId, bookId, filter)),
    };
  }

  async getAsset(actor: AccountingActor, bookId: string, assetId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const asset = await this.repo.findAsset(h, a.tenantId, assetId);
      if (!asset) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
          'That asset does not exist in scope.',
          { assetId }
        );
      }
      return { asset, events: await this.repo.listEvents(h, a.tenantId, assetId) };
    });
  }

  /* ------------------------------------------------------------ transfer */

  async transferAsset(
    actor: AccountingActor,
    bookId: string,
    assetId: string,
    input: TransferInput
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!input.toLocation && !input.toCostCenterValueId && !input.toCustodianRef) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'A transfer must change something.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      const asset = await this.repo.findAsset(h, a.tenantId, assetId);
      if (!asset) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
          'That asset does not exist in scope.',
          { assetId }
        );
      }
      if (asset.status === 'DISPOSED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
          'A disposed asset cannot transfer.',
          { status: asset.status }
        );
      }
      await this.repo.lockAsset(h, a.tenantId, assetId);
      await this.repo.updateAsset(h, a.tenantId, assetId, {
        ...(input.toLocation !== undefined ? { location: input.toLocation } : {}),
        ...(input.toCostCenterValueId !== undefined
          ? { costCenterValueId: input.toCostCenterValueId }
          : {}),
        ...(input.toCustodianRef !== undefined ? { custodianRef: input.toCustodianRef } : {}),
      });
      const evt = await this.repo.createEvent(h, a.tenantId, {
        tenantId: a.tenantId,
        assetId,
        kind: 'TRANSFER',
        status: 'RECORDED',
        payload: {
          toLocation: input.toLocation,
          toCostCenterValueId: input.toCostCenterValueId,
          toCustodianRef: input.toCustodianRef,
        },
        preparedBy: a.userId,
        reason: input.reason ?? null,
      });
      return { eventId: evt.id };
    });
  }

  /* ------------------------------------------------ acquisition (prepare) */

  /**
   * Prepare an acquisition: writes the per-book valuation AND its ACQUISITION
   * event in one DRAFT commit. All four accounts certify against the book's
   * accepted chart; an AP-invoice link is provenance only (the invoice must be
   * POSTED — the credit leg goes to the clearing account, never a second
   * uncontrolled liability).
   */
  async prepareAcquisition(actor: AccountingActor, bookId: string, input: AcquisitionInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const cost = this.decimal(input.acquisitionCost, 'acquisitionCost');
    const residual = this.decimal(input.residualValue, 'residualValue');
    if (cost.comparedTo(ZERO) <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'Acquisition cost must be positive.',
        {}
      );
    }
    if (residual.comparedTo(ZERO) < 0 || residual.comparedTo(cost) >= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'Residual value must be non-negative and below cost.',
        {}
      );
    }
    if (!Number.isInteger(input.usefulLifeMonths) || input.usefulLifeMonths <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'usefulLifeMonths must be a positive integer.',
        {}
      );
    }
    const method = input.method ?? 'STRAIGHT_LINE';
    if (method !== 'STRAIGHT_LINE' && method !== 'DECLINING_BALANCE') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        `Unknown depreciation method "${method}".`,
        {}
      );
    }
    const factor = input.decliningFactor
      ? this.decimal(input.decliningFactor, 'decliningFactor')
      : new Prisma.Decimal('2');
    if (method === 'DECLINING_BALANCE' && factor.comparedTo(ZERO) <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'decliningFactor must be positive.',
        {}
      );
    }
    const inServiceDate = this.parseDate(input.inServiceDate, 'inServiceDate');

    return this.unitOfWork.run(async (h) => {
      const asset = await this.repo.findAsset(h, a.tenantId, input.assetId);
      if (!asset) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
          'That asset does not exist in scope.',
          { assetId: input.assetId }
        );
      }
      if (asset.status === 'DISPOSED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
          'A disposed asset cannot be acquired.',
          {}
        );
      }
      if (await this.repo.findAssetBookByAsset(h, a.tenantId, bookId, input.assetId)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_DUPLICATE,
          'This asset already has a valuation in this book.',
          {}
        );
      }
      for (const accountId of [
        input.assetAccountId,
        input.accumDepAccountId,
        input.depExpenseAccountId,
        input.clearingAccountId,
      ]) {
        await this.certifyAccount(h, a.tenantId, bookId, accountId);
      }
      if (input.sourceApInvoiceId) {
        const ok = await this.repo.postedApInvoiceExists(
          h,
          a.tenantId,
          bookId,
          input.sourceApInvoiceId
        );
        if (!ok) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
            'The source AP invoice must exist and be POSTED in this book.',
            { sourceApInvoiceId: input.sourceApInvoiceId }
          );
        }
      }
      const assetBook = await this.repo.createAssetBook(h, a.tenantId, {
        tenantId: a.tenantId,
        assetId: input.assetId,
        bookId,
        status: 'DRAFT',
        assetAccountId: input.assetAccountId,
        accumDepAccountId: input.accumDepAccountId,
        depExpenseAccountId: input.depExpenseAccountId,
        clearingAccountId: input.clearingAccountId,
        sourceApInvoiceId: input.sourceApInvoiceId ?? null,
        acquisitionCost: cost,
        residualValue: residual,
        usefulLifeMonths: input.usefulLifeMonths,
        method,
        decliningFactor: factor,
        inServiceDate,
        createdBy: a.userId,
      });
      const evt = await this.repo.createEvent(h, a.tenantId, {
        tenantId: a.tenantId,
        assetId: input.assetId,
        bookId,
        assetBookId: assetBook.id,
        kind: 'ACQUISITION',
        status: 'DRAFT',
        payload: { sourceApInvoiceId: input.sourceApInvoiceId ?? null },
        preparedBy: a.userId,
      });
      return { assetBookId: assetBook.id, eventId: evt.id };
    });
  }

  /* ----------------------------------------------- events: approve + post */

  /**
   * Independent approval of a posting event. SoD: the approver cannot be the
   * preparer — refused in the service AND backed by the `accounting_approval`
   * CHECK via `recordDocumentApprovalWithin`.
   */
  async approveEvent(
    actor: AccountingActor,
    bookId: string,
    eventId: string,
    reason?: string | null
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const evt = await this.repo.lockEvent(h, a.tenantId, eventId);
      if (!evt || evt.bookId !== bookId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
          'That asset event does not exist in scope.',
          { eventId }
        );
      }
      this.assertStatus(evt.status, ['DRAFT'], 'approve', evt.id);
      if (evt.preparedBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a fixed-asset event cannot be its preparer.',
          { eventId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'FA_EVENT',
        eventId,
        evt.preparedBy,
        reason ?? null
      );
      const ok = await this.repo.transitionEvent(h, a.tenantId, eventId, ['DRAFT'], {
        status: 'APPROVED',
        approvedBy: a.userId,
      });
      if (!ok) this.throwState('approve', eventId);
    });
  }

  /**
   * Post an APPROVED event through the single writer — the two-transaction
   * durable-key contract identical to AP: the key is stamped before the writer
   * call; a business refusal clears it so a corrected retry derives the same key.
   */
  async postEvent(actor: AccountingActor, bookId: string, eventId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = `fa:evt:${eventId}:posted:v1`;
    const settled = await this.unitOfWork.run(async (h) => {
      const evt = await this.repo.lockEvent(h, a.tenantId, eventId);
      if (!evt || evt.bookId !== bookId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
          'That asset event does not exist in scope.',
          { eventId }
        );
      }
      if (evt.status === 'POSTED' && evt.idempotencyKey === key) return null;
      this.assertStatus(evt.status, ['APPROVED'], 'post', evt.id);
      if (!POSTING_KINDS.includes(evt.kind)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
          `Event kind ${evt.kind} posts nothing.`,
          {}
        );
      }
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'ASSETS');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no ASSETS register; fixed-asset events cannot post.',
          {}
        );
      }
      const book = evt.assetBookId
        ? await this.repo.lockAssetBook(h, a.tenantId, evt.assetBookId)
        : null;
      const claimed = await this.repo.transitionEvent(h, a.tenantId, eventId, ['APPROVED'], {
        idempotencyKey: key,
        postedBy: a.userId,
      });
      if (!claimed) this.throwState('post', eventId);
      return { evt, book, journalId: journal.id } as const;
    });
    if (!settled) return;
    const { evt, book, journalId } = settled;

    const { lines, businessDate, apply } = await this.unitOfWork.run((h) =>
      this.shapeEventPosting(h, a.tenantId, bookId, evt, book)
    );

    try {
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate,
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `FA ${evt.kind} ${evt.assetBookId ?? evt.assetId}`,
          sourceContext: 'FA',
          sourceType: `FA_${evt.kind}`,
          sourceId: evt.id,
          sourceState: 'POSTED',
          ruleVersion: 'fa-event-v1',
        },
        lines,
      });
      await this.unitOfWork.run(async (h) => {
        const locked = await this.repo.lockEvent(h, a.tenantId, eventId);
        if (!locked || locked.status !== 'APPROVED') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
            'The event changed state while posting; the idempotency key preserves the entry.',
            { eventId }
          );
        }
        await this.repo.transitionEvent(h, a.tenantId, eventId, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: outcome.entryId,
        });
        await apply(h, outcome.entryId);
      });
    } catch (error) {
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.repo.transitionEvent(h, a.tenantId, eventId, ['APPROVED'], {
            idempotencyKey: null,
            postedBy: null,
          })
        );
      }
      throw error;
    }
  }

  /**
   * The journal shape for one posting event, computed inside the lock hold —
   * and the book mutations the finalize transaction applies.
   */
  private async shapeEventPosting(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    evt: EventRow,
    book: AssetBookRow | null
  ): Promise<{
    lines: PostingLineInput[];
    businessDate: Date;
    apply: (h: AccountingTransactionHandle, entryId: string) => Promise<void>;
  }> {
    if (!book) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'A posting event must name its book valuation.',
        {}
      );
    }
    const payload = (evt.payload ?? {}) as Record<string, unknown>;
    let lineNo = 0;
    const line = (
      accountIdentityId: string,
      debit: Prisma.Decimal,
      credit: Prisma.Decimal
    ): PostingLineInput => ({
      accountIdentityId,
      debit: debit.toFixed(),
      credit: credit.toFixed(),
      lineNo: ++lineNo,
    });

    if (evt.kind === 'ACQUISITION') {
      this.assertStatus(book.status, ['DRAFT'], 'post acquisition', evt.id);
      const cost = book.acquisitionCost;
      return {
        businessDate: book.inServiceDate,
        lines: [line(book.assetAccountId, cost, ZERO), line(book.clearingAccountId, ZERO, cost)],
        apply: async (hh, entryId) => {
          await this.repo.transitionAssetBook(hh, tenantId, book.id, ['DRAFT'], {
            status: 'CAPITALIZED',
            acquisitionEntryId: entryId,
          });
          await this.repo.updateAsset(hh, tenantId, book.assetId, {
            status: 'IN_SERVICE',
            inServiceDate: book.inServiceDate,
          });
        },
      };
    }

    const basis = book.acquisitionCost.plus(book.revaluationTotal).minus(book.impairmentTotal);

    if (evt.kind === 'IMPAIRMENT') {
      const amount = this.decimal(String(payload.amount), 'amount');
      const lossAccountId = String(payload.lossAccountId ?? '');
      await this.certifyAccount(h, tenantId, bookId, lossAccountId);
      if (
        amount.comparedTo(ZERO) <= 0 ||
        basis
          .minus(amount)
          .minus(book.residualValue)
          .minus(book.accumulatedDepreciation)
          .comparedTo(ZERO) < 0
      ) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
          'Impairment would push the basis below residual + accumulated depreciation.',
          {}
        );
      }
      return {
        businessDate: new Date(),
        lines: [line(lossAccountId, amount, ZERO), line(book.assetAccountId, ZERO, amount)],
        apply: async (hh) => {
          await this.repo.transitionAssetBook(
            hh,
            tenantId,
            book.id,
            ['CAPITALIZED', 'DEPRECIATING', 'FULLY_DEPRECIATED'],
            {
              impairmentTotal: book.impairmentTotal.plus(amount),
            }
          );
        },
      };
    }

    if (evt.kind === 'REVALUATION') {
      const amount = this.decimal(String(payload.amount), 'amount');
      const surplusAccountId = String(payload.surplusAccountId ?? '');
      await this.certifyAccount(h, tenantId, bookId, surplusAccountId);
      if (amount.comparedTo(ZERO) <= 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
          'Revaluation amount must be positive.',
          {}
        );
      }
      return {
        businessDate: new Date(),
        lines: [line(book.assetAccountId, amount, ZERO), line(surplusAccountId, ZERO, amount)],
        apply: async (hh) => {
          await this.repo.transitionAssetBook(
            hh,
            tenantId,
            book.id,
            ['CAPITALIZED', 'DEPRECIATING', 'FULLY_DEPRECIATED'],
            {
              revaluationTotal: book.revaluationTotal.plus(amount),
            }
          );
        },
      };
    }

    if (evt.kind === 'DISPOSAL') {
      const fraction = this.decimal(String(payload.fraction ?? '1'), 'fraction');
      const proceeds = this.decimal(String(payload.proceeds ?? '0'), 'proceeds');
      const proceedsAccountId = String(payload.proceedsAccountId ?? '');
      const gainAccountId = payload.gainAccountId ? String(payload.gainAccountId) : null;
      const lossAccountId = payload.lossAccountId ? String(payload.lossAccountId) : null;
      for (const id of [proceedsAccountId, gainAccountId, lossAccountId]) {
        if (id) await this.certifyAccount(h, tenantId, bookId, id);
      }
      if (fraction.comparedTo(ZERO) <= 0 || fraction.comparedTo(new Prisma.Decimal('1')) > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
          'Disposal fraction must be within (0, 1].',
          {}
        );
      }
      if (proceeds.comparedTo(ZERO) < 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
          'Disposal proceeds cannot be negative.',
          {}
        );
      }
      this.assertStatus(
        book.status,
        ['CAPITALIZED', 'DEPRECIATING', 'FULLY_DEPRECIATED'],
        'dispose',
        evt.id
      );
      const disposedCost = round4(book.acquisitionCost.times(fraction));
      const disposedReval = round4(book.revaluationTotal.times(fraction));
      const disposedImpair = round4(book.impairmentTotal.times(fraction));
      const disposedAccum = round4(book.accumulatedDepreciation.times(fraction));
      const basisDisp = disposedCost.plus(disposedReval).minus(disposedImpair);
      const nbv = basisDisp.minus(disposedAccum);
      const lines: PostingLineInput[] = [
        line(book.accumDepAccountId, disposedAccum, ZERO),
        line(proceedsAccountId, proceeds, ZERO),
        line(book.assetAccountId, ZERO, basisDisp),
      ];
      const diff = nbv.minus(proceeds);
      if (diff.greaterThan(ZERO)) {
        if (!lossAccountId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.FIXED_ASSET_CONFIGURATION_REQUIRED,
            'A disposal at a loss needs a loss account.',
            {}
          );
        }
        lines.push(line(lossAccountId, diff, ZERO));
      } else if (diff.lessThan(ZERO)) {
        if (!gainAccountId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.FIXED_ASSET_CONFIGURATION_REQUIRED,
            'A disposal at a gain needs a gain account.',
            {}
          );
        }
        lines.push(line(gainAccountId, ZERO, diff.negated()));
      }
      const full = fraction.equals(new Prisma.Decimal('1'));
      return {
        businessDate: new Date(),
        lines,
        apply: async (hh) => {
          await this.repo.transitionAssetBook(
            hh,
            tenantId,
            book.id,
            ['CAPITALIZED', 'DEPRECIATING', 'FULLY_DEPRECIATED'],
            {
              acquisitionCost: book.acquisitionCost.minus(disposedCost),
              revaluationTotal: book.revaluationTotal.minus(disposedReval),
              impairmentTotal: book.impairmentTotal.minus(disposedImpair),
              accumulatedDepreciation: book.accumulatedDepreciation.minus(disposedAccum),
              ...(full ? { status: 'DISPOSED', disposedAt: new Date() } : {}),
            }
          );
          if (full) {
            const remaining = await this.repo.prisma(hh).fixedAssetBook.count({
              where: {
                tenantId,
                assetId: book.assetId,
                status: { notIn: ['DISPOSED'] },
                id: { not: book.id },
              },
            });
            await this.repo.updateAsset(hh, tenantId, book.assetId, {
              status: remaining === 0 ? 'DISPOSED' : 'IN_SERVICE',
            });
          }
        },
      };
    }

    throw postingError(
      ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
      `Event kind ${evt.kind} is not postable.`,
      {}
    );
  }

  /* ------------------------------------------ adjustments: event prepare */

  async prepareImpairment(actor: AccountingActor, bookId: string, input: ImpairmentInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    this.decimal(input.amount, 'amount');
    await this.certifyBookScopedAccounts(a, bookId, [input.lossAccountId]);
    return this.unitOfWork.run(async (h) => {
      const book = await this.requireAssetBook(h, a.tenantId, bookId, input.assetBookId);
      const evt = await this.repo.createEvent(h, a.tenantId, {
        tenantId: a.tenantId,
        assetId: book.assetId,
        bookId,
        assetBookId: book.id,
        kind: 'IMPAIRMENT',
        status: 'DRAFT',
        payload: { amount: input.amount, lossAccountId: input.lossAccountId },
        preparedBy: a.userId,
        reason: input.reason ?? null,
      });
      return { eventId: evt.id };
    });
  }

  async prepareRevaluation(actor: AccountingActor, bookId: string, input: RevaluationInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    this.decimal(input.amount, 'amount');
    await this.certifyBookScopedAccounts(a, bookId, [input.surplusAccountId]);
    return this.unitOfWork.run(async (h) => {
      const book = await this.requireAssetBook(h, a.tenantId, bookId, input.assetBookId);
      const evt = await this.repo.createEvent(h, a.tenantId, {
        tenantId: a.tenantId,
        assetId: book.assetId,
        bookId,
        assetBookId: book.id,
        kind: 'REVALUATION',
        status: 'DRAFT',
        payload: { amount: input.amount, surplusAccountId: input.surplusAccountId },
        preparedBy: a.userId,
        reason: input.reason ?? null,
      });
      return { eventId: evt.id };
    });
  }

  async prepareDisposal(actor: AccountingActor, bookId: string, input: DisposalInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const fraction = input.fraction
      ? this.decimal(input.fraction, 'fraction')
      : new Prisma.Decimal('1');
    if (fraction.comparedTo(ZERO) <= 0 || fraction.comparedTo(new Prisma.Decimal('1')) > 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        'Disposal fraction must be within (0, 1].',
        {}
      );
    }
    this.decimal(input.proceeds, 'proceeds');
    await this.certifyBookScopedAccounts(
      a,
      bookId,
      [input.proceedsAccountId, input.gainAccountId ?? null, input.lossAccountId ?? null].filter(
        (x): x is string => !!x
      )
    );
    return this.unitOfWork.run(async (h) => {
      const book = await this.requireAssetBook(h, a.tenantId, bookId, input.assetBookId);
      if (book.status === 'DRAFT' || book.status === 'DISPOSED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
          `A ${book.status} valuation cannot be disposed.`,
          {}
        );
      }
      const evt = await this.repo.createEvent(h, a.tenantId, {
        tenantId: a.tenantId,
        assetId: book.assetId,
        bookId,
        assetBookId: book.id,
        kind: 'DISPOSAL',
        status: 'DRAFT',
        payload: {
          fraction: fraction.toFixed(),
          proceeds: input.proceeds,
          proceedsAccountId: input.proceedsAccountId,
          gainAccountId: input.gainAccountId ?? null,
          lossAccountId: input.lossAccountId ?? null,
        },
        preparedBy: a.userId,
        reason: input.reason ?? null,
      });
      return { eventId: evt.id };
    });
  }

  /* ---------------------------------------------------- depreciation run */

  /** DRAFT run for (book, period) — one per pair by the unique constraint. */
  async createRun(actor: AccountingActor, bookId: string, periodId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const period = await this.repo.findPeriodById(h, a.tenantId, bookId, periodId);
      if (!period) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'That fiscal period does not exist in this book.',
          { periodId }
        );
      }
      const existing = await this.repo.findRunForBookPeriod(h, a.tenantId, bookId, periodId);
      if (existing) {
        return { runId: existing.id, existing: true };
      }
      const run = await this.repo.createRun(h, a.tenantId, {
        tenantId: a.tenantId,
        bookId,
        periodId,
        businessDate: period.endDate,
        status: 'DRAFT',
        createdBy: a.userId,
      });
      return { runId: run.id, existing: false };
    });
  }

  /**
   * CALCULATED: writes the immutable per-asset schedule rows for every eligible
   * book valuation at the run's business date. Re-calculation clears the DRAFT
   * line set only — a CALCULATED run's rows are never rewritten.
   */
  async calculateRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.requireRun(h, a.tenantId, bookId, runId);
      this.assertStatus(run.status, ['DRAFT'], 'calculate', run.id);
      const books = await this.repo.eligibleBooks(h, a.tenantId, bookId, run.businessDate);
      const lines: Array<
        Omit<Prisma.FixedAssetDepreciationLineUncheckedCreateInput, 'tenantId' | 'runId'>
      > = [];
      let total = ZERO;
      for (const b of books) {
        const asset = await this.repo.findAsset(h, a.tenantId, b.assetId);
        const amount = this.periodAmount(b);
        if (amount.comparedTo(ZERO) <= 0) continue;
        const basis = b.acquisitionCost.plus(b.revaluationTotal).minus(b.impairmentTotal);
        const accumAfter = b.accumulatedDepreciation.plus(amount);
        lines.push({
          assetBookId: b.id,
          assetNumber: asset?.assetNumber ?? b.id,
          method: b.method,
          amount,
          basisBefore: basis,
          accumBefore: b.accumulatedDepreciation,
          accumAfter,
          remainingAfter: basis.minus(b.residualValue).minus(accumAfter),
        });
        total = total.plus(amount);
      }
      await this.repo
        .prisma(h)
        .fixedAssetDepreciationLine.deleteMany({ where: { tenantId: a.tenantId, runId } });
      if (lines.length) await this.repo.insertRunLines(h, a.tenantId, runId, lines);
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['DRAFT'], {
        status: 'CALCULATED',
        totalAmount: total,
        calculatedBy: a.userId,
      });
      if (!ok) this.throwState('calculate', runId);
    });
  }

  /** VALIDATED: the preparer confirms the schedule — a distinct recorded act. */
  async validateRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.requireRun(h, a.tenantId, bookId, runId);
      this.assertStatus(run.status, ['CALCULATED'], 'validate', run.id);
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['CALCULATED'], {
        status: 'VALIDATED',
        validatedBy: a.userId,
      });
      if (!ok) this.throwState('validate', runId);
    });
  }

  /** APPROVED: independent approver — never the calculator (four-eyes). */
  async approveRun(actor: AccountingActor, bookId: string, runId: string, reason?: string | null) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.requireRun(h, a.tenantId, bookId, runId);
      this.assertStatus(run.status, ['VALIDATED'], 'approve', run.id);
      if (run.calculatedBy === a.userId || run.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a depreciation run cannot be its preparer.',
          { runId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'FA_DEPRECIATION_RUN',
        runId,
        run.calculatedBy ?? '',
        reason ?? null
      );
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['VALIDATED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
      });
      if (!ok) this.throwState('approve', runId);
    });
  }

  /**
   * POSTED: one journal for the whole run — per-asset Dr expense / Cr
   * accumulated-depreciation pairs derived from the stored schedule rows.
   * The run's total reconciles exactly with the sum of its lines.
   */
  async postRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = `fa:run:${runId}:posted:v1`;
    const settled = await this.unitOfWork.run(async (h) => {
      const locked = await this.repo.lockRun(h, a.tenantId, runId);
      const run = await this.requireRun(h, a.tenantId, bookId, runId);
      if (run.status === 'POSTED' && run.idempotencyKey === key) return null;
      this.assertStatus(run.status, ['APPROVED'], 'post', run.id);
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'ASSETS');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no ASSETS register; depreciation cannot post.',
          {}
        );
      }
      const claimed = await this.repo.transitionRun(h, a.tenantId, runId, ['APPROVED'], {
        idempotencyKey: key,
        journalId: journal.id,
        postedBy: a.userId,
      });
      if (!claimed) this.throwState('post', runId);
      void locked;
      return { run, journalId: journal.id };
    });
    if (!settled) return;
    const run = settled.run;
    const journalId = settled.journalId;

    // Journal lines derive ONLY from the stored schedule rows; each book's own
    // expense/accumulated accounts are read inside the pre-post transaction.
    const books = new Map<string, AssetBookRow>();
    const lines: PostingLineInput[] = [];
    let lineNo = 0;
    await this.unitOfWork.run(async (h) => {
      for (const l of run.lines) {
        let book = books.get(l.assetBookId);
        if (!book) {
          book =
            (await this.repo.findAssetBook(h, a.tenantId, run.bookId, l.assetBookId)) ?? undefined;
          if (!book) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
              'A scheduled asset valuation no longer exists.',
              { assetBookId: l.assetBookId }
            );
          }
          books.set(l.assetBookId, book);
        }
        lines.push(
          {
            accountIdentityId: book.depExpenseAccountId,
            debit: l.amount.toFixed(),
            credit: '0',
            lineNo: ++lineNo,
            dimensions: await this.assetDimensions(h, a.tenantId, book.assetId),
          },
          {
            accountIdentityId: book.accumDepAccountId,
            debit: '0',
            credit: l.amount.toFixed(),
            lineNo: ++lineNo,
          }
        );
      }
    });
    if (lines.length === 0) {
      // An approved run with no depreciable rows still transitions — no journal
      // is written because there is nothing to post (the run's own zero total
      // is the reconciliation fact).
      await this.unitOfWork.run(async (h) => {
        const locked = await this.repo.lockRun(h, a.tenantId, runId);
        if (!locked || locked.status !== 'APPROVED') this.throwState('post', runId);
        await this.repo.transitionRun(h, a.tenantId, runId, ['APPROVED'], { status: 'POSTED' });
      });
      return;
    }

    try {
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: run.businessDate,
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `FA depreciation run ${runId} period ${run.periodId}`,
          sourceContext: 'FA',
          sourceType: 'FA_DEPRECIATION_RUN',
          sourceId: runId,
          sourceState: 'POSTED',
          ruleVersion: 'fa-deprun-v1',
        },
        lines,
      });
      // tx-2 — finalize under the run's own lock; per-book accumulated rolls on.
      await this.unitOfWork.run(async (h) => {
        const locked = await this.repo.lockRun(h, a.tenantId, runId);
        if (!locked || locked.status !== 'APPROVED') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
            'The run changed state while posting; the idempotency key preserves the entry.',
            { runId }
          );
        }
        await this.repo.transitionRun(h, a.tenantId, runId, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: outcome.entryId,
        });
        for (const l of run.lines) {
          const book = books.get(l.assetBookId)!;
          await this.repo.adjustAccumulated(h, a.tenantId, l.assetBookId, l.amount);
          const fully = l.remainingAfter.comparedTo(ZERO) <= 0;
          await this.repo.transitionAssetBook(
            h,
            a.tenantId,
            l.assetBookId,
            ['CAPITALIZED', 'DEPRECIATING'],
            {
              status: fully ? 'FULLY_DEPRECIATED' : 'DEPRECIATING',
            }
          );
          void book;
        }
      });
    } catch (error) {
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.repo.transitionRun(h, a.tenantId, runId, ['APPROVED'], {
            idempotencyKey: null,
            postedBy: null,
          })
        );
      }
      throw error;
    }
  }

  /**
   * REVERSED: a compensating journal through `writer.reverse`, then each book's
   * accumulated depreciation is rolled back inside the same finalize
   * transaction. POSTED rows are never rewritten — the run lands on REVERSED.
   */
  async reverseRun(actor: AccountingActor, bookId: string, runId: string, reason: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!reason?.trim()) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.REASON_REQUIRED,
        'A reversal must state why.',
        {}
      );
    }
    const key = `fa:run:${runId}:reversed:v1`;
    const run = await this.unitOfWork.run(async (h) => {
      const r = await this.requireRun(h, a.tenantId, bookId, runId);
      this.assertStatus(r.status, ['POSTED'], 'reverse', r.id);
      if (!r.postedEntryId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
          'A run with no posted entry cannot reverse.',
          { runId }
        );
      }
      // A valuation that has since been disposed already wrote its accumulated
      // balance off — rolling it back would drive the register negative. The
      // run can only reverse while every scheduled valuation is still live.
      for (const l of r.lines) {
        const book = await this.repo.findAssetBook(h, a.tenantId, bookId, l.assetBookId);
        if (book?.status === 'DISPOSED') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
            'The run covers a valuation that has been disposed; reverse the run before disposing or post a correcting run.',
            { assetBookId: l.assetBookId }
          );
        }
      }
      return r;
    });
    const outcome = await this.writer.reverse({
      actor: a,
      bookId,
      entryId: run.postedEntryId as string,
      businessDate: new Date(),
      reason,
      idempotencyKey: key,
      journalId: run.journalId ?? undefined,
    });
    await this.unitOfWork.run(async (h) => {
      const locked = await this.repo.lockRun(h, a.tenantId, runId);
      if (!locked || locked.status !== 'POSTED') this.throwState('reverse', runId);
      await this.repo.transitionRun(h, a.tenantId, runId, ['POSTED'], {
        status: 'REVERSED',
        reversalEntryId: outcome.entryId,
        reversedBy: a.userId,
      });
      for (const l of run.lines) {
        await this.repo.adjustAccumulated(h, a.tenantId, l.assetBookId, l.amount.negated());
        // Roll the status back: FULLY_DEPRECIATED → DEPRECIATING again.
        await this.repo.transitionAssetBook(h, a.tenantId, l.assetBookId, ['FULLY_DEPRECIATED'], {
          status: 'DEPRECIATING',
        });
      }
    });
  }

  async listRuns(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return { items: await this.unitOfWork.run((h) => this.repo.listRuns(h, a.tenantId, bookId)) };
  }

  async getRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return { run: await this.requireRunInRead(a, bookId, runId) };
  }

  private async requireRunInRead(a: AccountingActor, bookId: string, runId: string) {
    return this.unitOfWork.run((h) => this.requireRun(h, a.tenantId, bookId, runId));
  }

  /**
   * Register ↔ GL reconciliation: for every non-disposed valuation, the asset
   * account's posted balance must equal the book basis and the accumulated
   * account's credit balance must equal stored accumulated depreciation.
   */
  async reconcile(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const books = await this.repo.prisma(h).fixedAssetBook.findMany({
        where: { tenantId: a.tenantId, bookId, status: { not: 'DRAFT' } },
        include: { asset: { select: { assetNumber: true, name: true } } },
        orderBy: { id: 'asc' },
      });
      const ids = [...new Set(books.flatMap((b) => [b.assetAccountId, b.accumDepAccountId]))];
      const gl = new Map(
        (await this.repo.glBalances(h, a.tenantId, bookId, ids)).map((r) => [
          r.account_identity_id,
          r.balance,
        ])
      );
      const rows = books.map((b) => {
        const basis = b.acquisitionCost.plus(b.revaluationTotal).minus(b.impairmentTotal);
        return {
          assetBookId: b.id,
          assetNumber: b.asset.assetNumber,
          status: b.status,
          basis: basis.toFixed(),
          accumulatedDepreciation: b.accumulatedDepreciation.toFixed(),
          nbv: basis.minus(b.accumulatedDepreciation).toFixed(),
        };
      });
      // Accounts are shared across assets: compare the REGISTER total per
      // account identity against that account's posted GL balance.
      const expected = new Map<string, Prisma.Decimal>();
      const add = (id: string, d: Prisma.Decimal) =>
        expected.set(id, (expected.get(id) ?? ZERO).plus(d));
      for (const b of books) {
        const basis = b.acquisitionCost.plus(b.revaluationTotal).minus(b.impairmentTotal);
        add(b.assetAccountId, basis);
        add(b.accumDepAccountId, b.accumulatedDepreciation.negated());
      }
      const discrepancies = [...expected.entries()]
        .map(([accountIdentityId, want]) => {
          const got = gl.get(accountIdentityId) ?? ZERO;
          return {
            accountIdentityId,
            register: want.toFixed(),
            gl: got.toFixed(),
            diff: want.minus(got).toFixed(),
          };
        })
        .filter((r) => r.diff !== '0');
      return { bookId, rows, discrepancies, reconciled: discrepancies.length === 0 };
    });
  }

  /** Resolve an asset's cost-center dimension into posting-line assignments. */
  private async assetDimensions(h: AccountingTransactionHandle, tenantId: string, assetId: string) {
    const asset = await this.repo
      .prisma(h)
      .fixedAsset.findUnique({ where: { id: assetId }, select: { costCenterValueId: true } });
    if (!asset?.costCenterValueId) return undefined;
    const ref = await this.repo.prisma(h).dimensionReference.findUnique({
      where: { tenantId_dimensionValueId: { tenantId, dimensionValueId: asset.costCenterValueId } },
    });
    if (!ref) return undefined;
    return [
      {
        levelIdentityId: ref.levelIdentityId,
        valueId: ref.dimensionValueId,
        levelOrdinal: ref.levelOrdinal,
      },
    ];
  }

  private decimal(value: string | null | undefined, field: string): Prisma.Decimal {
    let d: Prisma.Decimal;
    try {
      d = new Prisma.Decimal(value ?? '');
    } catch {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        `${field} is not a decimal string.`,
        {}
      );
    }
    return d;
  }

  private parseDate(value: string, field: string): Date {
    const d = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_INVALID,
        `${field} is not a valid date.`,
        {}
      );
    }
    return d;
  }

  private assertStatus(
    actual: string,
    expected: readonly string[],
    action: string,
    id: string
  ): void {
    if (!expected.includes(actual)) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
        `Cannot ${action} a ${actual} fixed-asset record.`,
        { status: actual, id }
      );
    }
  }

  private throwState(action: string, id: string): never {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.FIXED_ASSET_STATE_INVALID,
      `The record changed state during ${action}.`,
      { id }
    );
  }

  private async requireRun(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    runId: string
  ): Promise<RunRow> {
    const run = await this.repo.findRun(h, tenantId, runId);
    if (!run || run.bookId !== bookId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
        'That depreciation run does not exist in scope.',
        { runId }
      );
    }
    return run;
  }

  private async requireAssetBook(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    assetBookId: string
  ): Promise<AssetBookRow> {
    const book = await this.repo.findAssetBook(h, tenantId, bookId, assetBookId);
    if (!book) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_NOT_FOUND,
        'That asset valuation does not exist in scope.',
        { assetBookId }
      );
    }
    return book;
  }

  private async certifyAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountId: string
  ) {
    const ref = await this.repo.accountIdentity(h, tenantId, bookId, accountId);
    if (!ref || !ref.isPostingCapable) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.FIXED_ASSET_CONFIGURATION_REQUIRED,
        `Account ${accountId} is not posting-capable in the book's accepted chart.`,
        { accountIdentityId: accountId }
      );
    }
  }

  private async certifyBookScopedAccounts(a: AccountingActor, bookId: string, ids: string[]) {
    await this.unitOfWork.run(async (h) => {
      for (const id of ids) await this.certifyAccount(h, a.tenantId, bookId, id);
    });
  }

  /** One period of depreciation for a book valuation — exact Decimal math. */
  private periodAmount(b: AssetBookRow): Prisma.Decimal {
    const basis = b.acquisitionCost.plus(b.revaluationTotal).minus(b.impairmentTotal);
    const depreciableBase = basis.minus(b.residualValue);
    const remaining = depreciableBase.minus(b.accumulatedDepreciation);
    if (remaining.comparedTo(ZERO) <= 0) return ZERO;
    let period: Prisma.Decimal;
    if (b.method === 'DECLINING_BALANCE') {
      const nbv = basis.minus(b.accumulatedDepreciation);
      period = round4(nbv.times(b.decliningFactor).div(b.usefulLifeMonths));
    } else {
      period = round4(depreciableBase.div(b.usefulLifeMonths));
    }
    return period.lessThan(remaining) ? period : remaining;
  }
}
