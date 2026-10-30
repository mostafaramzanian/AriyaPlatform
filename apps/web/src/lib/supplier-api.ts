import { coreGet, corePatch, corePost } from './core-http';

/**
 * The Supplier directory client for apps/web — a CLIENT-RESTATED copy of the
 * backend contract in `supplier.controller.ts` / `supplier.dto.ts`
 * (apps/api), for the same reason every other module client restates its
 * controller: `apps/web` cannot import from `apps/api`. Every endpoint below
 * was verified against that controller before it was written; there is no
 * method here that the server does not serve.
 *
 *   GET    /commerce/suppliers                       (commerce.read)
 *   POST   /commerce/suppliers                       (commerce.supplier.manage → 201)
 *   GET    /commerce/suppliers/:id                   (commerce.read)
 *   PATCH  /commerce/suppliers/:id                   (commerce.supplier.manage → 200)
 *   GET    /commerce/suppliers/:id/banking           (commerce.supplier.manage — SENSITIVE)
 *   GET    /commerce/suppliers/:id/purchases         (commerce.read)
 *   GET    /commerce/suppliers/:id/quotations        (commerce.read)
 *
 * THE BANKING RULE, ON THE CLIENT AND REPEATED BY THE SERVER
 * ---------------------------------------------------------
 * The ordinary list and detail responses contain NO banking fields — the
 * backend projections exclude them by contract. Banking facts live behind
 * ONE separate endpoint gated by `commerce.supplier.manage`, so this client
 * exposes exactly one function for them and the screens call it only when
 * the active user holds that remit. The server re-asks the same question;
 * hiding the call here is presentation, never the security boundary.
 *
 * ABSENT, DELIBERATELY: `tenantId` and any actor id (the session resolves
 * both — the API's global `forbidNonWhitelisted` pipe makes sending one a
 * 400); a DELETE (retirement is `status: INACTIVE` — the backend has no
 * delete route); any client-side money arithmetic (the directory stores no
 * money of its own).
 */

/** Closed vocabularies, mirrored from `supplier.constants.ts`. */
export const SUPPLIER_ENTITY_TYPES = ['INDIVIDUAL', 'LEGAL'] as const;
export type SupplierEntityType = (typeof SUPPLIER_ENTITY_TYPES)[number];

export const SUPPLIER_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

/** Matches `COMMERCE_DEFAULT_PAGE_SIZE` / `COMMERCE_MAX_PAGE_SIZE`. */
export const SUPPLIER_DEFAULT_PAGE_SIZE = 20;
export const SUPPLIER_MAX_PAGE_SIZE = 100;

/** One row of the directory LIST projection — no banking, by contract. */
export interface SupplierListItem {
  id: string;
  entityType: SupplierEntityType;
  name: string;
  companyName: string | null;
  status: SupplierStatus;
  createdAt: string;
  updatedAt: string;
}

/** The ordinary DETAIL projection — contact facts, still NO banking. */
export interface SupplierDetail {
  id: string;
  entityType: SupplierEntityType;
  name: string;
  companyName: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  status: SupplierStatus;
  createdByUserId: string;
  updatedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The SENSITIVE projection — reachable only through the banking endpoint. */
export interface SupplierBanking {
  id: string;
  name: string;
  nationalCode: string | null;
  shebaNumber: string | null;
  cardNumber: string | null;
  bankName: string | null;
}

/** One page of the directory — the `{items,page,pageSize,total}` envelope. */
export interface SupplierPage {
  items: SupplierListItem[];
  page: number;
  pageSize: number;
  total: number;
}

/** One purchase document as the supplier history read states it. */
export interface SupplierPurchaseHistoryItem {
  id: string;
  documentNumber: string;
  kind: string;
  status: string;
  currency: string | null;
  totalAmount: string | null;
  createdAt: string;
}

/** One quotation as the supplier history read states it. Money is a STRING. */
export interface SupplierQuotationHistoryItem {
  id: string;
  purchaseDocumentId: string;
  version: number;
  supplierLabel: string | null;
  quoteReference: string | null;
  quoteDate: string | null;
  currency: string | null;
  totalAmount: string | null;
  status: string;
  createdAt: string;
}

export interface SupplierHistoryPage<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

/** The list query the GET route accepts — nothing else crosses the wire. */
export interface SupplierListQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  entityType?: SupplierEntityType;
  status?: SupplierStatus;
}

