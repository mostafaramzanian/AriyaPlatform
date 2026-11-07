'use client';

import * as React from 'react';
import { ChevronDown, History } from 'lucide-react';

import { CoreError, CoreLoading } from '@/components/core/CoreStates';
import { CoreApiError } from '@/lib/core-http';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  PRODUCTION_DEFAULT_PAGE_SIZE,
  fetchProductionBomChangeTimeline,
  type ProductionBomTimelineEntry,
  type ProductionBomTimelinePage,
} from '@/lib/production-api';
import {
  productionAuditTimestampLabel,
  productionBomAuditActionLabel,
  productionErrorCode,
  productionErrorMessage,
  productionServerMessage,
} from '@/lib/production-labels';
import { ProductionCard, ProductionEmptyState, ProductionPagination } from './production-ui';

/**
 * Phase PRODUCTION-BOM-CHANGE: a change request's event history — a READ-ONLY section of
 * `/home/production/changes/[id]`.
 *
 * COLLAPSED BY DEFAULT, FETCHED ON FIRST OPEN. The timeline is secondary material on an
 * authoring screen, so nothing is requested until the operator asks: the toggle arms the
 * read once and keeps the result for the session. This is a UX choice, not a data gate —
 * the server still decides who may read it.
 *
 * WHY IT IS NOT `ProductionBomTimeline` WITH A DIFFERENT ID
 * -------------------------------------------------------
 * That component is bound to `fetchProductionBomTimeline(bomId, …)` and to test ids the BOM
 * detail screen already owns; parameterising it would make its props a union of two contracts
 * rather than one. The two screens differ in exactly one way that matters — which
 * SERVER-BOUND resource the read is scoped to — and a second, identical-shaped component
 * states that once, in its own type, without weakening the first.
 *
 * WHAT IT RENDERS, AND WHAT IT REFUSES TO INVENT
 * ---------------------------------------------
 *   * The ORDER is the server's (`createdAt ASC, id ASC`) — chronological. Nothing re-sorts.
 *   * The LABEL comes from `productionBomAuditActionLabel`, which falls back to the raw audit
 *     token for a verb it does not know rather than inventing a sentence.
 *   * ONLY what the audit read contract exposes: verb, instant, actor id, outcome, reason and
 *     changed field NAMES. There is no payload to redact because the projection carries none.
 *   * EMPTY and FAILED are DIFFERENT. Zero events says «رویدادی ثبت نشده است»; a rejected read
 *     shows the refusal.
 *
 * PERMISSION: the parent hides the section without `production.bom.read`, and the endpoint
 * refuses independently. This component does not re-check the grant — a page-level decision
 * belongs to the page.
 */
