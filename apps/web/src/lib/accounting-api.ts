import { coreGet, corePost, corePut } from './core-http';

/**
 * WP-05 STEP D — ACCOUNTING (GL / Party / AP / AR) client for apps/web.
 *
 * MIRRORS THE BACKEND CONTRACT EXACTLY — every route below was read off the
 * controllers in `apps/api/src/modules/accounting/http/` before it was written:
 *
 *   BOOKS / REGISTERS / ACCOUNTS (accounting-gl-admin.controller.ts)
 *     GET  /accounting/gl/books
 *     GET  /accounting/gl/books/:bookId/registers
 *     GET  /accounting/gl/books/:bookId/accounts
 *
 *   JOURNAL ENTRIES (accounting-gl.controller.ts, base :bookId/entries)
 *     GET/POST  entries            GET :entryId          PUT :entryId
 *     POST :entryId/submit|approve|post|void|reverse
 *     POST :entryId/adjustments/approve      POST :entryId/adjust
 *
 *   PERIODS / OPENING / REPORTS (accounting-gl-admin.controller.ts)
 *     GET  :bookId/fiscal-years                 GET  :bookId/periods
 *     POST :bookId/periods/:periodId/close|lock|reopen-approvals|reopen
 *     GET/PUT :bookId/opening-balance(:fiscalYearId)
 *     POST :bookId/opening-balance/:fiscalYearId/reconcile|approve|post
 *     GET  :bookId/trial-balance?periodId=      GET  :bookId/accounts/:aid/statement
 *
 *   PARTIES + AP (accounting-ap.controller.ts, base :bookId/ap)
 *     GET/POST ap/parties            POST ap/parties/:partyId/deactivate
 *     GET/POST ap/invoices           POST ap/invoices/:id/submit|approve|post|void
 *     GET/POST ap/payments           POST ap/payments/:id/submit|approve|post|void
 *     POST ap/payments/:id/allocations
 *     GET ap/parties/:partyId/balance|statement    GET ap/aging    GET ap/unapplied
 *     POST ap/reconcile
 *
 *   AR (accounting-ar.controller.ts, base :bookId/ar) — the same shape with
 *   receipts instead of payments plus GET ar/parties/:partyId/reconcile and
 *   POST ar/receipts/:id/allocations (the AC-AR-02 unapplied-remainder path).
 *
 * MONEY IS A DECIMAL STRING ON THE WIRE. Every amount that leaves this file is a
 * string the server validates (`^-?\d+(\.\d{1,4})?$`); every amount that arrives
 * is rendered verbatim — no client-side arithmetic, no float, ever.
 */

const BASE = '/accounting/gl';

/* --------------------------------- wire types --------------------------------- */

export interface AccountingBook {
  id: string;
  legalEntityId: string;
  framework: string;
  status: string;
  functionalCurrencyCode: string;
}

export interface AccountingRegister {
  id: string;
  code: string;
  name: string;
}

export interface AccountingAccount {
  accountIdentityId: string;
  code: string;
  title: string;
  isControl: boolean;
  normalBalance: string;
}

export interface AccountingFiscalYear {
  id: string;
  yearLabel: string;
  startDate: string;
  endDate: string;
  status: string;
}

export interface AccountingPeriod {
  id: string;
  fiscalYearId: string;
  periodNumber: number;
  startDate: string;
  endDate: string;
  status: string;
}

export interface JournalEntryLine {
  id?: string;
  lineNo: number;
  accountIdentityId: string;
  debit: string;
  credit: string;
  currencyCode?: string | null;
  description?: string | null;
  partyRef?: string | null;
  [key: string]: unknown;
}

export interface JournalEntry {
  id: string;
  journalId: string;
  entryNumber: string;
  businessDate: string;
  description?: string | null;
  status: string;
  entryType: string;
  sourceContext?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  sourceState?: string | null;
  ruleVersion?: string | null;
  reversalOfEntryId?: string | null;
  createdByUserId?: string;
  approvedByUserId?: string | null;
  rejectionReason?: string | null;
  lines?: JournalEntryLine[];
  [key: string]: unknown;
}

