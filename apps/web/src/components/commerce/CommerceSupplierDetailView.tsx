'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, Banknote, Building2, Pencil, Receipt, RefreshCw } from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import { CoreApiError } from '@/lib/core-http';
import {
  commerceSupplierEntityTypeLabel,
  commerceInstantLabel,
  commerceMoneyLabel,
} from '@/lib/commerce-labels';
import {
  SUPPLIER_DEFAULT_PAGE_SIZE,
  fetchSupplier,
  fetchSupplierBanking,
  fetchSupplierPurchases,
  fetchSupplierQuotations,
  type SupplierBanking,
  type SupplierDetail,
  type SupplierHistoryPage,
  type SupplierPurchaseHistoryItem,
  type SupplierQuotationHistoryItem,
} from '@/lib/supplier-api';
import {
  CommerceCard,
  CommerceEmptyState,
  CommercePagination,
  CommerceSupplierStatusBadge,
} from './commerce-ui';

/**
 * One supplier's detail — `/admin/commerce/suppliers/[id]`.
 *
 * THE BANKING CARD IS THE POINT OF THIS SCREEN. The ordinary
 * `GET /commerce/suppliers/:id` carries NO banking facts, so the five
 * sensitive fields are loaded ONLY for a user holding
 * `commerce.supplier.manage`, through the separate banking endpoint, and
 * only after the user asks for them (the «نمایش اطلاعات بانکی» button) —
 * a `commerce.read` visitor never issues that request at all, and a 403
 * from it is surfaced as its own message, never swallowed into a blank
 * card. The server enforces the same remit independently.
 *
 * THE TWO HISTORY CARDS answer «what did we buy from this seller?» from
 * the backend's own cross-slice reads: purchase documents whose
 * `supplierId` names this row, and quotations whose `supplierId` does.
 * Each has its own server-paged window; nothing is aggregated client-side.
 */

