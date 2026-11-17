import { coreGet, corePost, corePut } from './core-http';

/**
 * PHASE 6 — TREASURY & BANKING client for apps/web.
 *
 * MIRRORS `accounting-treasury.controller.ts` exactly — every route below was
 * read off the controller before it was written:
 *
 *   base: /accounting/gl/books/:bookId/treasury
 *     GET/POST  accounts            PUT  accounts/:id/status
 *     GET/POST  payments            POST payments/:id/submit|approve|execute
 *     GET/POST  receipts            POST receipts/:id/submit|approve|execute
 *     GET/POST  transfers           POST transfers/:id/submit|approve|execute
 *     GET/POST  checks              POST checks/:id/transition
 *     GET       statements          GET  statements/:id
 *     POST      statements/import
 *     GET/POST  reconciliations     POST reconciliations/:id/auto-match|match|
 *                                   unmatch|classify|reject-line|submit|approve
 *     GET/POST  petty/funds
 *     GET/POST  petty/vouchers      POST petty/vouchers/:id/submit|approve|post
 *
 * MONEY IS A DECIMAL STRING ON THE WIRE — same contract as accounting-api.ts.
 */

const BASE = '/accounting/gl';
const tr = (bookId: string) => `${BASE}/books/${bookId}/treasury`;

/* --------------------------------- wire types -------------------------------- */

export interface TreasuryAccount {
  id: string;
  kind: 'CASH' | 'BANK';
  name: string;
  status: 'ACTIVE' | 'INACTIVE';
  currency: string;
  glAccountIdentityId: string;
  bankName: string | null;
  branch: string | null;
  iban: string | null;
  accountNumber: string | null;
  overdraftLimit: string;
  glBalance?: string;
}

export interface TreasuryMoneyDoc {
  id: string;
  status: string;
  method: string;
  amount: string;
  businessDate: string;
  reference: string | null;
  counterpartyName: string | null;
  beneficiaryName?: string | null;
  payerName?: string | null;
  partyId?: string | null;
  journalEntryId: string | null;
  treasuryAccountId: string;
}

export interface TreasuryTransfer {
  id: string;
  status: string;
  amount: string;
  feeAmount: string;
  businessDate: string;
  reference: string | null;
  sourceAccountId: string;
  destinationAccountId: string;
  journalEntryId: string | null;
}

export interface TreasuryCheck {
  id: string;
  status: string;
  direction: 'ISSUED' | 'RECEIVED';
  number: string;
  series: string | null;
  beneficiary: string;
  amount: string;
  currency: string;
  issueDate: string;
  dueDate: string | null;
}

export interface BankStatement {
  id: string;
  treasuryAccountId: string;
  periodStart: string;
  periodEnd: string;
  openingBalance: string;
  closingBalance: string;
  formatVersion: string;
  fileName: string | null;
  status: string;
  lineCount?: number;
}

export interface BankStatementLine {
  id: string;
  rowNo: number;
  transactionDate: string;
  amount: string;
  direction: 'DEBIT' | 'CREDIT';
  reference: string | null;
  description: string | null;
  state: string;
  classification: string | null;
  rejectReason: string | null;
  journalLineId: string | null;
}

export interface BankReconciliation {
  id: string;
  status: string;
  treasuryAccountId: string;
  statementId: string;
  statementClosingBalance: string | null;
  glBalance: string | null;
  difference: string | null;
}

export interface PettyFund {
  id: string;
  name: string;
  status: string;
  floatAmount: string;
  treasuryAccountId: string;
  custodianUserId: string;
}

export interface PettyVoucher {
  id: string;
  fundId: string;
  kind: 'EXPENSE' | 'REPLENISHMENT' | 'VARIANCE';
  status: string;
  description: string;
  amount: string;
  businessDate: string;
}

/* --------------------------------- accounts ---------------------------------- */

export const fetchTreasuryAccounts = (bookId: string, kind?: 'CASH' | 'BANK') =>
  coreGet<TreasuryAccount[]>(`${tr(bookId)}/accounts${kind ? `?kind=${kind}` : ''}`);

