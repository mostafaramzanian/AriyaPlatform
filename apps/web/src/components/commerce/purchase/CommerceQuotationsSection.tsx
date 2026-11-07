'use client';

import * as React from 'react';

import { CoreError, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import {
  createCommerceQuotation,
  decideCommerceQuotation,
  fetchCommerceQuotationAttachmentUrl,
  uploadCommerceQuotationAttachment,
  type CommercePriceQuotation,
  type CommerceQuotationDecision,
  type CommerceQuotationsRead,
} from '@/lib/commerce-api';
import { commerceActionErrorMessage, commerceInstantLabel } from '@/lib/commerce-labels';
import { decimalDisplayLabel } from '@/lib/commerce-decimals';
import { CommerceBadge, CommerceEmptyState, CommerceSectionHeading } from '../commerce-ui';
import { CommerceConfirmDialog } from '../CommerceConfirmDialog';
import type { SectionState } from './section-state';

/**
 * PHASE GAP-6: «استعلام‌ها و تأیید قیمت» — the price-quotation trail of one
 * document with the two writes the backend serves: record ONE version (itemised
 * lines whose totals the SERVER derives, or a stated invoice total for the
 * scan-only entry) and decide the pending one (CONFIRM / RETURN with a reason).
 *
 * HONEST STATES ONLY: document status from the read, one PENDING quotation
 * driving the decision affordances, the closed/cancelled document refusing new
 * quotations exactly like the service does. After every successful mutation the
 * trail is REFETCHED (`onMutated`); on failure entered values are preserved.
 * The two entry modes are mutually exclusive here too — a stated total is
 * offered only while no line rows exist (`QUOTATION_TOTAL_MODE_CONFLICT`).
 */

/** Mirrors `canQuoteDocument` on the server — the statuses that still accept quotations. */
const QUOTABLE_DOCUMENT_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED'] as const;

function quotationStatusLabel(status: CommercePriceQuotation['status']): {
  label: string;
  tone: 'ok' | 'muted' | 'danger' | 'info';
} {
  if (status === 'CONFIRMED') return { label: 'تأیید شد', tone: 'ok' };
  if (status === 'RETURNED') return { label: 'نیازمند اصلاح', tone: 'danger' };
  return { label: 'در انتظار تأیید', tone: 'info' };
}

/** One draft row of the itemisation form — raw strings until submit. */
interface LineDraft {
  key: number;
  description: string;
  quantity: string;
  unitPrice: string;
}

const NUMBER_PATTERN = /^\d{1,14}(\.\d{1,4})?$/;

export function CommerceQuotationsSection({
  documentId,
  state,
  canManage,
  currentUserId,
  onRetry,
  onMutated,
}: {
  documentId: string;
  state: SectionState<CommerceQuotationsRead>;
  /** Holds `commerce.commercial.manage` — the server's remit for record AND decide. */
  canManage: boolean;
  /** The session user — used ONLY to hide the decide controls from a quotation's own
   *  recorder (the server refuses that decision with `QUOTATION_SELF_DECISION` anyway). */
  currentUserId: string | null;
  onRetry: () => void;
  onMutated: () => void;
}) {
  const [supplierLabel, setSupplierLabel] = React.useState('');
  const [quoteReference, setQuoteReference] = React.useState('');
  const [quoteDate, setQuoteDate] = React.useState('');
  const [attachmentRef, setAttachmentRef] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [totalAmount, setTotalAmount] = React.useState('');
  const [lines, setLines] = React.useState<LineDraft[]>([]);
  const [nextKey, setNextKey] = React.useState(1);
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<'create' | CommerceQuotationDecision | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [deciding, setDeciding] = React.useState<CommerceQuotationDecision | null>(null);
  const [decisionComment, setDecisionComment] = React.useState('');
  // PHASE GAP-6 follow-up 3.3: which quotation's scan is in flight — separate from
  // `pending` so an upload never disables the create/decide controls it isn't.
  const [uploading, setUploading] = React.useState<string | null>(null);

  const read = state.data;
  const documentOpen = read
    ? (QUOTABLE_DOCUMENT_STATUSES as readonly string[]).includes(read.document.status)
    : false;
  const pendingQuotation = read?.items.find((row) => row.status === 'PENDING') ?? null;
  /** Separation of duties: the recorder never decides their own price (server-enforced). */
  const recorderIsSelf =
    pendingQuotation !== null &&
    currentUserId !== null &&
    pendingQuotation.createdByUserId === currentUserId;
  /**
   * SCAN-ONLY CONFIRMATION GATE — the server's `QUOTATION_SCAN_ATTACHMENT_REQUIRED`
   * mirrored honestly: a pending quotation with NO itemised lines may not be
   * confirmed until its scanned document is uploaded. The server refuses anyway;
   * this states the reason and disables the control before the round trip.
   * Itemised quotations (evidence = lines) are never gated.
   */
  const scanNeedsAttachment =
    pendingQuotation !== null &&
    pendingQuotation.lines.length === 0 &&
    !pendingQuotation.hasAttachment;

  const addLine = () => {
    setLines((rows) => [...rows, { key: nextKey, description: '', quantity: '', unitPrice: '' }]);
    setNextKey((key) => key + 1);
  };
  const removeLine = (key: number) => {
    setLines((rows) => rows.filter((row) => row.key !== key));
  };
  const editLine = (key: number, patch: Partial<LineDraft>) => {
    setLines((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const resetForm = () => {
    setSupplierLabel('');
    setQuoteReference('');
    setQuoteDate('');
    setAttachmentRef('');
    setNotes('');
    setTotalAmount('');
    setLines([]);
  };

  const handleCreate = async () => {
    if (pending) return;
    const filled = lines.filter(
      (row) => row.description.trim() || row.quantity.trim() || row.unitPrice.trim()
    );
    const hasStatedTotal = totalAmount.trim().length > 0;

    if (filled.length > 0 && hasStatedTotal) {
      setFieldError('هم ردیف و هم جمع کل اعلام نشود؛ یکی را انتخاب کنید.');
      return;
    }
    if (filled.length > 0) {
      for (const row of filled) {
        if (!row.description.trim()) {
          setFieldError('شرح هر ردیف اجباری است.');
          return;
        }
        if (!NUMBER_PATTERN.test(row.quantity.trim()) || Number(row.quantity) <= 0) {
          setFieldError('تعداد هر ردیف باید عددی بزرگ‌تر از صفر با حداکثر چهار رقم اعشار باشد.');
          return;
        }
        if (!NUMBER_PATTERN.test(row.unitPrice.trim())) {
          setFieldError('قیمت واحد هر ردیف باید عددی غیر‌منفی با حداکثر چهار رقم اعشار باشد.');
          return;
        }
      }
    } else if (hasStatedTotal && (!NUMBER_PATTERN.test(totalAmount.trim()) || Number(totalAmount) < 0)) {
      setFieldError('جمع کل باید عددی غیر‌منفی با حداکثر چهار رقم اعشار باشد.');
      return;
    }

    setFieldError(null);
    setPending('create');
    setError(null);
    setMessage(null);
    try {
      await createCommerceQuotation({
        purchaseDocumentId: documentId,
        ...(supplierLabel.trim() ? { supplierLabel: supplierLabel.trim() } : {}),
        ...(quoteReference.trim() ? { quoteReference: quoteReference.trim() } : {}),
        ...(quoteDate ? { quoteDate } : {}),
        ...(attachmentRef.trim() ? { attachmentRef: attachmentRef.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(hasStatedTotal && filled.length === 0 ? { totalAmount: Number(totalAmount.trim()) } : {}),
        ...(filled.length > 0
          ? {
              lines: filled.map((row) => ({
                description: row.description.trim(),
                quantity: Number(row.quantity),
                unitPrice: Number(row.unitPrice),
              })),
            }
          : {}),
      });
      setMessage('استعلام ثبت شد و فهرست از سرور باز‌خوانی شد.');
      resetForm();
      onMutated();
    } catch (err: unknown) {
      setError(commerceActionErrorMessage(err, 'ثبت استعلام انجام نشد؛ مقادیر وارد‌شده حفظ شده است.'));
    } finally {
      setPending(null);
    }
  };

  const handleDecide = async () => {
    if (!deciding || !pendingQuotation || pending) return;
    const trimmed = decisionComment.trim();
    if (deciding === 'RETURN' && !trimmed) {
      // The server refuses a RETURN without a reason — say so before the round trip.
      setError('برای درخواست اصلاح، دلیل وارد کنید.');
      return;
    }
    setPending(deciding);
    setError(null);
    setMessage(null);
    try {
      await decideCommerceQuotation(pendingQuotation.id, {
        decision: deciding,
        ...(trimmed ? { comment: trimmed } : {}),
      });
      setMessage(
        deciding === 'CONFIRM'
          ? 'قیمت تأیید شد و فهرست از سرور باز‌خوانی شد.'
          : 'استعلام برای اصلاح برگردانده شد.'
      );
      setDeciding(null);
      setDecisionComment('');
      onMutated();
    } catch (err: unknown) {
      setError(commerceActionErrorMessage(err, 'ثبت تصمیم انجام نشد.'));
    } finally {
      setPending(null);
    }
  };

  /**
   * PHASE GAP-6 follow-up 3.3: upload the scanned document to ONE pending version.
   * The server validates size/type/state and writes the object before its row; a
   * refusal (named code) surfaces as the section's error with entered values of
   * the OTHER forms untouched, and success re-reads the trail so the attachment
   * facts come back from the server — never from an optimistic guess.
   */
  const handleUpload = async (quotationId: string, file: File) => {
    if (uploading || pending) return;
    setUploading(quotationId);
    setError(null);
    setMessage(null);
    try {
      await uploadCommerceQuotationAttachment(quotationId, file);
      setMessage('سند اسکن بار‌گذاری شد و فهرست از سرور باز‌خوانی شد.');
      onMutated();
    } catch (err: unknown) {
      setError(commerceActionErrorMessage(err, 'بار‌گذاری سند اسکن انجام نشد.'));
    } finally {
      setUploading(null);
    }
  };

  /**
   * Open the scan through the SECURED access mechanism: the server resolves the
   * object to a short-lived signed URL and the browser opens exactly that — no
   * storage key, no permanent link, and a failure is said rather than ignored.
   */
  const handleOpenAttachment = async (quotationId: string) => {
    if (uploading || pending) return;
    setError(null);
    try {
      const { url } = await fetchCommerceQuotationAttachmentUrl(quotationId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: unknown) {
      setError(commerceActionErrorMessage(err, 'باز کردن سند اسکن انجام نشد.'));
    }
  };

  if (state.status === 'loading') return <CoreLoading lines={4} />;
  if (state.status === 'error') {
    return <CoreError message={state.error ?? 'خطا'} onRetry={onRetry} />;
  }

  return (
    <div data-testid="commerce-quotations-section">
      <CommerceSectionHeading
        title="استعلام‌ها و تأیید قیمت"
        description="هر نسخه، سند قیمت ثبت‌شده برای این درخواست است؛ پس از درخواست اصلاح، نسخهٔ جدید ثبت می‌شود."
      />

      {read?.paymentRouting?.classification && (
        <p
          className="mb-4 flex flex-wrap items-center gap-2 text-sm text-foreground"
          data-testid="commerce-quotation-routing"
        >
          مسیر پرداخت بر اساس قیمت تأیید‌شده:
          <CommerceBadge tone={read.paymentRouting.classification === 'CASH' ? 'info' : 'muted'}>
            {read.paymentRouting.classification === 'CASH' ? 'نقدی' : 'غیر‌نقدی (چک)'}
          </CommerceBadge>
          <span className="text-xs text-muted-foreground">
            سقف نقدی: {decimalDisplayLabel(read.paymentRouting.cashMaxAmount)}
          </span>
        </p>
      )}

      {!documentOpen && (
        <p data-testid="commerce-quotations-closed" className="mb-4 text-xs text-muted-foreground">
          این سند بسته یا لغو شده است و استعلام یا تصمیم جدید نمی‌پذیرد.
        </p>
      )}

      {canManage && documentOpen && pendingQuotation && recorderIsSelf && (
        <p
          className="mb-4 rounded-xl border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground"
          data-testid="commerce-quotation-self-note"
        >
          شما این استعلام را ثبت کرده‌اید؛ تأیید یا برگشت آن بر عهدهٔ درخواست‌کننده یا مرجع
          تأییدکننده است.
        </p>
      )}

      {canManage && documentOpen && pendingQuotation && !recorderIsSelf && (
        <div
          className="mb-6 rounded-2xl border border-border bg-secondary/20 p-4"
          data-testid={`commerce-quotation-decide-${pendingQuotation.id}`}
        >
          <CommerceSectionHeading
            title="تصمیم روی استعلام در انتظار"
            description="تأیید قیمت یا برگشت برای اصلاح؛ برای برگشت، دلیل اجباری است و نسخهٔ جدید ثبت می‌شود."
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              onClick={() => {
                setDecisionComment('');
                setDeciding('CONFIRM');
              }}
              disabled={pending !== null || scanNeedsAttachment}
              data-testid={`commerce-quotation-confirm-${pendingQuotation.id}`}
            >
              {pending === 'CONFIRM' ? 'در حال ثبت…' : 'تأیید قیمت'}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setDecisionComment('');
                setDeciding('RETURN');
              }}
              disabled={pending !== null}
              data-testid={`commerce-quotation-return-${pendingQuotation.id}`}
              className="border border-border bg-background text-destructive hover:bg-destructive/10"
            >
              درخواست اصلاح
            </Button>
          </div>
          {scanNeedsAttachment && (
            <p
              className="mt-3 text-xs text-muted-foreground"
              data-testid="commerce-quotation-scan-required"
            >
              این استعلام بدون ردیف است؛ برای تأیید قیمت، ابتدا سند اسکن فاکتور را از بخش
              نسخهٔ در انتظار بار‌گذاری کنید.
            </p>
          )}
        </div>
      )}

      {canManage && documentOpen && !pendingQuotation && (
        <div className="mb-6 rounded-2xl border border-border bg-secondary/20 p-4">
          <CommerceSectionHeading
            title="ثبت استعلام جدید"
            description="ردیف‌ها را وارد کنید یا (در نبود ردیف) فقط جمع کل فاکتور را اعلام کنید؛ جمع‌ها در سرور محاسبه می‌شوند."
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="commerce-quotation-supplier" className="mb-1 block text-xs text-muted-foreground">
                نام فروشنده (اختیاری)
              </label>
              <input
                id="commerce-quotation-supplier"
                type="text"
                maxLength={255}
                value={supplierLabel}
                disabled={pending !== null}
                onChange={(event) => setSupplierLabel(event.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="commerce-quotation-reference" className="mb-1 block text-xs text-muted-foreground">
                شماره پیش‌فاکتور (اختیاری)
              </label>
              <input
                id="commerce-quotation-reference"
                type="text"
                maxLength={128}
                dir="ltr"
                value={quoteReference}
                disabled={pending !== null}
                onChange={(event) => setQuoteReference(event.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-start text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="commerce-quotation-date" className="mb-1 block text-xs text-muted-foreground">
                تاریخ سند (اختیاری)
              </label>
              <input
                id="commerce-quotation-date"
                type="date"
                dir="ltr"
                value={quoteDate}
                disabled={pending !== null}
                onChange={(event) => setQuoteDate(event.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="commerce-quotation-attachment" className="mb-1 block text-xs text-muted-foreground">
                مرجع فاکتور اسکن‌شده (اختیاری)
              </label>
              <input
                id="commerce-quotation-attachment"
                type="text"
                maxLength={2048}
                dir="ltr"
                value={attachmentRef}
                disabled={pending !== null}
                onChange={(event) => setAttachmentRef(event.target.value)}
                placeholder="شناسه یا نشانی فایل بار‌گذاری‌شده"
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-start text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="commerce-quotation-notes" className="mb-1 block text-xs text-muted-foreground">
                توضیحات (اختیاری)
              </label>
              <input
                id="commerce-quotation-notes"
                type="text"
                maxLength={2000}
                value={notes}
                disabled={pending !== null}
                onChange={(event) => setNotes(event.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </div>
          </div>

          <div className="mt-4" data-testid="commerce-quotation-lines">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs text-muted-foreground">ردیف‌های فاکتور (اختیاری)</span>
              <Button
                type="button"
                onClick={addLine}
                disabled={pending !== null}
                data-testid="commerce-quotation-add-line"
                className="h-8 border border-border bg-background px-3 text-xs"
              >
                افزودن ردیف
              </Button>
            </div>
            {lines.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full min-w-[540px] text-sm">
                  <thead className="bg-secondary/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-start font-medium">شرح</th>
                      <th className="px-3 py-2 text-start font-medium">تعداد</th>
                      <th className="px-3 py-2 text-start font-medium">قیمت واحد</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((row) => (
                      <tr key={row.key} data-testid={`commerce-quotation-line-${row.key}`}>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            maxLength={512}
                            aria-label="شرح ردیف"
                            value={row.description}
                            disabled={pending !== null}
                            onChange={(event) => editLine(row.key, { description: event.target.value })}
                            className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm outline-none focus:border-ring disabled:opacity-60"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            inputMode="decimal"
                            dir="ltr"
                            aria-label="تعداد"
                            value={row.quantity}
                            disabled={pending !== null}
                            onChange={(event) => editLine(row.key, { quantity: event.target.value })}
                            className="h-9 w-24 rounded-lg border border-border bg-background px-2 text-start text-sm outline-none focus:border-ring disabled:opacity-60"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            inputMode="decimal"
                            dir="ltr"
                            aria-label="قیمت واحد"
                            value={row.unitPrice}
                            disabled={pending !== null}
                            onChange={(event) => editLine(row.key, { unitPrice: event.target.value })}
                            className="h-9 w-32 rounded-lg border border-border bg-background px-2 text-start text-sm outline-none focus:border-ring disabled:opacity-60"
                          />
                        </td>
                        <td className="px-3 py-2 text-end">
                          <button
                            type="button"
                            onClick={() => removeLine(row.key)}
                            disabled={pending !== null}
                            data-testid={`commerce-quotation-remove-line-${row.key}`}
                            className="rounded-lg px-2 py-1 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-60"
                          >
                            حذف
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {lines.length === 0 && (
              <div className="mt-2 max-w-xs">
                <label htmlFor="commerce-quotation-total" className="mb-1 block text-xs text-muted-foreground">
                  جمع کل فاکتور (بدون ردیف)
                </label>
                <input
                  id="commerce-quotation-total"
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  value={totalAmount}
                  disabled={pending !== null}
                  onChange={(event) => setTotalAmount(event.target.value)}
                  className="h-10 w-full rounded-xl border border-border bg-background px-3 text-start text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
                />
              </div>
            )}
          </div>

          <div className="mt-4">
            <Button
              type="button"
              onClick={() => void handleCreate()}
              disabled={pending !== null}
              aria-busy={pending === 'create'}
              data-testid="commerce-quotation-create-submit"
            >
              {pending === 'create' ? 'در حال ثبت…' : 'ثبت استعلام'}
            </Button>
            {fieldError && (
              <p
                role="alert"
                data-testid="commerce-quotation-field-error"
                className="mt-2 text-xs text-destructive"
              >
                {fieldError}
              </p>
            )}
          </div>
        </div>
      )}

      <CommerceSectionHeading
        title="تاریخچهٔ استعلام‌ها"
        description="از جدیدترین به قدیمی‌ترین؛ نسخه‌های ثبت‌شده هرگز ویرایش یا حذف نمی‌شوند."
      />
      {(read?.items ?? []).length === 0 ? (
        <CommerceEmptyState
          testId="commerce-quotations-empty"
          message="هنوز استعلامی برای این سند ثبت نشده است."
        />
      ) : (
        <ul data-testid="commerce-quotations-list" className="space-y-4">
          {[...(read?.items ?? [])].reverse().map((row) => {
            const status = quotationStatusLabel(row.status);
            return (
              <li
                key={row.id}
                data-testid={`commerce-quotation-row-${row.id}`}
                className="rounded-2xl border border-border p-4"
              >
                <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                  <span className="font-medium">نسخه {row.version}</span>
                  <CommerceBadge tone={status.tone}>{status.label}</CommerceBadge>
                  {row.supplierLabel && (
                    <span className="text-muted-foreground">{row.supplierLabel}</span>
                  )}
                  <span dir="ltr">
                    {decimalDisplayLabel(row.totalAmount)}
                    {row.currency ? ` ${row.currency}` : ''}
                  </span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  <span title={row.createdAt}>{commerceInstantLabel(row.createdAt)}</span>
                  {row.quoteReference && (
                    <span className="ms-3" dir="ltr">
                      پیش‌فاکتور: {row.quoteReference}
                    </span>
                  )}
                  {row.quoteDate && (
                    <span className="ms-3" dir="ltr">
                      تاریخ سند: {row.quoteDate}
                    </span>
                  )}
                  {row.hasAttachment && (
                    <span
                      className="ms-3"
                      data-testid={`commerce-quotation-attached-${row.id}`}
                    >
                      سند اسکن ثبت شد
                    </span>
                  )}
                  {row.attachmentDownloadable && (
                    <button
                      type="button"
                      onClick={() => void handleOpenAttachment(row.id)}
                      disabled={pending !== null || uploading !== null}
                      data-testid={`commerce-quotation-open-attachment-${row.id}`}
                      className="ms-3 text-xs text-primary underline-offset-4 hover:underline disabled:opacity-60"
                    >
                      باز کردن سند اسکن
                    </button>
                  )}
                  {canManage && documentOpen && row.status === 'PENDING' && (
                    <label
                      className={`ms-3 cursor-pointer text-xs text-primary underline-offset-4 hover:underline ${uploading === row.id ? 'pointer-events-none opacity-60' : ''}`}
                      data-testid={`commerce-quotation-upload-label-${row.id}`}
                    >
                      {uploading === row.id
                        ? 'در حال بار‌گذاری…'
                        : row.hasAttachment
                          ? 'جایگزینی سند اسکن'
                          : 'بار‌گذاری سند اسکن'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,application/pdf"
                        className="sr-only"
                        disabled={pending !== null || uploading !== null}
                        data-testid={`commerce-quotation-upload-${row.id}`}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.target.value = '';
                          if (file) void handleUpload(row.id, file);
                        }}
                      />
                    </label>
                  )}
                </p>
                {row.decisionComment && (
                  <p
                    className="mt-2 rounded-xl bg-secondary/40 px-3 py-2 text-xs text-muted-foreground"
                    data-testid={`commerce-quotation-reason-${row.id}`}
                  >
                    دلیل تصمیم: {row.decisionComment}
                    {row.decidedAt && (
                      <span className="ms-2" title={row.decidedAt}>
                        {commerceInstantLabel(row.decidedAt)}
                      </span>
                    )}
                  </p>
                )}
                {row.lines.length > 0 && (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full min-w-[480px] text-xs">
                      <thead className="text-muted-foreground">
                        <tr>
                          <th className="px-2 py-1 text-start font-medium">شرح</th>
                          <th className="px-2 py-1 text-start font-medium">تعداد</th>
                          <th className="px-2 py-1 text-start font-medium">قیمت واحد</th>
                          <th className="px-2 py-1 text-start font-medium">جمع ردیف</th>
                        </tr>
                      </thead>
                      <tbody>
                        {row.lines.map((line) => (
                          <tr key={line.id} data-testid={`commerce-quotation-line-row-${line.id}`}>
                            <td className="px-2 py-1">{line.description}</td>
                            <td className="px-2 py-1" dir="ltr">
                              {decimalDisplayLabel(line.quantity)}
                            </td>
                            <td className="px-2 py-1" dir="ltr">
                              {decimalDisplayLabel(line.unitPrice)}
                            </td>
                            <td className="px-2 py-1" dir="ltr">
                              {decimalDisplayLabel(line.lineTotal)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {message && (
        <p
          role="status"
          aria-live="polite"
          data-testid="commerce-quotations-message"
          className="mt-4 text-xs text-emerald-600 dark:text-emerald-400"
        >
          {message}
        </p>
      )}
      {error && (
        <p
          role="status"
          aria-live="polite"
          data-testid="commerce-quotations-error"
          className="mt-4 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      <CommerceConfirmDialog
        open={deciding !== null}
        testId="commerce-quotation-decide-dialog"
        title={deciding === 'RETURN' ? 'برگشت استعلام برای اصلاح' : 'تأیید قیمت استعلام'}
        description={
          <span>
            <span className="block">
              {deciding === 'RETURN'
                ? 'این نسخه نهایی و برای اصلاح برگردانده می‌شود؛ نسخهٔ جدید باید جداگانه ثبت شود.'
                : 'این نسخه به‌عنوان قیمت پذیرفته‌شدهٔ سند ثبت می‌شود.'}
            </span>
            <span className="mt-3 block">
              <label
                htmlFor="commerce-quotation-decision-comment"
                className="mb-1 block text-xs text-muted-foreground"
              >
                دلیل {deciding === 'RETURN' ? '(اجباری)' : '(اختیاری)'}
              </label>
              <textarea
                id="commerce-quotation-decision-comment"
                rows={2}
                maxLength={1000}
                value={decisionComment}
                disabled={pending === deciding}
                onChange={(event) => setDecisionComment(event.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-ring disabled:opacity-60"
              />
            </span>
          </span>
        }
        consequences={
          deciding === 'RETURN'
            ? 'برگشت بدون دلیل پذیرفته نمی‌شود؛ پس از ثبت، نسخهٔ جدید جایگزین این نسخه در چرخه خواهد شد.'
            : 'پس از تأیید، این نسخه قیمت مبنای مراحل بعدی خرید است.'
        }
        confirmLabel={deciding === 'RETURN' ? 'برگشت برای اصلاح' : 'تأیید قیمت'}
        confirmTone={deciding === 'RETURN' ? 'danger' : 'primary'}
        pending={pending === deciding}
        onConfirm={() => void handleDecide()}
        onCancel={() => {
          setDeciding(null);
          setDecisionComment('');
        }}
      />
    </div>
  );
}