export function CommerceSupplierDetailView({ supplierId }: { supplierId: string }) {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);
  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('commerce.read');
  const canManage = rbac.permissions.includes('commerce.supplier.manage');

  const [supplier, setSupplier] = React.useState<SupplierDetail | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  // `react-hooks/set-state-in-effect`: retry re-arms `loadError`/loading in the
  // handler commit (the hook's job), so the effect body resets nothing itself.
  const { token: reloadToken, reload } = useReloadToken(
    () => undefined,
    setLoadError
  );

  const [banking, setBanking] = React.useState<SupplierBanking | null>(null);
  const [bankingRequested, setBankingRequested] = React.useState(false);
  const [bankingError, setBankingError] = React.useState<string | null>(null);

  const [purchases, setPurchases] = React.useState<
    SupplierHistoryPage<SupplierPurchaseHistoryItem> | null
  >(null);
  const [purchasesPage, setPurchasesPage] = React.useState(1);
  const [quotations, setQuotations] = React.useState<
    SupplierHistoryPage<SupplierQuotationHistoryItem> | null
  >(null);
  const [quotationsPage, setQuotationsPage] = React.useState(1);

  React.useEffect(() => {
    if (!isAuthenticated || !canRead) return;
    let cancelled = false;
    void (async () => {
      try {
        const row = await fetchSupplier(supplierId);
        if (!cancelled) setSupplier(row);
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof CoreApiError ? err.message : 'بارگذاری تأمین‌کننده ناموفق بود.'
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, canRead, supplierId, reloadToken]);

  React.useEffect(() => {
    if (!isAuthenticated || !canRead) return;
    let cancelled = false;
    void (async () => {
      try {
        const page = await fetchSupplierPurchases(supplierId, {
          page: purchasesPage,
          pageSize: SUPPLIER_DEFAULT_PAGE_SIZE,
        });
        if (!cancelled) setPurchases(page);
      } catch {
        if (!cancelled) setPurchases({ items: [], page: purchasesPage, pageSize: SUPPLIER_DEFAULT_PAGE_SIZE, total: 0 });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, canRead, supplierId, purchasesPage, reloadToken]);

  React.useEffect(() => {
    if (!isAuthenticated || !canRead) return;
    let cancelled = false;
    void (async () => {
      try {
        const page = await fetchSupplierQuotations(supplierId, {
          page: quotationsPage,
          pageSize: SUPPLIER_DEFAULT_PAGE_SIZE,
        });
        if (!cancelled) setQuotations(page);
      } catch {
        if (!cancelled) setQuotations({ items: [], page: quotationsPage, pageSize: SUPPLIER_DEFAULT_PAGE_SIZE, total: 0 });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, canRead, supplierId, quotationsPage, reloadToken]);

  /** Load the sensitive projection on demand — `commerce.supplier.manage` only. */
  const loadBanking = React.useCallback(async () => {
    setBankingRequested(true);
    setBankingError(null);
    try {
      const row = await fetchSupplierBanking(supplierId);
      setBanking(row);
    } catch (err) {
      setBankingError(
        err instanceof CoreApiError ? err.message : 'دریافت اطلاعات بانکی ناموفق بود.'
      );
    }
  }, [supplierId]);

  if (!isAuthenticated) return null;
  if (enforcePermissions && !canRead) {
    return <CoreForbidden message="برای مشاهدهٔ تأمین‌کننده، دسترسی «commerce.read» لازم است." />;
  }
  if (loadError) {
    return (
      <CoreError
        message={loadError}
        onRetry={reload}
      />
    );
  }
  if (!supplier) return <CoreLoading />;

  return (
    <div className="space-y-6" data-testid="supplier-detail-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Building2 className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold text-foreground">{supplier.name}</h1>
              <CommerceSupplierStatusBadge status={supplier.status} />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {commerceSupplierEntityTypeLabel(supplier.entityType)}
              {supplier.companyName ? ` — ${supplier.companyName}` : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/admin/commerce/suppliers"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
          >
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
            فهرست
          </Link>
          {canManage && (
            <Link
              href={`/admin/commerce/suppliers/${supplier.id}/edit`}
              data-testid="supplier-edit-link"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
            >
              <Pencil className="h-4 w-4" aria-hidden="true" />
              ویرایش
            </Link>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <CommerceCard>
          <h2 className="mb-3 text-sm font-semibold text-foreground">اطلاعات تماس</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">تلفن</dt>
              <dd data-testid="supplier-detail-phone" dir="ltr" className="text-foreground">
                {supplier.phone ?? '—'}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">رایانامه</dt>
              <dd data-testid="supplier-detail-email" dir="ltr" className="text-foreground">
                {supplier.email ?? '—'}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">نشانی</dt>
              <dd data-testid="supplier-detail-address" className="text-start text-foreground">
                {supplier.address ?? '—'}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">آخرین به‌روزرسانی</dt>
              <dd className="text-foreground">{commerceInstantLabel(supplier.updatedAt)}</dd>
            </div>
          </dl>
          {supplier.notes && (
            <p
              data-testid="supplier-detail-notes"
              className="mt-3 rounded-xl bg-muted/60 p-3 text-sm text-muted-foreground"
            >
              {supplier.notes}
            </p>
          )}
        </CommerceCard>

        <CommerceCard>
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Banknote className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              اطلاعات بانکی
            </h2>
            {!canManage && (
              <span
                data-testid="supplier-banking-locked"
                className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground"
              >
                محدود
              </span>
            )}
          </div>

          {!canManage && (
            <p className="text-sm text-muted-foreground">
              برای مشاهدهٔ شماره شبا، کارت و کد ملی، دسترسی «commerce.supplier.manage» لازم است.
            </p>
          )}

          {canManage && !bankingRequested && !banking && (
            <button
              type="button"
              data-testid="supplier-banking-load"
              onClick={() => void loadBanking()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
            >
              نمایش اطلاعات بانکی
            </button>
          )}

          {canManage && bankingRequested && bankingError && (
            <div data-testid="supplier-banking-error">
              <CoreError message={bankingError} onRetry={() => void loadBanking()} />
            </div>
          )}

          {banking && (
            <dl className="space-y-2 text-sm" data-testid="supplier-banking-card">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">کد ملی / شناسه</dt>
                <dd data-testid="supplier-banking-nationalCode" dir="ltr" className="text-foreground">
                  {banking.nationalCode ?? '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">شماره شبا</dt>
                <dd data-testid="supplier-banking-shebaNumber" dir="ltr" className="text-foreground">
                  {banking.shebaNumber ?? '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">شماره کارت</dt>
                <dd data-testid="supplier-banking-cardNumber" dir="ltr" className="text-foreground">
                  {banking.cardNumber ?? '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">بانک</dt>
                <dd data-testid="supplier-banking-bankName" className="text-foreground">
                  {banking.bankName ?? '—'}
                </dd>
              </div>
            </dl>
          )}
        </CommerceCard>
      </div>

      <CommerceCard>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Receipt className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            سوابق خرید
          </h2>
          <button
            type="button"
            data-testid="supplier-purchases-reload"
            aria-label="تازه‌سازی سوابق خرید"
            onClick={reload}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-border text-muted-foreground transition hover:bg-secondary"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {!purchases && <CoreLoading lines={2} />}
        {purchases && purchases.items.length === 0 && (
          <CommerceEmptyState
            message="هنوز درخواست خریدی با این تأمین‌کننده ثبت نشده است."
            testId="supplier-purchases-empty"
          />
        )}
        {purchases && purchases.items.length > 0 && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="supplier-purchases-table">
                <thead>
                  <tr className="border-b border-border text-start text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">شمارهٔ سند</th>
                    <th className="px-3 py-2 font-medium">مبلغ کل</th>
                    <th className="px-3 py-2 font-medium">تاریخ ثبت</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.items.map((row) => (
                    <tr
                      key={row.id}
                      data-testid={`supplier-purchase-row-${row.id}`}
                      className="border-b border-border/50 last:border-0"
                    >
                      <td className="px-3 py-3">
                        <Link
                          href={`/admin/commerce/purchases/${row.id}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {row.documentNumber}
                          <span className="sr-only"> مشاهدهٔ درخواست خرید</span>
                        </Link>
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">
                        {row.totalAmount !== null
                          ? commerceMoneyLabel(row.totalAmount, row.currency)
                          : '—'}
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">
                        {commerceInstantLabel(row.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CommercePagination
              page={purchases.page}
              pageSize={purchases.pageSize}
              total={purchases.total}
              onPageChange={setPurchasesPage}
            />
            <p className="mt-2 text-xs text-muted-foreground" data-testid="supplier-purchases-total">
              مجموع: {toPersianDigits(String(purchases.total))} سند
            </p>
          </>
        )}
      </CommerceCard>

      <CommerceCard>
        <h2 className="mb-3 text-sm font-semibold text-foreground">سوابق استعلام قیمت</h2>
        {!quotations && <CoreLoading lines={2} />}
        {quotations && quotations.items.length === 0 && (
          <CommerceEmptyState
            message="هنوز استعلام قیمتی با این تأمین‌کننده ثبت نشده است."
            testId="supplier-quotations-empty"
          />
        )}
        {quotations && quotations.items.length > 0 && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="supplier-quotations-table">
                <thead>
                  <tr className="border-b border-border text-start text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">نسخه</th>
                    <th className="px-3 py-2 font-medium">مرجع</th>
                    <th className="px-3 py-2 font-medium">مبلغ کل</th>
                    <th className="px-3 py-2 font-medium">تاریخ ثبت</th>
                  </tr>
                </thead>
                <tbody>
                  {quotations.items.map((row) => (
                    <tr
                      key={row.id}
                      data-testid={`supplier-quotation-row-${row.id}`}
                      className="border-b border-border/50 last:border-0"
                    >
                      <td className="px-3 py-3 text-muted-foreground">
                        {toPersianDigits(String(row.version))}
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">{row.quoteReference ?? '—'}</td>
                      <td className="px-3 py-3 text-muted-foreground">
                        {row.totalAmount !== null
                          ? commerceMoneyLabel(row.totalAmount, row.currency)
                          : '—'}
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">
                        {commerceInstantLabel(row.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CommercePagination
              page={quotations.page}
              pageSize={quotations.pageSize}
              total={quotations.total}
              onPageChange={setQuotationsPage}
            />
            <p className="mt-2 text-xs text-muted-foreground" data-testid="supplier-quotations-total">
              مجموع: {toPersianDigits(String(quotations.total))} استعلام
            </p>
          </>
        )}
      </CommerceCard>
    </div>
  );
}
