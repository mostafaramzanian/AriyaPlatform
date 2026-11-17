'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  useAccountingBooks,
  AccountingGate,
  BookPicker,
  AccountingStatusPill,
  useAccounts,
  usePermissions,
  FinancialCard,
  FinancialPageHeading,
  FinancialEmptyState,
  CoreSelect,
  DataTable,
  fieldClass,
  primaryButtonClass,
  secondaryButtonClass,
  accountingErrorMessage,
} from './accounting-ui';
import { subledgerApi, type SubledgerSide } from './subledger';
import {
  fetchParties,
  type AccountingParty,
  type SubledgerInvoice,
  type SubledgerMoneyDoc,
  type AgingBucket,
  type UnappliedDoc,
  type StatementItem,
} from '@/lib/accounting-api';
import {
  dateLabel,
  moneyLabel,
  AGING_BUCKET_LABELS,
  STATEMENT_KIND_LABELS,
  MONEY_METHOD_LABELS,
} from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { useNotice, Notice } from './accounting-ui';

interface Copy {
  title: string;
  description: string;
  partyNoun: string; // «تأمین‌کننده» / «مشتری»
  invoiceNoun: string; // «فاکتور خرید» / «فاکتور فروش»
  moneyNoun: string; // «پرداخت» / «دریافت»
  detailBase: string; // e.g. '/home/financial/ap'
}

const COPY: Record<SubledgerSide, Copy> = {
  ap: {
    title: 'حساب‌های پرداختنی (AP)',
    description: 'فاکتورهای خرید، پرداخت‌ها و مانده تأمین‌کنندگان',
    partyNoun: 'تأمین‌کننده',
    invoiceNoun: 'فاکتور خرید',
    moneyNoun: 'پرداخت',
    detailBase: '/home/financial/ap',
  },
  ar: {
    title: 'حساب‌های دریافتنی (AR)',
    description: 'فاکتورهای فروش، دریافت‌ها و مانده مشتریان',
    partyNoun: 'مشتری',
    invoiceNoun: 'فاکتور فروش',
    moneyNoun: 'دریافت',
    detailBase: '/home/financial/ar',
  },
};

