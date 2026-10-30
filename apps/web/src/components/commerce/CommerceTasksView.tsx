'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  BadgeCheck,
  Building2,
  CalendarDays,
  FileText,
  GitBranch,
  Hourglass,
  Info,
  ListChecks,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Timer,
  User2,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { toPersianDigits } from '@/lib/calendar-api';
import { commerceDisplayName, commerceInstantLabel } from '@/lib/commerce-labels';
import { fetchCommercePendingDecisions } from '@/lib/commerce-pending-api';
import type { CommercePendingDecisionItem } from '@/lib/commerce-pending-api';
import {
  CommerceCard,
  CommerceEmptyState,
  CommercePagination,
} from './commerce-ui';

/**
 * PHASE UI-1 (Stitch corporate redesign): the decision inbox — `/admin/commerce/tasks`.
 *
 * SERVER-AUTHORITATIVE, END TO END. The approvals list reads
 * `GET /commerce/pending-decisions` — the same eligibility predicates the DECIDE
 * routes enforce, resolved server-side for THIS tenant and THIS session user.
 * Every card's document block (requester, cost center, total, registration
 * instant) comes from that same response's batched projection: no per-row fetch,
 * no client-side composition, no fabricated priority, deadline or SLA. A
 * decision taken between this read and the action becomes the execution route's
 * 409 — the honest answer, not a stale checkbox.
 *
 * THE DRAFTS TAB is a second real inbox (`status=DRAFT&requesterId=me`), shown
 * only to `commerce.manage` holders — same rule as the register.
 */

type TaskTabKey = 'approvals' | 'drafts';

/** The paged window both inboxes read with — the server clamps it (default 20, max 100). */
const TASKS_PAGE_SIZE = 20;

interface DraftRow {
  key: string;
  documentId: string;
  documentNumber: string;
  lineCount: number;
  updatedAt: string;
}

/** The decision card's title from the server's own fields — never a guessed priority. */
function decisionTitle(item: CommercePendingDecisionItem): string {
  return item.kind === 'WORKFLOW_STEP'
    ? `گام گردش کار${item.stepName ? ` — ${item.stepName}` : ''}`
    : `تأیید بازرگانی${item.purchaseLineId ? ` — ردیف ${item.purchaseLineId}` : ''}`;
}

/** The stage pill's label: the authored step name, or the approval's own kind. */
function decisionStage(item: CommercePendingDecisionItem): string {
  if (item.kind === 'WORKFLOW_STEP') {
    return item.stepName ? `در انتظار ${item.stepName}` : 'در انتظار گام گردش کار';
  }
  return 'در انتظار بررسی بازرگانی';
}

/** A Decimal string as a grouped Persian numeral; `null` → the em-dash. */
function moneyLabel(value: string | null): string {
  if (value === null) return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return numeric.toLocaleString('fa-IR');
}

/**
 * How long this decision has been waiting, in whole hours/days — computed from
 * the server's `createdAt`, so the label is real elapsed time, not a deadline
 * the domain does not model.
 */
function waitingLabel(createdAt: string, now: number): string {
  const elapsedMs = Math.max(0, now - new Date(createdAt).getTime());
  const hours = Math.floor(elapsedMs / 3_600_000);
  if (hours < 1) return 'کمتر از یک ساعت';
  if (hours < 24) return `${toPersianDigits(hours)} ساعت`;
  const days = Math.floor(hours / 24);
  return `${toPersianDigits(days)} روز`;
}

