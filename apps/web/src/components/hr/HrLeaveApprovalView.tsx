'use client';

import * as React from 'react';

import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  fetchMyLeaveApprovals,
  hrLeavePeriodLabel,
  type HrLeaveApprovalQueueItem,
} from '@/lib/hr-api';
import {
  approveLeaveRequest,
  leaveApprovalStepStatusLabel,
  leaveApprovalStepStatusTone,
  rejectLeaveRequest,
} from '@/lib/hr-leave-approval-api';
import { HrBadge, HrCard, HrNotice, HrPageHeading } from './hr-ui';

/**
 * The MANAGER's leave approval QUEUE (`/admin/hr/leave/approvals`) — the leave counterpart of
 * `HrMissionApprovalView`.
 *
 * WHY THIS IS A QUEUE AND NOT A FILTERED REGISTER
 * ----------------------------------------------
 * `GET /hr/leave-requests/approvals/pending` takes NO parameter and reads no query: the server
 * resolves the awaiting steps from the AUTHENTICATED ACTOR — the UNION of every personnel record
 * the login is linked to — and returns exactly the steps it is this person's turn to decide. That
 * is not a search an operator narrows — it is a list of things waiting on them — so the screen has
 * no employee picker, no status filter and no paging: it renders what the queue returned, in the
 * order the server gave it. `HrLeaveView` answers the opposite question ("what leave exists?")
 * under `hr.leave.read`; this screen answers "what must I decide?" under `hr.leave.approve`.
 *
 * THE ROW IS THE AWAITING STEP, AND THE STEP IS WHAT IS DECIDED
 * -----------------------------------------------------------
 * Each queue item is a `LeaveApprovalStepInstance` row, not the request: it carries the step's
 * `order`, the `ruleVersionLabel` it was routed under and the projected `approvalInstance` with the
 * request's id and the SNAPSHOTTED day range — the days the decider is being asked about, not the
 * days a corrected request has since been restated to. The decision is posted to
 * `POST /hr/leave-requests/:id/approve|reject` with `approvalInstance.leaveRequestId` as the id:
 * WHICH step is decided is read from the live flow server-side, so the body carries at most
 * `reason` and never a step id, an approver id or a status.
 *
 * DAYS ARRIVE AS RAW `Date` SERIALISATIONS on this projection (the queue is not passed through
 * `serializeInstance`), so `requestStartDate`/`requestEndDate` are sliced to `YYYY-MM-DD` before
 * `hrLeavePeriodLabel` labels them — exactly the day the serializer would have emitted.
 *
 * ONE GRANT, ONE READ, AND NO REQUEST WITHOUT IT
 * ---------------------------------------------
 * The queue and both decision routes answer to `hr.leave.approve`, so a caller without it gets the
 * refusal sentence and the client is never asked for anything. `hr.leave.read` IS DELIBERATELY NOT
 * CONSULTED: it opens the register, a different surface, and needing it here would make the approval
 * grant alone insufficient to do the job it names. For the same reason the per-request flow read
 * (`GET :id/approval`, gated on `hr.leave.read`) is NOT mounted: an approver holding only the
 * decision grant could see nothing of it. This screen decides from the queue's own fields.
 *
 * A REJECTION STATES WHY. `RejectLeaveRequestDto` requires a non-blank `reason`, so the row refuses
 * to send an empty one — the server's rule stated in the form rather than discovered through a 400.
 * After ANY decision the queue is refetched: what remains waiting is the server's new truth, never
 * a row removed by a local guess.
 */

/** The ONE grant this surface answers to — the same one guarding the queue and every decision. */
const LEAVE_APPROVE = 'hr.leave.approve';

/** The API's own message when it gave one, and this screen's Persian sentence otherwise. */
function describe(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.length > 0 ? err.message : fallback;
}

/**
 * `2026-09-20T00:00:00.000Z` → `2026-09-20`. The queue's snapshot days keep the raw `Date`
 * serialisation (`slice(0, 10)` is the same answer `serializeInstance` produces for a `@db.Date`
 * column); a value already day-shaped is returned unchanged.
 */
function queueDay(iso: string): string {
  return iso.length >= 10 ? iso.slice(0, 10) : iso;
}

/**
 * ONE queue row: the step waiting on this actor, its snapshotted period, and the two decisions.
 *
 * Approve is immediate — an approval need not say why (`ApproveLeaveRequestDto`'s `reason` is
 * optional and stays absent). Reject opens the REQUIRED-reason form, because a refusal that says
 * nothing leaves the requester with no ground to appeal. `isBusy` is per-row: a double click cannot
 * send two decisions, and a decision on one row never blocks the controls of another.
 */
