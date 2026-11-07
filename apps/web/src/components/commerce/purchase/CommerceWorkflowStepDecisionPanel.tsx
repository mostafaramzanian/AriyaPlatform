'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import { useDismissableOverlay } from '@/hooks/use-dismissable-overlay';
import {
  COMMERCE_WORKFLOW_STEP_COMMENT_MAX,
  COMMERCE_WORKFLOW_STEP_DECISIONS,
  decideCommerceWorkflowStep,
  type CommerceWorkflowInstanceStatus,
  type CommerceWorkflowStepDecision,
} from '@/lib/commerce-api';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  commerceActionErrorMessage,
  commerceWorkflowStepDecisionLabel,
} from '@/lib/commerce-labels';
import { CommerceFeedback } from '../commerce-ui';
import { CommerceConfirmDialog } from '../CommerceConfirmDialog';

/**
 * PHASE UI-6 (C2/GAP-1): the workflow-step decision workspace — the missing half of
 * «نیازمند اقدام من». The inbox lists WORKFLOW_STEP rows and deep-links them into this
 * page (`?decision=<stepInstanceId>`); this panel is where that decision is recorded.
 *
 * WHAT IT SENDS, VERIFIED FROM `WorkflowExecutionController.decide` +
 * `WorkflowStepDecisionDto`: `{decision: 'APPROVED'|'REJECTED', comment?≤500}` against
 * `POST /commerce/workflow-instances/:id/steps/:stepInstanceId/decision` under
 * `commerce.approve` — and nothing else. No tenantId, no approverUserId: who decides is
 * the session user, compared server-side against the step's stored `resolvedApproverId`.
 *
 * CONFLICT SEMANTICS (same convention as the commercial panel): a 409 means the run or
 * the step moved (`WORKFLOW_STEP_NOT_ACTIONABLE` / `WORKFLOW_INSTANCE_NOT_RUNNING`).
 * The panel keeps the typed comment and the selected decision, asks the parent to
 * refetch, and reports the refusal — nothing is retried blindly.
 */
