'use client';

import * as React from 'react';
import Link from 'next/link';
import { Building2, Plus, Search } from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useReloadToken } from '@/hooks/use-reload-token';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import { CoreApiError } from '@/lib/core-http';
import { commerceSupplierEntityTypeLabel, commerceSupplierStatusLabel } from '@/lib/commerce-labels';
import {
  SUPPLIER_DEFAULT_PAGE_SIZE,
  SUPPLIER_ENTITY_TYPES,
  SUPPLIER_STATUSES,
  fetchSuppliers,
  type SupplierEntityType,
  type SupplierListItem,
  type SupplierPage,
  type SupplierStatus,
} from '@/lib/supplier-api';
import {
  CommerceCard,
  CommerceEmptyState,
  CommercePagination,
  CommerceSupplierStatusBadge,
} from './commerce-ui';

/**
 * The supplier directory register — `/admin/commerce/suppliers`.
 *
 * EVERY CONTROL IS A REAL CONTRACT. `GET /commerce/suppliers` takes `page`,
 * `pageSize`, `search` (name OR company name, server-side), `entityType` and
 * `status`; nothing is filtered client-side and no total is composed from a
 * page of rows — the envelope the server returns is the only arithmetic
 * this screen renders.
 *
 * THE LIST NEVER SEEKS BANKING DATA. The directory's banking facts live
 * behind the separate `commerce.supplier.manage` endpoint and are read on
 * the DETAIL screen only; this register does not call it at all, so a
 * `commerce.read` user's screen cannot even request what the server would
 * refuse.
 */

