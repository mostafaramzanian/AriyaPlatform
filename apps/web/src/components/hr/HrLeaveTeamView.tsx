'use client';

import * as React from 'react';

import { CoreApiError } from '@/lib/core-http';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import {
  HR_DEFAULT_PAGE_SIZE,
  fetchTeamLeaveRequests,
  hrLeavePeriodLabel,
  hrLeaveRequestStatusLabel,
  hrLeaveRequestStatusTone,
  type HrLeaveRequest,
} from '@/lib/hr-api';
import { HrBadge, HrCard, HrPageHeading } from './hr-ui';

/**
 * The DIRECT REPORTS' leave register (`/admin/hr/leave/team`) — «درخواست‌های زیرمجموعه».
 *
 * WHOSE REQUESTS THESE ARE, AND WHO DECIDES THAT
 * ----------------------------------------------
 * `GET /hr/leave-requests/team` resolves the scope SERVER-SIDE: the actor's linked personnel
 * records become the manager side of the active employment edges, and the page is constrained to
 * THEIR direct reports. There is no employee filter on this screen because the route accepts none —
 * a caller cannot widen the read beyond the reporting line, and an employee picker would be a
 * control that changes nothing the server does not already scope.
 *
 * ONE GRANT, ONE READ: `hr.leave.read.team` gates the route and the whole page, so a caller without
 * it sees the refusal sentence and the client is never asked for anything. `hr.leave.read` IS NOT
 * CONSULTED — it opens the tenant register, a different surface with a different scope, and a
 * manager who holds only the team grant is served fully here.
 *
 * TWO EMPTY STATES, BOTH STATES AND NOT ERRORS. `linked: false` means the login is attached to no
 * personnel file of this tenant; `linked: true` with no rows means the actor is linked but manages
 * nobody (or the reports asked for nothing). The server reports the distinction, so the screen
 * states it rather than rendering one vague "nothing found".
 *
 * NO WRITE REACHES THIS SCREEN. There is no approve/reject control: deciding is the queue's act
 * (`/admin/hr/leave/approvals`, `hr.leave.approve`), and a team row that could be decided here would
 * either duplicate that surface or offer a control that 403s. This is a HISTORY read.
 */

/** The ONE grant this surface answers to — the same one the route enforces. */
const LEAVE_READ_TEAM = 'hr.leave.read.team';

/** The API's own message when it gave one, and this screen's Persian sentence otherwise. */
function describe(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.length > 0 ? err.message : fallback;
}

