'use client';

import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  CheckCircle2,
  Clock3,
  CreditCard,
  Eye,
  FileText,
  Pencil,
  Trash2,
  Plus,
  RotateCcw,
  Search,
} from 'lucide-react';
import styles from './CheckRequestListView.module.css';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { trashFinancialCheckRequest } from '@/lib/financial-api';
import { CoreApiError } from '@/lib/core-http';
import {
  FINANCIAL_DEFAULT_PAGE_SIZE,
  fetchFinancialCheckRequests,
  fetchFinancialCheckRegisterSummary,
  type FinancialCheckRegisterSummary,
  type FinancialCheckIssueType,
  type FinancialCheckRequestPage,
} from '@/lib/financial-api';
import {
  FINANCIAL_CHECK_REQUEST_STATUSES,
  FINANCIAL_ISSUE_TYPE_LABELS,
  financialDateLabel,
  financialErrorMessage,
  financialManagerDecisionLabel,
  financialStatusLabel,
} from '@/lib/financial-labels';
import {
  FinancialCard,
  FinancialCheckRequestStatusBadge,
  FinancialEmptyState,
  FinancialPageHeading,
  FinancialPagination,
} from './financial-ui';

/**
 * Phase F1 — FINANCIAL FOUNDATION: the check-request register —
 * `/home/financial/check-requests`.
 *
 * ONLY THE FILTERS THE ROUTE SUPPORTS. `GET /financial/check-requests` takes `page`,
 * `pageSize`, `search` (matched against the TITLE — the DTO says exactly that) and
 * `status`; the UI therefore offers exactly those and NOTHING else. A client-side filter
 * over one page would silently describe a subset while looking like the whole register —
 * and `status` is limited to the five ordinals F1 implements, so a deferred stage cannot
 * even be asked for.
 *
 * ROWS OPEN THE DETAIL. The title is a real link to `/home/financial/check-requests/[id]`,
 * where the lifecycle actions live.
 *
 * REFETCH KEEPS THE CONTEXT. Filters and the page live in state across failures, an
 * in-place refetch keeps the previous rows visible instead of blanking the table, and
 * retry re-runs the same request rather than resetting anything.
 */