export function CommerceSupplierListView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('commerce.read');
  const canManage = rbac.permissions.includes('commerce.supplier.manage');

  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [entityTypeFilter, setEntityTypeFilter] = React.useState<SupplierEntityType | ''>('');
  const [statusFilter, setStatusFilter] = React.useState<SupplierStatus | ''>('');
  const [page, setPage] = React.useState(1);

  const [data, setData] = React.useState<SupplierPage | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // `react-hooks/set-state-in-effect`: the loading/cleared arming lives in the
  // handler commit that bumps the token, never in the effect body itself.
  const { token: reloadToken, reload } = useReloadToken(setLoading, setError);

  React.useEffect(() => {
    if (!isAuthenticated || !canRead) return;
    let active = true;
    fetchSuppliers({
      page,
      pageSize: SUPPLIER_DEFAULT_PAGE_SIZE,
      search: appliedSearch || undefined,
      entityType: entityTypeFilter || undefined,
      status: statusFilter || undefined,
    })
      .then((answer) => {
        if (!active) return;
        setData(answer);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          err instanceof CoreApiError ? err.message : 'بارگذاری فهرست تأمین‌کنندگان ناموفق بود.'
        );
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated, canRead, page, appliedSearch, entityTypeFilter, statusFilter, reloadToken]);

  if (!isAuthenticated) return null;
  if (enforcePermissions && !canRead) {
    return <CoreForbidden message="برای مشاهدهٔ تأمین‌کنندگان، دسترسی «commerce.read» لازم است." />;
  }

  const rows = data?.items ?? [];

  return (
    <div className="space-y-6" data-testid="supplier-list-view">
      <CommerceCard>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Building2 className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
            <div>
              <h1 className="text-xl font-semibold text-foreground">تأمین‌کنندگان</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                فهرست تأمین‌کنندگان سازمان؛ جستجو بر اساس نام یا نام شرکت در سمت سرور انجام می‌شود.
              </p>
            </div>
          </div>
          {canManage && (
            <Link
              href="/admin/commerce/suppliers/new"
              data-testid="supplier-new-link"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              تأمین‌کنندهٔ جدید
            </Link>
          )}
        </div>
      </CommerceCard>

      <CommerceCard>
        <form
          data-testid="supplier-filters"
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedSearch(searchInput);
          }}
        >
          <label className="flex-1 space-y-1">
            <span className="text-xs text-muted-foreground">جستجو</span>
            <span className="flex items-center gap-2 rounded-xl border border-border px-3">
              <Search className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <input
                data-testid="supplier-search-input"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="نام یا نام شرکت…"
                className="h-9 w-full bg-transparent text-sm outline-none"
              />
            </span>
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">نوع</span>
            <CoreSelect
              value={entityTypeFilter}
              onChange={(value) => {
                setPage(1);
                setEntityTypeFilter(value as SupplierEntityType | '');
              }}
              options={[
                { value: '', label: 'همه' },
                ...SUPPLIER_ENTITY_TYPES.map((value) => ({
                  value,
                  label: commerceSupplierEntityTypeLabel(value),
                })),
              ]}
              ariaLabel="نوع تأمین‌کننده"
              testId="supplier-entity-filter"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">وضعیت</span>
            <CoreSelect
              value={statusFilter}
              onChange={(value) => {
                setPage(1);
                setStatusFilter(value as SupplierStatus | '');
              }}
              options={[
                { value: '', label: 'همه' },
                ...SUPPLIER_STATUSES.map((value) => ({
                  value,
                  label: commerceSupplierStatusLabel(value),
                })),
              ]}
              ariaLabel="وضعیت تأمین‌کننده"
              testId="supplier-status-filter"
            />
          </label>
          <button
            type="submit"
            data-testid="supplier-apply-filters"
            className="inline-flex h-9 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
          >
            اعمال فیلترها
          </button>
        </form>
      </CommerceCard>

      <CommerceCard>
        {error && (
          <div className="mb-4" data-testid="supplier-list-error">
            <CoreError message={error} onRetry={reload} />
          </div>
        )}

        {!data && !error && <CoreLoading />}

        {data && rows.length === 0 && !error && (
          <CommerceEmptyState
            message="تأمین‌کننده‌ای مطابق فیلترهای جاری یافت نشد."
            testId="supplier-list-empty"
            action={
              canManage ? (
                <Link
                  href="/admin/commerce/suppliers/new"
                  className="inline-flex h-9 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
                >
                  ثبت تأمین‌کنندهٔ جدید
                </Link>
              ) : undefined
            }
          />
        )}

        {rows.length > 0 && (
          <div className="overflow-x-auto" aria-busy={isLoading}>
            <table className="w-full text-sm" data-testid="supplier-table">
              <thead>
                <tr className="border-b border-border text-start text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">نام</th>
                  <th className="px-3 py-2 font-medium">نوع</th>
                  <th className="px-3 py-2 font-medium">نام شرکت</th>
                  <th className="px-3 py-2 font-medium">وضعیت</th>
                  <th className="px-3 py-2 font-medium">عملیات</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((supplier: SupplierListItem) => (
                  <tr
                    key={supplier.id}
                    data-testid={`supplier-row-${supplier.id}`}
                    className="border-b border-border/50 last:border-0"
                  >
                    <td className="px-3 py-3 font-medium text-foreground">{supplier.name}</td>
                    <td className="px-3 py-3 text-muted-foreground">
                      {commerceSupplierEntityTypeLabel(supplier.entityType)}
                    </td>
                    <td className="px-3 py-3 text-muted-foreground">{supplier.companyName ?? '—'}</td>
                    <td className="px-3 py-3">
                      <CommerceSupplierStatusBadge status={supplier.status} />
                    </td>
                    <td className="px-3 py-3">
                      <Link
                        href={`/admin/commerce/suppliers/${supplier.id}`}
                        data-testid={`supplier-detail-link-${supplier.id}`}
                        className="text-sm font-medium text-primary hover:underline"
                      >
                        جزئیات
                        <span className="sr-only"> {supplier.name}</span>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && (
          <>
            <CommercePagination
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              onPageChange={setPage}
              disabled={isLoading}
            />
            <p className="mt-3 text-xs text-muted-foreground" data-testid="supplier-total">
              مجموع: {toPersianDigits(String(data.total))} تأمین‌کننده
            </p>
          </>
        )}
      </CommerceCard>
    </div>
  );
}