export function HrLeaveTeamView() {
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);

  const canRead = permissions.includes(LEAVE_READ_TEAM);

  const [items, setItems] = React.useState<HrLeaveRequest[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [linked, setLinked] = React.useState<boolean | null>(null);
  const [hasDirectReports, setHasDirectReports] = React.useState<boolean | undefined>();
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<number | null>(null);
  // Re-arms loading/cleared in the retry handler (same commit as the token bump), so the team
  // effect needs no in-effect setter resets. First mount is covered by `isLoading: true`.
  const { token: reloadToken, reload: reloadList } = useReloadToken(setLoading, setError);
  /*
   * Live invalidation — Phase 7.0. The direct manager is the addressee of the HR request
   * fan-out: `LeaveService.create` publishes `request.created` to the ROUTED manager, and
   * `LeaveApprovalService` publishes `request.status_changed` to the requester plus the next
   * pending approver. This page reads the reporting line the manager is responsible for, so
   * the version is a dependency of the team effect below: a report's request (or a decision on
   * one) re-runs the authorized read of the same page instead of waiting for a reload.
   */
  const inboxVersion = useRealtimeVersion('inbox');
  const refresh = () => {
    reloadList();
    setStatus(null);
  };

  // The team page. Read only once the grant is known to be held, so a 403 is never requested.
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let active = true;

    fetchTeamLeaveRequests({ page, pageSize: HR_DEFAULT_PAGE_SIZE })
      .then((result) => {
        if (!active) return;
        setItems(result.items);
        setTotal(result.total);
        setLinked(result.linked);
        setHasDirectReports(result.hasDirectReports);
        setPage(result.page);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setItems([]);
        setTotal(0);
        setLinked(null);
        setError(describe(err, 'دریافت درخواست‌های زیرمجموعه با خطا مواجه شد.'));
        setStatus(err instanceof CoreApiError ? err.status : null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isPermissionsLoading, canRead, page, reloadToken, inboxVersion]);

  /** A page move is a NEW read: re-arm in the same commit the page changes. */
  const move = (action: React.SetStateAction<number>) => {
    setLoading(true);
    setError(null);
    setStatus(null);
    setPage(action);
  };

  const pageCount = Math.max(1, Math.ceil(total / HR_DEFAULT_PAGE_SIZE));

  if (isPermissionsLoading) return <CoreLoading lines={5} />;

  // The screen's own grant. Without it the one read this page issues refuses, so the refusal is
  // stated ONCE here and no request is ever attempted.
  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ مرخصی زیرمجموعه به مجوز hr.leave.read.team نیاز دارید." />
    );
  }

  // A server-side 403 replaces the WHOLE surface (platform rule: no access → no partial UI).
  if (error !== null && status === 403) {
    return <CoreForbidden message={error} />;
  }

  return (
    <div className="flex flex-col gap-4">
      <HrPageHeading
        title="مرخصی زیرمجموعه"
        description="درخواست‌های مرخصی کارمندانی که مستقیم به شما گزارش می‌دهند"
      />

      <HrCard>
        {error !== null ? (
          <CoreError message={error} onRetry={refresh} />
        ) : isLoading ? (
          <CoreLoading lines={6} />
        ) : items.length === 0 ? (
          linked === false ? (
            <CoreEmpty message="حساب شما به پروندهٔ پرسنلی‌ای متصل نیست؛ زیرمجموعه‌ای برای نمایش وجود ندارد." />
          ) : hasDirectReports === false ? (
            <CoreEmpty message="هیچ کارمندی مستقیم به شما گزارش نمی‌دهد." />
          ) : (
            <CoreEmpty message="در حال حاضر درخواست مرخصی‌ای از زیرمجموعهٔ شما ثبت نشده است." />
          )
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border bg-card">
            <table className="w-full min-w-[48rem] text-right" data-testid="hr-leave-team-table">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">کارمند</th>
                  <th className="px-4 py-3 font-medium">نوع مرخصی</th>
                  <th className="px-4 py-3 font-medium">بازه</th>
                  <th className="px-4 py-3 font-medium">دلیل</th>
                  <th className="px-4 py-3 font-medium">وضعیت</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr
                    key={row.id}
                    className="border-t border-border"
                    data-testid={`hr-leave-team-row-${row.id}`}
                  >
                    <td className="px-4 py-3 text-sm">
                      <span
                        className="font-mono text-xs"
                        data-testid={`hr-leave-team-employee-${row.id}`}
                      >
                        {row.employee.employeeCode}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-sm">
                      {row.leaveType.name}
                      <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                        {row.leaveType.code}
                      </div>
                    </td>
                    <td
                      className="px-4 py-3 text-sm"
                      data-testid={`hr-leave-team-period-${row.id}`}
                      title={`${row.startDate} → ${row.endDate}`}
                    >
                      {hrLeavePeriodLabel(row.startDate, row.endDate)}
                    </td>
                    <td className="px-4 py-3 text-sm text-muted-foreground">
                      <p className="max-w-sm" data-testid={`hr-leave-team-reason-${row.id}`}>
                        {row.reason}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-sm">
                      <HrBadge
                        tone={hrLeaveRequestStatusTone(row.status)}
                        testId={`hr-leave-team-status-${row.id}`}
                      >
                        {hrLeaveRequestStatusLabel(row.status)}
                      </HrBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HrCard>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="text-muted-foreground" data-testid="hr-leave-team-total">
          {/* The SERVER's total for the query — never a count of the rows on screen. */}
          {total.toLocaleString('fa-IR')} درخواست
        </p>
        {pageCount > 1 && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              data-testid="hr-leave-team-prev"
              disabled={page <= 1 || isLoading}
              onClick={() => move((value) => Math.max(1, value - 1))}
              className="bg-muted text-foreground hover:bg-muted/80 disabled:opacity-40"
            >
              قبلی
            </Button>
            <span className="text-muted-foreground">
              صفحه {page.toLocaleString('fa-IR')} از {pageCount.toLocaleString('fa-IR')}
            </span>
            <Button
              type="button"
              data-testid="hr-leave-team-next"
              disabled={page >= pageCount || isLoading}
              onClick={() => move((value) => value + 1)}
              className="bg-muted text-foreground hover:bg-muted/80 disabled:opacity-40"
            >
              بعدی
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
