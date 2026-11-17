'use client';

/**
 * PHASE 7A — TAX ENGINE Persian surface (`FL-032`).
 *
 * Every control calls the real backend (`tax-api.ts`); the server remains the
 * guard — permission flags here only decide which buttons render. Lifecycle:
 * DRAFT → VALIDATED → APPROVED → PUBLISHED with four-eyes inside the service.
 * Rates are decimal fractions (0.10 = 10%) and money stays a string.
 */
import { useEffect, useState } from 'react';
import {
  AccountingGate,
  ActionBar,
  BookPicker,
  DataTable,
  FinancialCard,
  FinancialPageHeading,
  FinancialEmptyState,
  Notice,
  accountingErrorMessage,
  dangerButtonClass,
  fieldClass,
  primaryButtonClass,
  secondaryButtonClass,
  useAccountingBooks,
  useAccounts,
  useNotice,
  usePermissions,
} from './accounting-ui';
import { FinancialBadge } from '@/components/financial/financial-ui';
import { CoreSelect } from '@/components/core/CoreSelect';
import {
  createTaxPolicy,
  fetchTaxPolicies,
  fetchTaxReport,
  validateTaxPolicy,
  approveTaxPolicy,
  publishTaxPolicy,
  archiveTaxPolicy,
  type TaxPolicyWire,
  type TaxReportWire,
  type TaxCodeKind,
  type TaxCodeSide,
} from '@/lib/tax-api';
import {
  TAX_KIND_LABELS,
  TAX_SIDE_LABELS,
  dateLabel,
  moneyLabel,
  taxStatusLabel,
  taxStatusTone,
} from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';

const KINDS: TaxCodeKind[] = ['STANDARD', 'REDUCED', 'ZERO_RATED', 'EXEMPT', 'OUTSIDE_SCOPE', 'WITHHOLDING'];
const SIDES: TaxCodeSide[] = ['INPUT', 'OUTPUT', 'BOTH'];

const emptyCode = () => ({
  code: '',
  title: '',
  side: 'BOTH' as TaxCodeSide,
  kind: 'STANDARD' as TaxCodeKind,
  rate: '',
  recoverable: true,
  accountIdentityId: '',
  withholdingAccountId: '',
  reportingClass: 'INPUT_TAX',
});

