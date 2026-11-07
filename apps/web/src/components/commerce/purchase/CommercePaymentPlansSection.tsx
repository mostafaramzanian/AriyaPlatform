'use client';

import * as React from 'react';

import { CoreError, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import {
  approveCommercePaymentInstallment,
  approveCommercePaymentPlan,
  cancelCommercePaymentInstallment,
  cancelCommercePaymentPlan,
  COMMERCE_PAYMENT_METHODS,
  createCommercePaymentPlan,
  executeCommercePaymentInstallment,
  submitCommercePaymentPlan,
  supersedeCommercePaymentPlan,
  type CommerceInstallmentInput,
  type CommercePaymentInstallment,
  type CommercePaymentMethod,
  type CommercePaymentPlan,
  type CommercePaymentPlansRead,
} from '@/lib/commerce-api';
import {
  commerceActionErrorMessage,
  commerceInstantLabel,
  commercePaymentInstallmentStatusLabel,
  commercePaymentMethodLabel,
  commercePaymentPlanStatusLabel,
  commercePaymentPlanStatusTone,
} from '@/lib/commerce-labels';
import { decimalDisplayLabel } from '@/lib/commerce-decimals';
import {
  CommerceBadge,
  CommerceEmptyState,
  CommerceSectionHeading,
} from '../commerce-ui';
import { CommerceConfirmDialog } from '../CommerceConfirmDialog';
import type { SectionState } from './section-state';

/**
 * PAYMENT PLANS («دستور‌های پرداخت» — دستور پرداخت و رژیم پرداخت): the
 * payment-INSTRUCTION surface, separate from the «پرداخت‌ها» history tab.
 * A plan orders money; the history records it. This screen renders only what
 * the server states — planned vs executed totals are read, never computed
 * client-side — and its writes are the same acts the API gates:
 * create/submit/cancel/supersede/execute under `commerce.manage`, plan and
 * stage approval under `commerce.approve`.
 *
 * NO OPTIMISTIC STATE. Every act refetches the register (`onMutated`); a
 * refused act keeps the entered form values and shows the server's refusal.
 * An installment's executed fact is the server's `executedPaymentId`, never a
 * local flag.
 */

interface DraftStage {
  amount: string;
  dueDate: string;
  method: CommercePaymentMethod;
  note: string;
}

const emptyStage = (): DraftStage => ({ amount: '', dueDate: '', method: 'CASH', note: '' });

const MONEY_PATTERN = /^\d{1,14}(\.\d{1,4})?$/;

function validStage(stage: DraftStage): boolean {
  return MONEY_PATTERN.test(stage.amount.trim()) && Number(stage.amount) > 0;
}

function toInput(stage: DraftStage): CommerceInstallmentInput {
  return {
    amount: Number(stage.amount),
    method: stage.method,
    ...(stage.dueDate.trim() ? { dueDate: new Date(stage.dueDate).toISOString() } : {}),
    ...(stage.note.trim() ? { note: stage.note.trim() } : {}),
  };
}

function InstallmentActions({
  plan,
  installment,
  canManage,
  canApprove,
  pending,
  onApprove,
  onCancel,
  onExecute,
}: {
  plan: CommercePaymentPlan;
  installment: CommercePaymentInstallment;
  canManage: boolean;
  canApprove: boolean;
  pending: string | null;
  onApprove: () => void;
  onCancel: () => void;
  onExecute: () => void;
}) {
  const executed = installment.executedPaymentId !== null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canApprove && plan.status === 'APPROVED' && installment.status === 'PENDING' && (
        <Button
          type="button"
          className="h-9 border border-border bg-background px-3 text-xs hover:bg-secondary"
          disabled={pending !== null}
          onClick={onApprove}
          data-testid={`commerce-plan-stage-approve-${plan.id}-${installment.seq}`}
        >
          تأیید قسط
        </Button>
      )}
      {canManage && plan.status === 'APPROVED' && installment.status === 'APPROVED' && !executed && (
        <Button
          type="button"
          className="h-9 px-3 text-xs"
          disabled={pending !== null}
          onClick={onExecute}
          data-testid={`commerce-plan-stage-execute-${plan.id}-${installment.seq}`}
        >
          ثبت پرداخت قسط
        </Button>
      )}
      {canManage && !executed && installment.status !== 'CANCELLED' && (
        <Button
          type="button"
          className="h-9 border border-border bg-background px-3 text-xs text-destructive hover:bg-destructive/10"
          disabled={pending !== null}
          onClick={onCancel}
          data-testid={`commerce-plan-stage-cancel-${plan.id}-${installment.seq}`}
        >
          لغو قسط
        </Button>
      )}
    </div>
  );
}