export interface PostingOutcome {
  entryId?: string;
  postingResultId?: string;
  status?: string;
  idempotencyKey?: string;
  [key: string]: unknown;
}

export interface OpeningBalanceDocument {
  fiscalYearId?: string;
  status?: string;
  lines?: { accountIdentityId: string; debit: string; credit: string }[];
  difference?: string;
  postedEntryId?: string | null;
  [key: string]: unknown;
}

export interface TrialBalance {
  items: { accountIdentityId: string; debit: string; credit: string; balance: string }[];
  totalDebit: string;
  totalCredit: string;
  difference: string;
}

export interface AccountStatement {
  items: {
    entryId: string;
    entryNumber: string;
    businessDate: string;
    description: string | null;
    lineNo: number;
    debit: string;
    credit: string;
    runningBalance: string;
  }[];
  closingBalance: string;
}

export interface AccountingParty {
  id: string;
  kind: 'CUSTOMER' | 'SUPPLIER' | 'OTHER';
  name: string;
  status: string;
  sourceType?: string | null;
  sourceId?: string | null;
  controlAccountIdentityId: string;
  currencyCode?: string | null;
  paymentTerms?: string | null;
  creditLimit?: string | null;
  [key: string]: unknown;
}

export interface SubledgerInvoice {
  id: string;
  partyId: string;
  partyName?: string;
  invoiceNumber: string;
  businessDate: string;
  dueDate?: string | null;
  currencyCode: string;
  status: string;
  totalAmount: string;
  taxTotal?: string;
  outstanding?: string;
  postedEntryId?: string | null;
  partyNameSnapshot?: string;
  partyRefSnapshot?: string;
  lines?: {
    id: string;
    lineNo: number;
    accountIdentityId: string;
    description?: string | null;
    amount: string;
    quantity?: string | null;
    unitPrice?: string | null;
    taxCode?: string | null;
    purchaseLineId?: string | null;
  }[];
  [key: string]: unknown;
}

export interface SubledgerMoneyDoc {
  id: string;
  partyId: string;
  method: string;
  businessDate: string;
  amount: string;
  unapplied?: string;
  currencyCode: string;
  counterAccountIdentityId: string;
  reference?: string | null;
  status: string;
  partyNameSnapshot?: string;
  postedEntryId?: string | null;
  allocations?: { invoiceId: string; amount: string }[];
  [key: string]: unknown;
}

export interface AgingBucket {
  bucket: 'CURRENT' | 'DAYS_1_30' | 'DAYS_31_60' | 'DAYS_61_90' | 'OVER_90';
  count: number;
  amount: string;
}

export interface StatementItem {
  date: string;
  kind: 'INVOICE' | 'PAYMENT' | 'RECEIPT';
  documentId: string;
  reference: string;
  debit: string;
  credit: string;
  runningBalance: string;
}

export interface UnappliedDoc {
  paymentId?: string;
  receiptId?: string;
  partyId: string;
  partyName: string;
  businessDate: string;
  amount: string;
  unapplied: string;
  method: string;
  reference?: string | null;
}

export interface ArReconciliation {
  subledger: string;
  glBalance: string;
  difference: string;
  reconciled: boolean;
}

/* ------------------------------------ GL ------------------------------------- */

export const fetchBooks = () => coreGet<{ items: AccountingBook[] }>(`${BASE}/books`);
export const fetchRegisters = (bookId: string) =>
  coreGet<{ items: AccountingRegister[] }>(`${BASE}/books/${bookId}/registers`);
export const fetchAccounts = (bookId: string) =>
  coreGet<{ items: AccountingAccount[] }>(`${BASE}/books/${bookId}/accounts`);
export const fetchFiscalYears = (bookId: string) =>
  coreGet<{ items: AccountingFiscalYear[] }>(`${BASE}/books/${bookId}/fiscal-years`);