export const createTreasuryAccount = (
  bookId: string,
  input: {
    kind: 'CASH' | 'BANK';
    name: string;
    currency: string;
    glAccountIdentityId: string;
    bankName?: string;
    branch?: string;
    accountNumber?: string;
    iban?: string;
  }
) => corePost<{ id: string }>(`${tr(bookId)}/accounts`, input);

export const setTreasuryAccountStatus = (bookId: string, id: string, status: 'ACTIVE' | 'INACTIVE') =>
  corePut<unknown>(`${tr(bookId)}/accounts/${id}/status`, { status });

/* ----------------------------- payments / receipts --------------------------- */

export type MoneyAction = 'submit' | 'approve' | 'execute';

export const fetchTreasuryPayments = (bookId: string) =>
  coreGet<TreasuryMoneyDoc[]>(`${tr(bookId)}/payments`);
export const fetchTreasuryReceipts = (bookId: string) =>
  coreGet<TreasuryMoneyDoc[]>(`${tr(bookId)}/receipts`);

export const createTreasuryPayment = (
  bookId: string,
  input: {
    treasuryAccountId: string;
    method: 'CASH' | 'TRANSFER' | 'CHEQUE' | 'CARD';
    amount: string;
    businessDate: string;
    reference?: string;
    counterpartyName?: string;
    partyId?: string;
    linkedDocId?: string;
    counterpartyAccountId?: string;
  }
) => corePost<{ id: string }>(`${tr(bookId)}/payments`, input);

export const createTreasuryReceipt = (bookId: string, input: Parameters<typeof createTreasuryPayment>[1]) =>
  corePost<{ id: string }>(`${tr(bookId)}/receipts`, input);

export const actTreasuryPayment = (bookId: string, id: string, action: MoneyAction) =>
  corePost<Record<string, unknown>>(`${tr(bookId)}/payments/${id}/${action}`, {});
export const actTreasuryReceipt = (bookId: string, id: string, action: MoneyAction) =>
  corePost<Record<string, unknown>>(`${tr(bookId)}/receipts/${id}/${action}`, {});

/* --------------------------------- transfers --------------------------------- */

export const fetchTreasuryTransfers = (bookId: string) =>
  coreGet<TreasuryTransfer[]>(`${tr(bookId)}/transfers`);

export const createTreasuryTransfer = (
  bookId: string,
  input: {
    sourceAccountId: string;
    destinationAccountId: string;
    amount: string;
    businessDate: string;
    reference?: string;
    feeAmount?: string;
    feeAccountIdentityId?: string;
  }
) => corePost<{ id: string }>(`${tr(bookId)}/transfers`, input);

export const actTreasuryTransfer = (bookId: string, id: string, action: MoneyAction) =>
  corePost<Record<string, unknown>>(`${tr(bookId)}/transfers/${id}/${action}`, {});

/* ----------------------------------- checks ----------------------------------- */

export const fetchTreasuryChecks = (bookId: string) =>
  coreGet<TreasuryCheck[]>(`${tr(bookId)}/checks`);

export const registerTreasuryCheck = (
  bookId: string,
  input: {
    treasuryAccountId: string;
    direction: 'ISSUED' | 'RECEIVED';
    number: string;
    beneficiary: string;
    amount: string;
    currency: string;
    issueDate: string;
    series?: string;
    dueDate?: string;
  }
) => corePost<{ id: string }>(`${tr(bookId)}/checks`, input);

export const transitionTreasuryCheck = (
  bookId: string,
  id: string,
  input: {
    toStatus: 'DELIVERED' | 'DEPOSITED' | 'CLEARED' | 'RETURNED' | 'CANCELLED';
    note?: string;
    contraAccountIdentityId?: string;
  }
) => corePost<Record<string, unknown>>(`${tr(bookId)}/checks/${id}/transition`, input);

/* --------------------------------- statements --------------------------------- */