/** The history reads take the plain page window only. */
export interface SupplierHistoryQuery {
  page?: number;
  pageSize?: number;
}

/**
 * Builds the query string for the directory list. An UNSTATED filter is
 * omitted entirely (never `entityType=undefined`), and a blank search is
 * dropped the same way — the same rule the purchase register's builder uses.
 */
export function buildSupplierListQuery(query: SupplierListQuery = {}): string {
  const params = new URLSearchParams();
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));
  const search = query.search?.trim();
  if (search) params.set('search', search);
  if (query.entityType) params.set('entityType', query.entityType);
  if (query.status) params.set('status', query.status);
  const text = params.toString();
  return text ? `?${text}` : '';
}

function buildHistoryQuery(query: SupplierHistoryQuery = {}): string {
  const params = new URLSearchParams();
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.pageSize !== undefined) params.set('pageSize', String(query.pageSize));
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** One page of the supplier directory (`commerce.read`). */
export function fetchSuppliers(query: SupplierListQuery = {}): Promise<SupplierPage> {
  return coreGet<SupplierPage>(`/commerce/suppliers${buildSupplierListQuery(query)}`);
}

/** Create one supplier (`commerce.supplier.manage`, 201 with the stored row). */
export function createSupplier(input: CreateSupplierInput): Promise<SupplierDetail> {
  return corePost<SupplierDetail>('/commerce/suppliers', input);
}

/** One supplier's ordinary detail — NO banking fields (`commerce.read`). */
export function fetchSupplier(id: string): Promise<SupplierDetail> {
  return coreGet<SupplierDetail>(`/commerce/suppliers/${id}`);
}

/** Partial update (`commerce.supplier.manage`, 200). Absent fields untouched. */
export function updateSupplier(id: string, input: UpdateSupplierInput): Promise<SupplierDetail> {
  return corePatch<SupplierDetail>(`/commerce/suppliers/${id}`, input);
}

/**
 * The SENSITIVE banking projection (`commerce.supplier.manage`). The ONLY
 * function in this client that returns banking facts; screens call it solely
 * for users holding that remit, and a 403 is surfaced, never swallowed.
 */
export function fetchSupplierBanking(id: string): Promise<SupplierBanking> {
  return coreGet<SupplierBanking>(`/commerce/suppliers/${id}/banking`);
}

/** The purchase documents that name this supplier (`commerce.read`). */
export function fetchSupplierPurchases(
  id: string,
  query: SupplierHistoryQuery = {}
): Promise<SupplierHistoryPage<SupplierPurchaseHistoryItem>> {
  return coreGet<SupplierHistoryPage<SupplierPurchaseHistoryItem>>(
    `/commerce/suppliers/${id}/purchases${buildHistoryQuery(query)}`
  );
}

/** The quotations that name this supplier (`commerce.read`). */
export function fetchSupplierQuotations(
  id: string,
  query: SupplierHistoryQuery = {}
): Promise<SupplierHistoryPage<SupplierQuotationHistoryItem>> {
  return coreGet<SupplierHistoryPage<SupplierQuotationHistoryItem>>(
    `/commerce/suppliers/${id}/quotations${buildHistoryQuery(query)}`
  );
}

/**
 * The create body — identical to `CreateSupplierDto`, with the conditional
 * (a LEGAL entity must state `companyName`) enforced by the SERVER, not
 * guessed at here.
 */
export interface CreateSupplierInput {
  entityType: SupplierEntityType;
  name: string;
  companyName?: string;
  nationalCode?: string;
  shebaNumber?: string;
  cardNumber?: string;
  bankName?: string;
  address?: string;
  phone?: string;
  email?: string;
  notes?: string;
  status?: SupplierStatus;
}

/** The update body — every field optional, absent fields untouched. */
export interface UpdateSupplierInput {
  entityType?: SupplierEntityType;
  name?: string;
  companyName?: string;
  nationalCode?: string;
  shebaNumber?: string;
  cardNumber?: string;
  bankName?: string;
  address?: string;
  phone?: string;
  email?: string;
  notes?: string;
  status?: SupplierStatus;
}