export const fetchPeriods = (bookId: string, fiscalYearId?: string) =>
  coreGet<{ items: AccountingPeriod[] }>(
    `${BASE}/books/${bookId}/periods${fiscalYearId ? `?fiscalYearId=${fiscalYearId}` : ''}`
  );

export const fetchEntries = (
  bookId: string,
  q: { journalId?: string; status?: string; entryType?: string } = {}
) =>
  coreGet<{ items: JournalEntry[] }>(
    `${BASE}/books/${bookId}/entries?${new URLSearchParams(
      Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>
    )}`
  );
export const fetchEntry = async (bookId: string, entryId: string) => {
  const res = await coreGet<{ entry: JournalEntry; lines: JournalEntryLine[] }>(
    `${BASE}/books/${bookId}/entries/${entryId}`
  );
  return { ...res.entry, lines: res.lines } as JournalEntry;
};

export interface CreateEntryInput {
  bookId: string;
  journalId: string;
  businessDate: string;
  description?: string;
  idempotencyKey: string;
  lines: {
    accountIdentityId: string;
    debit: string;
    credit: string;
    currencyCode?: string;
    description?: string;
  }[];
}
export const createEntry = (input: CreateEntryInput) =>
  corePost<{ entry: { entryId: string; entryNumber: string; status: string } }>(
    `${BASE}/books/${input.bookId}/entries`,
    input
  );
export const updateEntry = (
  bookId: string,
  entryId: string,
  input: { description?: string; lines?: CreateEntryInput['lines'] }
) => corePut<{ entry: JournalEntry }>(`${BASE}/books/${bookId}/entries/${entryId}`, input);
export const submitEntry = (bookId: string, entryId: string) =>
  corePost<{ entry: JournalEntry }>(`${BASE}/books/${bookId}/entries/${entryId}/submit`, {});
export const approveEntry = (bookId: string, entryId: string) =>
  corePost<{ entry: JournalEntry }>(`${BASE}/books/${bookId}/entries/${entryId}/approve`, {});
// Step E — STABLE keys per logical action: a retry of the same user action must reuse
// the same idempotency key, so one-shot postings derive the key from the document id
// (matching the server's own `…:posted:v1` convention) rather than a fresh UUID.
export const postEntry = (bookId: string, entryId: string) =>
  corePost<{ posting: PostingOutcome }>(`${BASE}/books/${bookId}/entries/${entryId}/post`, {
    idempotencyKey: `ui:post:${entryId}`,
  });
export const voidEntry = (bookId: string, entryId: string, reason: string) =>
  corePost<{ entry: JournalEntry }>(`${BASE}/books/${bookId}/entries/${entryId}/void`, { reason });
export const reverseEntry = (
  bookId: string,
  entryId: string,
  input: { reason: string; businessDate: string; idempotencyKey: string; journalId?: string }
) => corePost<{ posting: PostingOutcome }>(`${BASE}/books/${bookId}/entries/${entryId}/reverse`, input);
export const approveAdjustment = (bookId: string, entryId: string, reason: string) =>
  corePost<{ approvalId: string }>(
    `${BASE}/books/${bookId}/entries/${entryId}/adjustments/approve`,
    { reason }
  );
export const adjustEntry = (
  bookId: string,
  entryId: string,
  input: { reason: string; businessDate: string; idempotencyKey: string; approvalId: string; lines: CreateEntryInput['lines'] }
) => corePost<{ posting: PostingOutcome }>(`${BASE}/books/${bookId}/entries/${entryId}/adjust`, input);

export const closePeriod = (bookId: string, periodId: string) =>
  corePost<unknown>(`${BASE}/books/${bookId}/periods/${periodId}/close`, {});
export const lockPeriod = (bookId: string, periodId: string) =>
  corePost<unknown>(`${BASE}/books/${bookId}/periods/${periodId}/lock`, {});
export const requestPeriodReopen = (bookId: string, periodId: string, preparedByUserId: string, reason: string) =>
  corePost<unknown>(`${BASE}/books/${bookId}/periods/${periodId}/reopen-approvals`, {
    preparedByUserId,
    reason,
  });