export function ProductionBomChangeTimeline({ requestId }: { requestId: string }) {
  const [open, setOpen] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [page, setPage] = React.useState<ProductionBomTimelinePage | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [pageNumber, setPageNumber] = React.useState(1);

  const load = React.useCallback(
    async (target: number) => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchProductionBomChangeTimeline(requestId, {
          page: target,
          pageSize: PRODUCTION_DEFAULT_PAGE_SIZE,
        });
        setPage(result);
      } catch (err: unknown) {
        const details = err instanceof CoreApiError ? err.details : undefined;
        setError(
          productionErrorMessage(
            productionErrorCode(details),
            productionServerMessage(details) ?? 'دریافت تاریخچه رویداد‌ها با خطا مواجه شد.'
          )
        );
      } finally {
        setLoading(false);
      }
    },
    [requestId]
  );

  const toggle = () => {
    setOpen((current) => {
      const next = !current;
      // The first open arms the read; later toggles only hide/show the kept result.
      if (next && !loaded) {
        setLoaded(true);
        void load(1);
      }
      return next;
    });
  };

  React.useEffect(() => {
    if (pageNumber !== 1 && loaded) {
      let cancelled = false;
      void Promise.resolve().then(() => {
        if (!cancelled) void load(pageNumber);
      });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [pageNumber, load, loaded]);

  const entries = page?.items ?? [];

  return (
    <ProductionCard testId="production-change-timeline" className="p-0 overflow-hidden">
      <button
        type="button"
        data-testid="production-change-timeline-toggle"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full items-center justify-between gap-2 px-5 py-4 text-sm font-semibold text-foreground transition hover:bg-muted/30"
      >
        <span className="flex items-center gap-2">
          <History className="h-4 w-4 text-primary" aria-hidden="true" />
          تاریخچه رویداد‌ها
          {page && (
            <span
              data-testid="production-change-timeline-count"
              className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
            >
              {toPersianDigits(String(page.total))} رویداد
            </span>
          )}
        </span>
        <ChevronDown
          className={`h-4 w-4 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="border-t border-border px-5 py-4">
          {error && (
            <div className="mb-4" data-testid="production-change-timeline-error">
              <CoreError message={error} onRetry={() => void load(pageNumber)} />
            </div>
          )}

          {!error && isLoading && page === null ? (
            <CoreLoading lines={4} />
          ) : !error && entries.length === 0 ? (
            <ProductionEmptyState
              message="هنوز رویدادی برای این درخواست تغییر ثبت نشده است."
              testId="production-change-timeline-empty"
            />
          ) : (
            <>
              <ol aria-busy={isLoading} className="relative flex flex-col">
                {entries.map((entry, index) => (
                  <ChangeTimelineRow
                    key={entry.id}
                    entry={entry}
                    last={index === entries.length - 1}
                  />
                ))}
              </ol>

              {page && (
                <ProductionPagination
                  page={page.page}
                  pageSize={page.pageSize}
                  total={page.total}
                  onPageChange={setPageNumber}
                  disabled={isLoading}
                />
              )}
            </>
          )}
        </div>
      )}
    </ProductionCard>
  );
}

/**
 * One event on the vertical rail — a node dot, a connecting line to the next event, and
 * every fact off the row: `changedFields` renders NAMES only, because names are all the
 * contract exposes.
 */
function ChangeTimelineRow({
  entry,
  last,
}: {
  entry: ProductionBomTimelineEntry;
  last: boolean;
}) {
  return (
    <li
      data-testid="production-change-timeline-entry"
      data-action={entry.action}
      className="relative flex gap-3 pb-5 last:pb-0"
    >
      {/* The rail: a node plus the connector to the next event. */}
      <span className="relative flex w-3 shrink-0 flex-col items-center pt-1">
        <span
          className={`h-2.5 w-2.5 rounded-full ${
            entry.success
              ? 'bg-emerald-500 shadow-[0_0_0_3px] shadow-emerald-500/15'
              : 'bg-destructive shadow-[0_0_0_3px] shadow-destructive/15'
          }`}
          aria-hidden="true"
        />
        {!last && (
          <span
            className="absolute top-3 bottom-0 w-px bg-border"
            aria-hidden="true"
          />
        )}
      </span>

      <div className="flex-1 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span
            data-testid="production-change-timeline-action"
            className="text-sm font-medium text-foreground"
          >
            {productionBomAuditActionLabel(entry.action)}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {productionAuditTimestampLabel(entry.createdAt)}
          </span>
          <span
            data-testid="production-change-timeline-actor"
            className="text-[11px] text-muted-foreground"
            dir="ltr"
          >
            {entry.actorId ?? '—'}
          </span>
          {!entry.success && (
            <span
              data-testid="production-change-timeline-failed"
              className="rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive"
            >
              ناموفق
            </span>
          )}
        </div>

        {entry.reason && (
          <p
            data-testid="production-change-timeline-reason"
            className="mt-1.5 text-xs text-muted-foreground"
          >
            {entry.reason}
          </p>
        )}

        {entry.changedFields.length > 0 && (
          <p
            data-testid="production-change-timeline-changed-fields"
            className="mt-1.5 text-[11px] text-muted-foreground"
          >
            فیلد‌های تغییریافته: {entry.changedFields.join('، ')}
          </p>
        )}
      </div>
    </li>
  );
}
