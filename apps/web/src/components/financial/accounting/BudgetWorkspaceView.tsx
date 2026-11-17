'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AccountingGate,
  BookPicker,
  DataTable,
  Notice,
  useAccountingBooks,
  useNotice,
  accountingErrorMessage,
} from './accounting-ui';
import { FinancialCard, FinancialEmptyState, FinancialPageHeading } from '../financial-ui';
import * as api from '@/lib/budget-api';
import { toPersianDigits } from '@/lib/digits';
import { inventoryDecimalLabel as amount } from '@/lib/inventory-valuation-format';

const tabs = {
  plans: 'برنامه‌ها و نسخه‌ها',
  policy: 'سیاست کنترل بودجه',
  commitments: 'تعهدها',
  report: 'بودجه در برابر واقعی',
  exceptions: 'استثناهای بودجه',
} as const;
type Tab = keyof typeof tabs;

const states: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  VALIDATED: 'اعتبارسنجی‌شده',
  APPROVED: 'تأییدشده',
  PUBLISHED: 'منتشرشده',
  COMMITTED: 'تعهد باز',
  CONSUMED: 'مصرف‌شده',
  PARTIALLY_CONSUMED: 'مصرف جزئی',
  RELEASED: 'آزادشده',
  REQUESTED: 'درخواست‌شده',
  REJECTED: 'ردشده',
  BLOCKED: 'مسدودشده',
};
const modes: Record<string, string> = { BLOCK: 'مسدودکننده', WARN: 'هشدار', OFF: 'غیرفعال' };
const src: Record<string, string> = { PURCHASE_ORDER: 'سفارش خرید', MANUAL: 'دستی' };

const ref = (v?: string | null) => (
  <bdi dir="ltr" className="break-all font-mono text-xs">
    {v || '—'}
  </bdi>
);
const money = (v?: string | null) => (
  <bdi dir="ltr" className="font-mono text-xs tabular-nums">
    {v ? amount(v) : '—'}
  </bdi>
);
const st = (s?: string | null) => states[s ?? ''] ?? s ?? '—';