export default function AccountingSubledgerView({ side }: { side: SubledgerSide }) {
  const api = subledgerApi(side);
  const copy = COPY[side];
  const router = useRouter();
  const booksState = useAccountingBooks();
  const { books, bookId, setBookId } = booksState;
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();
  const canRead = can(api.readPerm);
  const canManage = can(api.managePerm);
  const canExecute = can(api.executePerm);

  const [tab, setTab] = useState<'invoices' | 'money' | 'reports'>('invoices');
  const [parties, setParties] = useState<AccountingParty[]>([]);
  const [partyFilter, setPartyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [invoices, setInvoices] = useState<SubledgerInvoice[]>([]);
  const [moneyDocs, setMoneyDocs] = useState<SubledgerMoneyDoc[]>([]);
  const [aging, setAging] = useState<AgingBucket[]>([]);
  const [unapplied, setUnapplied] = useState<UnappliedDoc[]>([]);
  const [statement, setStatement] = useState<StatementItem[]>([]);
  const [balance, setBalance] = useState<{ debit: string; credit: string; balance: string } | null>(null);
  const [recon, setRecon] = useState<{ subledger: string; glBalance: string; difference: string; reconciled: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const [invParty, setInvParty] = useState('');
  const [invNumber, setInvNumber] = useState('');
  const [invDate, setInvDate] = useState('');
  const [invDue, setInvDue] = useState('');
  const [invLines, setInvLines] = useState([{ accountIdentityId: '', amount: '', description: '', taxCode: '' }]);
  const [invInclusive, setInvInclusive] = useState(false);
  const [invError, setInvError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [showMoneyForm, setShowMoneyForm] = useState(false);
  const [payParty, setPayParty] = useState('');
  const [payMethod, setPayMethod] = useState('TRANSFER');
  const [payDate, setPayDate] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payCounter, setPayCounter] = useState('');
  const [payRef, setPayRef] = useState('');
  const [payAlloc, setPayAlloc] = useState<{ invoiceId: string; amount: string }[]>([]);
  const [payError, setPayError] = useState<string | null>(null);
  const [openInvoices, setOpenInvoices] = useState<SubledgerInvoice[]>([]);

  useEffect(() => {
    if (!bookId || !canRead) return;
    fetchParties(bookId, api.partyKind).then((r) => setParties(r.items)).catch(setError);
  }, [bookId, api.partyKind, canRead, refreshKey]);

  useEffect(() => {
    if (!bookId || !canRead) return;
    const q = { partyId: partyFilter || undefined, status: statusFilter || undefined };
    if (tab === 'invoices')
      api.listInvoices(bookId, q).then((r) => setInvoices(r.items)).catch(setError);
    if (tab === 'money')
      api.listMoneyDocs(bookId, q).then((r) => setMoneyDocs(r.items)).catch(setError);
    if (tab === 'reports' && partyFilter) {
      api.aging(bookId, { partyId: partyFilter }).then((r) => setAging(r.buckets)).catch(setError);
      api.unapplied(bookId, partyFilter).then((r) => setUnapplied(r.items)).catch(setError);
      api.partyStatement(bookId, partyFilter).then((r) => setStatement(r.items)).catch(setError);
      api.partyBalance(bookId, partyFilter).then(setBalance).catch(setError);
    }
  }, [bookId, tab, partyFilter, statusFilter, refreshKey, canRead, api]);

  useEffect(() => {
    if (!bookId || !payParty) {
      setOpenInvoices([]);
      return;
    }
    api.listInvoices(bookId, { partyId: payParty, status: 'POSTED' }).then((r) => {
      api.listInvoices(bookId, { partyId: payParty, status: 'PARTIALLY_PAID' }).then((r2) =>
        setOpenInvoices([...r.items, ...r2.items].filter((i) => i.outstanding && i.outstanding !== '0'))
      );
    }).catch(() => setOpenInvoices([]));
  }, [bookId, payParty, api]);

  const createInvoice = async () => {
    if (!bookId || busy) return;
    setBusy(true);
    setInvError(null);
    try {
      const res = await api.createInvoice(bookId, {
        partyId: invParty,
        invoiceNumber: invNumber,
        businessDate: invDate,
        dueDate: invDue || undefined,
        currencyCode: 'IRR',
        pricesIncludeTax: invInclusive,
        lines: invLines
          .filter((l) => l.accountIdentityId && l.amount)
          .map((l) => ({ ...l, taxCode: l.taxCode || undefined })),
      });
      setNotice(`${copy.invoiceNoun} ایجاد شد`);
      setShowInvoiceForm(false);
      router.push(`${copy.detailBase}/invoices/${res.invoiceId}?book=${bookId}`);
    } catch (e) {
      setInvError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const createMoneyDoc = async () => {
    if (!bookId || busy) return;
    setBusy(true);
    setPayError(null);
    try {
      const res = await api.createMoneyDoc(bookId, {
        partyId: payParty,
        method: payMethod,
        businessDate: payDate,
        amount: payAmount,
        currencyCode: 'IRR',
        counterAccountIdentityId: payCounter,
        reference: payRef || undefined,
        allocations: payAlloc.filter((a) => a.invoiceId && a.amount),
      });
      setNotice(`${copy.moneyNoun} ایجاد شد`);
      setShowMoneyForm(false);
      const param = res.docId;
      router.push(`${copy.detailBase}/${side === 'ap' ? 'payments' : 'receipts'}/${param}?book=${bookId}`);
    } catch (e) {
      setPayError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const runReconcile = async () => {
    if (!bookId || busy) return;
    setBusy(true);
    try {
      const r = await api.reconcile(bookId);
      setNotice('بازیابی ثبت انجام شد');
      void r;
      setRefreshKey((k) => k + 1);
      if (side === 'ar' && partyFilter) {
        const mod = await import('@/lib/accounting-api');
        setRecon(await mod.fetchArReconciliation(bookId, partyFilter));
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const partyOptions = useMemo(
    () => [{ value: '', label: 'همه' }, ...parties.map((p) => ({ value: p.id, label: p.name }))],
    [parties]
  );

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId={`${side}-heading`}
        title={copy.title}
        description={copy.description}
        actions={
          <div className="flex items-center gap-3">
            <BookPicker books={books} bookId={bookId} onChange={setBookId} />
            {canExecute && (
              <button className={secondaryButtonClass} onClick={runReconcile} disabled={busy} data-testid={`${side}-reconcile`}>
                بازیابی ثبت
              </button>
            )}
          </div>
        }
      />
      <AccountingGate
        loading={booksState.loading}
        error={booksState.error ?? error}
        forbidden={booksState.forbidden}
        books={books}
        onRetry={booksState.retry}
      >
        <div className="mb-4 flex gap-2" role="tablist">
          {(['invoices', 'money', 'reports'] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? primaryButtonClass : secondaryButtonClass}
              onClick={() => setTab(t)}
              data-testid={`tab-${t}`}
            >
              {t === 'invoices' ? copy.invoiceNoun + 'ها' : t === 'money' ? copy.moneyNoun + '‌ها' : 'گزارش‌ها'}
            </button>
          ))}
        </div>

        <FinancialCard className="mb-4" testId={`${side}-filters`}>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <span id={`${side}-party-label`} className="mb-1 block text-sm">{copy.partyNoun}</span>
              <CoreSelect
                value={partyFilter}
                onChange={setPartyFilter}
                options={partyOptions}
                ariaLabelledBy={`${side}-party-label`}
                testId={`${side}-party-filter`}
              />
            </div>
            {tab !== 'reports' && (
              <div>
                <span id={`${side}-status-label`} className="mb-1 block text-sm">وضعیت</span>
                <CoreSelect
                  value={statusFilter}
                  onChange={setStatusFilter}
                  ariaLabelledBy={`${side}-status-label`}
                  testId={`${side}-status-filter`}
                  options={[
                    { value: '', label: 'همه' },
                    { value: 'DRAFT', label: 'پیش‌نویس' },
                    { value: 'SUBMITTED', label: 'ارسال‌شده' },
                    { value: 'APPROVED', label: 'تأییدشده' },
                    { value: 'POSTED', label: 'ثبت قطعی' },
                    { value: 'PARTIALLY_PAID', label: 'تسویه جزئی' },
                    { value: 'PAID', label: 'تسویه کامل' },
                  ]}
                />
              </div>
            )}
          </div>
        </FinancialCard>

        {tab === 'invoices' && (
          <FinancialCard testId={`${side}-invoices`}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">{copy.invoiceNoun}ها</h2>
              {canManage && (
                <button
                  className={primaryButtonClass}
                  onClick={() => setShowInvoiceForm((v) => !v)}
                  data-testid="new-invoice-open"
                >
                  {showInvoiceForm ? 'بستن فرم' : `${copy.invoiceNoun} جدید`}
                </button>
              )}
            </div>

            {showInvoiceForm && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="invoice-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                  <div>
                    <span id="inv-party-label" className="mb-1 block text-sm">{copy.partyNoun}</span>
                    <CoreSelect
                      value={invParty}
                      onChange={setInvParty}
                      options={[{ value: '', label: 'انتخاب کنید…' }, ...parties.map((p) => ({ value: p.id, label: p.name }))]}
                      ariaLabelledBy="inv-party-label"
                      testId="new-invoice-party"
                    />
                  </div>
                  <input className={fieldClass} placeholder="شماره فاکتور" value={invNumber} onChange={(e) => setInvNumber(e.target.value)} data-testid="new-invoice-number" />
                  <input type="date" className={fieldClass} value={invDate} onChange={(e) => setInvDate(e.target.value)} data-testid="new-invoice-date" />
                  <input type="date" className={fieldClass} value={invDue} onChange={(e) => setInvDue(e.target.value)} placeholder="سررسید" data-testid="new-invoice-due" />
                </div>
                {invLines.map((l, i) => (
                  <div key={i} className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_160px_140px_1fr_auto]">
                    <CoreSelect
                      value={l.accountIdentityId}
                      onChange={(v) => setInvLines((ls) => ls.map((x, j) => (j === i ? { ...x, accountIdentityId: v } : x)))}
                      options={[{ value: '', label: 'حساب…' }, ...accounts.map((a) => ({ value: a.accountIdentityId, label: `${a.code} — ${a.title}` }))]}
                      ariaLabel={`حساب خط ${toPersianDigits(i + 1)}`}
                      testId={`inv-line-${i}-account`}
                    />
                    <input className={fieldClass} placeholder="مبلغ" inputMode="decimal" value={l.amount} onChange={(e) => setInvLines((ls) => ls.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} data-testid={`inv-line-${i}-amount`} />
                    <input className={fieldClass} placeholder="کد مالیات" value={l.taxCode} onChange={(e) => setInvLines((ls) => ls.map((x, j) => (j === i ? { ...x, taxCode: e.target.value } : x)))} data-testid={`inv-line-${i}-taxcode`} />
                    <input className={fieldClass} placeholder="شرح" value={l.description} onChange={(e) => setInvLines((ls) => ls.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} data-testid={`inv-line-${i}-description`} />
                    <button className={secondaryButtonClass} onClick={() => setInvLines((ls) => [...ls, { accountIdentityId: '', amount: '', description: '', taxCode: '' }])} data-testid="inv-add-line">+ خط</button>
                  </div>
                ))}
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={invInclusive}
                    onChange={(e) => setInvInclusive(e.target.checked)}
                    data-testid="inv-inclusive"
                  />
                  مبالغ شامل مالیات هستند
                </label>
                {invError && <p className="text-sm text-destructive" data-testid="invoice-form-error">{invError}</p>}
                <Notice note={notice} />
                <button className={primaryButtonClass} disabled={busy || !invParty || !invNumber || !invDate} onClick={createInvoice} data-testid="create-invoice">
                  {busy ? 'در حال ثبت…' : `ایجاد ${copy.invoiceNoun}`}
                </button>
              </div>
            )}

            {invoices.length === 0 ? (
              <FinancialEmptyState testId="invoices-empty" message={`${copy.invoiceNoun}ی یافت نشد.`} />
            ) : (
              <DataTable
                testId="invoices-table"
                rowKey={(r) => String((r as SubledgerInvoice).id)}
                columns={[
                  { title: 'شماره', render: (r) => (r as SubledgerInvoice).invoiceNumber },
                  { title: copy.partyNoun, render: (r) => (r as SubledgerInvoice).partyName ?? '—' },
                  { title: 'تاریخ', render: (r) => dateLabel((r as SubledgerInvoice).businessDate) },
                  { title: 'سررسید', render: (r) => dateLabel((r as SubledgerInvoice).dueDate) },
                  { title: 'مبلغ', render: (r) => moneyLabel((r as SubledgerInvoice).totalAmount) },
                  { title: 'مانده', render: (r) => moneyLabel((r as SubledgerInvoice).outstanding) },
                  { title: 'وضعیت', render: (r) => <AccountingStatusPill status={(r as SubledgerInvoice).status} /> },
                  {
                    title: '',
                    render: (r) => (
                      <button
                        className="text-sm text-primary hover:underline"
                        data-testid={`invoice-link-${(r as SubledgerInvoice).id}`}
                        onClick={() => router.push(`${copy.detailBase}/invoices/${(r as SubledgerInvoice).id}?book=${bookId}`)}
                      >
                        مشاهده
                      </button>
                    ),
                  },
                ]}
                rows={invoices}
              />
            )}
          </FinancialCard>
        )}

        {tab === 'money' && (
          <FinancialCard testId={`${side}-money`}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">{copy.moneyNoun}‌ها</h2>
              {canExecute && (
                <button className={primaryButtonClass} onClick={() => setShowMoneyForm((v) => !v)} data-testid="new-money-open">
                  {showMoneyForm ? 'بستن فرم' : `${copy.moneyNoun} جدید`}
                </button>
              )}
            </div>

            {showMoneyForm && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="money-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span id="pay-party-label" className="mb-1 block text-sm">{copy.partyNoun}</span>
                    <CoreSelect
                      value={payParty}
                      onChange={setPayParty}
                      options={[{ value: '', label: 'انتخاب کنید…' }, ...parties.map((p) => ({ value: p.id, label: p.name }))]}
                      ariaLabelledBy="pay-party-label"
                      testId="new-money-party"
                    />
                  </div>
                  <div>
                    <span id="pay-method-label" className="mb-1 block text-sm">روش {copy.moneyNoun}</span>
                    <CoreSelect
                      value={payMethod}
                      onChange={setPayMethod}
                      options={Object.entries(MONEY_METHOD_LABELS).map(([v, l]) => ({ value: v, label: l }))}
                      ariaLabelledBy="pay-method-label"
                      testId="new-money-method"
                    />
                  </div>
                  <input type="date" className={fieldClass} value={payDate} onChange={(e) => setPayDate(e.target.value)} data-testid="new-money-date" />
                  <input className={fieldClass} placeholder="مبلغ" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} data-testid="new-money-amount" />
                  <div>
                    <span id="pay-counter-label" className="mb-1 block text-sm">حساب مقابل (بانک/صندوق)</span>
                    <CoreSelect
                      value={payCounter}
                      onChange={setPayCounter}
                      options={[{ value: '', label: 'انتخاب کنید…' }, ...accounts.map((a) => ({ value: a.accountIdentityId, label: `${a.code} — ${a.title}` }))]}
                      ariaLabelledBy="pay-counter-label"
                      testId="new-money-counter"
                    />
                  </div>
                  <input className={fieldClass} placeholder="شماره پیگیری" value={payRef} onChange={(e) => setPayRef(e.target.value)} data-testid="new-money-reference" />
                </div>

                {openInvoices.length > 0 && (
                  <div className="space-y-2" data-testid="allocation-picker">
                    <p className="text-sm font-medium">تخصیص به فاکتورهای باز (اختیاری — مانده به‌صورت تخصیص‌نیافته نگهداری می‌شود):</p>
                    {openInvoices.map((inv) => {
                      const row = payAlloc.find((a) => a.invoiceId === inv.id);
                      return (
                        <div key={inv.id} className="flex items-center gap-3 text-sm">
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={!!row}
                              data-testid={`alloc-check-${inv.id}`}
                              onChange={(e) =>
                                setPayAlloc((as) =>
                                  e.target.checked
                                    ? [...as, { invoiceId: inv.id, amount: inv.outstanding ?? '' }]
                                    : as.filter((a) => a.invoiceId !== inv.id)
                                )
                              }
                            />
                            <span>
                              فاکتور {inv.invoiceNumber} — مانده {moneyLabel(inv.outstanding)}
                            </span>
                          </label>
                          {row && (
                            <input
                              className={`${fieldClass} w-40`}
                              inputMode="decimal"
                              value={row.amount}
                              onChange={(e) =>
                                setPayAlloc((as) =>
                                  as.map((a) => (a.invoiceId === inv.id ? { ...a, amount: e.target.value } : a))
                                )
                              }
                              data-testid={`alloc-amount-${inv.id}`}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {payError && <p className="text-sm text-destructive" data-testid="money-form-error">{payError}</p>}
                <Notice note={notice} />
                <button
                  className={primaryButtonClass}
                  disabled={busy || !payParty || !payDate || !payAmount || !payCounter}
                  onClick={createMoneyDoc}
                  data-testid="create-money"
                >
                  {busy ? 'در حال ثبت…' : `ایجاد ${copy.moneyNoun}`}
                </button>
              </div>
            )}

            {moneyDocs.length === 0 ? (
              <FinancialEmptyState testId="money-empty" message={`${copy.moneyNoun}ی یافت نشد.`} />
            ) : (
              <DataTable
                testId="money-table"
                rowKey={(r) => String((r as SubledgerMoneyDoc).id)}
                columns={[
                  { title: 'تاریخ', render: (r) => dateLabel((r as SubledgerMoneyDoc).businessDate) },
                  { title: 'روش', render: (r) => MONEY_METHOD_LABELS[(r as SubledgerMoneyDoc).method] ?? (r as SubledgerMoneyDoc).method },
                  { title: 'مبلغ', render: (r) => moneyLabel((r as SubledgerMoneyDoc).amount) },
                  {
                    title: 'مانده تخصیص‌نیافته',
                    render: (r) =>
                      (r as SubledgerMoneyDoc).unapplied && (r as SubledgerMoneyDoc).unapplied !== '0'
                        ? moneyLabel((r as SubledgerMoneyDoc).unapplied)
                        : '—',
                  },
                  { title: 'وضعیت', render: (r) => <AccountingStatusPill status={(r as SubledgerMoneyDoc).status} /> },
                  {
                    title: '',
                    render: (r) => (
                      <button
                        className="text-sm text-primary hover:underline"
                        data-testid={`money-link-${(r as SubledgerMoneyDoc).id}`}
                        onClick={() =>
                          router.push(
                            `${copy.detailBase}/${side === 'ap' ? 'payments' : 'receipts'}/${(r as SubledgerMoneyDoc).id}?book=${bookId}`
                          )
                        }
                      >
                        مشاهده
                      </button>
                    ),
                  },
                ]}
                rows={moneyDocs}
              />
            )}
          </FinancialCard>
        )}

        {tab === 'reports' && (
          <div className="space-y-6">
            {!partyFilter ? (
              <FinancialEmptyState testId="reports-no-party" message={`${copy.partyNoun} را از فیلتر بالا انتخاب کنید.`} />
            ) : (
              <>
                {balance && (
                  <FinancialCard testId="party-balance">
                    <h3 className="mb-2 text-sm font-semibold">مانده عملیاتی {copy.partyNoun}</h3>
                    <div className="flex gap-8 text-sm">
                      <span>بدهکار: <b>{moneyLabel(balance.debit)}</b></span>
                      <span>بستانکار: <b>{moneyLabel(balance.credit)}</b></span>
                      <span>مانده: <b data-testid="party-balance-value">{moneyLabel(balance.balance)}</b></span>
                    </div>
                  </FinancialCard>
                )}

                <FinancialCard testId="aging-card">
                  <h3 className="mb-3 text-sm font-semibold">سررسید گذشته (Aging)</h3>
                  <DataTable
                    rowKey={(r) => String((r as AgingBucket).bucket)}
                    columns={[
                      { title: 'بازه', render: (r) => AGING_BUCKET_LABELS[(r as AgingBucket).bucket] ?? (r as AgingBucket).bucket },
                      { title: 'تعداد', render: (r) => toPersianDigits((r as AgingBucket).count) },
                      { title: 'مبلغ', render: (r) => moneyLabel((r as AgingBucket).amount) },
                    ]}
                    rows={aging}
                  />
                </FinancialCard>

                <FinancialCard testId="unapplied-card">
                  <h3 className="mb-1 text-sm font-semibold">مانده‌های تخصیص‌نیافته</h3>
                  <p className="mb-3 text-xs text-muted-foreground">
                    مبالغ {copy.moneyNoun}ی که هنوز به فاکتوری تخصیص نیافته‌اند و از صفحه {copy.moneyNoun} قابل تخصیص‌اند.
                    طبقه‌بندی حسابداری نهایی آن‌ها در مرحله پذیرش تعیین تکلیف می‌شود.
                  </p>
                  {unapplied.length === 0 ? (
                    <FinancialEmptyState testId="unapplied-empty" message="مانده تخصیص‌نیافته‌ای وجود ندارد." />
                  ) : (
                    <DataTable
                      testId="unapplied-table"
                      rowKey={(r) => String((r as UnappliedDoc).paymentId ?? (r as UnappliedDoc).receiptId)}
                      columns={[
                        { title: 'تاریخ', render: (r) => dateLabel((r as UnappliedDoc).businessDate) },
                        { title: copy.partyNoun, render: (r) => (r as UnappliedDoc).partyName },
                        { title: 'مبلغ کل', render: (r) => moneyLabel((r as UnappliedDoc).amount) },
                        { title: 'مانده تخصیص‌نیافته', render: (r) => moneyLabel((r as UnappliedDoc).unapplied) },
                        {
                          title: '',
                          render: (r) => (
                            <button
                              className="text-sm text-primary hover:underline"
                              data-testid={`unapplied-link-${(r as UnappliedDoc).paymentId ?? (r as UnappliedDoc).receiptId}`}
                              onClick={() =>
                                router.push(
                                  `${copy.detailBase}/${side === 'ap' ? 'payments' : 'receipts'}/${(r as UnappliedDoc).paymentId ?? (r as UnappliedDoc).receiptId}?book=${bookId}`
                                )
                              }
                            >
                              تخصیص
                            </button>
                          ),
                        },
                      ]}
                      rows={unapplied}
                    />
                  )}
                </FinancialCard>

                <FinancialCard testId="statement-card">
                  <h3 className="mb-3 text-sm font-semibold">صورت‌حساب {copy.partyNoun}</h3>
                  {statement.length === 0 ? (
                    <FinancialEmptyState testId="statement-empty" message="رویدادی یافت نشد." />
                  ) : (
                    <DataTable
                      testId="party-statement-table"
                      rowKey={(r) => String((r as StatementItem).documentId)}
                      columns={[
                        { title: 'تاریخ', render: (r) => dateLabel((r as StatementItem).date) },
                        { title: 'نوع', render: (r) => STATEMENT_KIND_LABELS[(r as StatementItem).kind] ?? (r as StatementItem).kind },
                        { title: 'مرجع', render: (r) => (r as StatementItem).reference },
                        { title: 'بدهکار', render: (r) => moneyLabel((r as StatementItem).debit) },
                        { title: 'بستانکار', render: (r) => moneyLabel((r as StatementItem).credit) },
                        { title: 'مانده', render: (r) => moneyLabel((r as StatementItem).runningBalance) },
                      ]}
                      rows={statement}
                    />
                  )}
                </FinancialCard>

                {side === 'ar' && (
                  <FinancialCard testId="ar-recon-card">
                    <h3 className="mb-2 text-sm font-semibold">تطبیق AR با دفتر کل</h3>
                    {recon ? (
                      <div className="flex flex-wrap gap-6 text-sm" data-testid="ar-recon-result">
                        <span>زیرسیستم: <b>{moneyLabel(recon.subledger)}</b></span>
                        <span>دفتر کل: <b>{moneyLabel(recon.glBalance)}</b></span>
                        <span>
                          اختلاف:{' '}
                          <b data-testid="ar-recon-difference" className={recon.reconciled ? 'text-emerald-600' : 'text-destructive'}>
                            {moneyLabel(recon.difference)}
                          </b>
                        </span>
                        <span>{recon.reconciled ? 'تطبیق‌یافته' : 'دارای مغایرت'}</span>
                      </div>
                    ) : (
                      <button
                        className={secondaryButtonClass}
                        disabled={busy}
                        data-testid="ar-recon-run"
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const mod = await import('@/lib/accounting-api');
                            setRecon(await mod.fetchArReconciliation(bookId!, partyFilter));
                          } catch (e) {
                            setError(e);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        اجرای تطبیق
                      </button>
                    )}
                  </FinancialCard>
                )}
              </>
            )}
          </div>
        )}
      </AccountingGate>
    </div>
  );
}