export const reopenPeriod = (bookId: string, periodId: string, reason: string) =>
  corePost<unknown>(`${BASE}/books/${bookId}/periods/${periodId}/reopen`, { reason });

export const fetchOpening = (bookId: string, fiscalYearId: string) =>
  coreGet<{ document: OpeningBalanceDocument }>(
    `${BASE}/books/${bookId}/opening-balance/${fiscalYearId}`
  );
export const upsertOpening = (
  bookId: string,
  input: { fiscalYearId: string; lines: { accountIdentityId: string; debit: string; credit: string }[] }
) => corePut<{ document: OpeningBalanceDocument }>(`${BASE}/books/${bookId}/opening-balance`, input);
export const reconcileOpening = (bookId: string, fiscalYearId: string, difference?: string) =>
  corePost<{ document: OpeningBalanceDocument }>(
    `${BASE}/books/${bookId}/opening-balance/${fiscalYearId}/reconcile`,
    difference ? { difference } : {}
  );
export const approveOpening = (bookId: string, fiscalYearId: string) =>
  corePost<{ document: OpeningBalanceDocument }>(
    `${BASE}/books/${bookId}/opening-balance/${fiscalYearId}/approve`,
    {}
  );
export const postOpening = (bookId: string, fiscalYearId: string, input: { idempotencyKey: string; journalId?: string }) =>
  corePost<{ document: OpeningBalanceDocument }>(
    `${BASE}/books/${bookId}/opening-balance/${fiscalYearId}/post`,
    input
  );

export const fetchTrialBalance = (bookId: string, periodId: string) =>
  coreGet<TrialBalance>(`${BASE}/books/${bookId}/trial-balance?periodId=${periodId}`);
export const fetchAccountStatement = (bookId: string, accountIdentityId: string, periodId?: string) =>
  coreGet<AccountStatement>(
    `${BASE}/books/${bookId}/accounts/${accountIdentityId}/statement${periodId ? `?periodId=${periodId}` : ''}`
  );

/* --------------------------------- Parties ----------------------------------- */

const parties = (bookId: string) => `${BASE}/books/${bookId}/ap/parties`;

export const fetchParties = (bookId: string, kind?: string) =>
  coreGet<{ items: AccountingParty[] }>(`${parties(bookId)}${kind ? `?kind=${kind}` : ''}`);
export const fetchParty = (bookId: string, partyId: string) =>
  coreGet<{ party: AccountingParty }>(`${parties(bookId)}/${partyId}`);
export const createParty = (
  bookId: string,
  input: {
    kind: 'CUSTOMER' | 'SUPPLIER' | 'OTHER';
    name: string;
    controlAccountIdentityId: string;
    sourceType?: string;
    sourceId?: string;
    currencyCode?: string;
    paymentTerms?: string;
    creditLimit?: string;
  }
) => corePost<{ partyId: string }>(parties(bookId), input);
export const deactivateParty = (bookId: string, partyId: string) =>
  corePost<{ deactivated: boolean }>(`${parties(bookId)}/${partyId}/deactivate`, {});

/* ----------------------------------- AP -------------------------------------- */

const ap = (bookId: string) => `${BASE}/books/${bookId}/ap`;

export const fetchApInvoices = (bookId: string, q: { partyId?: string; status?: string } = {}) =>
  coreGet<{ items: SubledgerInvoice[] }>(
    `${ap(bookId)}/invoices?${new URLSearchParams(
      Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>
    )}`
  );
export const fetchApInvoice = (bookId: string, invoiceId: string) =>
  coreGet<{ invoice: SubledgerInvoice }>(`${ap(bookId)}/invoices/${invoiceId}`);
export const createApInvoice = (
  bookId: string,
  input: {
    partyId: string;
    invoiceNumber: string;
    supplierRef?: string;
    businessDate: string;
    dueDate?: string;
    currencyCode: string;
    pricesIncludeTax?: boolean;
    lines: { accountIdentityId: string; amount: string; description?: string; taxCode?: string }[];
  }
) => corePost<{ invoiceId: string }>(`${ap(bookId)}/invoices`, input);
const apInvoiceAction = (bookId: string, invoiceId: string, action: string, body: object = {}) =>
  corePost<unknown>(`${ap(bookId)}/invoices/${invoiceId}/${action}`, body);