export const fetchStatements = (bookId: string) =>
  coreGet<BankStatement[]>(`${tr(bookId)}/statements`);

export const fetchStatement = (bookId: string, id: string) =>
  coreGet<{ statement: BankStatement; lines: BankStatementLine[] }>(`${tr(bookId)}/statements/${id}`);

export const importStatement = (
  bookId: string,
  input: {
    treasuryAccountId: string;
    periodStart: string;
    periodEnd: string;
    openingBalance: string;
    closingBalance: string;
    formatVersion: string;
    fileName?: string;
    rows: {
      transactionDate: string;
      valueDate?: string;
      amount: string;
      direction: 'DEBIT' | 'CREDIT';
      reference?: string;
      description?: string;
      dedupKey: string;
    }[];
  }
) => corePost<{ id: string; imported: number; rejected: { rowNo: number; reason: string }[] }>(
  `${tr(bookId)}/statements/import`,
  input
);

/* ------------------------------- reconciliations ------------------------------ */

export const fetchReconciliations = (bookId: string) =>
  coreGet<BankReconciliation[]>(`${tr(bookId)}/reconciliations`);

export const createReconciliation = (bookId: string, input: { treasuryAccountId: string; statementId: string }) =>
  corePost<{ id: string }>(`${tr(bookId)}/reconciliations`, input);

export const autoMatchReconciliation = (bookId: string, id: string) =>
  corePost<Record<string, unknown>>(`${tr(bookId)}/reconciliations/${id}/auto-match`, {});

export const manualMatchLine = (bookId: string, id: string, lineId: string, journalLineId: string) =>
  corePost<unknown>(`${tr(bookId)}/reconciliations/${id}/match`, { lineId, journalLineId });

export const unmatchLine = (bookId: string, id: string, lineId: string) =>
  corePost<unknown>(`${tr(bookId)}/reconciliations/${id}/unmatch`, { lineId });

export const classifyLine = (
  bookId: string,
  id: string,
  input: {
    lineId: string;
    classification: 'TIMING' | 'BANK_ERROR' | 'FEE' | 'INTEREST' | 'OTHER';
    reason: string;
    contraAccountIdentityId?: string;
  }
) => corePost<unknown>(`${tr(bookId)}/reconciliations/${id}/classify`, input);

export const rejectLine = (bookId: string, id: string, lineId: string, reason: string) =>
  corePost<unknown>(`${tr(bookId)}/reconciliations/${id}/reject-line`, { lineId, reason });

export const submitReconciliation = (bookId: string, id: string) =>
  corePost<unknown>(`${tr(bookId)}/reconciliations/${id}/submit`, {});

export const approveReconciliation = (bookId: string, id: string) =>
  corePost<unknown>(`${tr(bookId)}/reconciliations/${id}/approve`, {});

/* ---------------------------------- petty cash -------------------------------- */

export const fetchPettyFunds = (bookId: string) => coreGet<PettyFund[]>(`${tr(bookId)}/petty/funds`);

export const createPettyFund = (
  bookId: string,
  input: { name: string; custodianUserId: string; treasuryAccountId: string; floatAmount: string }
) => corePost<{ id: string }>(`${tr(bookId)}/petty/funds`, input);

export const fetchPettyVouchers = (bookId: string, fundId?: string) =>
  coreGet<PettyVoucher[]>(`${tr(bookId)}/petty/vouchers${fundId ? `?fundId=${fundId}` : ''}`);

export const createPettyVoucher = (
  bookId: string,
  input: {
    fundId: string;
    kind: 'EXPENSE' | 'REPLENISHMENT' | 'VARIANCE';
    description: string;
    amount: string;
    businessDate: string;
    accountIdentityId?: string;
    sourceAccountId?: string;
  }
) => corePost<{ id: string }>(`${tr(bookId)}/petty/vouchers`, input);

export const actPettyVoucher = (bookId: string, id: string, action: 'submit' | 'approve' | 'post') =>
  corePost<Record<string, unknown>>(`${tr(bookId)}/petty/vouchers/${id}/${action}`, {});
