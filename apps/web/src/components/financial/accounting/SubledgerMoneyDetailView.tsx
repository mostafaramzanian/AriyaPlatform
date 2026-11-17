'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  AccountingGate,
  useAccountingBooks,
  useAccounts,
  usePermissions,
  AccountingStatusPill,
  FinancialCard,
  FinancialPageHeading,
  FinancialEmptyState,
  DataTable,
  FactGrid,
  ActionBar,
  fieldClass,
  primaryButtonClass,
  dangerButtonClass,
  accountingErrorMessage,
} from './accounting-ui';
import { subledgerApi, type SubledgerSide } from './subledger';
import type { SubledgerMoneyDoc, SubledgerInvoice } from '@/lib/accounting-api';
import { dateLabel, moneyLabel, MONEY_METHOD_LABELS } from '@/lib/accounting-labels';
import { useNotice, Notice } from './accounting-ui';

export default function SubledgerMoneyDetailView({
  side,
  moneyId,
}: {
  side: SubledgerSide;
  moneyId: string;
}) {
  const api = subledgerApi(side);
  const params = useSearchParams();
  const booksState = useAccountingBooks();
  const { books } = booksState;
  const accounts = useAccounts(booksState.bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();
  const bookId = booksState.bookId ?? params.get('book');

  const [doc, setDoc] = useState<SubledgerMoneyDoc | null>(null);
  const [openInvoices, setOpenInvoices] = useState<SubledgerInvoice[]>([]);
  const [allocInvoice, setAllocInvoice] = useState('');
  const [allocAmount, setAllocAmount] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!bookId) return;
    setLoading(true);
    setError(null);
    api.getMoneyDoc(bookId, moneyId)
      .then((r) => {
        const d = r.doc;
        setDoc(d);
        return api.listInvoices(bookId, { partyId: d.partyId }).then((res) =>
          setOpenInvoices(res.items.filter((i) => i.outstanding && i.outstanding !== '0'))
        );
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, [bookId, moneyId, api, side]);

  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      setNotice(msg);
      load();
    } catch (e) {
      setActionError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const accountTitle = (aid: string) => {
    const a = accounts.find((x) => x.accountIdentityId === aid);
    return a ? `${a.code} — ${a.title}` : aid;
  };

  const status = doc?.status;
  const noun = side === 'ap' ? 'پرداخت' : 'دریافت';
  const unapplied = doc?.unapplied && doc.unapplied !== '0';

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="money-heading"
        title={`${noun} ${doc?.reference ?? ''}`.trim()}
        description="جزئیات سند وجه، تخصیص‌ها و عملیات چرخه عمر"
      />
      <AccountingGate
        loading={booksState.loading || loading}
        error={booksState.error ?? error}
        forbidden={booksState.forbidden}
        books={books}
        onRetry={() => {
          booksState.retry();
          load();
        }}
      >
        {doc ? (
          <div className="space-y-6">
            <FinancialCard testId="money-facts">
              <FactGrid
                facts={[
                  ['تاریخ', dateLabel(doc.businessDate)],
                  ['روش', MONEY_METHOD_LABELS[doc.method] ?? doc.method],
                  ['مبلغ', moneyLabel(doc.amount)],
                  ['مانده تخصیص‌نیافته', moneyLabel(doc.unapplied)],
                  ['ارز', doc.currencyCode],
                  ['حساب مقابل', accountTitle(doc.counterAccountIdentityId)],
                  ['پیگیری', doc.reference ?? '—'],
                  ['وضعیت', <AccountingStatusPill key="s" status={doc.status} />],
                  ['سند دفتر کل', doc.postedEntryId ?? '—'],
                ]}
              />
            </FinancialCard>

            {doc.allocations && doc.allocations.length > 0 && (
              <FinancialCard testId="money-allocations">
                <h3 className="mb-3 text-sm font-semibold">تخصیص‌ها</h3>
                <DataTable
                  rowKey={(r) => String((r as { invoiceId: string }).invoiceId)}
                  columns={[
                    { title: 'فاکتور', render: (r) => (r as { invoiceId: string }).invoiceId },
                    { title: 'مبلغ تخصیص', render: (r) => moneyLabel((r as { amount: string }).amount) },
                  ]}
                  rows={doc.allocations}
                />
              </FinancialCard>
            )}

            {status === 'POSTED' && unapplied && openInvoices.length > 0 && can(api.executePerm) && (
              <FinancialCard testId="apply-remainder">
                <h3 className="mb-1 text-sm font-semibold">تخصیص مانده به فاکتور</h3>
                <p className="mb-3 text-xs text-muted-foreground">
                  مانده تخصیص‌نیافته {moneyLabel(doc.unapplied)} — این تخصیص سند جدیدی در دفتر کل ایجاد نمی‌کند؛
                  اثر حسابداری آن همان ثبت اولیه است.
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <select
                    className={`${fieldClass} w-72`}
                    value={allocInvoice}
                    onChange={(e) => setAllocInvoice(e.target.value)}
                    data-testid="alloc-invoice"
                  >
                    <option value="">فاکتور…</option>
                    {openInvoices.map((inv) => (
                      <option key={inv.id} value={inv.id}>
                        {inv.invoiceNumber} — مانده {moneyLabel(inv.outstanding)}
                      </option>
                    ))}
                  </select>
                  <input
                    className={`${fieldClass} w-40`}
                    placeholder="مبلغ تخصیص"
                    inputMode="decimal"
                    value={allocAmount}
                    onChange={(e) => setAllocAmount(e.target.value)}
                    data-testid="alloc-amount"
                  />
                  <button
                    className={primaryButtonClass}
                    disabled={busy || !allocInvoice || !allocAmount}
                    onClick={() =>
                      act(
                        () => api.applyAllocation(bookId!, moneyId, allocInvoice, allocAmount),
                        'مانده تخصیص یافت'
                      )
                    }
                    data-testid="apply-alloc"
                  >
                    تخصیص مانده
                  </button>
                </div>
              </FinancialCard>
            )}

            <FinancialCard testId="money-actions">
              <h2 className="mb-3 text-base font-semibold">عملیات</h2>
              <ActionBar>
                {status === 'DRAFT' && can(api.executePerm) && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.submitMoneyDoc(bookId!, moneyId), 'ارسال شد')}
                    data-testid="submit-money"
                  >
                    ارسال برای تأیید
                  </button>
                )}
                {status === 'SUBMITTED' && can(api.approvePerm) && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.approveMoneyDoc(bookId!, moneyId), 'تأیید شد')}
                    data-testid="approve-money"
                  >
                    تأیید
                  </button>
                )}
                {status === 'APPROVED' && can(api.executePerm) && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.postMoneyDoc(bookId!, moneyId), 'ثبت قطعی شد')}
                    data-testid="post-money"
                  >
                    ثبت قطعی
                  </button>
                )}
                {['DRAFT', 'SUBMITTED'].includes(status ?? '') && can(api.executePerm) && (
                  <button
                    className={dangerButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.voidMoneyDoc(bookId!, moneyId), 'باطل شد')}
                    data-testid="void-money"
                  >
                    ابطال
                  </button>
                )}
              </ActionBar>
              <Notice note={notice} />
            {actionError && (
                <p className="mt-3 text-sm text-destructive" data-testid="money-action-error">
                  {actionError}
                </p>
              )}
            </FinancialCard>
          </div>
        ) : (
          <FinancialEmptyState testId="money-empty" message={`${noun}ی یافت نشد.`} />
        )}
      </AccountingGate>
    </div>
  );
}
