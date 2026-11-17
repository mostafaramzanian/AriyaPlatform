'use client';

import { useEffect, useState } from 'react';
import {
  useAccountingBooks,
  AccountingGate,
  BookPicker,
  useAccounts,
  FinancialCard,
  FinancialPageHeading,
  FinancialEmptyState,
  CoreSelect,
  DataTable,
  primaryButtonClass,
  accountingErrorMessage,
} from './accounting-ui';
import {
  fetchPeriods,
  fetchTrialBalance,
  fetchAccountStatement,
  type TrialBalance,
  type AccountStatement,
  type AccountingPeriod,
} from '@/lib/accounting-api';
import { dateLabel, moneyLabel } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';

export default function AccountingReportsView() {
  const booksState = useAccountingBooks();
  const { books, bookId, setBookId } = booksState;
  const accounts = useAccounts(bookId);

  const [periods, setPeriods] = useState<AccountingPeriod[]>([]);
  const [periodId, setPeriodId] = useState('');
  const [tb, setTb] = useState<TrialBalance | null>(null);
  const [tbError, setTbError] = useState<unknown>(null);
  const [tbLoading, setTbLoading] = useState(false);

  const [accountId, setAccountId] = useState('');
  const [statement, setStatement] = useState<AccountStatement | null>(null);
  const [stError, setStError] = useState<unknown>(null);
  const [stLoading, setStLoading] = useState(false);

  useEffect(() => {
    if (!bookId) return;
    fetchPeriods(bookId)
      .then((r) => setPeriods(r.items))
      .catch(() => setPeriods([]));
  }, [bookId]);

  const loadTb = () => {
    if (!bookId || !periodId) return;
    setTbLoading(true);
    setTbError(null);
    fetchTrialBalance(bookId, periodId)
      .then(setTb)
      .catch(setTbError)
      .finally(() => setTbLoading(false));
  };

  const loadStatement = () => {
    if (!bookId || !accountId) return;
    setStLoading(true);
    setStError(null);
    fetchAccountStatement(bookId, accountId, periodId || undefined)
      .then(setStatement)
      .catch(setStError)
      .finally(() => setStLoading(false));
  };

  const accountTitle = (aid: string) => {
    const a = accounts.find((x) => x.accountIdentityId === aid);
    return a ? `${a.code} — ${a.title}` : aid;
  };

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="reports-heading"
        title="گزارش‌های دفتر کل"
        description="تراز آزمایشی و گردش حساب"
        actions={<BookPicker books={books} bookId={bookId} onChange={setBookId} />}
      />
      <AccountingGate
        loading={booksState.loading}
        error={booksState.error}
        forbidden={booksState.forbidden}
        books={books}
        onRetry={booksState.retry}
      >
        <FinancialCard testId="tb-card" className="mb-6">
          <h2 className="mb-3 text-base font-semibold">تراز آزمایشی</h2>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <div className="w-64">
              <span id="tb-period-label" className="mb-1 block text-sm">دوره</span>
              <CoreSelect
                value={periodId}
                onChange={setPeriodId}
                ariaLabelledBy="tb-period-label"
                testId="tb-period"
                options={[
                  { value: '', label: 'انتخاب کنید…' },
                  ...periods.map((p) => ({
                    value: p.id,
                    label: `دوره ${toPersianDigits(p.periodNumber)} (${dateLabel(p.startDate)} — ${dateLabel(p.endDate)})`,
                  })),
                ]}
              />
            </div>
            <button
              className={primaryButtonClass}
              disabled={!periodId || tbLoading}
              onClick={loadTb}
              data-testid="tb-run"
            >
              {tbLoading ? 'در حال محاسبه…' : 'نمایش تراز'}
            </button>
          </div>
          {tbError ? (
            <FinancialEmptyState testId="tb-error" message={accountingErrorMessage(tbError)} />
          ) : tb ? (
            <>
              <DataTable
                testId="tb-table"
                rowKey={(r) => String((r as { accountIdentityId: string }).accountIdentityId)}
                columns={[
                  {
                    title: 'حساب',
                    render: (r) =>
                      accountTitle((r as { accountIdentityId: string }).accountIdentityId),
                  },
                  { title: 'بدهکار', render: (r) => moneyLabel((r as { debit: string }).debit) },
                  { title: 'بستانکار', render: (r) => moneyLabel((r as { credit: string }).credit) },
                  { title: 'مانده', render: (r) => moneyLabel((r as { balance: string }).balance) },
                ]}
                rows={tb.items}
              />
              <p className="mt-3 text-sm" data-testid="tb-totals">
                جمع بدهکار: <b>{moneyLabel(tb.totalDebit)}</b> — جمع بستانکار:{' '}
                <b>{moneyLabel(tb.totalCredit)}</b> — اختلاف:{' '}
                <b data-testid="tb-difference">{moneyLabel(tb.difference)}</b>
              </p>
            </>
          ) : (
            <FinancialEmptyState testId="tb-empty" message="دوره را انتخاب و تراز را اجرا کنید." />
          )}
        </FinancialCard>

        <FinancialCard testId="statement-card">
          <h2 className="mb-3 text-base font-semibold">گردش حساب</h2>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <div className="w-80">
              <span id="st-account-label" className="mb-1 block text-sm">حساب</span>
              <CoreSelect
                value={accountId}
                onChange={setAccountId}
                ariaLabelledBy="st-account-label"
                testId="statement-account"
                options={[
                  { value: '', label: 'انتخاب کنید…' },
                  ...accounts.map((a) => ({
                    value: a.accountIdentityId,
                    label: `${a.code} — ${a.title}`,
                  })),
                ]}
              />
            </div>
            <button
              className={primaryButtonClass}
              disabled={!accountId || stLoading}
              onClick={loadStatement}
              data-testid="statement-run"
            >
              {stLoading ? 'در حال محاسبه…' : 'نمایش گردش'}
            </button>
          </div>
          {stError ? (
            <FinancialEmptyState testId="st-error" message={accountingErrorMessage(stError)} />
          ) : statement ? (
            <>
              <DataTable
                testId="statement-table"
                rowKey={(r) => `${(r as { entryId: string }).entryId}-${(r as { lineNo: number }).lineNo}`}
                columns={[
                  {
                    title: 'سند',
                    render: (r) => toPersianDigits((r as { entryNumber: string }).entryNumber),
                  },
                  {
                    title: 'تاریخ',
                    render: (r) => dateLabel((r as { businessDate: string }).businessDate),
                  },
                  {
                    title: 'شرح',
                    render: (r) => (r as { description?: string }).description ?? '—',
                  },
                  { title: 'بدهکار', render: (r) => moneyLabel((r as { debit: string }).debit) },
                  { title: 'بستانکار', render: (r) => moneyLabel((r as { credit: string }).credit) },
                  {
                    title: 'مانده',
                    render: (r) => moneyLabel((r as { runningBalance: string }).runningBalance),
                  },
                ]}
                rows={statement.items}
              />
              <p className="mt-3 text-sm" data-testid="statement-closing">
                مانده پایانی: <b>{moneyLabel(statement.closingBalance)}</b>
              </p>
            </>
          ) : (
            <FinancialEmptyState testId="st-empty" message="حساب را انتخاب و گردش را اجرا کنید." />
          )}
        </FinancialCard>
      </AccountingGate>
    </div>
  );
}