export function CommercePaymentPlansSection({
  documentId,
  state,
  canManage,
  canApprove,
  onRetry,
  onMutated,
}: {
  documentId: string;
  state: SectionState<CommercePaymentPlansRead>;
  canManage: boolean;
  canApprove: boolean;
  onRetry: () => void;
  onMutated: () => void;
}) {
  const [formOpen, setFormOpen] = React.useState(false);
  const [formNote, setFormNote] = React.useState('');
  const [formStages, setFormStages] = React.useState<DraftStage[]>([emptyStage()]);
  const [supersedeTarget, setSupersedeTarget] = React.useState<CommercePaymentPlan | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<CommercePaymentPlan | null>(null);
  const [cancelReason, setCancelReason] = React.useState('');
  const [cancelStageTarget, setCancelStageTarget] = React.useState<{
    plan: CommercePaymentPlan;
    seq: number;
  } | null>(null);
  const [executeTarget, setExecuteTarget] = React.useState<{
    plan: CommercePaymentPlan;
    installment: CommercePaymentInstallment;
  } | null>(null);
  const [executeRef, setExecuteRef] = React.useState('');
  const [pending, setPending] = React.useState<string | null>(null);
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const read = state.data;

  const act = async (key: string, run: () => Promise<unknown>, success: string) => {
    if (pending) return false;
    setPending(key);
    setError(null);
    setMessage(null);
    try {
      await run();
      setMessage(success);
      setCancelTarget(null);
      setCancelStageTarget(null);
      setExecuteTarget(null);
      setSupersedeTarget(null);
      setExecuteRef('');
      onMutated();
      return true;
    } catch (err: unknown) {
      setError(commerceActionErrorMessage(err, 'انجام این عملیات ناموفق بود.'));
      return false;
    } finally {
      setPending(null);
    }
  };

  const handleCreate = async () => {
    if (pending) return;
    if (formStages.some((stage) => !validStage(stage))) {
      setFieldError('مبلغ هر قسط باید عددی بزرگ‌تر از صفر با حداکثر چهار رقم اعشار باشد.');
      return;
    }
    setFieldError(null);
    const created = await act(
      'create',
      () =>
        createCommercePaymentPlan(documentId, {
          ...(formNote.trim() ? { note: formNote.trim() } : {}),
          installments: formStages.map(toInput),
        }),
      'دستور پرداخت ثبت شد و فهرست از سرور باز‌خوانی شد.'
    );
    // The form resets ONLY on success: a refused act keeps what was typed.
    if (created) {
      setFormOpen(false);
      setFormNote('');
      setFormStages([emptyStage()]);
    }
  };

  const handleSupersede = async () => {
    if (!supersedeTarget || pending) return;
    if (formStages.some((stage) => !validStage(stage))) {
      setFieldError('مبلغ هر قسط باید عددی بزرگ‌تر از صفر با حداکثر چهار رقم اعشار باشد.');
      return;
    }
    setFieldError(null);
    await act(
      'supersede',
      () =>
        supersedeCommercePaymentPlan(documentId, supersedeTarget.id, {
          ...(formNote.trim() ? { note: formNote.trim() } : {}),
          installments: formStages.map(toInput),
        }),
      'نسخهٔ جدید دستور پرداخت ثبت شد و نسخهٔ قبلی جایگزین شد.'
    );
  };

  if (state.status === 'loading') return <CoreLoading lines={4} />;
  if (state.status === 'error') {
    return <CoreError message={state.error ?? 'خطا'} onRetry={onRetry} />;
  }

  const stageForm = (title: string, description: string, submitLabel: string, onSubmit: () => void, busy: boolean) => (
    <div className="mb-6 rounded-2xl border border-border bg-secondary/20 p-4">
      <CommerceSectionHeading title={title} description={description} />
      <div className="mb-3">
        <label htmlFor="commerce-plan-note" className="mb-1 block text-xs text-muted-foreground">
          شرح رژیم پرداخت (اختیاری)
        </label>
        <input
          id="commerce-plan-note"
          type="text"
          maxLength={1000}
          value={formNote}
          disabled={pending !== null}
          onChange={(event) => setFormNote(event.target.value)}
          className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
        />
      </div>
      <ul className="space-y-3" data-testid="commerce-plan-stages">
        {formStages.map((stage, index) => (
          <li
            key={index}
            className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-background p-3 sm:grid-cols-4"
            data-testid={`commerce-plan-stage-input-${index}`}
          >
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor={`stage-amount-${index}`}>
                مبلغ قسط {index + 1}
              </label>
              <input
                id={`stage-amount-${index}`}
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={stage.amount}
                disabled={pending !== null}
                onChange={(event) =>
                  setFormStages((prev) =>
                    prev.map((item, i) => (i === index ? { ...item, amount: event.target.value } : item))
                  )
                }
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-start text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor={`stage-method-${index}`}>
                روش پرداخت
              </label>
              <select
                id={`stage-method-${index}`}
                value={stage.method}
                disabled={pending !== null}
                onChange={(event) =>
                  setFormStages((prev) =>
                    prev.map((item, i) =>
                      i === index ? { ...item, method: event.target.value as CommercePaymentMethod } : item
                    )
                  )
                }
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              >
                {COMMERCE_PAYMENT_METHODS.map((value) => (
                  <option key={value} value={value}>
                    {commercePaymentMethodLabel(value)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground" htmlFor={`stage-due-${index}`}>
                سررسید (اختیاری)
              </label>
              <input
                id={`stage-due-${index}`}
                type="date"
                dir="ltr"
                value={stage.dueDate}
                disabled={pending !== null}
                onChange={(event) =>
                  setFormStages((prev) =>
                    prev.map((item, i) => (i === index ? { ...item, dueDate: event.target.value } : item))
                  )
                }
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </div>
            <div className="flex items-end gap-2">
              <Button
                type="button"
                className="h-9 border border-border bg-background px-3 text-xs hover:bg-secondary"
                disabled={pending !== null || formStages.length === 1}
                onClick={() => setFormStages((prev) => prev.filter((_, i) => i !== index))}
                data-testid={`commerce-plan-stage-remove-${index}`}
              >
                حذف قسط
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          className="h-9 border border-border bg-background px-3 text-xs hover:bg-secondary"
          disabled={pending !== null}
          onClick={() => setFormStages((prev) => [...prev, emptyStage()])}
          data-testid="commerce-plan-stage-add"
        >
          افزودن قسط
        </Button>
        <Button
          type="button"
          onClick={onSubmit}
          disabled={pending !== null}
          aria-busy={busy}
          data-testid="commerce-plan-submit"
        >
          {busy ? 'در حال ثبت…' : submitLabel}
        </Button>
      </div>
      {fieldError && (
        <p className="mt-2 text-xs text-destructive" role="status">
          {fieldError}
        </p>
      )}
    </div>
  );

  return (
    <div data-testid="commerce-payment-plans-section">
      <CommerceSectionHeading
        title="وضعیت تعهد"
        description="مبالغ از طرف سرور محاسبه می‌شوند؛ ماندهٔ قابل‌پرداخت همان سقف تعهد است."
      />
      <div className="mb-6 flex flex-wrap items-center gap-3" data-testid="commerce-plans-projection">
        <span className="text-sm text-foreground">
          پرداخت‌شده: {decimalDisplayLabel(read?.paidAmount ?? null)}
        </span>
        <span className="text-sm text-muted-foreground">
          جمع کل:{' '}
          {read?.document.totalAmount === null || read?.document.totalAmount === undefined
            ? 'جمع کل اعلام نشده'
            : decimalDisplayLabel(read.document.totalAmount)}
          {read?.document.currency ? ` ${read.document.currency}` : ''}
        </span>
        <span className="text-sm text-muted-foreground">
          ماندهٔ قابل‌پرداخت:{' '}
          {read?.remainingPayable === null || read?.remainingPayable === undefined
            ? 'اعلام نشده'
            : decimalDisplayLabel(read.remainingPayable)}
        </span>
      </div>

      {canManage && !formOpen && !supersedeTarget && (
        <div className="mb-6">
          <Button
            type="button"
            onClick={() => {
              setFormOpen(true);
              setFormNote('');
              setFormStages([emptyStage()]);
            }}
            data-testid="commerce-plan-create-open"
          >
            ثبت دستور پرداخت
          </Button>
        </div>
      )}

      {formOpen &&
        stageForm(
          'ثبت دستور پرداخت',
          'هر دستور می‌تواند چند قسط داشته باشد؛ مجموع اقساط نمی‌تواند از ماندهٔ تعهد بیشتر شود.',
          'ثبت دستور پرداخت',
          () => void handleCreate(),
          pending === 'create'
        )}

      {supersedeTarget &&
        stageForm(
          'تدوین نسخهٔ جدید دستور پرداخت',
          'دستور تأیید‌شده ویرایش نمی‌شود؛ این فرم یک نسخهٔ جدید می‌سازد و نسخهٔ قبلی را جایگزین می‌کند.',
          'ثبت نسخهٔ جدید',
          () => void handleSupersede(),
          pending === 'supersede'
        )}

      <CommerceSectionHeading
        title="دستور‌های پرداخت"
        description="از قدیمی به جدید؛ هر قسط تأیید جداگانه می‌خواهد و پرداخت هر قسط به همان پرونده ثبت می‌شود."
      />
      {(read?.plans ?? []).length === 0 ? (
        <CommerceEmptyState
          testId="commerce-plans-empty"
          message="هنوز دستور پرداختی برای این سند ثبت نشده است."
        />
      ) : (
        <ul data-testid="commerce-plans-list" className="space-y-4">
          {(read?.plans ?? []).map((plan) => (
            <li
              key={plan.id}
              data-testid={`commerce-plan-row-${plan.id}`}
              className="rounded-2xl border border-border bg-background p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <CommerceBadge tone={commercePaymentPlanStatusTone(plan.status)}>
                    {commercePaymentPlanStatusLabel(plan.status)}
                  </CommerceBadge>
                  {plan.supersedesPlanId && <CommerceBadge tone="info">نسخهٔ جدید</CommerceBadge>}
                  <span className="text-sm text-muted-foreground">
                    برنامه‌ریزی‌شده: {decimalDisplayLabel(plan.totalPlanned)}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    پرداخت‌شده: {decimalDisplayLabel(plan.totalExecuted)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {commerceInstantLabel(plan.createdAt)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canManage && plan.status === 'DRAFT' && (
                    <Button
                      type="button"
                      className="h-9 px-3 text-xs"
                      disabled={pending !== null}
                      onClick={() =>
                        void act(
                          `submit-${plan.id}`,
                          () => submitCommercePaymentPlan(documentId, plan.id),
                          'دستور پرداخت ارسال شد.'
                        )
                      }
                      data-testid={`commerce-plan-submit-${plan.id}`}
                    >
                      ارسال برای تأیید
                    </Button>
                  )}
                  {canApprove && plan.status === 'SUBMITTED' && (
                    <Button
                      type="button"
                      className="h-9 px-3 text-xs"
                      disabled={pending !== null}
                      onClick={() =>
                        void act(
                          `approve-${plan.id}`,
                          () => approveCommercePaymentPlan(documentId, plan.id),
                          'دستور پرداخت تأیید شد.'
                        )
                      }
                      data-testid={`commerce-plan-approve-${plan.id}`}
                    >
                      تأیید دستور
                    </Button>
                  )}
                  {canManage && plan.status === 'APPROVED' && !plan.installments.some((i) => i.executedPaymentId) && (
                    <Button
                      type="button"
                      className="h-9 border border-border bg-background px-3 text-xs hover:bg-secondary"
          disabled={pending !== null}
                      onClick={() => {
                        setSupersedeTarget(plan);
                        setFormOpen(false);
                        setFormNote(plan.note ?? '');
                        setFormStages(
                          plan.installments.map((i) => ({
                            amount: i.amount.replace(/\.?0+$/, ''),
                            dueDate: i.dueDate ? i.dueDate.slice(0, 10) : '',
                            method: i.method,
                            note: i.note ?? '',
                          }))
                        );
                      }}
                      data-testid={`commerce-plan-supersede-${plan.id}`}
                    >
                      تدوین نسخهٔ جدید
                    </Button>
                  )}
                  {canManage &&
                    (plan.status === 'DRAFT' || plan.status === 'SUBMITTED' || plan.status === 'APPROVED') &&
                    !plan.installments.some((i) => i.executedPaymentId) && (
                      <Button
                        type="button"
                        className="h-9 border border-border bg-background px-3 text-xs text-destructive hover:bg-destructive/10"
                        disabled={pending !== null}
                        onClick={() => {
                          setCancelTarget(plan);
                          setCancelReason('');
                        }}
                        data-testid={`commerce-plan-cancel-${plan.id}`}
                      >
                        لغو دستور
                      </Button>
                    )}
                </div>
              </div>
              {plan.note && <p className="mt-2 text-xs text-muted-foreground">{plan.note}</p>}

              <ul className="mt-3 divide-y divide-border" data-testid={`commerce-plan-stages-list-${plan.id}`}>
                {plan.installments.map((installment) => {
                  const executed = installment.executedPaymentId !== null;
                  return (
                    <li
                      key={installment.seq}
                      data-testid={`commerce-plan-stage-${plan.id}-${installment.seq}`}
                      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                          <span className="text-xs text-muted-foreground">قسط {installment.seq}</span>
                          <span dir="ltr" className="font-medium">
                            {decimalDisplayLabel(installment.amount)}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {commercePaymentMethodLabel(installment.method)}
                          </span>
                          {executed ? (
                            <CommerceBadge tone="ok">پرداخت‌شده</CommerceBadge>
                          ) : (
                            <CommerceBadge tone={installment.status === 'CANCELLED' ? 'muted' : 'info'}>
                              {commercePaymentInstallmentStatusLabel(installment.status)}
                            </CommerceBadge>
                          )}
                          {installment.dueDate && (
                            <span className="text-xs text-muted-foreground">
                              سررسید: {commerceInstantLabel(installment.dueDate)}
                            </span>
                          )}
                        </p>
                      </div>
                      <InstallmentActions
                        plan={plan}
                        installment={installment}
                        canManage={canManage}
                        canApprove={canApprove}
                        pending={pending}
                        onApprove={() =>
                          void act(
                            `stage-approve-${plan.id}-${installment.seq}`,
                            () => approveCommercePaymentInstallment(documentId, plan.id, installment.seq),
                            'قسط تأیید شد.'
                          )
                        }
                        onCancel={() => setCancelStageTarget({ plan, seq: installment.seq })}
                        onExecute={() => {
                          setExecuteTarget({ plan, installment });
                          setExecuteRef('');
                        }}
                      />
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}

      {message && (
        <p role="status" aria-live="polite" data-testid="commerce-plans-message" className="mt-4 text-xs text-emerald-600 dark:text-emerald-400">
          {message}
        </p>
      )}
      {error && (
        <p role="status" aria-live="polite" data-testid="commerce-plans-error" className="mt-4 text-xs text-destructive">
          {error}
        </p>
      )}

      <CommerceConfirmDialog
        open={cancelTarget !== null}
        testId="commerce-plan-cancel-dialog"
        title="لغو دستور پرداخت"
        description={
          <span>
            دستور پرداخت لغو می‌شود؛ تاریخچهٔ آن از بین نمی‌رود و در فهرست باقی می‌ماند.
            <span className="mt-3 block">
              <label htmlFor="commerce-plan-cancel-reason" className="mb-1 block text-xs text-muted-foreground">
                دلیل (اختیاری)
              </label>
              <input
                id="commerce-plan-cancel-reason"
                type="text"
                maxLength={500}
                value={cancelReason}
                disabled={pending !== null}
                onChange={(event) => setCancelReason(event.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </span>
          </span>
        }
        consequences="دستور به وضعیت لغو‌شده می‌رسد و دیگر قابل اجرا نیست."
        confirmLabel="لغو دستور پرداخت"
        confirmTone="danger"
        pending={pending === `cancel-plan-${cancelTarget?.id}`}
        onConfirm={() =>
          cancelTarget &&
          void act(
            `cancel-plan-${cancelTarget.id}`,
            () =>
              cancelCommercePaymentPlan(documentId, cancelTarget.id, {
                ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
              }),
            'دستور پرداخت لغو شد.'
          )
        }
        onCancel={() => setCancelTarget(null)}
      />

      <CommerceConfirmDialog
        open={cancelStageTarget !== null}
        testId="commerce-plan-stage-cancel-dialog"
        title="لغو قسط"
        description="قسط لغو می‌شود و در تاریخچهٔ دستور باقی می‌ماند؛ اگر قسط پرداخت‌شده باشد لغو ممکن نیست."
        consequences="این قسط دیگر قابل تأیید یا پرداخت نیست."
        confirmLabel="لغو قسط"
        confirmTone="danger"
        pending={pending === `cancel-stage-${cancelStageTarget?.plan.id}-${cancelStageTarget?.seq}`}
        onConfirm={() =>
          cancelStageTarget &&
          void act(
            `cancel-stage-${cancelStageTarget.plan.id}-${cancelStageTarget.seq}`,
            () =>
              cancelCommercePaymentInstallment(documentId, cancelStageTarget.plan.id, cancelStageTarget.seq),
            'قسط لغو شد.'
          )
        }
        onCancel={() => setCancelStageTarget(null)}
      />

      <CommerceConfirmDialog
        open={executeTarget !== null}
        testId="commerce-plan-execute-dialog"
        title="ثبت پرداخت قسط"
        description={
          <span>
            یک رویداد پرداخت به‌اندازهٔ دقیق مبلغ این قسط در تاریخچهٔ پرداخت سند ثبت می‌شود.
            {executeTarget && (
              <span className="mt-1 block" dir="ltr">
                {decimalDisplayLabel(executeTarget.installment.amount)}
                {executeTarget.plan.currency ? ` ${executeTarget.plan.currency}` : ''} —{' '}
                {commercePaymentMethodLabel(executeTarget.installment.method)}
              </span>
            )}
            <span className="mt-3 block">
              <label htmlFor="commerce-plan-execute-ref" className="mb-1 block text-xs text-muted-foreground">
                ارجاع خارجی (اختیاری)
              </label>
              <input
                id="commerce-plan-execute-ref"
                type="text"
                dir="ltr"
                maxLength={128}
                value={executeRef}
                disabled={pending !== null}
                onChange={(event) => setExecuteRef(event.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </span>
          </span>
        }
        consequences="پرداخت ثبت‌شده در تاریخچه قابل حذف نیست؛ اصلاح آن فقط با رویداد جبرانی انجام می‌شود."
        confirmLabel="ثبت پرداخت"
        confirmTone="primary"
        pending={pending === `execute-${executeTarget?.plan.id}-${executeTarget?.installment.seq}`}
        onConfirm={() =>
          executeTarget &&
          void act(
            `execute-${executeTarget.plan.id}-${executeTarget.installment.seq}`,
            () =>
              executeCommercePaymentInstallment(
                documentId,
                executeTarget.plan.id,
                executeTarget.installment.seq,
                { ...(executeRef.trim() ? { externalReference: executeRef.trim() } : {}) }
              ),
            'پرداخت قسط ثبت شد.'
          )
        }
        onCancel={() => setExecuteTarget(null)}
      />
    </div>
  );
}