export default function TaxView() {
  const booksState = useAccountingBooks();
  const { books, bookId, setBookId } = booksState;
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();

  const canRead = can('financial.tax.read');
  const canManage = can('financial.tax.manage');
  const canApprove = can('financial.tax.approve');
  const canReport = can('financial.tax.report');

  const [tab, setTab] = useState<'policies' | 'report'>('policies');
  const [policies, setPolicies] = useState<TaxPolicyWire[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);

  const [showForm, setShowForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');
  const [codes, setCodes] = useState([emptyCode()]);

  const [repFrom, setRepFrom] = useState('');
  const [repTo, setRepTo] = useState('');
  const [report, setReport] = useState<TaxReportWire | null>(null);
  const [repError, setRepError] = useState<string | null>(null);

  useEffect(() => {
    if (!bookId || !canRead) return;
    fetchTaxPolicies(bookId).then((r) => setPolicies(r.policies)).catch(setError);
  }, [bookId, canRead, refreshKey]);

  const accountOptions = [
    { value: '', label: 'بدون حساب' },
    ...accounts.map((a) => ({ value: a.accountIdentityId, label: `${a.code} — ${a.title}` })),
  ];

  const create = async () => {
    if (!bookId || busy) return;
    setBusy(true);
    setFormError(null);
    try {
      await createTaxPolicy(bookId, {
        effectiveFrom,
        effectiveTo: effectiveTo || undefined,
        jurisdiction: jurisdiction || undefined,
        codes: codes.map((c) => ({
          ...c,
          title: c.title || undefined,
          accountIdentityId: c.accountIdentityId || undefined,
          withholdingAccountId: c.withholdingAccountId || undefined,
        })),
      });
      setNotice('نسخه سیاست مالیاتی ایجاد شد');
      setShowForm(false);
      setCodes([emptyCode()]);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      setFormError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, done: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNotice(done);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const runReport = async () => {
    if (!bookId || !repFrom || !repTo || busy) return;
    setBusy(true);
    setRepError(null);
    try {
      const r = await fetchTaxReport(bookId, repFrom, repTo);
      setReport(r.report);
    } catch (e) {
      setRepError(accountingErrorMessage(e));
      setReport(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="tax-heading"
        title="مالیات"
        description="سیاست‌های مالیاتی نسخه‌بندی‌شده، کدها و گزارش مالیات ورودی/خروجی"
        actions={<BookPicker books={books} bookId={bookId} onChange={setBookId} />}
      />
      <AccountingGate
        loading={booksState.loading}
        error={booksState.error ?? error}
        forbidden={booksState.forbidden}
        books={books}
        onRetry={booksState.retry}
      >
        <div className="mb-4 flex gap-2" role="tablist">
          <button role="tab" aria-selected={tab === 'policies'} className={tab === 'policies' ? primaryButtonClass : secondaryButtonClass} onClick={() => setTab('policies')} data-testid="tab-policies">
            سیاست‌ها
          </button>
          <button role="tab" aria-selected={tab === 'report'} className={tab === 'report' ? primaryButtonClass : secondaryButtonClass} onClick={() => setTab('report')} data-testid="tab-report">
            گزارش مالیات
          </button>
        </div>
        <Notice note={notice} />

        {tab === 'policies' && (
          <FinancialCard testId="tax-policies-card">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">نسخه‌های سیاست مالیاتی</h2>
              {canManage && (
                <button className={primaryButtonClass} onClick={() => setShowForm((v) => !v)} data-testid="new-policy-open">
                  {showForm ? 'بستن فرم' : 'نسخه جدید'}
                </button>
              )}
            </div>

            {showForm && (
              <div className="mb-4 space-y-3 rounded-xl border border-border p-4" data-testid="policy-form">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div>
                    <span className="mb-1 block text-sm">تاریخ شروع اثر</span>
                    <input type="date" className={fieldClass} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} data-testid="policy-effective-from" />
                  </div>
                  <div>
                    <span className="mb-1 block text-sm">تاریخ پایان اثر (اختیاری)</span>
                    <input type="date" className={fieldClass} value={effectiveTo} onChange={(e) => setEffectiveTo(e.target.value)} data-testid="policy-effective-to" />
                  </div>
                  <div>
                    <span className="mb-1 block text-sm">قضای حقوقی (اختیاری)</span>
                    <input className={fieldClass} value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} data-testid="policy-jurisdiction" />
                  </div>
                </div>
                {codes.map((c, i) => (
                  <div key={i} className="grid grid-cols-1 gap-2 rounded-lg border border-border/60 p-3 md:grid-cols-4" data-testid={`policy-code-${i}`}>
                    <input className={fieldClass} placeholder="کد" value={c.code} onChange={(e) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))} data-testid={`code-${i}-code`} />
                    <CoreSelect value={c.side} onChange={(v) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, side: v as TaxCodeSide } : x)))} options={SIDES.map((s) => ({ value: s, label: TAX_SIDE_LABELS[s] }))} ariaLabel={`سمت کد ${toPersianDigits(i + 1)}`} testId={`code-${i}-side`} />
                    <CoreSelect value={c.kind} onChange={(v) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, kind: v as TaxCodeKind } : x)))} options={KINDS.map((k) => ({ value: k, label: TAX_KIND_LABELS[k] }))} ariaLabel={`نوع کد ${toPersianDigits(i + 1)}`} testId={`code-${i}-kind`} />
                    <input className={fieldClass} placeholder="نرخ (کسر، مثل 0.10)" inputMode="decimal" value={c.rate} onChange={(e) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)))} data-testid={`code-${i}-rate`} />
                    <CoreSelect value={c.accountIdentityId} onChange={(v) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, accountIdentityId: v } : x)))} options={accountOptions} ariaLabel={`حساب مالیات خط ${toPersianDigits(i + 1)}`} testId={`code-${i}-account`} />
                    <CoreSelect value={c.withholdingAccountId} onChange={(v) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, withholdingAccountId: v } : x)))} options={accountOptions} ariaLabel={`حساب کسورات خط ${toPersianDigits(i + 1)}`} testId={`code-${i}-wht`} />
                    <input className={fieldClass} placeholder="طبقه گزارش" value={c.reportingClass} onChange={(e) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, reportingClass: e.target.value } : x)))} data-testid={`code-${i}-class`} />
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={c.recoverable} onChange={(e) => setCodes((cs) => cs.map((x, j) => (j === i ? { ...x, recoverable: e.target.checked } : x)))} data-testid={`code-${i}-recoverable`} />
                      قابل استرداد
                    </label>
                  </div>
                ))}
                <button className={secondaryButtonClass} onClick={() => setCodes((cs) => [...cs, emptyCode()])} data-testid="code-add">
                  + کد مالیاتی
                </button>
                {formError && <p className="text-sm text-destructive" data-testid="policy-form-error">{formError}</p>}
                <button className={primaryButtonClass} disabled={busy || !effectiveFrom || codes.some((c) => !c.code || !c.rate || !c.reportingClass)} onClick={create} data-testid="create-policy">
                  {busy ? 'در حال ثبت…' : 'ایجاد نسخه'}
                </button>
              </div>
            )}

            {policies.length === 0 ? (
              <FinancialEmptyState testId="policies-empty" message="سیاست مالیاتی برای این دفتر تعریف نشده است." />
            ) : (
              <DataTable
                testId="policies-table"
                rowKey={(p) => (p as TaxPolicyWire).id}
                rows={policies}
                columns={[
                  { title: 'نسخه', render: (p) => toPersianDigits((p as TaxPolicyWire).version) },
                  { title: 'وضعیت', render: (p) => <FinancialBadge tone={taxStatusTone((p as TaxPolicyWire).status)} testId={`policy-status-${(p as TaxPolicyWire).id}`}>{taxStatusLabel((p as TaxPolicyWire).status)}</FinancialBadge> },
                  { title: 'شروع اثر', render: (p) => dateLabel((p as TaxPolicyWire).effectiveFrom) },
                  { title: 'پایان اثر', render: (p) => dateLabel((p as TaxPolicyWire).effectiveTo) },
                  { title: 'کدها', render: (p) => toPersianDigits((p as TaxPolicyWire).codes?.length ?? 0) },
                  {
                    title: '',
                    render: (p) => {
                      const pol = p as TaxPolicyWire;
                      return (
                        <ActionBar>
                          {canManage && pol.status === 'DRAFT' && (
                            <button className={secondaryButtonClass} disabled={busy} onClick={() => act(() => validateTaxPolicy(bookId!, pol.id), 'سیاست اعتبارسنجی شد')} data-testid={`policy-validate-${pol.id}`}>اعتبارسنجی</button>
                          )}
                          {canApprove && pol.status === 'VALIDATED' && (
                            <button className={secondaryButtonClass} disabled={busy} onClick={() => act(() => approveTaxPolicy(bookId!, pol.id), 'سیاست تأیید شد')} data-testid={`policy-approve-${pol.id}`}>تأیید</button>
                          )}
                          {canManage && pol.status === 'APPROVED' && (
                            <button className={secondaryButtonClass} disabled={busy} onClick={() => act(() => publishTaxPolicy(bookId!, pol.id), 'سیاست منتشر شد')} data-testid={`policy-publish-${pol.id}`}>انتشار</button>
                          )}
                          {canManage && pol.status !== 'ARCHIVED' && (
                            <button className={dangerButtonClass} disabled={busy} onClick={() => act(() => archiveTaxPolicy(bookId!, pol.id), 'سیاست بایگانی شد')} data-testid={`policy-archive-${pol.id}`}>بایگانی</button>
                          )}
                        </ActionBar>
                      );
                    },
                  },
                ]}
              />
            )}
          </FinancialCard>
        )}

        {tab === 'report' && canReport && (
          <FinancialCard testId="tax-report-card">
            <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <span className="mb-1 block text-sm">از تاریخ</span>
                <input type="date" className={fieldClass} value={repFrom} onChange={(e) => setRepFrom(e.target.value)} data-testid="report-from" />
              </div>
              <div>
                <span className="mb-1 block text-sm">تا تاریخ</span>
                <input type="date" className={fieldClass} value={repTo} onChange={(e) => setRepTo(e.target.value)} data-testid="report-to" />
              </div>
              <div className="flex items-end">
                <button className={primaryButtonClass} disabled={busy || !repFrom || !repTo} onClick={runReport} data-testid="report-run">
                  اجرای گزارش
                </button>
              </div>
            </div>
            {repError && <p className="mb-3 text-sm text-destructive" data-testid="report-error">{repError}</p>}
            {report && (
              <div data-testid="report-result">
                <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                  {(
                    [
                      ['مالیات خرید', report.summary.inputTax],
                      ['مالیات فروش', report.summary.outputTax],
                      ['کسورات', report.summary.withholding],
                      ['موضع خالص', report.summary.netPosition],
                    ] as const
                  ).map(([label, v]) => (
                    <div key={label} className="rounded-xl border border-border p-3">
                      <div className="text-xs text-muted-foreground">{label}</div>
                      <div className="font-medium" data-testid={`summary-${label}`}>{moneyLabel(v)}</div>
                    </div>
                  ))}
                </div>
                <DataTable
                  testId="report-classes"
                  rowKey={(r) => `${(r as { side: string }).side}:${(r as { reporting_class: string }).reporting_class}`}
                  rows={[
                    ...report.input.map((r) => ({ ...r, side: 'خرید' })),
                    ...report.output.map((r) => ({ ...r, side: 'فروش' })),
                  ]}
                  columns={[
                    { title: 'سمت', render: (r) => (r as { side: string }).side },
                    { title: 'طبقه', render: (r) => (r as { reporting_class: string }).reporting_class },
                    { title: 'مأخذ', render: (r) => moneyLabel((r as { base: string }).base) },
                    { title: 'مالیات', render: (r) => moneyLabel((r as { tax: string }).tax) },
                    { title: 'تعداد', render: (r) => toPersianDigits((r as { n: number }).n) },
                  ]}
                />
              </div>
            )}
          </FinancialCard>
        )}
        {tab === 'report' && !canReport && (
          <FinancialEmptyState testId="report-forbidden" message="مجوز مشاهده گزارش مالیاتی را ندارید." />
        )}
      </AccountingGate>
    </div>
  );
}