export function CommerceWorkflowStepDecisionPanel({
  instanceId,
  stepInstanceId,
  stepName,
  documentNumber,
  onDecided,
  onStale,
  onClose,
}: {
  instanceId: string;
  stepInstanceId: string;
  /** The pinned version's authored step name — shown, never guessed. */
  stepName: string | null;
  documentNumber: string;
  /** Called with the run's server-authoritative status after a recorded decision. */
  onDecided: (status: CommerceWorkflowInstanceStatus) => void;
  /** Called on a state conflict so the parent refetches (no blind retry). */
  onStale: () => void;
  onClose: () => void;
}) {
  const [decision, setDecision] = React.useState<CommerceWorkflowStepDecision | null>(null);
  const [comment, setComment] = React.useState('');
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const submit = async () => {
    if (pending) return;
    if (!decision) {
      setFieldError('برای ثبت، یکی از دو تصمیم را انتخاب کنید.');
      return;
    }
    if (comment.length > COMMERCE_WORKFLOW_STEP_COMMENT_MAX) {
      setFieldError(
        `نظر نمی‌تواند بیش از ${toPersianDigits(COMMERCE_WORKFLOW_STEP_COMMENT_MAX)} نویسه باشد.`
      );
      return;
    }

    setFieldError(null);
    setError(null);
    setPending(true);
    setConfirmOpen(false);
    try {
      const trimmed = comment.trim();
      const result = await decideCommerceWorkflowStep({
        instanceId,
        stepInstanceId,
        decision,
        ...(trimmed ? { comment: trimmed } : {}),
      });
      setComment('');
      setSuccess(
        `تصمیم «${commerceWorkflowStepDecisionLabel(decision)}» برای سند ${documentNumber} ثبت شد.`
      );
      onDecided(result.status);
    } catch (err: unknown) {
      setSuccess(null);
      setError(commerceActionErrorMessage(err, 'ثبت تصمیم انجام نشد؛ دوباره تلاش کنید.'));
      if (err instanceof Error && /not actionable|not running|decided while|409/i.test(err.message)) {
        onStale();
      }
    } finally {
      setPending(false);
    }
  };

  /*
   * THE PLATFORM DISMISSAL RULE, panel edition: Escape closes the panel (bound on
   * `document`, so it works wherever focus sits) — but only while it is the topmost popup.
   * The consequence confirmation it raises is a later layer, so an Escape pressed there
   * dismisses the confirmation and leaves the panel, the decision and the comment intact.
   * `pending` gates it: a decision already in flight is never abandoned by a keypress.
   */
  useDismissableOverlay({ open: true, disabled: pending, onDismiss: onClose });

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      data-testid="commerce-workflow-decision-panel"
      aria-labelledby="commerce-workflow-decision-title"
      className="rounded-2xl border border-primary/30 bg-primary/5 p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <h3 id="commerce-workflow-decision-title" className="text-sm font-semibold text-foreground">
        تصمیم گردش کار
      </h3>

      {/* WHY HERE / WHAT IS BEING DECIDED — only facts the step actually carries. */}
      <p className="mt-2 text-sm text-foreground">این مرحلهٔ گردش کار در انتظار تصمیم شماست.</p>
      <p className="mt-1 text-xs text-muted-foreground">
        سند درخواست خرید{' '}
        <span dir="ltr" className="rounded-md bg-muted px-2 py-0.5 text-foreground">
          {documentNumber}
        </span>
        {stepName ? ` — مرحله: ${stepName}` : ''}
      </p>

      <fieldset className="mt-4" disabled={pending}>
        <legend className="mb-2 text-sm font-medium text-foreground">تصمیم شما</legend>
        <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
          {COMMERCE_WORKFLOW_STEP_DECISIONS.map((value) => (
            <label
              key={value}
              htmlFor={`commerce-workflow-decision-${value}`}
              className="flex cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm text-foreground"
            >
              <input
                id={`commerce-workflow-decision-${value}`}
                type="radio"
                name="commerce-workflow-decision"
                value={value}
                checked={decision === value}
                onChange={() => {
                  setDecision(value);
                  setFieldError(null);
                }}
                aria-describedby={
                  fieldError
                    ? 'commerce-workflow-decision-field-error'
                    : 'commerce-workflow-decision-hint'
                }
                className="h-4 w-4"
              />
              {commerceWorkflowStepDecisionLabel(value)}
            </label>
          ))}
        </div>
        <p id="commerce-workflow-decision-hint" className="mt-1 text-xs text-muted-foreground">
          با ثبت تصمیم، این مرحلهٔ گردش کار ثبت می‌شود و گردش کار طبق پیکر‌بندی خود ادامه می‌یابد.
        </p>
        {fieldError && (
          <p id="commerce-workflow-decision-field-error" className="mt-1 text-xs text-destructive">
            {fieldError}
          </p>
        )}

        <div className="mt-4">
          <label
            htmlFor="commerce-workflow-decision-comment"
            className="mb-1 block text-xs text-muted-foreground"
          >
            نظر / توضیح (اختیاری)
          </label>
          <textarea
            id="commerce-workflow-decision-comment"
            rows={3}
            maxLength={COMMERCE_WORKFLOW_STEP_COMMENT_MAX}
            value={comment}
            disabled={pending}
            onChange={(event) => setComment(event.target.value)}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm leading-7 text-foreground outline-none transition focus:border-ring disabled:opacity-60"
          />
          <p className="mt-1 text-end text-xs text-muted-foreground" aria-hidden="true">
            {toPersianDigits(comment.length)} / {toPersianDigits(COMMERCE_WORKFLOW_STEP_COMMENT_MAX)}
          </p>
        </div>
      </fieldset>

      {success && <CommerceFeedback message={success} testId="commerce-workflow-decision-success" />}
      <CommerceFeedback message={error} tone="danger" testId="commerce-workflow-decision-error" />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          onClick={() => setConfirmOpen(true)}
          disabled={pending || decision === null || success !== null}
          aria-busy={pending}
          data-testid="commerce-workflow-decision-submit"
        >
          {pending ? 'در حال ثبت…' : 'ثبت تصمیم'}
        </Button>
        <Button
          type="button"
          onClick={onClose}
          disabled={pending}
          data-testid="commerce-workflow-decision-cancel"
          className="border border-border bg-background text-foreground hover:bg-secondary"
        >
          بستن
        </Button>
      </div>

      <CommerceConfirmDialog
        open={confirmOpen}
        testId="commerce-workflow-decision-confirm"
        title="آیا این تصمیم ثبت شود؟"
        description={
          decision
            ? `تصمیم انتخابی: ${commerceWorkflowStepDecisionLabel(decision)} — سند ${documentNumber}`
            : undefined
        }
        consequences={
          decision === 'REJECTED'
            ? 'با ثبت این تصمیم، این مرحله «رد‌شده» می‌شود و گردش کار طبق پیکر‌بندی خود تسویه می‌شود.'
            : 'با ثبت این تصمیم، این مرحله «تأیید‌شده» می‌شود و گردش کار به مرحلهٔ بعد می‌رود یا تسویه می‌شود.'
        }
        confirmLabel="ثبت تصمیم"
        confirmTone={decision === 'REJECTED' ? 'danger' : 'primary'}
        pending={pending}
        onConfirm={() => void submit()}
        onCancel={() => setConfirmOpen(false)}
      />
    </section>
  );
}
