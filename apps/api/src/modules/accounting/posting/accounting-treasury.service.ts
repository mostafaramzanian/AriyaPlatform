/**
 * PHASE 6 — TREASURY & BANKING (domain §2.4, A11–A14, INV-35…41).
 *
 * ONE posting path: every GL effect below is a durable-key, two-transaction post
 * through `AccountingPostingWriter` — identical in shape to the AP/AR pipeline.
 * AP-linked payments and AR-linked receipts delegate to `postPayment`/`postReceipt`
 * of their owning service, so the subledger document posts ONCE and treasury never
 * builds a second journal for it.
 *
 * FOUR-EYES: every `approve*` writes its consent row and the state transition in
 * one commit (`recordDocumentApprovalWithin`), with creator ≠ approver enforced
 * by `SELF_APPROVAL_FORBIDDEN`.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
} from '../database/accounting-transaction';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingApRepository } from './accounting-ap.repository';
import { AccountingApService } from './accounting-ap.service';
import { AccountingArService } from './accounting-ar.service';
import { AccountingTreasuryRepository, TreasuryAccountRow } from './accounting-treasury.repository';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingApprovalsService } from './accounting-approvals.service';
import {
  ACCOUNTING_POSTING_ERROR,
  isAccountingPostingError,
  postingError,
} from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { ZERO } from './accounting-decimal';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

const KEY = (kind: string, id: string, state = 'executed'): string =>
  `treasury:${kind}:${id}:${state}:v1`;

type DocTable = 'treasuryPayment' | 'treasuryReceipt' | 'treasuryTransfer';

const CHECK_TRANSITIONS: Record<string, readonly string[]> = {
  ISSUED: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['DEPOSITED', 'RETURNED'],
  DEPOSITED: ['CLEARED', 'RETURNED'],
};

const CHECK_POST_STATES = new Set(['RETURNED']); // states that carry a compensating journal

interface DocInput {
  readonly treasuryAccountId: string;
  readonly method: 'CASH' | 'TRANSFER' | 'CHEQUE' | 'CARD';
  readonly amount: string;
  readonly businessDate: string;
  readonly documentDate?: string | null;
  readonly reference?: string | null;
  readonly counterpartyName?: string | null;
  readonly partyId?: string | null;
  readonly linkedDocId?: string | null; // apPaymentId / arReceiptId
  readonly counterpartyAccountId?: string | null;
}

@Injectable()
export class AccountingTreasuryService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly treasury: AccountingTreasuryRepository,
    private readonly ap: AccountingApRepository,
    private readonly apService: AccountingApService,
    private readonly arService: AccountingArService,
    private readonly writer: AccountingPostingWriter,
    private readonly approvals: AccountingApprovalsService
  ) {}

  // ============================================================== accounts

  async createAccount(
    actor: AccountingActor,
    bookId: string,
    input: {
      kind: 'CASH' | 'BANK';
      name: string;
      currency: string;
      glAccountIdentityId: string;
      bankName?: string | null;
      branch?: string | null;
      iban?: string | null;
      accountNumber?: string | null;
      cardNumber?: string | null;
      externalRef?: string | null;
      overdraftLimit?: string | null;
    }
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      await this.assertValidGlAccount(h, a.tenantId, bookId, input.glAccountIdentityId);
      return this.treasury.createAccount(h, a.tenantId, {
        bookId,
        kind: input.kind,
        name: input.name,
        currency: input.currency,
        glAccountIdentityId: input.glAccountIdentityId,
        bankName: input.bankName ?? null,
        branch: input.branch ?? null,
        iban: input.iban ?? null,
        accountNumber: input.accountNumber ?? null,
        cardNumber: input.cardNumber ?? null,
        externalRef: input.externalRef ?? null,
        overdraftLimit: new Prisma.Decimal(input.overdraftLimit ?? '0'),
        createdBy: a.userId,
      });
    });
  }

  async listAccounts(actor: AccountingActor, bookId: string, kind?: 'CASH' | 'BANK') {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const rows = await this.treasury.listAccounts(h, a.tenantId, bookId, kind);
      return Promise.all(
        rows.map(async (row) => ({
          ...row,
          glBalance: (await this.treasury.glBalance(h, a.tenantId, bookId, row.glAccountIdentityId)).toFixed(),
        }))
      );
    });
  }

  async setAccountStatus(
    actor: AccountingActor,
    bookId: string,
    id: string,
    status: 'ACTIVE' | 'INACTIVE'
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const account = await this.requireAccount(h, a.tenantId, bookId, id);
      await this.treasury.setAccountStatus(h, a.tenantId, bookId, account.id, status);
    });
  }

  /** INV-35 — the linked account must sit in THIS book's chart, be posting-capable and debit-normal. */
  private async assertValidGlAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ): Promise<void> {
    const ref = await this.treasury.accountIdentity(h, tenantId, bookId, accountIdentityId);
    if (!ref || !ref.isPostingCapable || ref.normalBalance !== 'DEBIT') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
        'The linked GL account must belong to this book’s chart, be posting-capable and debit-normal (asset).',
        { accountIdentityId }
      );
    }
  }

  private async requireAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ): Promise<TreasuryAccountRow> {
    const account = await this.treasury.findAccount(h, tenantId, bookId, id);
    if (!account) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
        'No treasury account with this id exists in scope.',
        { id }
      );
    }
    return account;
  }

  private async requireActiveAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ): Promise<TreasuryAccountRow> {
    const account = await this.requireAccount(h, tenantId, bookId, id);
    if (account.status !== 'ACTIVE') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_ACCOUNT_INACTIVE,
        'This treasury account is inactive.',
        { id }
      );
    }
    return account;
  }

  // ============================================================== documents

  async createDocument(
    actor: AccountingActor,
    bookId: string,
    table: DocTable,
    input: DocInput
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const amount = new Prisma.Decimal(input.amount);
    if (amount.comparedTo(ZERO) <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
        'Amount must be positive.',
        {}
      );
    }
    if (!input.linkedDocId && !input.partyId && !input.counterpartyAccountId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
        'A document needs an AP/AR link, a party or a counterparty account.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      await this.requireActiveAccount(h, a.tenantId, bookId, input.treasuryAccountId);
      const counterpart = await this.resolveCounterpart(h, a.tenantId, bookId, table, input);
      const extra =
        table === 'treasuryPayment'
          ? {
              apPaymentId: input.linkedDocId ?? null,
              beneficiaryName: input.counterpartyName ?? null,
              paymentDate: input.documentDate ? new Date(input.documentDate) : null,
            }
          : table === 'treasuryReceipt'
            ? {
                arReceiptId: input.linkedDocId ?? null,
                payerName: input.counterpartyName ?? null,
                receiptDate: input.documentDate ? new Date(input.documentDate) : null,
              }
            : {};
      return this.treasury.createDoc(h, a.tenantId, table, {
        bookId,
        treasuryAccountId: input.treasuryAccountId,
        method: input.method,
        amount,
        businessDate: new Date(input.businessDate),
        reference: input.reference ?? null,
        partyId: input.partyId ?? null,
        counterpartyAccountId: counterpart,
        createdBy: a.userId,
        ...extra,
      });
    });
  }

  /** The debit/credit counterpart of a standalone doc: party control account or an explicit chart account. */
  private async resolveCounterpart(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    table: DocTable,
    input: DocInput
  ): Promise<string | null> {
    if (input.linkedDocId) {
      const linked =
        table === 'treasuryPayment'
          ? await this.ap.findPayment(h, tenantId, bookId, input.linkedDocId)
          : await this.treasury.prisma(h).arReceipt.findFirst({
              where: { tenantId, bookId, id: input.linkedDocId },
            });
      if (!linked) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
          'The linked AP/AR document does not exist in this book.',
          { linkedDocId: input.linkedDocId }
        );
      }
      return null;
    }
    if (input.counterpartyAccountId) {
      const ref = await this.treasury.accountIdentity(h, tenantId, bookId, input.counterpartyAccountId);
      if (!ref || !ref.isPostingCapable) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
          'The counterparty account must be posting-capable in this book’s chart.',
          { accountIdentityId: input.counterpartyAccountId }
        );
      }
      return input.counterpartyAccountId;
    }
    if (input.partyId) {
      const party = await this.ap.findParty(h, tenantId, bookId, input.partyId);
      if (!party || party.status !== 'ACTIVE') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PARTY_NOT_FOUND,
          'The counterparty party does not exist or is inactive.',
          { partyId: input.partyId }
        );
      }
      return party.controlAccountIdentityId;
    }
    return null;
  }

  async submitDocument(actor: AccountingActor, bookId: string, table: DocTable, id: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const doc = await this.requireDoc(h, a.tenantId, bookId, table, id);
      this.assertDocState(doc.status, ['DRAFT'], 'submit');
      const ok = await this.treasury.transitionDoc(h, a.tenantId, bookId, table, id, ['DRAFT'], {
        status: 'SUBMITTED',
        submittedBy: a.userId,
      });
      if (!ok) this.throwDocState('submit', id);
    });
  }

  async approveDocument(actor: AccountingActor, bookId: string, table: DocTable, id: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const doc = await this.requireDoc(h, a.tenantId, bookId, table, id);
      this.assertDocState(doc.status, ['SUBMITTED'], 'approve');
      if (doc.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a treasury document cannot be its creator.',
          { id }
        );
      }
      const subject =
        table === 'treasuryPayment'
          ? 'TREASURY_PAYMENT'
          : table === 'treasuryReceipt'
            ? 'TREASURY_RECEIPT'
            : 'TREASURY_TRANSFER';
      await this.approvals.recordDocumentApprovalWithin(
        h, a, bookId, subject, id, doc.createdBy as string, null
      );
      const ok = await this.treasury.transitionDoc(h, a.tenantId, bookId, table, id, ['SUBMITTED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
      });
      if (!ok) this.throwDocState('approve', id);
    });
  }

  async executeDocument(
    actor: AccountingActor,
    bookId: string,
    table: DocTable,
    id: string
  ): Promise<{ journalEntryId: string; replayed: boolean }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const kind = table === 'treasuryPayment' ? 'payment' : table === 'treasuryReceipt' ? 'receipt' : 'transfer';
    const key = KEY(kind, id);

    const settled = await this.unitOfWork.run(async (h) => {
      const doc = await this.requireDoc(h, a.tenantId, bookId, table, id);
      if (doc.status === 'EXECUTED') {
        // Duplicate execution is refused — the journal id is returned for truthful reporting.
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_DUPLICATE_EXECUTION,
          'This document is already executed; its journal entry exists.',
          { id, journalEntryId: String(doc.journalEntryId ?? '') }
        );
      }
      this.assertDocState(doc.status, ['APPROVED'], 'execute');
      if (doc.idempotencyKey === key && doc.journalEntryId === null) {
        // Crash between writer and finalize: reconcile by attempting finalize after replay below.
      } else {
        const claimed = await this.treasury.transitionDoc(h, a.tenantId, bookId, table, id, ['APPROVED'], {
          idempotencyKey: key,
        });
        if (!claimed) this.throwDocState('execute', id);
      }
      const accountId =
        table === 'treasuryTransfer'
          ? (doc.sourceAccountId as string)
          : (doc.treasuryAccountId as string);
      const account = await this.requireActiveAccount(h, a.tenantId, bookId, accountId);
      const destAccount =
        table === 'treasuryTransfer'
          ? await this.requireActiveAccount(h, a.tenantId, bookId, doc.destinationAccountId as string)
          : null;
      const journalCode = account.kind === 'CASH' ? 'CASH' : 'BANK';
      const journal = await this.ap.findJournalByCode(h, a.tenantId, bookId, journalCode);
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          `This book has no ${journalCode} register.`,
          {}
        );
      }
      return { doc, account, destAccount, journalId: journal.id } as const;
    });

    const { doc, account, destAccount, journalId } = settled;

    // AP/AR-linked execution: the subledger document posts through its own service —
    // the GL effect is produced ONCE there; treasury records the same entry id.
    const linkedId = (doc['apPaymentId'] ?? doc['arReceiptId']) as string | null;
    if (linkedId) {
      if (table === 'treasuryPayment') {
        await this.apService.postPayment(a, bookId, linkedId);
      } else {
        await this.arService.postReceipt(a, bookId, linkedId);
      }
      const entryId = await this.unitOfWork.run(async (h) => {
        const linked =
          table === 'treasuryPayment'
            ? await this.ap.findPayment(h, a.tenantId, bookId, linkedId)
            : await this.treasury.prisma(h).arReceipt.findFirst({
                where: { tenantId: a.tenantId, bookId, id: linkedId },
                select: { postedEntryId: true },
              });
        const postedEntryId = (linked?.postedEntryId as string | null) ?? null;
        if (!postedEntryId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
            'The linked AP/AR document did not reach POSTED; the key preserves retry.',
            { linkedId }
          );
        }
        const ok = await this.treasury.transitionDoc(h, a.tenantId, bookId, table, id, ['APPROVED'], {
          status: 'EXECUTED',
          executedBy: a.userId,
          journalEntryId: postedEntryId,
        });
        if (!ok) this.throwDocState('execute', id);
        return postedEntryId;
      });
      return { journalEntryId: entryId, replayed: false };
    }

    // Standalone document: durable-key posting through the sole writer.
    try {
      const lines = this.documentLines(table, doc, account, destAccount);
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: new Date(doc.businessDate as unknown as string),
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `Treasury ${kind} ${id}`,
          sourceContext: 'TREASURY',
          sourceType: `TREASURY_${kind.toUpperCase()}`,
          sourceId: id,
          sourceState: 'EXECUTED',
          ruleVersion: `treasury-${kind}-v1`,
        },
        lines,
      });
      await this.unitOfWork.run(async (h) => {
        const ok = await this.treasury.transitionDoc(h, a.tenantId, bookId, table, id, ['APPROVED'], {
          status: 'EXECUTED',
          executedBy: a.userId,
          journalEntryId: outcome.entryId,
        });
        if (!ok) this.throwDocState('execute', id);
      });
      return { journalEntryId: outcome.entryId, replayed: outcome.replayed };
    } catch (error) {
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.treasury.transitionDoc(h, a.tenantId, bookId, table, id, ['APPROVED'], {
            idempotencyKey: null,
          })
        );
      }
      throw error;
    }
  }

  /** Balanced lines for a standalone payment/receipt/transfer (+ optional fee leg). */
  private documentLines(
    table: DocTable,
    doc: Record<string, unknown>,
    account: TreasuryAccountRow,
    destAccount: TreasuryAccountRow | null
  ): PostingLineInput[] {
    const amount = new Prisma.Decimal(doc.amount as string | number).toFixed();
    if (table === 'treasuryTransfer') {
      const out: PostingLineInput[] = [
        { accountIdentityId: (destAccount as TreasuryAccountRow).glAccountIdentityId, debit: amount, credit: '0', lineNo: 1 },
        { accountIdentityId: account.glAccountIdentityId, debit: '0', credit: amount, lineNo: 2 },
      ];
      const fee = doc.feeAmount ? new Prisma.Decimal(doc.feeAmount as string | number) : null;
      if (fee && fee.comparedTo(ZERO) > 0) {
        out.push(
          { accountIdentityId: doc.feeAccountIdentityId as string, debit: fee.toFixed(), credit: '0', lineNo: 3 },
          { accountIdentityId: account.glAccountIdentityId, debit: '0', credit: fee.toFixed(), lineNo: 4 }
        );
      }
      return out;
    }
    const counterpart = doc.counterpartyAccountId as string;
    return table === 'treasuryPayment'
      ? [
          { accountIdentityId: counterpart, debit: amount, credit: '0', lineNo: 1 },
          { accountIdentityId: account.glAccountIdentityId, debit: '0', credit: amount, lineNo: 2 },
        ]
      : [
          { accountIdentityId: account.glAccountIdentityId, debit: amount, credit: '0', lineNo: 1 },
          { accountIdentityId: counterpart, debit: '0', credit: amount, lineNo: 2 },
        ];
  }

  async listDocuments(actor: AccountingActor, bookId: string, table: DocTable) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.treasury.listDocs(h, a.tenantId, bookId, table));
  }

  private async requireDoc(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    table: DocTable,
    id: string
  ): Promise<Record<string, unknown>> {
    const doc = await this.treasury.findDoc(h, tenantId, bookId, table, id);
    if (!doc) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
        'No treasury document with this id exists in scope.',
        { id }
      );
    }
    return doc;
  }

  private assertDocState(status: unknown, allowed: readonly string[], action: string): void {
    if (!allowed.includes(String(status))) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
        `A document in state ${String(status)} cannot ${action}.`,
        {}
      );
    }
  }

  private throwDocState(action: string, id: string): never {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
      `The document changed state concurrently; ${action} refused.`,
      { id }
    );
  }

  // ============================================================== transfers

  async createTransfer(
    actor: AccountingActor,
    bookId: string,
    input: {
      sourceAccountId: string;
      destinationAccountId: string;
      amount: string;
      businessDate: string;
      reference?: string | null;
      feeAmount?: string | null;
      feeAccountIdentityId?: string | null;
    }
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (input.sourceAccountId === input.destinationAccountId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
        'Source and destination cannot be the same account.',
        {}
      );
    }
    const amount = new Prisma.Decimal(input.amount);
    if (amount.comparedTo(ZERO) <= 0) {
      throw postingError(ACCOUNTING_POSTING_ERROR.TREASURY_INVALID, 'Amount must be positive.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const source = await this.requireActiveAccount(h, a.tenantId, bookId, input.sourceAccountId);
      const dest = await this.requireActiveAccount(h, a.tenantId, bookId, input.destinationAccountId);
      if (source.currency !== dest.currency) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
          'Cross-currency transfers require FX configuration; none is available.',
          {}
        );
      }
      const fee = input.feeAmount ? new Prisma.Decimal(input.feeAmount) : null;
      if (fee && fee.comparedTo(ZERO) > 0) {
        if (!input.feeAccountIdentityId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'A transfer fee requires a configured fee account.',
            {}
          );
        }
        const ref = await this.treasury.accountIdentity(h, a.tenantId, bookId, input.feeAccountIdentityId);
        if (!ref || !ref.isPostingCapable) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'The fee account must be posting-capable in this book’s chart.',
            {}
          );
        }
      }
      return this.treasury.createDoc(h, a.tenantId, 'treasuryTransfer', {
        bookId,
        sourceAccountId: source.id,
        destinationAccountId: dest.id,
        amount,
        businessDate: new Date(input.businessDate),
        reference: input.reference ?? null,
        feeAmount: fee && fee.comparedTo(ZERO) > 0 ? fee : null,
        feeAccountIdentityId: input.feeAccountIdentityId ?? null,
        createdBy: a.userId,
      });
    });
  }
}