export default function BudgetWorkspaceView() {
  const books = useAccountingBooks();
  const [tab, setTab] = useState<Tab>('plans');
  const [note] = useNotice();
  const [error, setError] = useState<string | null>(null);

  const [plans, setPlans] = useState<api.BudgetPlan[]>([]);
  const [versions, setVersions] = useState<Record<string, api.BudgetVersion[]>>({});
  const [lines, setLines] = useState<Record<string, api.BudgetLine[]>>({});
  const [policies, setPolicies] = useState<api.BudgetPolicy[]>([]);
  const [commitments, setCommitments] = useState<api.Commitment[]>([]);
  const [exceptions, setExceptions] = useState<api.BudgetException[]>([]);
  const [report, setReport] = useState<api.VsActualReport | null>(null);

  const load = useCallback(async (bookId: string) => {
    try {
      setError(null);
      const [pl, po, cm, ex] = await Promise.all([
        api.fetchPlans(bookId).then((r) => (Array.isArray(r) ? r : ((r as { items?: api.BudgetPlan[] }).items ?? []))),
        api.fetchPolicies(bookId).then((r) => (Array.isArray(r) ? r : ((r as { items?: api.BudgetPolicy[] }).items ?? []))),
        api.fetchCommitments(bookId).then((r) => (Array.isArray(r) ? r : ((r as { items?: api.Commitment[] }).items ?? []))),
        api.fetchExceptions(bookId).then((r) => (Array.isArray(r) ? r : ((r as { items?: api.BudgetException[] }).items ?? []))),
      ]);
      setPlans(pl); setPolicies(po); setCommitments(cm); setExceptions(ex);
      setVersions({}); setLines({}); setReport(null);
    } catch (e) {
      setError(accountingErrorMessage(e));
    }
  }, []);

  useEffect(() => {
    if (books.bookId) void load(books.bookId);
  }, [books.bookId, load]);

  const loadVersions = useCallback(async (planId: string) => {
    try {
      const vs = await api.fetchVersions(planId);
      const list = Array.isArray(vs) ? vs : ((vs as { items?: api.BudgetVersion[] }).items ?? []);
      setVersions((m) => ({ ...m, [planId]: list }));
      const pub = list.find((v) => v.status === 'PUBLISHED') ?? list[0];
      if (pub && !lines[pub.id]) {
        const ls = await api.fetchLines(pub.id);
        setLines((m) => ({ ...m, [pub.id]: Array.isArray(ls) ? ls : ((ls as { items?: api.BudgetLine[] }).items ?? []) }));
      }
    } catch (e) {
      setError(accountingErrorMessage(e));
    }
  }, [lines]);

  const loadReport = useCallback(async (planId: string) => {
    if (!books.bookId) return;
    try {
      setReport(await api.fetchVsActual(books.bookId, planId));
    } catch (e) {
      setReport(null);
      setError(accountingErrorMessage(e));
    }
  }, [books.bookId]);

  return (
    <AccountingGate
      loading={books.loading}
      error={books.error ?? error}
      forbidden={books.forbidden}
      books={books.books}
      onRetry={() => books.bookId && void load(books.bookId)}
    >
      <div className="space-y-4" data-testid="budget-workspace">
        <FinancialPageHeading
          title="پیشخوان بودجه و تعهدها"
          description="نمایه‌ی خواندنی برنامه‌ها، سیاست کنترل، تعهدها، گزارش بودجه در برابر واقعی و استثناها — از داده‌های واقعی دفتر."
          actions={<BookPicker books={books.books} bookId={books.bookId} onChange={books.setBookId} />}
        />
        <nav className="flex flex-wrap gap-2" aria-label="زیربخش‌های بودجه">
          {(Object.keys(tabs) as Tab[]).map((t) => (
            <button
              key={t}
              type="button"
              data-testid={`tab-${t}`}
              onClick={() => setTab(t)}
              className={`rounded-md border px-3 py-1.5 text-sm ${tab === t ? 'border-primary bg-primary/10 font-semibold' : 'border-border'}`}
            >
              {tabs[t]}
            </button>
          ))}
        </nav>
        {error && (
          <p className="text-sm text-destructive" data-testid="budget-error">
            {error}
          </p>
        )}
        <Notice note={note} />

        {tab === 'plans' && (
          <FinancialCard testId="plans-card">
            <h3 className="mb-3 text-sm font-semibold">برنامه‌های بودجه و نسخه‌های منتشرشده</h3>
            {plans.length === 0 && <FinancialEmptyState testId="plans-empty" message="برنامه‌ای برای این دفتر ثبت نشده است." />}
            <DataTable<api.BudgetPlan>
              testId="plans-table"
              rows={plans}
              rowKey={(p) => p.id}
              columns={[
                { title: 'نام', render: (p) => p.name },
                { title: 'وضعیت', render: (p) => st(p.status) },
                { title: 'ارز', render: (p) => p.currencyCode },
                {
                  title: 'نسخه‌ها',
                  render: (p) => (
                    <button type="button" className="text-primary underline" data-testid={`plan-open-${p.id}`} onClick={() => void loadVersions(p.id)}>
                      نمایش نسخه‌ها
                    </button>
                  ),
                },
              ]}
            />
            {plans.map((p) =>
              versions[p.id] ? (
                <div key={p.id} className="mt-3 rounded-md border border-border p-3" data-testid={`versions-${p.id}`}>
                  <DataTable<api.BudgetVersion>
                    rows={versions[p.id]}
                    rowKey={(v) => v.id}
                    columns={[
                      { title: 'بازبینی', render: (v) => toPersianDigits(String(v.revisionNumber)) },
                      { title: 'وضعیت', render: (v) => st(v.status) },
                      { title: 'انتشار', render: (v) => (v.publishedAt ? new Date(v.publishedAt).toLocaleDateString('fa-IR') : '—') },
                    ]}
                  />
                  {versions[p.id]
                    .filter((v) => lines[v.id])
                    .map((v) => (
                      <div key={v.id} className="mt-2" data-testid={`lines-${v.id}`}>
                        <DataTable<api.BudgetLine>
                          rows={lines[v.id]}
                          rowKey={(l) => l.id}
                          columns={[
                            { title: 'شناسه حساب', render: (l) => ref(l.accountIdentityId) },
                            { title: 'دامنه', render: (l) => l.scopeKey },
                            { title: 'مبلغ سالانه', render: (l) => money(l.annualAmount) },
                          ]}
                        />
                      </div>
                    ))}
                </div>
              ) : null,
            )}
          </FinancialCard>
        )}

        {tab === 'policy' && (
          <FinancialCard testId="policy-card">
            <h3 className="mb-3 text-sm font-semibold">سیاست‌های کنترل بودجه</h3>
            {policies.length === 0 && <FinancialEmptyState testId="policy-empty" message="سیاستی برای این دفتر منتشر نشده است." />}
            <DataTable<api.BudgetPolicy>
              testId="policy-table"
              rows={policies}
              rowKey={(p) => p.id}
              columns={[
                { title: 'نسخه', render: (p) => toPersianDigits(String(p.version)) },
                { title: 'وضعیت', render: (p) => st(p.status) },
                { title: 'حالت', render: (p) => modes[p.mode] ?? p.mode },
                { title: 'مبنای تسویه', render: (p) => p.settlementBasis },
                { title: 'اثر از', render: (p) => new Date(p.effectiveFrom).toLocaleDateString('fa-IR') },
              ]}
            />
          </FinancialCard>
        )}

        {tab === 'commitments' && (
          <FinancialCard testId="commitments-card">
            <h3 className="mb-3 text-sm font-semibold">تعهدها</h3>
            {commitments.length === 0 && <FinancialEmptyState testId="commitments-empty" message="تعهدی برای این دفتر ثبت نشده است." />}
            <DataTable<api.Commitment>
              testId="commitments-table"
              rows={commitments}
              rowKey={(c) => c.id}
              columns={[
                { title: 'منبع', render: (c) => src[c.sourceType] ?? c.sourceType },
                { title: 'سند مرجع', render: (c) => ref(c.sourceDocumentId) },
                { title: 'مبلغ', render: (c) => money(c.originalAmount) },
                { title: 'مصرف‌شده', render: (c) => money(c.matchedActual) },
                { title: 'آزادشده', render: (c) => money(c.releasedAmount) },
                { title: 'وضعیت', render: (c) => st(c.status) },
                { title: 'تاریخ', render: (c) => new Date(c.businessDate).toLocaleDateString('fa-IR') },
              ]}
            />
          </FinancialCard>
        )}

        {tab === 'report' && (
          <FinancialCard testId="report-card">
            <h3 className="mb-3 text-sm font-semibold">بودجه در برابر واقعی</h3>
            {plans.length === 0 ? (
              <FinancialEmptyState testId="report-empty" message="برای گزارش به یک برنامه نیاز است." />
            ) : (
              <>
                <div className="mb-3 flex flex-wrap gap-2">
                  {plans.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      data-testid={`report-plan-${p.id}`}
                      onClick={() => void loadReport(p.id)}
                      className="rounded-md border border-border px-3 py-1 text-sm"
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
                {report && (
                  <DataTable<api.VsActualLine>
                    testId="vsactual-table"
                    rows={Array.isArray(report) ? report : []}
                    rowKey={(l) => l.lineId}
                    columns={[
                      { title: 'شناسه حساب', render: (l) => ref(l.accountIdentityId) },
                      { title: 'تخصیص', render: (l) => money(l.allocated) },
                      { title: 'واقعی', render: (l) => money(l.actual) },
                      { title: 'تعهد باز', render: (l) => money(l.committed) },
                      { title: 'مانده قابل استفاده', render: (l) => money(l.available) },
                    ]}
                  />
                )}
              </>
            )}
          </FinancialCard>
        )}

        {tab === 'exceptions' && (
          <FinancialCard testId="exceptions-card">
            <h3 className="mb-3 text-sm font-semibold">استثناهای بودجه</h3>
            {exceptions.length === 0 && <FinancialEmptyState testId="exceptions-empty" message="استثنایی ثبت نشده است." />}
            <DataTable<api.BudgetException>
              testId="exceptions-table"
              rows={exceptions}
              rowKey={(e) => e.id}
              columns={[
                { title: 'مبلغ', render: (e) => money(e.amount) },
                { title: 'دلیل', render: (e) => e.reason },
                { title: 'وضعیت', render: (e) => st(e.status) },
                { title: 'خط بودجه', render: (e) => ref(e.budgetLineId) },
              ]}
            />
          </FinancialCard>
        )}
      </div>
    </AccountingGate>
  );
}