export const submitApInvoice = (b: string, i: string) => apInvoiceAction(b, i, 'submit');
export const approveApInvoice = (b: string, i: string, reason?: string) =>
  apInvoiceAction(b, i, 'approve', reason ? { reason } : {});
export const postApInvoice = (b: string, i: string) => apInvoiceAction(b, i, 'post');
export const voidApInvoice = (b: string, i: string) => apInvoiceAction(b, i, 'void');

export const fetchApPayments = (bookId: string, q: { partyId?: string; status?: string } = {}) =>
  coreGet<{ items: SubledgerMoneyDoc[] }>(
    `${ap(bookId)}/payments?${new URLSearchParams(
      Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>
    )}`
  );
export const fetchApPayment = (bookId: string, paymentId: string) =>
  coreGet<{ payment: SubledgerMoneyDoc }>(`${ap(bookId)}/payments/${paymentId}`);
export const createApPayment = (
  bookId: string,
  input: {
    partyId: string;
    method: string;
    businessDate: string;
    amount: string;
    currencyCode: string;
    counterAccountIdentityId: string;
    reference?: string;
    allocations?: { invoiceId: string; amount: string }[];
  }
) => corePost<{ paymentId: string }>(`${ap(bookId)}/payments`, input);
const apPaymentAction = (bookId: string, paymentId: string, action: string, body: object = {}) =>
  corePost<unknown>(`${ap(bookId)}/payments/${paymentId}/${action}`, body);
export const submitApPayment = (b: string, p: string) => apPaymentAction(b, p, 'submit');
export const approveApPayment = (b: string, p: string, reason?: string) =>
  apPaymentAction(b, p, 'approve', reason ? { reason } : {});
export const postApPayment = (b: string, p: string) => apPaymentAction(b, p, 'post');
export const voidApPayment = (b: string, p: string) => apPaymentAction(b, p, 'void');
export const applyApPaymentAllocation = (bookId: string, paymentId: string, invoiceId: string, amount: string) =>
  corePost<{ allocated: boolean }>(`${ap(bookId)}/payments/${paymentId}/allocations`, {
    invoiceId,
    amount,
  });

export const fetchApPartyBalance = (bookId: string, partyId: string) =>
  coreGet<{ debit: string; credit: string; balance: string }>(
    `${ap(bookId)}/parties/${partyId}/balance`
  );
export const fetchApStatement = (bookId: string, partyId: string) =>
  coreGet<{ items: StatementItem[] }>(`${ap(bookId)}/parties/${partyId}/statement`);
export const fetchApAging = (bookId: string, q: { partyId?: string; asOf?: string } = {}) =>
  coreGet<{ buckets: AgingBucket[] }>(
    `${ap(bookId)}/aging?${new URLSearchParams(
      Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>
    )}`
  );
export const fetchApUnapplied = (bookId: string, partyId?: string) =>
  coreGet<{ items: UnappliedDoc[] }>(`${ap(bookId)}/unapplied${partyId ? `?partyId=${partyId}` : ''}`);
export const reconcileAp = (bookId: string) =>
  corePost<{ invoicesFinalized: number; paymentsFinalized: number }>(`${ap(bookId)}/reconcile`, {});

/* ----------------------------------- AR -------------------------------------- */

const ar = (bookId: string) => `${BASE}/books/${bookId}/ar`;

export const fetchArInvoices = (bookId: string, q: { partyId?: string; status?: string } = {}) =>
  coreGet<{ items: SubledgerInvoice[] }>(
    `${ar(bookId)}/invoices?${new URLSearchParams(
      Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>
    )}`
  );
export const fetchArInvoice = (bookId: string, invoiceId: string) =>
  coreGet<{ invoice: SubledgerInvoice }>(`${ar(bookId)}/invoices/${invoiceId}`);