function LeaveApprovalQueueRow({
  row,
  onDecided,
}: {
  row: HrLeaveApprovalQueueItem;
  onDecided: (message: string | null, failure: string | null) => void;
}) {
  const [isRejecting, setRejecting] = React.useState(false);
  /** The DECIDER'S OWN note — the rejection reason, never the request's (which this read omits). */
  const [decisionNote, setDecisionNote] = React.useState('');
  const [isBusy, setBusy] = React.useState(false);

  const leaveRequestId = row.approvalInstance.leaveRequestId;

  const decide = async (kind: 'approve' | 'reject') => {
    if (isBusy) return;

    const stated = decisionNote.trim();
    if (kind === 'reject' && stated === '') return;

    setBusy(true);
    onDecided(null, null);
    try {
      if (kind === 'approve') {
        await approveLeaveRequest(leaveRequestId, {});
      } else {
        await rejectLeaveRequest(leaveRequestId, { reason: stated });
      }
      onDecided(
        kind === 'approve' ? 'مرحلهٔ جاری تأیید شد.' : 'درخواست رد شد.',
        null
      );
    } catch (err: unknown) {
      // A 403 is a missing grant and a 409 is a step somebody else already decided or a request
      // that moved out of PENDING: both are states the row must SHOW rather than retry into.
      setBusy(false);
      onDecided(null, describe(err, 'ثبت تصمیم با خطا مواجه شد.'));
    }
  };

  return (
    <tr className="border-t border-border" data-testid={`hr-leave-approval-row-${row.id}`}>
      <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
        <span data-testid={`hr-leave-approval-request-${row.id}`}>{leaveRequestId}</span>
      </td>
      <td
        className="px-4 py-3 text-sm"
        data-testid={`hr-leave-approval-row-range-${row.id}`}
        title={`${queueDay(row.approvalInstance.requestStartDate)} → ${queueDay(row.approvalInstance.requestEndDate)}`}
      >
        {hrLeavePeriodLabel(
          queueDay(row.approvalInstance.requestStartDate),
          queueDay(row.approvalInstance.requestEndDate)
        )}
      </td>
      <td className="px-4 py-3 text-sm">
        <span data-testid={`hr-leave-approval-step-${row.id}`}>
          مرحلهٔ {row.order.toLocaleString('fa-IR')} از{' '}
          {row.approvalInstance.stepCount.toLocaleString('fa-IR')}
        </span>
        {row.ruleVersionLabel !== null && (
          <div
            className="mt-0.5 font-mono text-xs text-muted-foreground"
            data-testid={`hr-leave-approval-rule-${row.id}`}
          >
            {row.ruleVersionLabel}
          </div>
        )}
      </td>
      <td className="px-4 py-3 text-sm">
        <HrBadge
          tone={leaveApprovalStepStatusTone(row.status)}
          testId={`hr-leave-approval-row-status-${row.id}`}
        >
          {leaveApprovalStepStatusLabel(row.status)}
        </HrBadge>
      </td>
      <td className="px-4 py-3 text-sm">
        {isRejecting ? (
          <form
            className="flex w-64 flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void decide('reject');
            }}
          >
            <Textarea
              id={`hr-leave-approval-reason-${row.id}`}
              name={`approvalReason-${row.id}`}
              label="دلیل رد (الزامی)"
              value={decisionNote}
              rows={3}
              onChange={(event) => setDecisionNote(event.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                data-testid={`hr-leave-approval-reject-submit-${row.id}`}
                // The API refuses a blank rejection, so this button refuses to send one.
                disabled={isBusy || decisionNote.trim() === ''}
              >
                ثبت رد
              </Button>
              <Button
                type="button"
                data-testid={`hr-leave-approval-reject-dismiss-${row.id}`}
                onClick={() => {
                  setRejecting(false);
                  setDecisionNote('');
                }}
                className="bg-muted text-foreground hover:bg-muted/80"
              >
                انصراف
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              data-testid={`hr-leave-approval-approve-${row.id}`}
              disabled={isBusy}
              onClick={() => void decide('approve')}
            >
              تأیید مرحله
            </Button>
            <Button
              type="button"
              data-testid={`hr-leave-approval-reject-${row.id}`}
              disabled={isBusy}
              onClick={() => setRejecting(true)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              رد درخواست
            </Button>
          </div>
        )}
      </td>
    </tr>
  );
}

/**
 * THE MANAGER APPROVAL SCREEN.
 *
 * ONE READ, ONE GRANT. The queue answers to `hr.leave.approve` and nothing else, so there is no
 * second read whose failure has to be tolerated and no degradation path to design: without the
 * grant the screen refuses and issues nothing, and with it the queue is the only thing it fetches.
 */
export function HrLeaveApprovalView() {
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);

  const canApprove = permissions.includes(LEAVE_APPROVE);

  const [items, setItems] = React.useState<HrLeaveApprovalQueueItem[]>([]);
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<{ tone: 'ok' | 'error'; message: string } | null>(
    null
  );
  // Re-arms loading/cleared in the retry/decision handlers (same commit as the token bump), so
  // the queue effect needs no in-effect setter resets. First mount is covered by `isLoading`.
  const { token: reloadToken, reload: refresh } = useReloadToken(setLoading, setError);
  /*
   * Live invalidation — Phase 7.0. `LeaveService.create` (and `createMine`) publishes
   * `request.created` to the ROUTED direct manager, and `LeaveApprovalService` publishes
   * `request.status_changed` to the requester plus the NEXT pending approver — both mapped
   * onto `inbox`. This queue is exactly that audience's surface, so the version is a
   * dependency of the queue effect below: a request routed to this manager (or a step that
   * moved on to them) re-runs the authorized read of the queue rather than waiting for a
   * reload. The decision path still refetches on its own answer (`refresh`), which is what
   * excludes the actor from the fanout in the first place.
   */
  const inboxVersion = useRealtimeVersion('inbox');

  // The queue. Read only once the grant is known to be held, so a 403 is never requested.
  React.useEffect(() => {
    if (isPermissionsLoading || !canApprove) return;

    let active = true;

    fetchMyLeaveApprovals()
      .then((result) => {
        if (!active) return;
        setItems(result);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setItems([]);
        setError(describe(err, 'دریافت صف تأیید مرخصی‌ها با خطا مواجه شد.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isPermissionsLoading, canApprove, reloadToken, inboxVersion]);

  /**
   * A row's report: on a successful decision the queue is REFETCHED — what is still waiting is the
   * server's answer, not a local splice — and on a failure the notice carries the server's sentence
   * while the row keeps its state (the attempt set `isBusy` back itself).
   */
  const onDecided = (message: string | null, failure: string | null) => {
    if (message !== null) {
      setNotice({ tone: 'ok', message });
      refresh();
    } else if (failure !== null) {
      setNotice({ tone: 'error', message: failure });
    } else {
      setNotice(null);
    }
  };

  if (isPermissionsLoading) return <CoreLoading lines={5} />;

  // The screen's own grant. Without it BOTH the queue and every decision refuse, so the refusal is
  // stated ONCE here — and, crucially, no request is issued.
  if (!canApprove) {
    return (
      <CoreForbidden message="برای مشاهدهٔ صف تأیید مرخصی‌ها به مجوز hr.leave.approve نیاز دارید." />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <HrPageHeading
        title="تأیید مرخصی"
        description="درخواست‌های مرخصی‌ای که مرحلهٔ جاری گردش آن‌ها در نوبت تصمیم شماست"
      />

      {notice !== null && <HrNotice tone={notice.tone} message={notice.message} />}

      {/* NO TOTAL AND NO PAGINATION, deliberately: the endpoint returns a bare array — the queue IS
          the whole set waiting on this actor — so page controls would offer navigation the route
          does not implement. */}
      <HrCard>
        {error !== null ? (
          <CoreError message={error} onRetry={refresh} />
        ) : isLoading ? (
          <CoreLoading lines={6} />
        ) : items.length === 0 ? (
          /* An EMPTY queue is the normal, healthy state — the absence of work, not a failure. */
          <CoreEmpty message="در حال حاضر درخواست مرخصی‌ای در نوبت تأیید شما نیست." />
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border bg-card">
            <table
              className="w-full min-w-[48rem] text-right"
              data-testid="hr-leave-approval-queue"
            >
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">درخواست</th>
                  <th className="px-4 py-3 font-medium">بازهٔ درخواست</th>
                  <th className="px-4 py-3 font-medium">مرحله</th>
                  <th className="px-4 py-3 font-medium">وضعیت</th>
                  <th className="px-4 py-3 font-medium">اقدام</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <LeaveApprovalQueueRow key={row.id} row={row} onDecided={onDecided} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HrCard>
    </div>
  );
}
