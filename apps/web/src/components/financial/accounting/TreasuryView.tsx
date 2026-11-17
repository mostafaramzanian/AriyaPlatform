'use client';

/**
 * PHASE 6 — TREASURY & BANKING surface (Persian RTL).
 *
 * One book-scoped view, nine honest tabs. Every control calls the real
 * `/accounting/gl/books/:bookId/treasury/*` contract; every button is gated by
 * the server-owned permission catalogue; every empty state is truthful.
 * Amounts stay Decimal strings end-to-end — no client arithmetic.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  useAccountingBooks,
  AccountingGate,
  BookPicker,
  useAccounts,
  usePermissions,
  useNotice,
  Notice,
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
import { FinancialBadge } from '@/components/financial/financial-ui';
import * as api from '@/lib/treasury-api';
import { fetchParties, type AccountingParty } from '@/lib/accounting-api';
import {
  dateLabel,
  moneyLabel,
  treasuryStatusLabel,
  treasuryStatusTone,
  MONEY_METHOD_LABELS,
  STATEMENT_LINE_STATE_LABELS,
  STATEMENT_CLASSIFICATION_LABELS,
  CHECK_DIRECTION_LABELS,
  PETTY_KIND_LABELS,
} from '@/lib/accounting-labels';
import { useAuth } from '@/components/providers/AuthProvider';

type Tab =
  | 'accounts' | 'payments' | 'receipts' | 'transfers' | 'checks'
  | 'statements' | 'reconciliation' | 'petty' | 'position';

const TABS: { key: Tab; label: string }[] = [
  { key: 'accounts', label: 'حساب‌های بانکی و صندوق' },
  { key: 'payments', label: 'پرداخت‌ها' },
  { key: 'receipts', label: 'دریافت‌ها' },
  { key: 'transfers', label: 'انتقال وجه' },
  { key: 'checks', label: 'چک‌ها' },
  { key: 'statements', label: 'صورت‌حساب بانک' },
  { key: 'reconciliation', label: 'مغایرت‌گیری' },
  { key: 'petty', label: 'تنخواه' },
  { key: 'position', label: 'موقعیت نقد' },
];

const P = 'financial.treasury';

function StatusPill({ status }: { status?: string }) {
  return <FinancialBadge tone={treasuryStatusTone(status)} testId={`status-${status ?? 'none'}`}>{treasuryStatusLabel(status)}</FinancialBadge>;
}

export default function TreasuryView() {
  const booksState = useAccountingBooks();
  const { books, bookId } = booksState;
  const glAccounts = useAccounts(bookId);
  const { can } = usePermissions();
  const { user } = useAuth() as { user?: { id?: string; userId?: string } };
  const myUserId = user?.id ?? user?.userId ?? '';
  const [notice, setNotice] = useNotice();
  const [tab, setTab] = useState<Tab>('accounts');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const canRead = can(`${P}.read`);
  const canAccount = can(`${P}.account.manage`);
  const canPayManage = can(`${P}.payment.manage`);
  const canPayApprove = can(`${P}.payment.approve`);
  const canPayExecute = can(`${P}.payment.execute`);
  const canRecManage = can(`${P}.receipt.manage`);
  const canRecApprove = can(`${P}.receipt.approve`);
  const canRecExecute = can(`${P}.receipt.execute`);
  const canTransfer = can(`${P}.transfer.manage`);
  const canTransferApprove = can(`${P}.transfer.approve`);
  const canTransferExecute = can(`${P}.transfer.execute`);
  const canCheck = can(`${P}.check.manage`);
  const canImport = can(`${P}.statement.import`);
  const canRecon = can(`${P}.reconcile.manage`);
  const canReconApprove = can(`${P}.reconcile.approve`);
  const canPetty = can(`${P}.petty.manage`);
  const canPettyApprove = can(`${P}.petty.approve`);
  const canReport = canRead;

  const [accounts, setAccounts] = useState<api.TreasuryAccount[]>([]);
  const [payments, setPayments] = useState<api.TreasuryMoneyDoc[]>([]);
  const [receipts, setReceipts] = useState<api.TreasuryMoneyDoc[]>([]);
  const [transfers, setTransfers] = useState<api.TreasuryTransfer[]>([]);
  const [checks, setChecks] = useState<api.TreasuryCheck[]>([]);
  const [statements, setStatements] = useState<api.BankStatement[]>([]);
  const [recons, setRecons] = useState<api.BankReconciliation[]>([]);
  const [funds, setFunds] = useState<api.PettyFund[]>([]);
  const [vouchers, setVouchers] = useState<api.PettyVoucher[]>([]);
  const [parties, setParties] = useState<AccountingParty[]>([]);

  /* forms */
  const [acctForm, setAcctForm] = useState({ kind: 'BANK' as 'CASH' | 'BANK', name: '', currency: 'IRR', glAccountIdentityId: '', bankName: '', branch: '', accountNumber: '' });
  const [moneyForm, setMoneyForm] = useState({ treasuryAccountId: '', method: 'TRANSFER', amount: '', businessDate: '', reference: '', counterpartyName: '', counterpartyAccountId: '', partyId: '' });
  const [transferForm, setTransferForm] = useState({ sourceAccountId: '', destinationAccountId: '', amount: '', businessDate: '', reference: '', feeAmount: '', feeAccountIdentityId: '' });
  const [checkForm, setCheckForm] = useState({ treasuryAccountId: '', direction: 'ISSUED' as 'ISSUED' | 'RECEIVED', number: '', beneficiary: '', amount: '', currency: 'IRR', issueDate: '', dueDate: '' });
  const [importForm, setImportForm] = useState({ treasuryAccountId: '', periodStart: '', periodEnd: '', openingBalance: '', closingBalance: '', fileName: '', csv: '' });
  const [reconForm, setReconForm] = useState({ treasuryAccountId: '', statementId: '' });
  const [reconDetail, setReconDetail] = useState<{ recon: api.BankReconciliation; lines: api.BankStatementLine[] } | null>(null);
  const [classifyForm, setClassifyForm] = useState<{ lineId: string; classification: string; reason: string; contraAccountIdentityId: string } | null>(null);
  const [fundForm, setFundForm] = useState({ name: '', treasuryAccountId: '', floatAmount: '' });
  const [voucherForm, setVoucherForm] = useState({ fundId: '', kind: 'EXPENSE' as 'EXPENSE' | 'REPLENISHMENT' | 'VARIANCE', description: '', amount: '', businessDate: '', accountIdentityId: '', sourceAccountId: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [openForm, setOpenForm] = useState<string | null>(null);

  useEffect(() => {
    if (!bookId || !canRead) return;
    api.fetchTreasuryAccounts(bookId).then(setAccounts).catch(setError);
    api.fetchTreasuryPayments(bookId).then(setPayments).catch(setError);
    api.fetchTreasuryReceipts(bookId).then(setReceipts).catch(setError);
    api.fetchTreasuryTransfers(bookId).then(setTransfers).catch(setError);
    api.fetchTreasuryChecks(bookId).then(setChecks).catch(setError);
    api.fetchStatements(bookId).then(setStatements).catch(setError);
    api.fetchReconciliations(bookId).then(setRecons).catch(setError);
    api.fetchPettyFunds(bookId).then(setFunds).catch(setError);
    api.fetchPettyVouchers(bookId).then(setVouchers).catch(setError);
    fetchParties(bookId).then((r) => setParties(r.items)).catch(() => setParties([]));
  }, [bookId, canRead, refreshKey]);

  const accountName = useMemo(() => {
    const m = new Map(accounts.map((a) => [a.id, a.name]));
    return (id: string) => m.get(id) ?? id.slice(0, 8);
  }, [accounts]);
  const partyName = useMemo(() => {
    const m = new Map(parties.map((p) => [p.id, p.name]));
    return (id?: string | null) => (id ? m.get(id) ?? '—' : '—');
  }, [parties]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(true);
    setFormError(null);
    try {
      await fn();
      setNotice(ok);
      setOpenForm(null);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      setFormError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const acctOptions = [{ value: '', label: 'انتخاب کنید…' }, ...accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.kind === 'BANK' ? 'بانک' : 'صندوق'})` }))];
  const glOptions = [{ value: '', label: 'حساب دفتر کل…' }, ...glAccounts.map((a) => ({ value: a.accountIdentityId, label: `${a.code} — ${a.title}` }))];

  /* ------------------------------- doc table -------------------------------- */

  const moneyTable = (rows: api.TreasuryMoneyDoc[], side: 'payment' | 'receipt') => {
    const act = side === 'payment' ? api.actTreasuryPayment : api.actTreasuryReceipt;
    const canM = side === 'payment' ? canPayManage : canRecManage;
    const canA = side === 'payment' ? canPayApprove : canRecApprove;
    const canX = side === 'payment' ? canPayExecute : canRecExecute;
    return rows.length === 0 ? (
      <FinancialEmptyState testId={`${side}s-empty`} message={`${side === 'payment' ? 'پرداختی' : 'دریافتی'} ثبت نشده است.`} />
    ) : (
      <DataTable
        testId={`${side}s-table`}
        rowKey={(r) => r.id}
        rows={rows}
        columns={[
          { title: 'مبلغ', render: (r) => moneyLabel(r.amount) },
          { title: 'روش', render: (r) => MONEY_METHOD_LABELS[r.method] ?? r.method },
          { title: 'تاریخ', render: (r) => dateLabel(r.businessDate) },
          { title: 'حساب', render: (r) => accountName(r.treasuryAccountId) },
          { title: 'طرف حساب', render: (r) => r.counterpartyName ?? r.beneficiaryName ?? r.payerName ?? partyName(r.partyId) },
          { title: 'پیگیری', render: (r) => r.reference ?? '—' },
          { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
          {
            title: '',
            render: (r) => (
              <div className="flex gap-1">
                {r.status === 'DRAFT' && canM && <button className={secondaryButtonClass} data-testid={`${side}-submit-${r.id}`} onClick={() => run(() => act(bookId!, r.id, 'submit'), 'ارسال شد')}>ارسال</button>}
                {r.status === 'SUBMITTED' && canA && <button className={secondaryButtonClass} data-testid={`${side}-approve-${r.id}`} onClick={() => run(() => act(bookId!, r.id, 'approve'), 'تأیید شد')}>تأیید</button>}
                {r.status === 'APPROVED' && canX && <button className={primaryButtonClass} data-testid={`${side}-execute-${r.id}`} onClick={() => run(() => act(bookId!, r.id, 'execute'), 'اجرا شد')}>اجرا</button>}
              </div>
            ),
          },
        ]}
      />
    );
  };

  const moneyFormBlock = (side: 'payment' | 'receipt') => (
    <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid={`${side}-form`}>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div>
          <span id={`${side}-acct-label`} className="mb-1 block text-sm">حساب خزانه</span>
          <CoreSelect value={moneyForm.treasuryAccountId} onChange={(v) => setMoneyForm((f) => ({ ...f, treasuryAccountId: v }))} options={acctOptions} ariaLabelledBy={`${side}-acct-label`} testId={`${side}-account`} />
        </div>
        <div>
          <span id={`${side}-method-label`} className="mb-1 block text-sm">روش</span>
          <CoreSelect value={moneyForm.method} onChange={(v) => setMoneyForm((f) => ({ ...f, method: v }))} options={Object.entries(MONEY_METHOD_LABELS).map(([v, l]) => ({ value: v, label: l }))} ariaLabelledBy={`${side}-method-label`} testId={`${side}-method`} />
        </div>
        <input type="date" className={fieldClass} value={moneyForm.businessDate} onChange={(e) => setMoneyForm((f) => ({ ...f, businessDate: e.target.value }))} data-testid={`${side}-date`} />
        <input className={fieldClass} placeholder="مبلغ" inputMode="decimal" value={moneyForm.amount} onChange={(e) => setMoneyForm((f) => ({ ...f, amount: e.target.value }))} data-testid={`${side}-amount`} />
        <input className={fieldClass} placeholder="نام طرف حساب" value={moneyForm.counterpartyName} onChange={(e) => setMoneyForm((f) => ({ ...f, counterpartyName: e.target.value }))} data-testid={`${side}-counterparty`} />
        <input className={fieldClass} placeholder="شماره پیگیری" value={moneyForm.reference} onChange={(e) => setMoneyForm((f) => ({ ...f, reference: e.target.value }))} data-testid={`${side}-reference`} />
        <div>
          <span id={`${side}-contra-label`} className="mb-1 block text-sm">حساب مقابل</span>
          <CoreSelect value={moneyForm.counterpartyAccountId} onChange={(v) => setMoneyForm((f) => ({ ...f, counterpartyAccountId: v }))} options={glOptions} ariaLabelledBy={`${side}-contra-label`} testId={`${side}-contra`} />
        </div>
      </div>
      {formError && <p className="text-sm text-destructive" data-testid={`${side}-form-error`}>{formError}</p>}
      <button className={primaryButtonClass} disabled={busy || !moneyForm.treasuryAccountId || !moneyForm.amount || !moneyForm.businessDate} data-testid={`create-${side}`}
        onClick={() => run(() => (side === 'payment' ? api.createTreasuryPayment : api.createTreasuryReceipt)(bookId!, {
          treasuryAccountId: moneyForm.treasuryAccountId, method: moneyForm.method as 'TRANSFER',
          amount: moneyForm.amount, businessDate: moneyForm.businessDate,
          reference: moneyForm.reference || undefined, counterpartyName: moneyForm.counterpartyName || undefined,
          counterpartyAccountId: moneyForm.counterpartyAccountId || undefined,
        }), `${side === 'payment' ? 'پرداخت' : 'دریافت'} ایجاد شد`)}>
        {busy ? 'در حال ثبت…' : 'ایجاد'}
      </button>
    </div>
  );

  return (
    <div className="p-4 md:p-6" dir="rtl" data-testid="treasury-view">
      <FinancialPageHeading
        testId="treasury-heading"
        title="خزانه‌داری و بانک"
        description="حساب‌های بانکی، پرداخت و دریافت، چک، مغایرت‌گیری و تنخواه"
        actions={<BookPicker books={books} bookId={bookId} onChange={booksState.setBookId} />}
      />
      <AccountingGate loading={booksState.loading} error={booksState.error ?? error} forbidden={booksState.forbidden} books={books} onRetry={booksState.retry}>
        <div className="mb-4 flex flex-wrap gap-2" role="tablist">
          {TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? primaryButtonClass : secondaryButtonClass} onClick={() => setTab(t.key)} data-testid={`tab-${t.key}`}>
              {t.label}
            </button>
          ))}
        </div>
        <Notice note={notice} />

        {/* ------------------------------------------------ accounts */}
        {tab === 'accounts' && (
          <FinancialCard testId="treasury-accounts">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">حساب‌های بانکی و صندوق</h2>
              {canAccount && (
                <button className={primaryButtonClass} data-testid="new-account-open" onClick={() => setOpenForm(openForm === 'account' ? null : 'account')}>
                  {openForm === 'account' ? 'بستن فرم' : 'حساب جدید'}
                </button>
              )}
            </div>
            {openForm === 'account' && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="account-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span id="acct-kind-label" className="mb-1 block text-sm">نوع</span>
                    <CoreSelect value={acctForm.kind} onChange={(v) => setAcctForm((f) => ({ ...f, kind: v as 'BANK' }))} options={[{ value: 'BANK', label: 'بانک' }, { value: 'CASH', label: 'صندوق' }]} ariaLabelledBy="acct-kind-label" testId="acct-kind" />
                  </div>
                  <input className={fieldClass} placeholder="نام حساب" value={acctForm.name} onChange={(e) => setAcctForm((f) => ({ ...f, name: e.target.value }))} data-testid="acct-name" />
                  <input className={fieldClass} placeholder="ارز" value={acctForm.currency} onChange={(e) => setAcctForm((f) => ({ ...f, currency: e.target.value }))} data-testid="acct-currency" />
                  <div>
                    <span id="acct-gl-label" className="mb-1 block text-sm">حساب دفتر کل</span>
                    <CoreSelect value={acctForm.glAccountIdentityId} onChange={(v) => setAcctForm((f) => ({ ...f, glAccountIdentityId: v }))} options={glOptions} ariaLabelledBy="acct-gl-label" testId="acct-gl" />
                  </div>
                  <input className={fieldClass} placeholder="نام بانک" value={acctForm.bankName} onChange={(e) => setAcctForm((f) => ({ ...f, bankName: e.target.value }))} data-testid="acct-bank" />
                  <input className={fieldClass} placeholder="شعبه" value={acctForm.branch} onChange={(e) => setAcctForm((f) => ({ ...f, branch: e.target.value }))} data-testid="acct-branch" />
                  <input className={fieldClass} placeholder="شماره حساب" value={acctForm.accountNumber} onChange={(e) => setAcctForm((f) => ({ ...f, accountNumber: e.target.value }))} data-testid="acct-number" />
                </div>
                {formError && <p className="text-sm text-destructive" data-testid="account-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !acctForm.name || !acctForm.glAccountIdentityId} data-testid="create-account"
                  onClick={() => run(() => api.createTreasuryAccount(bookId!, {
                    kind: acctForm.kind, name: acctForm.name, currency: acctForm.currency,
                    glAccountIdentityId: acctForm.glAccountIdentityId,
                    bankName: acctForm.bankName || undefined, branch: acctForm.branch || undefined,
                    accountNumber: acctForm.accountNumber || undefined,
                  }), 'حساب ایجاد شد')}>
                  {busy ? 'در حال ثبت…' : 'ایجاد حساب'}
                </button>
              </div>
            )}
            {accounts.length === 0 ? (
              <FinancialEmptyState testId="accounts-empty" message="حساب بانکی یا صندوقی تعریف نشده است." />
            ) : (
              <DataTable testId="accounts-table" rowKey={(r) => r.id} rows={accounts} columns={[
                { title: 'نام', render: (r) => r.name },
                { title: 'نوع', render: (r) => (r.kind === 'BANK' ? 'بانک' : 'صندوق') },
                { title: 'بانک/شعبه', render: (r) => [r.bankName, r.branch].filter(Boolean).join(' — ') || '—' },
                { title: 'ارز', render: (r) => r.currency },
                { title: 'مانده دفتر کل', render: (r) => moneyLabel(r.glBalance) },
                { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
                {
                  title: '',
                  render: (r) => canAccount && (
                    <button className={secondaryButtonClass} data-testid={`acct-toggle-${r.id}`}
                      onClick={() => run(() => api.setTreasuryAccountStatus(bookId!, r.id, r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE'), 'وضعیت تغییر کرد')}>
                      {r.status === 'ACTIVE' ? 'غیرفعال' : 'فعال'}
                    </button>
                  ),
                },
              ]} />
            )}
          </FinancialCard>
        )}

        {/* ------------------------------------------------ payments / receipts */}
        {tab === 'payments' && (
          <FinancialCard testId="treasury-payments">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">پرداخت‌ها</h2>
              {canPayManage && <button className={primaryButtonClass} data-testid="new-payment-open" onClick={() => setOpenForm(openForm === 'payment' ? null : 'payment')}>{openForm === 'payment' ? 'بستن فرم' : 'پرداخت جدید'}</button>}
            </div>
            {openForm === 'payment' && moneyFormBlock('payment')}
            {moneyTable(payments, 'payment')}
          </FinancialCard>
        )}
        {tab === 'receipts' && (
          <FinancialCard testId="treasury-receipts">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">دریافت‌ها</h2>
              {canRecManage && <button className={primaryButtonClass} data-testid="new-receipt-open" onClick={() => setOpenForm(openForm === 'receipt' ? null : 'receipt')}>{openForm === 'receipt' ? 'بستن فرم' : 'دریافت جدید'}</button>}
            </div>
            {openForm === 'receipt' && moneyFormBlock('receipt')}
            {moneyTable(receipts, 'receipt')}
          </FinancialCard>
        )}

        {/* ------------------------------------------------ transfers */}
        {tab === 'transfers' && (
          <FinancialCard testId="treasury-transfers">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">انتقال وجه داخلی</h2>
              {canTransfer && <button className={primaryButtonClass} data-testid="new-transfer-open" onClick={() => setOpenForm(openForm === 'transfer' ? null : 'transfer')}>{openForm === 'transfer' ? 'بستن فرم' : 'انتقال جدید'}</button>}
            </div>
            {openForm === 'transfer' && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="transfer-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span id="tr-src-label" className="mb-1 block text-sm">حساب مبدأ</span>
                    <CoreSelect value={transferForm.sourceAccountId} onChange={(v) => setTransferForm((f) => ({ ...f, sourceAccountId: v }))} options={acctOptions} ariaLabelledBy="tr-src-label" testId="tr-source" />
                  </div>
                  <div>
                    <span id="tr-dst-label" className="mb-1 block text-sm">حساب مقصد</span>
                    <CoreSelect value={transferForm.destinationAccountId} onChange={(v) => setTransferForm((f) => ({ ...f, destinationAccountId: v }))} options={acctOptions} ariaLabelledBy="tr-dst-label" testId="tr-destination" />
                  </div>
                  <input type="date" className={fieldClass} value={transferForm.businessDate} onChange={(e) => setTransferForm((f) => ({ ...f, businessDate: e.target.value }))} data-testid="tr-date" />
                  <input className={fieldClass} placeholder="مبلغ" inputMode="decimal" value={transferForm.amount} onChange={(e) => setTransferForm((f) => ({ ...f, amount: e.target.value }))} data-testid="tr-amount" />
                  <input className={fieldClass} placeholder="کارمزد (اختیاری)" inputMode="decimal" value={transferForm.feeAmount} onChange={(e) => setTransferForm((f) => ({ ...f, feeAmount: e.target.value }))} data-testid="tr-fee" />
                  <div>
                    <span id="tr-feeacct-label" className="mb-1 block text-sm">حساب کارمزد</span>
                    <CoreSelect value={transferForm.feeAccountIdentityId} onChange={(v) => setTransferForm((f) => ({ ...f, feeAccountIdentityId: v }))} options={glOptions} ariaLabelledBy="tr-feeacct-label" testId="tr-fee-account" />
                  </div>
                  <input className={fieldClass} placeholder="شماره پیگیری" value={transferForm.reference} onChange={(e) => setTransferForm((f) => ({ ...f, reference: e.target.value }))} data-testid="tr-reference" />
                </div>
                {formError && <p className="text-sm text-destructive" data-testid="transfer-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !transferForm.sourceAccountId || !transferForm.destinationAccountId || !transferForm.amount || !transferForm.businessDate} data-testid="create-transfer"
                  onClick={() => run(() => api.createTreasuryTransfer(bookId!, {
                    sourceAccountId: transferForm.sourceAccountId, destinationAccountId: transferForm.destinationAccountId,
                    amount: transferForm.amount, businessDate: transferForm.businessDate,
                    reference: transferForm.reference || undefined,
                    feeAmount: transferForm.feeAmount || undefined, feeAccountIdentityId: transferForm.feeAccountIdentityId || undefined,
                  }), 'انتقال ایجاد شد')}>
                  {busy ? 'در حال ثبت…' : 'ایجاد انتقال'}
                </button>
              </div>
            )}
            {transfers.length === 0 ? (
              <FinancialEmptyState testId="transfers-empty" message="انتقالی ثبت نشده است." />
            ) : (
              <DataTable testId="transfers-table" rowKey={(r) => r.id} rows={transfers} columns={[
                { title: 'مبدأ', render: (r) => accountName(r.sourceAccountId) },
                { title: 'مقصد', render: (r) => accountName(r.destinationAccountId) },
                { title: 'مبلغ', render: (r) => moneyLabel(r.amount) },
                { title: 'کارمزد', render: (r) => moneyLabel(r.feeAmount) },
                { title: 'تاریخ', render: (r) => dateLabel(r.businessDate) },
                { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
                {
                  title: '',
                  render: (r) => (
                    <div className="flex gap-1">
                      {r.status === 'DRAFT' && canTransfer && <button className={secondaryButtonClass} data-testid={`tr-submit-${r.id}`} onClick={() => run(() => api.actTreasuryTransfer(bookId!, r.id, 'submit'), 'ارسال شد')}>ارسال</button>}
                      {r.status === 'SUBMITTED' && canTransferApprove && <button className={secondaryButtonClass} data-testid={`tr-approve-${r.id}`} onClick={() => run(() => api.actTreasuryTransfer(bookId!, r.id, 'approve'), 'تأیید شد')}>تأیید</button>}
                      {r.status === 'APPROVED' && canTransferExecute && <button className={primaryButtonClass} data-testid={`tr-execute-${r.id}`} onClick={() => run(() => api.actTreasuryTransfer(bookId!, r.id, 'execute'), 'اجرا شد')}>اجرا</button>}
                      {r.status === 'EXECUTED' && canTransfer && <button className={secondaryButtonClass} data-testid={`tr-reverse-${r.id}`}
                        onClick={() => run(() => api.createTreasuryTransfer(bookId!, {
                          sourceAccountId: r.destinationAccountId, destinationAccountId: r.sourceAccountId,
                          amount: r.amount, businessDate: r.businessDate.slice(0, 10), reference: `REVERSAL-OF:${r.id}`,
                        }), 'انتقال برگشتی پیش‌نویس شد — پس از تأیید اجرا می‌شود')}>برگشت</button>}
                    </div>
                  ),
                },
              ]} />
            )}
          </FinancialCard>
        )}

        {/* ------------------------------------------------ checks */}
        {tab === 'checks' && (
          <FinancialCard testId="treasury-checks">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">دفتر چک</h2>
              {canCheck && <button className={primaryButtonClass} data-testid="new-check-open" onClick={() => setOpenForm(openForm === 'check' ? null : 'check')}>{openForm === 'check' ? 'بستن فرم' : 'ثبت چک'}</button>}
            </div>
            {openForm === 'check' && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="check-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span id="chk-dir-label" className="mb-1 block text-sm">جهت</span>
                    <CoreSelect value={checkForm.direction} onChange={(v) => setCheckForm((f) => ({ ...f, direction: v as 'ISSUED' }))} options={[{ value: 'ISSUED', label: 'صادره' }, { value: 'RECEIVED', label: 'دریافتی' }]} ariaLabelledBy="chk-dir-label" testId="chk-direction" />
                  </div>
                  <div>
                    <span id="chk-acct-label" className="mb-1 block text-sm">حساب خزانه</span>
                    <CoreSelect value={checkForm.treasuryAccountId} onChange={(v) => setCheckForm((f) => ({ ...f, treasuryAccountId: v }))} options={acctOptions} ariaLabelledBy="chk-acct-label" testId="chk-account" />
                  </div>
                  <input className={fieldClass} placeholder="شماره چک" value={checkForm.number} onChange={(e) => setCheckForm((f) => ({ ...f, number: e.target.value }))} data-testid="chk-number" />
                  <input className={fieldClass} placeholder="ذی‌نفع" value={checkForm.beneficiary} onChange={(e) => setCheckForm((f) => ({ ...f, beneficiary: e.target.value }))} data-testid="chk-beneficiary" />
                  <input className={fieldClass} placeholder="مبلغ" inputMode="decimal" value={checkForm.amount} onChange={(e) => setCheckForm((f) => ({ ...f, amount: e.target.value }))} data-testid="chk-amount" />
                  <input type="date" className={fieldClass} value={checkForm.issueDate} onChange={(e) => setCheckForm((f) => ({ ...f, issueDate: e.target.value }))} data-testid="chk-issue-date" />
                  <input type="date" className={fieldClass} value={checkForm.dueDate} onChange={(e) => setCheckForm((f) => ({ ...f, dueDate: e.target.value }))} placeholder="سررسید" data-testid="chk-due-date" />
                </div>
                {formError && <p className="text-sm text-destructive" data-testid="check-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !checkForm.treasuryAccountId || !checkForm.number || !checkForm.beneficiary || !checkForm.amount || !checkForm.issueDate} data-testid="create-check"
                  onClick={() => run(() => api.registerTreasuryCheck(bookId!, {
                    treasuryAccountId: checkForm.treasuryAccountId, direction: checkForm.direction,
                    number: checkForm.number, beneficiary: checkForm.beneficiary, amount: checkForm.amount,
                    currency: checkForm.currency, issueDate: checkForm.issueDate, dueDate: checkForm.dueDate || undefined,
                  }), 'چک ثبت شد')}>
                  {busy ? 'در حال ثبت…' : 'ثبت چک'}
                </button>
              </div>
            )}
            {checks.length === 0 ? (
              <FinancialEmptyState testId="checks-empty" message="چکی ثبت نشده است." />
            ) : (
              <DataTable testId="checks-table" rowKey={(r) => r.id} rows={checks} columns={[
                { title: 'شماره', render: (r) => r.number },
                { title: 'جهت', render: (r) => CHECK_DIRECTION_LABELS[r.direction] ?? r.direction },
                { title: 'ذی‌نفع', render: (r) => r.beneficiary },
                { title: 'مبلغ', render: (r) => moneyLabel(r.amount) },
                { title: 'صدور', render: (r) => dateLabel(r.issueDate) },
                { title: 'سررسید', render: (r) => dateLabel(r.dueDate) },
                { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
                {
                  title: '',
                  render: (r) => canCheck && (
                    <div className="flex gap-1">
                      {r.status === 'ISSUED' && <button className={secondaryButtonClass} data-testid={`chk-deliver-${r.id}`} onClick={() => run(() => api.transitionTreasuryCheck(bookId!, r.id, { toStatus: 'DELIVERED' }), 'تحویل ثبت شد')}>تحویل</button>}
                      {['ISSUED', 'DELIVERED'].includes(r.status) && <button className={secondaryButtonClass} data-testid={`chk-deposit-${r.id}`} onClick={() => run(() => api.transitionTreasuryCheck(bookId!, r.id, { toStatus: 'DEPOSITED' }), 'واریز ثبت شد')}>واریز</button>}
                      {r.status === 'DEPOSITED' && <button className={primaryButtonClass} data-testid={`chk-clear-${r.id}`} onClick={() => run(() => api.transitionTreasuryCheck(bookId!, r.id, { toStatus: 'CLEARED' }), 'پاس شد')}>پاس</button>}
                      {['DELIVERED', 'DEPOSITED'].includes(r.status) && <button className={secondaryButtonClass} data-testid={`chk-return-${r.id}`} onClick={() => run(() => api.transitionTreasuryCheck(bookId!, r.id, { toStatus: 'RETURNED' }), 'برگشت ثبت شد')}>برگشت</button>}
                    </div>
                  ),
                },
              ]} />
            )}
          </FinancialCard>
        )}

        {/* ------------------------------------------------ statements */}
        {tab === 'statements' && (
          <FinancialCard testId="treasury-statements">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">صورت‌حساب‌های بانکی</h2>
              {canImport && <button className={primaryButtonClass} data-testid="new-statement-open" onClick={() => setOpenForm(openForm === 'statement' ? null : 'statement')}>{openForm === 'statement' ? 'بستن فرم' : 'دریافت صورت‌حساب'}</button>}
            </div>
            {openForm === 'statement' && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="statement-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span id="st-acct-label" className="mb-1 block text-sm">حساب بانکی</span>
                    <CoreSelect value={importForm.treasuryAccountId} onChange={(v) => setImportForm((f) => ({ ...f, treasuryAccountId: v }))} options={acctOptions} ariaLabelledBy="st-acct-label" testId="st-account" />
                  </div>
                  <input type="date" className={fieldClass} value={importForm.periodStart} onChange={(e) => setImportForm((f) => ({ ...f, periodStart: e.target.value }))} data-testid="st-start" />
                  <input type="date" className={fieldClass} value={importForm.periodEnd} onChange={(e) => setImportForm((f) => ({ ...f, periodEnd: e.target.value }))} data-testid="st-end" />
                  <input className={fieldClass} placeholder="مانده اولیه" inputMode="decimal" value={importForm.openingBalance} onChange={(e) => setImportForm((f) => ({ ...f, openingBalance: e.target.value }))} data-testid="st-opening" />
                  <input className={fieldClass} placeholder="مانده نهایی" inputMode="decimal" value={importForm.closingBalance} onChange={(e) => setImportForm((f) => ({ ...f, closingBalance: e.target.value }))} data-testid="st-closing" />
                  <input className={fieldClass} placeholder="نام فایل" value={importForm.fileName} onChange={(e) => setImportForm((f) => ({ ...f, fileName: e.target.value }))} data-testid="st-filename" />
                </div>
                <p className="text-xs text-muted-foreground">هر خط: تاریخ، مبلغ، جهت (DEBIT/CREDIT)، پیگیری، شرح، کلید تکرار — جداشده با ویرگول</p>
                <textarea className={`${fieldClass} h-28 py-2 font-mono`} dir="ltr" placeholder={'2026-01-20,1000,CREDIT,ref-1,واریز,dup-1\n2026-01-21,250,DEBIT,ref-2,کارمزد,dup-2'} value={importForm.csv} onChange={(e) => setImportForm((f) => ({ ...f, csv: e.target.value }))} data-testid="st-csv" />
                {formError && <p className="text-sm text-destructive" data-testid="statement-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !importForm.treasuryAccountId || !importForm.periodStart || !importForm.periodEnd || !importForm.csv.trim()} data-testid="import-statement"
                  onClick={() => run(() => {
                    const rows = importForm.csv.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
                      const [transactionDate, amount, direction, reference, description, dedupKey] = l.split(',').map((s) => s.trim());
                      return { transactionDate, amount, direction: direction as 'DEBIT' | 'CREDIT', reference, description, dedupKey };
                    });
                    return api.importStatement(bookId!, {
                      treasuryAccountId: importForm.treasuryAccountId, periodStart: importForm.periodStart,
                      periodEnd: importForm.periodEnd, openingBalance: importForm.openingBalance,
                      closingBalance: importForm.closingBalance, formatVersion: 'csv-v1',
                      fileName: importForm.fileName || undefined, rows,
                    });
                  }, 'صورت‌حساب دریافت شد')}>
                  {busy ? 'در حال دریافت…' : 'دریافت صورت‌حساب'}
                </button>
              </div>
            )}
            {statements.length === 0 ? (
              <FinancialEmptyState testId="statements-empty" message="صورت‌حسابی دریافت نشده است." />
            ) : (
              <DataTable testId="statements-table" rowKey={(r) => r.id} rows={statements} columns={[
                { title: 'حساب', render: (r) => accountName(r.treasuryAccountId) },
                { title: 'دوره', render: (r) => `${dateLabel(r.periodStart)} تا ${dateLabel(r.periodEnd)}` },
                { title: 'مانده اولیه', render: (r) => moneyLabel(r.openingBalance) },
                { title: 'مانده نهایی', render: (r) => moneyLabel(r.closingBalance) },
                { title: 'نسخه قالب', render: (r) => r.formatVersion },
                { title: 'فایل', render: (r) => r.fileName ?? '—' },
                { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
              ]} />
            )}
          </FinancialCard>
        )}

        {/* ------------------------------------------------ reconciliation */}
        {tab === 'reconciliation' && (
          <FinancialCard testId="treasury-reconciliation">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">مغایرت‌گیری بانک</h2>
              {canRecon && <button className={primaryButtonClass} data-testid="new-recon-open" onClick={() => setOpenForm(openForm === 'recon' ? null : 'recon')}>{openForm === 'recon' ? 'بستن فرم' : 'مغایرت‌گیری جدید'}</button>}
            </div>
            {openForm === 'recon' && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="recon-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span id="rc-acct-label" className="mb-1 block text-sm">حساب بانکی</span>
                    <CoreSelect value={reconForm.treasuryAccountId} onChange={(v) => setReconForm((f) => ({ ...f, treasuryAccountId: v }))} options={acctOptions} ariaLabelledBy="rc-acct-label" testId="rc-account" />
                  </div>
                  <div>
                    <span id="rc-st-label" className="mb-1 block text-sm">صورت‌حساب</span>
                    <CoreSelect value={reconForm.statementId} onChange={(v) => setReconForm((f) => ({ ...f, statementId: v }))}
                      options={[{ value: '', label: 'انتخاب کنید…' }, ...statements.map((s) => ({ value: s.id, label: `${dateLabel(s.periodStart)} تا ${dateLabel(s.periodEnd)}` }))]}
                      ariaLabelledBy="rc-st-label" testId="rc-statement" />
                  </div>
                </div>
                {formError && <p className="text-sm text-destructive" data-testid="recon-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !reconForm.treasuryAccountId || !reconForm.statementId} data-testid="create-recon"
                  onClick={() => run(() => api.createReconciliation(bookId!, reconForm), 'مغایرت‌گیری ایجاد شد')}>
                  {busy ? 'در حال ثبت…' : 'ایجاد'}
                </button>
              </div>
            )}
            {recons.length === 0 ? (
              <FinancialEmptyState testId="recons-empty" message="مغایرت‌گیری‌ای ثبت نشده است." />
            ) : (
              <DataTable testId="recons-table" rowKey={(r) => r.id} rows={recons} columns={[
                { title: 'حساب', render: (r) => accountName(r.treasuryAccountId) },
                { title: 'مانده صورت‌حساب', render: (r) => moneyLabel(r.statementClosingBalance) },
                { title: 'مانده دفتر کل', render: (r) => moneyLabel(r.glBalance) },
                { title: 'اختلاف', render: (r) => moneyLabel(r.difference) },
                { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
                {
                  title: '',
                  render: (r) => (
                    <div className="flex gap-1">
                      {['OPEN', 'IN_PROGRESS'].includes(r.status) && canRecon && (
                        <button className={secondaryButtonClass} data-testid={`rc-open-${r.id}`}
                          onClick={() => { setBusy(true); api.fetchStatement(bookId!, r.statementId).then((s) => { setReconDetail({ recon: r, lines: s.lines }); }).catch(setError).finally(() => setBusy(false)); }}>
                          خطوط
                        </button>
                      )}
                      {['OPEN', 'IN_PROGRESS'].includes(r.status) && canRecon && <button className={secondaryButtonClass} data-testid={`rc-automatch-${r.id}`} onClick={() => run(() => api.autoMatchReconciliation(bookId!, r.id), 'تطبیق خودکار انجام شد')}>تطبیق خودکار</button>}
                      {r.status === 'IN_PROGRESS' && canRecon && <button className={secondaryButtonClass} data-testid={`rc-submit-${r.id}`} onClick={() => run(() => api.submitReconciliation(bookId!, r.id), 'ارسال شد')}>ارسال</button>}
                      {r.status === 'SUBMITTED' && canReconApprove && <button className={primaryButtonClass} data-testid={`rc-approve-${r.id}`} onClick={() => run(() => api.approveReconciliation(bookId!, r.id), 'تأیید شد')}>تأیید نهایی</button>}
                    </div>
                  ),
                },
              ]} />
            )}
            {reconDetail && (
              <div className="mt-4 rounded-xl border border-border p-4" data-testid="recon-lines">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold">خطوط صورت‌حساب</h3>
                  <button className={secondaryButtonClass} onClick={() => setReconDetail(null)} data-testid="recon-lines-close">بستن</button>
                </div>
                {reconDetail.lines.length === 0 ? (
                  <FinancialEmptyState testId="recon-lines-empty" message="خطی برای این صورت‌حساب ثبت نشده است." />
                ) : (
                  <DataTable testId="recon-lines-table" rowKey={(r) => r.id} rows={reconDetail.lines} columns={[
                    { title: 'ردیف', render: (r) => String(r.rowNo) },
                    { title: 'تاریخ', render: (r) => dateLabel(r.transactionDate) },
                    { title: 'مبلغ', render: (r) => moneyLabel(r.amount) },
                    { title: 'جهت', render: (r) => (r.direction === 'CREDIT' ? 'بستانکار' : 'بدهکار') },
                    { title: 'پیگیری', render: (r) => r.reference ?? '—' },
                    { title: 'وضعیت', render: (r) => STATEMENT_LINE_STATE_LABELS[r.state] ?? r.state },
                    { title: 'طبقه‌بندی', render: (r) => (r.classification ? STATEMENT_CLASSIFICATION_LABELS[r.classification] ?? r.classification : '—') },
                    {
                      title: '',
                      render: (r) => canRecon && r.state === 'UNMATCHED' && reconDetail.recon.status !== 'APPROVED' && (
                        <button className={secondaryButtonClass} data-testid={`rc-classify-${r.id}`}
                          onClick={() => setClassifyForm({ lineId: r.id, classification: 'TIMING', reason: '', contraAccountIdentityId: '' })}>
                          طبقه‌بندی
                        </button>
                      ),
                    },
                  ]} />
                )}
                {classifyForm && (
                  <div className="mt-3 space-y-3 rounded-xl border border-border p-3" data-testid="classify-form">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      <div>
                        <span id="cl-kind-label" className="mb-1 block text-sm">نوع</span>
                        <CoreSelect value={classifyForm.classification} onChange={(v) => setClassifyForm((f) => f && { ...f, classification: v })} options={Object.entries(STATEMENT_CLASSIFICATION_LABELS).map(([v, l]) => ({ value: v, label: l }))} ariaLabelledBy="cl-kind-label" testId="cl-kind" />
                      </div>
                      <input className={fieldClass} placeholder="دلیل" value={classifyForm.reason} onChange={(e) => setClassifyForm((f) => f && { ...f, reason: e.target.value })} data-testid="cl-reason" />
                      <div>
                        <span id="cl-contra-label" className="mb-1 block text-sm">حساب مقابل</span>
                        <CoreSelect value={classifyForm.contraAccountIdentityId} onChange={(v) => setClassifyForm((f) => f && { ...f, contraAccountIdentityId: v })} options={glOptions} ariaLabelledBy="cl-contra-label" testId="cl-contra" />
                      </div>
                    </div>
                    {formError && <p className="text-sm text-destructive">{formError}</p>}
                    <button className={primaryButtonClass} disabled={busy || !classifyForm.reason} data-testid="cl-submit"
                      onClick={() => run(() => api.classifyLine(bookId!, reconDetail.recon.id, {
                        lineId: classifyForm.lineId, classification: classifyForm.classification as 'TIMING',
                        reason: classifyForm.reason, contraAccountIdentityId: classifyForm.contraAccountIdentityId || undefined,
                      }).then(() => setClassifyForm(null)), 'طبقه‌بندی شد')}>
                      ثبت طبقه‌بندی
                    </button>
                  </div>
                )}
              </div>
            )}
          </FinancialCard>
        )}

        {/* ------------------------------------------------ petty cash */}
        {tab === 'petty' && (
          <FinancialCard testId="treasury-petty">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">تنخواه‌گردانی</h2>
              {canPetty && (
                <div className="flex gap-2">
                  <button className={secondaryButtonClass} data-testid="new-fund-open" onClick={() => setOpenForm(openForm === 'fund' ? null : 'fund')}>صندوق تنخواه</button>
                  <button className={primaryButtonClass} data-testid="new-voucher-open" onClick={() => setOpenForm(openForm === 'voucher' ? null : 'voucher')}>سند جدید</button>
                </div>
              )}
            </div>
            {openForm === 'fund' && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="fund-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <input className={fieldClass} placeholder="نام صندوق" value={fundForm.name} onChange={(e) => setFundForm((f) => ({ ...f, name: e.target.value }))} data-testid="fund-name" />
                  <div>
                    <span id="fund-acct-label" className="mb-1 block text-sm">حساب خزانه</span>
                    <CoreSelect value={fundForm.treasuryAccountId} onChange={(v) => setFundForm((f) => ({ ...f, treasuryAccountId: v }))} options={acctOptions} ariaLabelledBy="fund-acct-label" testId="fund-account" />
                  </div>
                  <input className={fieldClass} placeholder="میزان تنخواه" inputMode="decimal" value={fundForm.floatAmount} onChange={(e) => setFundForm((f) => ({ ...f, floatAmount: e.target.value }))} data-testid="fund-float" />
                </div>
                {formError && <p className="text-sm text-destructive" data-testid="fund-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !fundForm.name || !fundForm.treasuryAccountId || !fundForm.floatAmount} data-testid="create-fund"
                  onClick={() => run(() => api.createPettyFund(bookId!, { name: fundForm.name, custodianUserId: myUserId, treasuryAccountId: fundForm.treasuryAccountId, floatAmount: fundForm.floatAmount }), 'صندوق ایجاد شد')}>
                  {busy ? 'در حال ثبت…' : 'ایجاد صندوق'}
                </button>
              </div>
            )}
            {openForm === 'voucher' && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="voucher-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span id="vo-fund-label" className="mb-1 block text-sm">صندوق</span>
                    <CoreSelect value={voucherForm.fundId} onChange={(v) => setVoucherForm((f) => ({ ...f, fundId: v }))} options={[{ value: '', label: 'انتخاب کنید…' }, ...funds.map((f) => ({ value: f.id, label: f.name }))]} ariaLabelledBy="vo-fund-label" testId="vo-fund" />
                  </div>
                  <div>
                    <span id="vo-kind-label" className="mb-1 block text-sm">نوع</span>
                    <CoreSelect value={voucherForm.kind} onChange={(v) => setVoucherForm((f) => ({ ...f, kind: v as 'EXPENSE' }))} options={Object.entries(PETTY_KIND_LABELS).map(([v, l]) => ({ value: v, label: l }))} ariaLabelledBy="vo-kind-label" testId="vo-kind" />
                  </div>
                  <input className={fieldClass} placeholder="شرح" value={voucherForm.description} onChange={(e) => setVoucherForm((f) => ({ ...f, description: e.target.value }))} data-testid="vo-description" />
                  <input className={fieldClass} placeholder="مبلغ" inputMode="decimal" value={voucherForm.amount} onChange={(e) => setVoucherForm((f) => ({ ...f, amount: e.target.value }))} data-testid="vo-amount" />
                  <input type="date" className={fieldClass} value={voucherForm.businessDate} onChange={(e) => setVoucherForm((f) => ({ ...f, businessDate: e.target.value }))} data-testid="vo-date" />
                  <div>
                    <span id="vo-acct-label" className="mb-1 block text-sm">حساب هزینه</span>
                    <CoreSelect value={voucherForm.accountIdentityId} onChange={(v) => setVoucherForm((f) => ({ ...f, accountIdentityId: v }))} options={glOptions} ariaLabelledBy="vo-acct-label" testId="vo-account" />
                  </div>
                </div>
                {formError && <p className="text-sm text-destructive" data-testid="voucher-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !voucherForm.fundId || !voucherForm.description || !voucherForm.amount || !voucherForm.businessDate} data-testid="create-voucher"
                  onClick={() => run(() => api.createPettyVoucher(bookId!, {
                    fundId: voucherForm.fundId, kind: voucherForm.kind, description: voucherForm.description,
                    amount: voucherForm.amount, businessDate: voucherForm.businessDate,
                    accountIdentityId: voucherForm.accountIdentityId || undefined,
                  }), 'سند ایجاد شد')}>
                  {busy ? 'در حال ثبت…' : 'ایجاد سند'}
                </button>
              </div>
            )}
            {funds.length === 0 ? (
              <FinancialEmptyState testId="funds-empty" message="صندوق تنخواهی تعریف نشده است." />
            ) : (
              <DataTable testId="funds-table" rowKey={(r) => r.id} rows={funds} columns={[
                { title: 'نام', render: (r) => r.name },
                { title: 'حساب', render: (r) => accountName(r.treasuryAccountId) },
                { title: 'میزان تنخواه', render: (r) => moneyLabel(r.floatAmount) },
                { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
              ]} />
            )}
            <h3 className="mb-2 mt-5 text-sm font-semibold">اسناد تنخواه</h3>
            {vouchers.length === 0 ? (
              <FinancialEmptyState testId="vouchers-empty" message="سندی ثبت نشده است." />
            ) : (
              <DataTable testId="vouchers-table" rowKey={(r) => r.id} rows={vouchers} columns={[
                { title: 'شرح', render: (r) => r.description },
                { title: 'نوع', render: (r) => PETTY_KIND_LABELS[r.kind] ?? r.kind },
                { title: 'مبلغ', render: (r) => moneyLabel(r.amount) },
                { title: 'تاریخ', render: (r) => dateLabel(r.businessDate) },
                { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
                {
                  title: '',
                  render: (r) => (
                    <div className="flex gap-1">
                      {r.status === 'DRAFT' && canPetty && <button className={secondaryButtonClass} data-testid={`vo-submit-${r.id}`} onClick={() => run(() => api.actPettyVoucher(bookId!, r.id, 'submit'), 'ارسال شد')}>ارسال</button>}
                      {r.status === 'SUBMITTED' && canPettyApprove && <button className={secondaryButtonClass} data-testid={`vo-approve-${r.id}`} onClick={() => run(() => api.actPettyVoucher(bookId!, r.id, 'approve'), 'تأیید شد')}>تأیید</button>}
                      {r.status === 'APPROVED' && canPetty && <button className={primaryButtonClass} data-testid={`vo-post-${r.id}`} onClick={() => run(() => api.actPettyVoucher(bookId!, r.id, 'post'), 'ثبت شد')}>ثبت</button>}
                    </div>
                  ),
                },
              ]} />
            )}
          </FinancialCard>
        )}

        {/* ------------------------------------------------ cash position */}
        {tab === 'position' && (
          <FinancialCard testId="treasury-position">
            <h2 className="mb-3 text-base font-semibold">موقعیت نقد</h2>
            {!canReport ? (
              <FinancialEmptyState testId="position-forbidden" message="مجوز مشاهدهٔ گزارش خزانه را ندارید." />
            ) : accounts.length === 0 ? (
              <FinancialEmptyState testId="position-empty" message="حسابی برای نمایش موقعیت نقد تعریف نشده است." />
            ) : (
              <DataTable testId="position-table" rowKey={(r) => r.id} rows={accounts.filter((a) => a.status === 'ACTIVE')} columns={[
                { title: 'حساب', render: (r) => r.name },
                { title: 'نوع', render: (r) => (r.kind === 'BANK' ? 'بانک' : 'صندوق') },
                { title: 'ارز', render: (r) => r.currency },
                { title: 'مانده دفتر کل', render: (r) => moneyLabel(r.glBalance) },
                { title: 'سقف بدهی', render: (r) => moneyLabel(r.overdraftLimit) },
              ]} />
            )}
            {canReport && payments.filter((p) => ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(p.status)).length > 0 && (
              <>
                <h3 className="mb-2 mt-5 text-sm font-semibold">پرداخت‌های در انتظار</h3>
                <DataTable testId="position-pending" rowKey={(r) => r.id}
                  rows={payments.filter((p) => ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(p.status))}
                  columns={[
                    { title: 'حساب', render: (r) => accountName(r.treasuryAccountId) },
                    { title: 'مبلغ', render: (r) => moneyLabel(r.amount) },
                    { title: 'تاریخ', render: (r) => dateLabel(r.businessDate) },
                    { title: 'وضعیت', render: (r) => <StatusPill status={r.status} /> },
                  ]} />
              </>
            )}
          </FinancialCard>
        )}
      </AccountingGate>
    </div>
  );
}