export const createArInvoice = (
  bookId: string,
  input: {
    partyId: string;
    invoiceNumber: string;
    customerRef?: string;
    businessDate: string;
    dueDate?: string;
    currencyCode: string;
    pricesIncludeTax?: boolean;
    lines: { accountIdentityId: string; amount: string; description?: string; taxCode?: string }[];
  }
) => corePost<{ invoiceId: string }>(`${ar(bookId)}/invoices`, input);
const arInvoiceAction = (bookId: string, invoiceId: string, action: string, body: object = {}) =>
  corePost<unknown>(`${ar(bookId)}/invoices/${invoiceId}/${action}`, body);
export const submitArInvoice = (b: string, i: string) => arInvoiceAction(b, i, 'submit');
export const approveArInvoice = (b: string, i: string, reason?: string) =>
  arInvoiceAction(b, i, 'approve', reason ? { reason } : {});
export const postArInvoice = (b: string, i: string) => arInvoiceAction(b, i, 'post');
export const voidArInvoice = (b: string, i: string) => arInvoiceAction(b, i, 'void');

export const fetchArReceipts = (bookId: string, q: { partyId?: string; status?: string } = {}) =>
  coreGet<{ items: SubledgerMoneyDoc[] }>(
    `${ar(bookId)}/receipts?${new URLSearchParams(
      Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>
    )}`
  );
export const fetchArReceipt = (bookId: string, receiptId: string) =>
  coreGet<{ receipt: SubledgerMoneyDoc }>(`${ar(bookId)}/receipts/${receiptId}`);
export const createArReceipt = (
  bookId: string,
  input: {
    partyId: string;
    method: string;
    businessDate: string;
    amount: string;
    currencyCode: string;
    counterAccountIdentityId: string;
    reference?: string;
    allocations?: { invoiceId: string; amount: string }[];
  }
) => corePost<{ receiptId: string }>(`${ar(bookId)}/receipts`, input);
const arReceiptAction = (bookId: string, receiptId: string, action: string, body: object = {}) =>
  corePost<unknown>(`${ar(bookId)}/receipts/${receiptId}/${action}`, body);
export const submitArReceipt = (b: string, r: string) => arReceiptAction(b, r, 'submit');
export const approveArReceipt = (b: string, r: string, reason?: string) =>
  arReceiptAction(b, r, 'approve', reason ? { reason } : {});
export const postArReceipt = (b: string, r: string) => arReceiptAction(b, r, 'post');
export const voidArReceipt = (b: string, r: string) => arReceiptAction(b, r, 'void');
export const applyArReceiptAllocation = (bookId: string, receiptId: string, invoiceId: string, amount: string) =>
  corePost<{ allocated: boolean }>(`${ar(bookId)}/receipts/${receiptId}/allocations`, {
    invoiceId,
    amount,
  });

export const fetchArPartyBalance = (bookId: string, partyId: string) =>
  coreGet<{ debit: string; credit: string; balance: string }>(
    `${ar(bookId)}/parties/${partyId}/balance`
  );
export const fetchArStatement = (bookId: string, partyId: string) =>
  coreGet<{ items: StatementItem[] }>(`${ar(bookId)}/parties/${partyId}/statement`);
export const fetchArAging = (bookId: string, q: { partyId?: string; asOf?: string } = {}) =>
  coreGet<{ buckets: AgingBucket[] }>(
    `${ar(bookId)}/aging?${new URLSearchParams(
      Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>
    )}`
  );
export const fetchArUnapplied = (bookId: string, partyId?: string) =>
  coreGet<{ items: UnappliedDoc[] }>(`${ar(bookId)}/unapplied${partyId ? `?partyId=${partyId}` : ''}`);
export const fetchArReconciliation = (bookId: string, partyId: string) =>
  coreGet<ArReconciliation>(`${ar(bookId)}/parties/${partyId}/reconcile`);
export const reconcileAr = (bookId: string) =>
  corePost<{ invoicesFinalized: number; receiptsFinalized: number }>(`${ar(bookId)}/reconcile`, {});