export function CheckRequestListView() {
  const { isAuthenticated, user } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('financial.check.read');
  const canManage = enforcePermissions && rbac.permissions.includes('financial.check.manage');
  const [trashTarget, setTrashTarget] = React.useState<{ id: string; title: string } | null>(null);
  const [trashPending, setTrashPending] = React.useState(false);
  const [trashError, setTrashError] = React.useState<string | null>(null);
  const confirmTrash = async () => {
    if (!trashTarget) return;
    setTrashPending(true);
    setTrashError(null);
    try {
      await trashFinancialCheckRequest(trashTarget.id);
      setTrashTarget(null);
      reload();
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : 'حذف درخواست ناموفق بود.');
    } finally {
      setTrashPending(false);
    }
  };

  // Deep link: `?status=N` (from the پیشخوان مالی status cards) preselects the
  // filter — only values the API contract actually accepts.
  const searchParams = useSearchParams();
  const initialStatus = React.useMemo(() => {
    const raw = searchParams?.get('status');
    const parsed = raw === null || raw === '' ? NaN : Number(raw);
    return Number.isInteger(parsed) &&
      (FINANCIAL_CHECK_REQUEST_STATUSES as readonly number[]).includes(parsed)
      ? parsed
      : ('' as const);
    // Read once: the param is a deep link, not a live-binding.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [statusFilter, setStatusFilter] = React.useState<number | ''>(initialStatus);
  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(FINANCIAL_DEFAULT_PAGE_SIZE);
  const [issueType, setIssueType] = React.useState<FinancialCheckIssueType | ''>('');
  const [summary, setSummary] = React.useState<FinancialCheckRegisterSummary | null>(null);
  const [summaryError, setSummaryError] = React.useState(false);

  const [data, setData] = React.useState<FinancialCheckRequestPage | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [httpStatus, setHttpStatus] = React.useState<number | null>(null);
  // Re-arms loading/cleared in the retry handler (same commit as the token
  // bump), so the fetch effect below needs no in-effect setter resets.
  const { token: reloadToken, reload } = useReloadToken(setLoading, (value: null) => {
    setError(value);
    setHttpStatus(value);
  });
  // request.status_changed bumps `inbox`: an approver's open register re-reads
  // the same authorized list instead of waiting for a reload.
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    // No request before the grants are known, and none without the read the route demands;
    // retrying a 403 cannot succeed.
    if (!isAuthenticated || rbac.isLoading || !canRead) return;

    let active = true;

    fetchFinancialCheckRequests({
      page,
      pageSize,
      search: appliedSearch,
      status: statusFilter === '' ? undefined : statusFilter,
      ...(issueType ? { checkIssueType: issueType } : {}),
    })
      .then((result) => {
        if (!active) return;
        setData(result);
        setError(null);
        setHttpStatus(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const body = (err as { details?: { code?: string } }).details;
        setHttpStatus(err instanceof CoreApiError ? err.status : null);
        setError(
          financialErrorMessage(
            body?.code,
            err instanceof Error ? err.message : 'دریافت اطلاعات با خطا مواجه شد.'
          )
        );
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    isAuthenticated,
    rbac.isLoading,
    canRead,
    page,
    pageSize,
    statusFilter,
    appliedSearch,
    reloadToken,
    inboxVersion,
    issueType,
  ]);

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let active = true;
    fetchFinancialCheckRegisterSummary()
      .then((result) => {
        if (active) {
          setSummary(result);
          setSummaryError(false);
        }
      })
      .catch(() => {
        if (active) setSummaryError(true);
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, reloadToken, inboxVersion]);

  if (!isAuthenticated || rbac.isLoading) return <CoreLoading lines={4} />;
  if (!canRead) return <CoreForbidden />;

  // A server-side 403 replaces the WHOLE surface (platform rule: no access → no partial UI).
  if (error !== null && httpStatus === 403) {
    return <CoreForbidden message={error} />;
  }

  const items = data?.items ?? [];
  // Whether a request cycle is meaningfully in flight. The early returns above
  // guarantee the three-condition gate is settled for every render that reaches
  // this line, so `isLoading` (armed only by the retry handler above, settled by
  // the fetch effect) plus the derived first-load term cover every state: no
  // handler ever arms the first load, so once the gate has settled and neither
  // data nor error has arrived, the view is by definition waiting for its first
  // response. This replaces the previous in-effect `setLoading(true)` reset
  // (`react-hooks/set-state-in-effect`): the effect body now only settles.
  const busy = isLoading || (data === null && error === null);
  const hasActiveFilters = statusFilter !== '' || appliedSearch.length > 0 || issueType !== '';
  const money = (value?: string | null) =>
    value && /^\d+$/.test(value) ? new Intl.NumberFormat('fa-IR').format(BigInt(value)) : '—';
  const count = (value?: number) => value?.toLocaleString('fa-IR') ?? '—';

  return (
    <div className={styles.register} data-testid="financial-check-register" dir="rtl">
      <div className={styles.eyebrow}>
        <CreditCard size={14} aria-hidden="true" /> دفتر درخواست‌ها و گردش صدور چک
      </div>
      <FinancialPageHeading
        testId="financial-check-list-heading"
        title="درخواست‌های صدور چک"
        description="ایجاد، ارجاع و پیگیری درخواست صدور چک"
        actions={
          canManage ? (
            <Link
              href="/home/financial/check-requests/new"
              data-testid="financial-check-new"
              className="inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:bg-primary/90"
            >
              <Plus size={18} aria-hidden="true" /> درخواست جدید
            </Link>
          ) : null
        }
      />

      <section
        className={styles.metrics}
        aria-label="آمار کل درخواست‌های سازمان"
        data-testid="financial-check-summary"
        aria-busy={!summary && !summaryError}
      >
        {[
          {
            label: 'کل درخواست‌ها',
            value: summary?.total,
            icon: FileText,
            tone: 'info',
            hint: 'همهٔ درخواست‌های ثبت‌شده',
          },
          {
            label: 'در انتظار تصمیم مدیر',
            value: summary?.waitingManager,
            icon: Clock3,
            tone: 'warning',
            hint: 'در انتظار بررسی و تصمیم مدیر',
          },
          {
            label: 'تأییدشده و آمادهٔ صدور',
            value: summary?.readyToIssue,
            icon: CheckCircle2,
            tone: 'success',
            hint: summary
              ? `مجموع مبلغ: ${money(summary.readyAmount)} ریال`
              : 'در حال دریافت مبلغ…',
          },
          {
            label: 'پیش‌نویس و نیازمند تکمیل',
            value: summary?.drafts,
            icon: Pencil,
            tone: 'muted',
            hint: 'پیش‌نویس‌ها و موارد بازگشتی برای اصلاح',
          },
        ].map(({ label, value, icon: Icon, tone, hint }) => (
          <FinancialCard key={tone} className={styles.metric}>
            <div className={styles.metricTop}>
              <span>{label}</span>
              <span className={styles.metricIcon} data-tone={tone}>
                <Icon size={20} aria-hidden="true" />
              </span>
            </div>
            <div className={styles.metricValue} data-tone={tone}>
              {summaryError ? '—' : count(value)}
              <span>فقره درخواست</span>
            </div>
            <p>{summaryError ? 'دریافت آمار با خطا مواجه شد.' : hint}</p>
          </FinancialCard>
        ))}
      </section>
      <div className={styles.summaryNote}>
        آمار کل سازمان، مستقل از فیلترهای فهرست
        {summaryError && (
          <button type="button" onClick={reload}>
            دریافت دوبارهٔ آمار
          </button>
        )}
      </div>

      <FinancialCard testId="financial-check-list-filters" className={styles.filters}>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setAppliedSearch(searchInput.trim());
            reload();
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">جستجو در عنوان</span>
            <input
              value={searchInput}
              maxLength={200}
              onChange={(event) => setSearchInput(event.target.value)}
              data-testid="financial-check-search-input"
              className="h-10 w-64 rounded-xl border border-border bg-background px-3 text-sm"
              placeholder="عنوان درخواست"
            />
          </label>
          <div className={`flex flex-col gap-1 text-sm ${styles.filterField}`}>
            <span id="financial-check-status-label" className="text-muted-foreground">
              وضعیت
            </span>
            <CoreSelect
              ariaLabelledBy="financial-check-status-label"
              value={statusFilter === '' ? '' : String(statusFilter)}
              onChange={(next) => {
                setPage(1);
                setStatusFilter(next === '' ? '' : Number(next));
              }}
              testId="financial-check-status-filter"
              options={[
                { value: '', label: 'همه' },
                ...FINANCIAL_CHECK_REQUEST_STATUSES.map((status) => ({
                  value: String(status),
                  label: financialStatusLabel(status),
                })),
              ]}
              triggerClassName="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 text-sm"
            />
          </div>
          <div className={`flex flex-col gap-1 text-sm ${styles.filterField}`}>
            <span id="financial-check-type-label" className="text-muted-foreground">
              نوع صدور چک
            </span>
            <CoreSelect
              ariaLabelledBy="financial-check-type-label"
              value={issueType}
              onChange={(value) => {
                setIssueType(value as FinancialCheckIssueType | '');
                setPage(1);
              }}
              testId="financial-check-type-filter"
              options={[
                { value: '', label: 'همهٔ انواع چک' },
                ...Object.entries(FINANCIAL_ISSUE_TYPE_LABELS).map(([value, label]) => ({
                  value,
                  label,
                })),
              ]}
            />
          </div>
          <button
            type="submit"
            data-testid="financial-check-search-submit"
            className="inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:bg-primary/90"
          >
            <Search size={16} aria-hidden="true" /> جستجو
          </button>
          {hasActiveFilters && (
            <button
              type="button"
              data-testid="financial-check-search-clear"
              onClick={() => {
                setSearchInput('');
                setAppliedSearch('');
                setStatusFilter('');
                setIssueType('');
                setPage(1);
              }}
              className="inline-flex h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground transition hover:bg-secondary"
            >
              <RotateCcw size={16} aria-hidden="true" /> پاک‌کردن فیلتر‌ها
            </button>
          )}
        </form>
      </FinancialCard>

      {error && (
        <div className="mb-6" data-testid="financial-check-list-error">
          <CoreError message={error} onRetry={reload} />
        </div>
      )}

      {busy && items.length === 0 ? (
        <CoreLoading lines={5} />
      ) : items.length === 0 && !error ? (
        <FinancialEmptyState
          message="درخواست صدور چکی ثبت نشده است."
          testId="financial-check-list-empty"
        />
      ) : (
        <FinancialCard testId="financial-check-list-table" className={styles.tablePanel}>
          <div className={styles.tableHeading}>
            <h2>
              فهرست درخواست‌ها <span>نتایج: {count(data?.total)} درخواست</span>
            </h2>
            <p>
              مرتب‌سازی بر اساس: <strong>آخرین به‌روزرسانی</strong>
            </p>
          </div>
          <div className={styles.tableScroll}>
            <table className={styles.table}>
              <thead>
                <tr className="border-b border-border text-right text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">شناسه</th>
                  <th className="px-3 py-2 font-medium">عنوان درخواست</th>
                  <th className="px-3 py-2 font-medium">نوع صدور چک</th>
                  <th className="px-3 py-2 font-medium">مبلغ (ریال)</th>
                  <th className="px-3 py-2 font-medium">وضعیت</th>
                  <th className="px-3 py-2 font-medium">تصمیم مدیر</th>
                  <th className="px-3 py-2 font-medium">تاریخ درخواست</th>
                  <th className="px-3 py-2 font-medium">عملیات</th>
                </tr>
              </thead>
              <tbody aria-busy={busy}>
                {items.map((request) => (
                  <tr
                    key={request.id}
                    data-testid="financial-check-row"
                    className="border-b border-border/60 last:border-b-0"
                  >
                    <td data-label="شناسه" className={styles.identifier}>
                      <span dir="ltr" title={request.id}>
                        #{request.id.slice(-8)}
                      </span>
                    </td>
                    <td data-label="عنوان درخواست" className={styles.requestTitle}>
                      <Link
                        href={`/home/financial/check-requests/${request.id}`}
                        data-testid={`financial-check-link-${request.id}`}
                        className="font-medium text-foreground underline-offset-4 hover:underline"
                      >
                        {request.title}
                      </Link>
                      <p>
                        {request.allocationSummary?.payableTo ??
                          request.orderReference ??
                          request.projectReference ??
                          '—'}
                      </p>
                    </td>
                    <td data-label="نوع صدور چک">
                      <span className={styles.typeBadge} data-type={request.checkIssueType}>
                        {FINANCIAL_ISSUE_TYPE_LABELS[request.checkIssueType]}
                      </span>
                    </td>
                    <td data-label="مبلغ (ریال)" className={styles.amount}>
                      {money(request.allocationSummary?.checkAmount)}
                    </td>
                    <td data-label="وضعیت" data-state={request.status} className={styles.status}>
                      <FinancialCheckRequestStatusBadge status={request.status} />
                    </td>
                    <td data-label="تصمیم مدیر" className={styles.manager}>
                      {request.decisionMaker ? (
                        <>
                          <strong>
                            {[request.decisionMaker.firstName, request.decisionMaker.lastName]
                              .filter(Boolean)
                              .join(' ') || request.decisionMaker.id}
                          </strong>
                          <small>{request.decisionMaker.jobTitle}</small>
                        </>
                      ) : null}
                      <span>{financialManagerDecisionLabel(request.managerDecision) ?? '—'}</span>
                    </td>
                    <td data-label="تاریخ درخواست">{financialDateLabel(request.requestDate)}</td>
                    <td data-label="عملیات">
                      <div className="flex items-center gap-1">
                        <Link
                          href={`/home/financial/check-requests/${request.id}`}
                          className={styles.viewLink}
                          aria-label={`مشاهدهٔ ${request.title}`}
                        >
                          <Eye size={17} aria-hidden="true" />
                          <span>مشاهده</span>
                        </Link>
                        {canManage &&
                          user?.userId === request.requesterUserId &&
                          (request.status === 0 || request.status === 1) && (
                            <Link
                              href={`/home/financial/check-requests/${request.id}/edit`}
                              className={styles.viewLink}
                              aria-label={`ویرایش ${request.title}`}
                            >
                              <Pencil size={16} aria-hidden="true" />
                            </Link>
                          )}
                        {canManage && request.status === 0 && (
                          <button
                            type="button"
                            title="حذف پیش‌نویس"
                            aria-label={`حذف ${request.title}`}
                            data-testid={`financial-check-trash-${request.id}`}
                            onClick={() => setTrashTarget({ id: request.id, title: request.title })}
                            className={styles.viewLink}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className={styles.pagination}>
            <label>
              تعداد در صفحه{' '}
              <select
                aria-label="تعداد در صفحه"
                data-testid="financial-check-page-size"
                value={pageSize}
                onChange={(event) => {
                  setPageSize(Number(event.target.value));
                  setPage(1);
                }}
              >
                {[10, 20, 50, 100].map((size) => (
                  <option key={size} value={size}>
                    {size.toLocaleString('fa-IR')}
                  </option>
                ))}
              </select>
            </label>
            <span>
              نمایش {count(data?.total ? (data.page - 1) * data.pageSize + 1 : 0)} تا{' '}
              {count(data ? Math.min(data.page * data.pageSize, data.total) : 0)} از{' '}
              {count(data?.total)} درخواست
            </span>
            <FinancialPagination
              page={data?.page ?? 1}
              pageSize={data?.pageSize ?? pageSize}
              total={data?.total ?? 0}
              onPageChange={setPage}
              disabled={busy}
            />
          </div>
        </FinancialCard>
      )}
      {trashTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          data-testid="financial-check-trash-dialog"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-background p-5 shadow-xl">
            <h2 className="text-base font-bold text-foreground">
              انتقال پیش‌نویس درخواست چک به سطل زباله
            </h2>
            <p className="mt-2 text-sm leading-7 text-muted-foreground">
              پیش‌نویس «{trashTarget.title}» به سطل زباله منتقل می‌شود و از فهرست درخواست‌ها خارج
              می‌گردد؛ بازیابی آن از «سطل زباله» ممکن است.
            </p>
            {trashError && (
              <p className="mt-2 text-sm text-destructive" role="alert">
                {trashError}
              </p>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setTrashTarget(null);
                  setTrashError(null);
                }}
                disabled={trashPending}
                className="rounded-xl border border-border px-4 py-2 text-sm text-foreground hover:bg-secondary"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={() => void confirmTrash()}
                disabled={trashPending}
                data-testid="financial-check-trash-confirm"
                className="rounded-xl bg-destructive px-4 py-2 text-sm font-semibold text-destructive-foreground hover:opacity-90 disabled:opacity-50"
              >
                {trashPending ? 'در حال انتقال...' : 'انتقال به سطل زباله'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