export function CommerceTasksView() {
  const { user, isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);
  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('commerce.read');
  const canApprove = rbac.permissions.includes('commerce.approve') && canRead;
  const userId = user?.userId ?? user?.sub ?? null;
  const canManageDrafts =
    rbac.permissions.includes('commerce.manage') && canRead && userId !== null;

  const visibleTabs = React.useMemo<Array<{ key: TaskTabKey; label: string }>>(() => {
    const tabs: Array<{ key: TaskTabKey; label: string }> = [];
    if (canApprove) tabs.push({ key: 'approvals', label: 'تصمیم‌های بازرگانی من' });
    if (canManageDrafts) tabs.push({ key: 'drafts', label: 'پیش‌نویس‌های من' });
    return tabs;
  }, [canApprove, canManageDrafts]);

  const [requestedTab, setRequestedTab] = React.useState<TaskTabKey>('approvals');
  const activeTab: TaskTabKey | null = visibleTabs.some((tab) => tab.key === requestedTab)
    ? requestedTab
    : (visibleTabs[0]?.key ?? null);

  const [decisions, setDecisions] = React.useState<CommercePendingDecisionItem[] | null>(null);
  const [decisionsLoading, setDecisionsLoading] = React.useState(false);
  const [decisionsError, setDecisionsError] = React.useState<string | null>(null);
  const [decisionsTotal, setDecisionsTotal] = React.useState<number | null>(null);
  const [decisionsPage, setDecisionsPage] = React.useState(1);

  const [drafts, setDrafts] = React.useState<DraftRow[] | null>(null);
  const [draftsLoading, setDraftsLoading] = React.useState(false);
  const [draftsError, setDraftsError] = React.useState<string | null>(null);
  const [draftsTotal, setDraftsTotal] = React.useState<number | null>(null);
  const [draftsPage, setDraftsPage] = React.useState(1);

  /** When the active inbox last answered — shown instead of any hard-coded «هم‌اکنون». */
  const [syncedAt, setSyncedAt] = React.useState<string | null>(null);

  const decisionsReload = useReloadToken(setDecisionsLoading, setDecisionsError);
  const draftsReload = useReloadToken(setDraftsLoading, setDraftsError);
  // Live invalidation: routing notifications and request frames bump the inbox
  // channel; re-running the authorized reads is the refresh.
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    if (activeTab !== 'approvals' || !canApprove) return;
    let active = true;
    fetchCommercePendingDecisions({ page: decisionsPage, pageSize: TASKS_PAGE_SIZE })
      .then((page) => {
        if (!active) return;
        setDecisions(page.items);
        setDecisionsTotal(page.total);
        setSyncedAt(new Date().toISOString());
        setDecisionsLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setDecisions(null);
        setDecisionsTotal(null);
        setDecisionsError(
          err instanceof Error ? err.message : 'دریافت اطلاعات با خطا مواجه شد.'
        );
        setDecisionsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeTab, canApprove, decisionsPage, decisionsReload.token, inboxVersion]);

  React.useEffect(() => {
    if (activeTab !== 'drafts' || !canManageDrafts) return;
    let active = true;
    import('@/lib/commerce-api').then(({ fetchCommercePurchaseDocuments }) => {
      fetchCommercePurchaseDocuments({
        page: draftsPage,
        pageSize: TASKS_PAGE_SIZE,
        status: 'DRAFT',
        ...(userId ? { requesterId: userId } : {}),
      })
        .then((page) => {
          if (!active) return;
          setDrafts(
            page.items.map((document) => ({
              key: document.id,
              documentId: document.id,
              documentNumber: document.documentNumber,
              lineCount: document.lines.length,
              updatedAt: document.updatedAt,
            }))
          );
          setDraftsTotal(page.total);
          setSyncedAt(new Date().toISOString());
          setDraftsLoading(false);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setDrafts(null);
          setDraftsTotal(null);
          setDraftsError(
            err instanceof Error ? err.message : 'دریافت اطلاعات با خطا مواجه شد.'
          );
          setDraftsLoading(false);
        });
    });
    return () => {
      active = false;
    };
  }, [activeTab, canManageDrafts, userId, draftsPage, draftsReload.token, inboxVersion]);

  const decisionsBusy =
    decisionsLoading ||
    (activeTab === 'approvals' && canApprove && decisions === null && decisionsError === null);
  const draftsBusy =
    draftsLoading ||
    (activeTab === 'drafts' && canManageDrafts && drafts === null && draftsError === null);

  const activeCount =
    activeTab === 'approvals' ? (decisions?.length ?? 0) : (drafts?.length ?? 0);
  const activeBusy = activeTab === 'approvals' ? decisionsBusy : draftsBusy;
  const activeError = activeTab === 'approvals' ? decisionsError : draftsError;
  const activeTotal = activeTab === 'approvals' ? decisionsTotal : draftsTotal;

  const reloadActive = () => {
    if (activeTab === 'approvals') decisionsReload.reload();
    else draftsReload.reload();
  };
  const changeActivePage = (next: number) => {
    if (activeTab === 'approvals') {
      setDecisionsLoading(true);
      setDecisionsError(null);
      setDecisionsPage(next);
    } else {
      setDraftsLoading(true);
      setDraftsError(null);
      setDraftsPage(next);
    }
  };

  const empty = activeCount === 0 && !activeBusy && !activeError;
  // "Waiting since" is measured from the last successful sync, not a render-time
  // clock read — keeps render pure and the figure honest to the fetched instant.
  const now = syncedAt ? new Date(syncedAt).getTime() : null;

  if (rbac.isLoading) {
    return <CoreLoading lines={5} />;
  }
  if (!canRead || visibleTabs.length === 0) {
    return (
      <CoreForbidden message="برای این بخش به مجوز commerce.approve یا commerce.manage نیاز دارید." />
    );
  }

  return (
    <div data-testid="commerce-tasks">
      {/* Hero — مرکز کنترل تصمیم‌گیری */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="flex items-center gap-2 text-xs font-medium text-primary">
            مرکز کنترل تصمیم‌گیری و گردش کار
            <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            نیازمند اقدام من
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            مواردی که از داده‌های در دسترس سیستم شناسایی شده و نیازمند بررسی تخصصی، تصمیم‌گیری
            یا تأیید نهایی بازرگانی شما هستند.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <div className="flex flex-col">
              <span className="text-[11px] text-muted-foreground">در انتظار تصمیم</span>
              <span className="text-sm font-semibold text-foreground">
                {activeTotal !== null ? `${toPersianDigits(String(activeTotal))} مورد` : '—'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5">
            <ListChecks className="h-4 w-4 text-emerald-500" aria-hidden="true" />
            <div className="flex flex-col">
              <span className="text-[11px] text-muted-foreground">در این صفحه</span>
              <span className="text-sm font-semibold text-foreground">
                {activeTotal !== null
                  ? `${toPersianDigits(String(activeCount))} از ${toPersianDigits(String(activeTotal))}`
                  : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Filter strip — the two REAL inboxes, with their server totals */}
      <div className="mb-6 flex flex-col items-stretch justify-between gap-3 lg:flex-row lg:items-center">
        <div className="flex items-center gap-2 overflow-x-auto" role="tablist">
          {visibleTabs.map((tab) => {
            const active = activeTab === tab.key;
            const count = tab.key === 'approvals' ? decisionsTotal : draftsTotal;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`commerce-tabpanel-${tab.key}`}
                id={`commerce-tab-${tab.key}`}
                onClick={() => setRequestedTab(tab.key)}
                className={`flex items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground'
                }`}
              >
                {tab.key === 'approvals' ? (
                  <BadgeCheck className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <FileText className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                    active ? 'bg-white/20' : 'bg-primary/10 text-primary'
                  }`}
                >
                  {count !== null ? toPersianDigits(String(count)) : '—'}
                </span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          data-testid="commerce-tasks-refresh"
          onClick={reloadActive}
          disabled={activeBusy}
          aria-label="به‌روزرسانی"
          className="flex items-center gap-2 self-start rounded-xl border border-border bg-card px-3 py-2 text-xs text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          <span>به‌روزرسانی</span>
        </button>
      </div>

      {/* Guide card */}
      <div className="mb-6 flex items-center gap-4 rounded-2xl border border-border bg-card p-4">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Info className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground">راهنمای گردش کار اسناد بازرگانی</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            این فهرست بر مبنای درخواست‌های اخیر سیستم شناسایی شده است که هماکنون نیازمند تصمیم‌گیری
            شما هستند. برای ثبت یا بررسی با جزئیات کامل، دکمهٔ «مشاهده و تصمیم‌گیری» را در هر کارت
            کلیک کنید.
          </p>
        </div>
        <Link
          href="/admin/commerce/purchases"
          className="hidden shrink-0 items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline sm:inline-flex"
        >
          مشاهدهٔ دفترچهٔ اسناد
        </Link>
      </div>

      {/* Task list */}
      <div className="flex flex-col gap-4">
        {activeBusy ? (
          <CoreLoading lines={4} />
        ) : activeError ? (
          <CoreError message={activeError} onRetry={reloadActive} />
        ) : empty ? (
          <div
            id="empty-tasks-view"
            className="relative flex min-h-[360px] flex-col items-center justify-center gap-4 overflow-hidden rounded-2xl border border-border bg-card p-8 text-center"
          >
            <div className="grid h-20 w-20 place-items-center rounded-full bg-secondary text-muted-foreground">
              <ListChecks className="h-9 w-9" aria-hidden="true" />
            </div>
            <div className="flex max-w-md flex-col gap-2">
              <h3 className="text-lg font-semibold text-foreground">
                در حال حاضر موردی در انتظار تصمیم بازرگانی شما نیست
              </h3>
              <p className="text-sm text-muted-foreground">
                تمامی درخواست‌های خرید، استعلام‌های ورودی و اسناد جاری بررسی شده‌اند. درخواست‌های
                جدید به محض تخصیص به کارتابل شما در این بخش پدیدار خواهند شد.
              </p>
            </div>
            <Link
              href="/admin/commerce/purchases"
              className="mt-2 inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-2.5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90"
            >
              <Receipt className="h-4 w-4" aria-hidden="true" />
              مشاهدهٔ کلیه درخواست‌های خرید
            </Link>
          </div>
        ) : activeTab === 'approvals' ? (
          <div role="tabpanel" id="commerce-tabpanel-approvals" aria-labelledby="commerce-tab-approvals">
            <ul className="flex flex-col gap-4" data-testid="commerce-tasks-approval-rows">
              {(decisions ?? []).map((item) => {
                const document = item.document;
                const requesterName = document
                  ? commerceDisplayName(document.requester, '—')
                  : '—';
                const Icon = item.kind === 'WORKFLOW_STEP' ? GitBranch : BadgeCheck;
                return (
                  <li
                    key={item.id}
                    data-testid={`commerce-task-card-${item.id}`}
                    className="rounded-2xl border border-border bg-card p-4 transition hover:border-primary/30 hover:shadow-md"
                  >
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                      <div className="flex min-w-0 items-start gap-4">
                        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                          <Icon className="h-6 w-6" aria-hidden="true" />
                        </span>
                        <div className="flex min-w-0 flex-col gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-semibold text-foreground">
                              {decisionTitle(item)}
                            </h3>
                            {item.documentNumber && (
                              <span
                                dir="ltr"
                                className="rounded-md bg-secondary px-2 py-0.5 text-xs text-muted-foreground"
                              >
                                {item.documentNumber}
                              </span>
                            )}
                            <span className="rounded-full bg-primary/10 px-3 py-0.5 text-[11px] font-medium text-primary">
                              {decisionStage(item)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                            {document && (
                              <span className="inline-flex items-center gap-1.5">
                                <User2 className="h-3.5 w-3.5" aria-hidden="true" />
                                متقاضی: <span className="text-foreground">{requesterName}</span>
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1.5">
                              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                              ارسال:{' '}
                              <span className="text-foreground">
                                {commerceInstantLabel(document?.createdAt ?? item.createdAt)}
                              </span>
                            </span>
                            {document?.costCenter && (
                              <span className="inline-flex items-center gap-1.5">
                                <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                                مرکز هزینه:{' '}
                                <span className="text-foreground">{document.costCenter}</span>
                              </span>
                            )}
                            {now !== null && (
                              <span className="inline-flex items-center gap-1.5">
                                <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                                در انتظار: {waitingLabel(item.createdAt, now)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col gap-3 lg:items-end">
                        <div className="lg:text-end">
                          <p className="text-[11px] text-muted-foreground">برآورد کل تأمین</p>
                          <p className="text-lg font-bold tracking-tight text-foreground" dir="ltr">
                            {moneyLabel(document?.totalAmount ?? null)}
                            <span className="ms-1 text-xs font-normal text-muted-foreground">
                              ریال
                            </span>
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          {item.purchaseDocumentId && (
                            <Link
                              href={`/admin/commerce/purchases/${item.purchaseDocumentId}`}
                              aria-label={`مشاهدهٔ سند ${item.documentNumber ?? ''}`}
                              className="inline-flex h-10 items-center rounded-xl border border-border px-4 text-xs font-medium text-foreground transition hover:bg-secondary"
                            >
                              مشاهدهٔ سند
                            </Link>
                          )}
                          <Link
                            href={`/admin/commerce/purchases/${item.purchaseDocumentId}?decision=${encodeURIComponent(item.id)}`}
                            data-testid={`commerce-task-action-${item.id}`}
                            className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground transition hover:bg-primary/90"
                          >
                            <Hourglass className="h-4 w-4" aria-hidden="true" />
                            مشاهده و تصمیم‌گیری
                          </Link>
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            <CommercePagination
              page={decisionsPage}
              pageSize={TASKS_PAGE_SIZE}
              total={decisionsTotal ?? 0}
              onPageChange={changeActivePage}
              disabled={activeBusy}
            />
          </div>
        ) : (
          <div
            role="tabpanel"
            id="commerce-tabpanel-drafts"
            aria-labelledby="commerce-tab-drafts"
          >
            <CommerceCard testId="commerce-tasks-drafts">
              {drafts && drafts.length > 0 ? (
                <>
                  <ul className="divide-y divide-border" data-testid="commerce-tasks-draft-rows">
                    {drafts.map((draft) => (
                      <li
                        key={draft.key}
                        data-testid={`commerce-task-draft-${draft.documentNumber}`}
                        className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 flex-col gap-1">
                          <Link
                            href={`/admin/commerce/purchases/${draft.documentId}`}
                            aria-label={`مشاهدهٔ سند ${draft.documentNumber}`}
                            dir="ltr"
                            className="w-fit rounded-md bg-muted px-2 py-0.5 text-xs text-foreground underline-offset-4 hover:text-primary hover:underline"
                          >
                            {draft.documentNumber}
                          </Link>
                          <span className="text-sm text-muted-foreground">
                            {toPersianDigits(draft.lineCount)} ردیف
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground" title={draft.updatedAt}>
                          آخرین تغییر: {commerceInstantLabel(draft.updatedAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <CommercePagination
                    page={draftsPage}
                    pageSize={TASKS_PAGE_SIZE}
                    total={draftsTotal ?? 0}
                    onPageChange={changeActivePage}
                    disabled={activeBusy}
                  />
                </>
              ) : (
                <CommerceEmptyState
                  testId="commerce-tasks-drafts-empty"
                  message="پیش‌نویس فعالی برای شما وجود ندارد."
                />
              )}
            </CommerceCard>
          </div>
        )}
      </div>

      {syncedAt && (
        <div className="mt-4 flex items-center gap-2 px-2 text-xs text-muted-foreground">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>آخرین همگام‌سازی لحظه‌ای با سرور بازرگانی: {commerceInstantLabel(syncedAt)}</span>
        </div>
      )}
    </div>
  );
}
