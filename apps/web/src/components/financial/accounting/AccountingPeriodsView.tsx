'use client';

import { useEffect, useState } from 'react';
import {
  useAccountingBooks,
  AccountingGate,
  BookPicker,
  useAccounts,
  usePermissions,
  AccountingStatusPill,
  FinancialCard,
  FinancialPageHeading,
  FinancialEmptyState,
  DataTable,
  fieldClass,
  primaryButtonClass,
  secondaryButtonClass,
  accountingErrorMessage,
} from './accounting-ui';
import {
  fetchFiscalYears,
  fetchPeriods,
  closePeriod,
  lockPeriod,
  requestPeriodReopen,
  reopenPeriod,
  fetchOpening,
  upsertOpening,
  reconcileOpening,
  approveOpening,
  postOpening,
  type AccountingPeriod,
  type AccountingFiscalYear,
  type OpeningBalanceDocument,
} from '@/lib/accounting-api';
import { dateLabel, PERIOD_STATUS_LABELS, OPENING_STATUS_LABELS } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { useNotice, Notice } from './accounting-ui';
import { useAuth } from '@/components/providers/AuthProvider';

export default function AccountingPeriodsView() {
  const booksState = useAccountingBooks();
  const { books, bookId, setBookId } = booksState;
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();
  const { user } = useAuth();
  const canPeriod = can('financial.period.manage');
  const canOpening = can('financial.ledger.opening.manage');

  const [years, setYears] = useState<AccountingFiscalYear[]>([]);
  const [periods, setPeriods] = useState<AccountingPeriod[]>([]);
  const [yearId, setYearId] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const [opening, setOpening] = useState<OpeningBalanceDocument | null>(null);
  const [openingLines, setOpeningLines] = useState<{ accountIdentityId: string; debit: string; credit: string }[]>([]);
  const [reopenReason, setReopenReason] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!bookId) return;
    fetchFiscalYears(bookId)
      .then((r) => {
        setYears(r.items);
        if (!yearId && r.items[0]) setYearId(r.items[0].id);
      })
      .catch(setError);
  }, [bookId, refreshKey]);

  useEffect(() => {
    if (!bookId || !yearId) return;
    fetchPeriods(bookId, yearId).then((r) => setPeriods(r.items)).catch(setError);
    fetchOpening(bookId, yearId)
      .then((r) => {
        setOpening(r.document);
        setOpeningLines(
          (r.document.lines ?? []).map((l) => ({
            accountIdentityId: l.accountIdentityId,
            debit: l.debit,
            credit: l.credit,
          }))
        );
      })
      .catch(() => setOpening(null));
  }, [bookId, yearId, refreshKey]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      setNotice(msg);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      setActionError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const openingEditable = opening && ['DRAFT', undefined].includes(opening.status ?? 'DRAFT');

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="periods-heading"
        title="سال مالی و دوره‌ها"
        description="بستن، قفل و بازگشایی دوره‌ها با تأیید مستقل؛ سند افتتاحیه"
        actions={<BookPicker books={books} bookId={bookId} onChange={setBookId} />}
      />
      <AccountingGate
        loading={booksState.loading}
        error={booksState.error ?? error}
        forbidden={booksState.forbidden}
        books={books}
        onRetry={booksState.retry}
      >
        <div className="mb-4 w-64">
          <span id="fy-label" className="mb-1 block text-sm">سال مالی</span>
          <select
            className={fieldClass}
            value={yearId}
            onChange={(e) => setYearId(e.target.value)}
            data-testid="fiscal-year-picker"
            aria-labelledby="fy-label"
          >
            {years.map((y) => (
              <option key={y.id} value={y.id}>
                {y.yearLabel} ({dateLabel(y.startDate)} — {dateLabel(y.endDate)})
              </option>
            ))}
          </select>
        </div>

        <Notice note={notice} />
            {actionError && (
          <p className="mb-4 text-sm text-destructive" data-testid="period-action-error">
            {actionError}
          </p>
        )}

        <FinancialCard testId="periods-list" className="mb-6">
          <h2 className="mb-3 text-base font-semibold">دوره‌ها</h2>
          {periods.length === 0 ? (
            <FinancialEmptyState testId="periods-empty" message="دوره‌ای یافت نشد." />
          ) : (
            <DataTable
              rowKey={(p) => String((p as AccountingPeriod).id)}
              columns={[
                { title: 'دوره', render: (p) => toPersianDigits((p as AccountingPeriod).periodNumber) },
                { title: 'از', render: (p) => dateLabel((p as AccountingPeriod).startDate) },
                { title: 'تا', render: (p) => dateLabel((p as AccountingPeriod).endDate) },
                {
                  title: 'وضعیت',
                  render: (p) => PERIOD_STATUS_LABELS[(p as AccountingPeriod).status] ?? (p as AccountingPeriod).status,
                },
                {
                  title: 'عملیات',
                  render: (p) => {
                    const period = p as AccountingPeriod;
                    if (!canPeriod) return null;
                    return (
                      <div className="flex flex-wrap items-center gap-2">
                        {period.status === 'OPEN' && (
                          <button
                            className={secondaryButtonClass}
                            disabled={busy}
                            onClick={() =>
                              act(() => closePeriod(bookId!, period.id), 'دوره بسته شد')
                            }
                            data-testid={`close-period-${period.id}`}
                          >
                            بستن دوره
                          </button>
                        )}
                        {period.status === 'CLOSED' && (
                          <>
                            <button
                              className={secondaryButtonClass}
                              disabled={busy}
                              onClick={() =>
                                act(() => lockPeriod(bookId!, period.id), 'دوره قفل شد')
                              }
                              data-testid={`lock-period-${period.id}`}
                            >
                              قفل دوره
                            </button>
                            <input
                              className={`${fieldClass} w-40`}
                              placeholder="دلیل بازگشایی"
                              value={reopenReason[period.id] ?? ''}
                              onChange={(e) =>
                                setReopenReason((r) => ({ ...r, [period.id]: e.target.value }))
                              }
                              data-testid={`reopen-reason-${period.id}`}
                            />
                            <button
                              className={secondaryButtonClass}
                              disabled={busy || !reopenReason[period.id]}
                              onClick={() =>
                                act(
                                  () =>
                                    requestPeriodReopen(
                                      bookId!,
                                      period.id,
                                      String((user as { id?: string })?.id ?? ''),
                                      reopenReason[period.id]
                                    ),
                                  'درخواست بازگشایی ثبت شد — نیازمند تأیید مستقل'
                                )
                              }
                              data-testid={`request-reopen-${period.id}`}
                            >
                              درخواست بازگشایی
                            </button>
                            <button
                              className={secondaryButtonClass}
                              disabled={busy || !reopenReason[period.id]}
                              onClick={() =>
                                act(
                                  () => reopenPeriod(bookId!, period.id, reopenReason[period.id]),
                                  'دوره بازگشایی شد'
                                )
                              }
                              data-testid={`reopen-${period.id}`}
                            >
                              بازگشایی (با تأیید)
                            </button>
                          </>
                        )}
                      </div>
                    );
                  },
                },
              ]}
              rows={periods}
            />
          )}
        </FinancialCard>

        <FinancialCard testId="opening-balance">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold">سند افتتاحیه</h2>
            {opening?.status && (
              <AccountingStatusPill status={opening.status} />
            )}
          </div>
          {!opening ? (
            <FinancialEmptyState testId="opening-empty" message="سند افتتاحیه‌ای برای این سال تعریف نشده است." />
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                وضعیت: {OPENING_STATUS_LABELS[opening.status ?? 'DRAFT'] ?? opening.status}
              </p>
              {openingLines.map((l, i) => (
                <div key={i} className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_160px_160px_auto]">
                  <select
                    className={fieldClass}
                    value={l.accountIdentityId}
                    disabled={!openingEditable || !canOpening}
                    onChange={(e) =>
                      setOpeningLines((ls) =>
                        ls.map((x, j) => (j === i ? { ...x, accountIdentityId: e.target.value } : x))
                      )
                    }
                    data-testid={`opening-line-${i}-account`}
                  >
                    <option value="">حساب…</option>
                    {accounts.map((a) => (
                      <option key={a.accountIdentityId} value={a.accountIdentityId}>
                        {a.code} — {a.title}
                      </option>
                    ))}
                  </select>
                  <input
                    className={fieldClass}
                    placeholder="بدهکار"
                    inputMode="decimal"
                    disabled={!openingEditable || !canOpening}
                    value={l.debit}
                    onChange={(e) =>
                      setOpeningLines((ls) =>
                        ls.map((x, j) => (j === i ? { ...x, debit: e.target.value } : x))
                      )
                    }
                    data-testid={`opening-line-${i}-debit`}
                  />
                  <input
                    className={fieldClass}
                    placeholder="بستانکار"
                    inputMode="decimal"
                    disabled={!openingEditable || !canOpening}
                    value={l.credit}
                    onChange={(e) =>
                      setOpeningLines((ls) =>
                        ls.map((x, j) => (j === i ? { ...x, credit: e.target.value } : x))
                      )
                    }
                    data-testid={`opening-line-${i}-credit`}
                  />
                  {openingEditable && canOpening && (
                    <button
                      className={secondaryButtonClass}
                      onClick={() =>
                        setOpeningLines((ls) => [...ls, { accountIdentityId: '', debit: '', credit: '' }])
                      }
                      data-testid="opening-add-line"
                    >
                      + خط
                    </button>
                  )}
                </div>
              ))}
              {openingEditable && canOpening && (
                <button
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() =>
                    act(
                      () =>
                        upsertOpening(bookId!, {
                          fiscalYearId: yearId,
                          lines: openingLines.filter((l) => l.accountIdentityId),
                        }),
                      'سند افتتاحیه ذخیره شد'
                    )
                  }
                  data-testid="opening-save"
                >
                  ذخیره سند افتتاحیه
                </button>
              )}
              {opening.status === 'DRAFT' && canOpening && (
                <button
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => act(() => reconcileOpening(bookId!, yearId), 'سند تطبیق یافت')}
                  data-testid="opening-reconcile"
                >
                  تطبیق
                </button>
              )}
              {opening.status === 'RECONCILED' && canOpening && (
                <button
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => act(() => approveOpening(bookId!, yearId), 'سند تأیید شد')}
                  data-testid="opening-approve"
                >
                  تأیید
                </button>
              )}
              {opening.status === 'APPROVED' && canOpening && (
                <button
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() =>
                    act(
                      () =>
                        postOpening(bookId!, yearId, { idempotencyKey: `ui:post-opening:${yearId}` }),
                      'سند افتتاحیه ثبت قطعی شد'
                    )
                  }
                  data-testid="opening-post"
                >
                  ثبت قطعی افتتاحیه
                </button>
              )}
            </div>
          )}
        </FinancialCard>
      </AccountingGate>
    </div>
  );
}
