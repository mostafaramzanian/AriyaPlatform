'use client';

/**
 * AP and AR are structurally identical surfaces — invoices, money documents
 * (payments / receipts), allocations, aging, unapplied remainders, statements.
 * This adapter names the API pair once so the views stay single-sourced; the
 * Persian copy differs per side and is supplied by the caller.
 *
 * The two APIs return differently-NAMED payload keys (`paymentId`/`receiptId`,
 * `payment`/`receipt`) so the adapter's money-doc functions return a normalized
 * `{ docId, doc }` shape — the views never see the difference.
 */
import * as api from '@/lib/accounting-api';
import type { SubledgerInvoice, SubledgerMoneyDoc, AgingBucket, StatementItem, UnappliedDoc } from '@/lib/accounting-api';

export type SubledgerSide = 'ap' | 'ar';

export interface InvoiceInput {
  partyId: string;
  invoiceNumber: string;
  businessDate: string;
  dueDate?: string;
  currencyCode: string;
  pricesIncludeTax?: boolean;
  lines: { accountIdentityId: string; amount: string; description?: string; taxCode?: string }[];
}

export interface MoneyDocInput {
  partyId: string;
  method: string;
  businessDate: string;
  amount: string;
  currencyCode: string;
  counterAccountIdentityId: string;
  reference?: string;
  allocations?: { invoiceId: string; amount: string }[];
}

export interface MoneyDocResponse {
  docId: string;
  doc: SubledgerMoneyDoc;
}

export interface SubledgerApi {
  listInvoices: (
    bookId: string,
    q: { partyId?: string; status?: string }
  ) => Promise<{ items: SubledgerInvoice[] }>;
  getInvoice: (bookId: string, invoiceId: string) => Promise<{ invoice: SubledgerInvoice }>;
  createInvoice: (bookId: string, input: InvoiceInput) => Promise<{ invoiceId: string }>;
  submitInvoice: (b: string, i: string) => Promise<unknown>;
  approveInvoice: (b: string, i: string, reason?: string) => Promise<unknown>;
  postInvoice: (b: string, i: string) => Promise<unknown>;
  voidInvoice: (b: string, i: string) => Promise<unknown>;

  listMoneyDocs: (
    bookId: string,
    q: { partyId?: string; status?: string }
  ) => Promise<{ items: SubledgerMoneyDoc[] }>;
  getMoneyDoc: (bookId: string, docId: string) => Promise<MoneyDocResponse>;
  createMoneyDoc: (bookId: string, input: MoneyDocInput) => Promise<{ docId: string }>;
  submitMoneyDoc: (b: string, p: string) => Promise<unknown>;
  approveMoneyDoc: (b: string, p: string, reason?: string) => Promise<unknown>;
  postMoneyDoc: (b: string, p: string) => Promise<unknown>;
  voidMoneyDoc: (b: string, p: string) => Promise<unknown>;
  applyAllocation: (bookId: string, docId: string, invoiceId: string, amount: string) => Promise<unknown>;

  partyBalance: (bookId: string, partyId: string) => Promise<{ debit: string; credit: string; balance: string }>;
  partyStatement: (bookId: string, partyId: string) => Promise<{ items: StatementItem[] }>;
  aging: (bookId: string, q: { partyId?: string; asOf?: string }) => Promise<{ buckets: AgingBucket[] }>;
  unapplied: (bookId: string, partyId?: string) => Promise<{ items: UnappliedDoc[] }>;
  reconcile: (bookId: string) => Promise<unknown>;

  partyKind: 'SUPPLIER' | 'CUSTOMER';
  readPerm: string;
  managePerm: string;
  approvePerm: string;
  executePerm: string;
}

export const AP_API: SubledgerApi = {
  listInvoices: api.fetchApInvoices,
  getInvoice: api.fetchApInvoice,
  createInvoice: api.createApInvoice,
  submitInvoice: api.submitApInvoice,
  approveInvoice: api.approveApInvoice,
  postInvoice: api.postApInvoice,
  voidInvoice: api.voidApInvoice,
  listMoneyDocs: api.fetchApPayments,
  getMoneyDoc: async (bookId, docId) => {
    const r = await api.fetchApPayment(bookId, docId);
    return { docId, doc: r.payment };
  },
  createMoneyDoc: async (bookId, input) => {
    const r = await api.createApPayment(bookId, input);
    return { docId: r.paymentId };
  },
  submitMoneyDoc: api.submitApPayment,
  approveMoneyDoc: api.approveApPayment,
  postMoneyDoc: api.postApPayment,
  voidMoneyDoc: api.voidApPayment,
  applyAllocation: api.applyApPaymentAllocation,
  partyBalance: api.fetchApPartyBalance,
  partyStatement: api.fetchApStatement,
  aging: api.fetchApAging,
  unapplied: api.fetchApUnapplied,
  reconcile: api.reconcileAp,
  partyKind: 'SUPPLIER',
  readPerm: 'financial.ap.read',
  managePerm: 'financial.ap.manage',
  approvePerm: 'financial.ap.approve',
  executePerm: 'financial.ap.payment.execute',
};

export const AR_API: SubledgerApi = {
  listInvoices: api.fetchArInvoices,
  getInvoice: api.fetchArInvoice,
  createInvoice: api.createArInvoice,
  submitInvoice: api.submitArInvoice,
  approveInvoice: api.approveArInvoice,
  postInvoice: api.postArInvoice,
  voidInvoice: api.voidArInvoice,
  listMoneyDocs: api.fetchArReceipts,
  getMoneyDoc: async (bookId, docId) => {
    const r = await api.fetchArReceipt(bookId, docId);
    return { docId, doc: r.receipt };
  },
  createMoneyDoc: async (bookId, input) => {
    const r = await api.createArReceipt(bookId, input);
    return { docId: r.receiptId };
  },
  submitMoneyDoc: api.submitArReceipt,
  approveMoneyDoc: api.approveArReceipt,
  postMoneyDoc: api.postArReceipt,
  voidMoneyDoc: api.voidArReceipt,
  applyAllocation: api.applyArReceiptAllocation,
  partyBalance: api.fetchArPartyBalance,
  partyStatement: api.fetchArStatement,
  aging: api.fetchArAging,
  unapplied: api.fetchArUnapplied,
  reconcile: api.reconcileAr,
  partyKind: 'CUSTOMER',
  readPerm: 'financial.ar.read',
  managePerm: 'financial.ar.manage',
  approvePerm: 'financial.ar.approve',
  executePerm: 'financial.ar.receipt.execute',
};

export function subledgerApi(side: SubledgerSide): SubledgerApi {
  return side === 'ap' ? AP_API : AR_API;
}
