'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AccountingGate,
  BookPicker,
  DataTable,
  FactGrid,
  Notice,
  fieldClass,
  primaryButtonClass,
  secondaryButtonClass,
  useAccountingBooks,
  useAccounts,
  useNotice,
  accountingErrorMessage,
} from './accounting-ui';
import { FinancialCard, FinancialEmptyState, FinancialPageHeading } from '../financial-ui';
import { CoreSelect } from '@/components/core/CoreSelect';
import * as api from '@/lib/landed-cost-api';
import { fetchInventoryLayers, type InventoryLayer } from '@/lib/inventory-valuation-api';
import { dateLabel } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { inventoryDecimalLabel as amount } from '@/lib/inventory-valuation-format';

const tabs = {
  documents: 'اسناد هزینه تحمیلی',
  create: 'سند جدید',
  policies: 'سیاست‌ها',
  categories: 'رده‌های هزینه',
  reconcile: 'تطبیق با دفتر کل',
};
type Tab = keyof typeof tabs;

const states: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  SUBMITTED: 'ارسال‌شده',
  VALIDATED: 'اعتبارسنجی‌شده',
  APPROVED: 'تأییدشده',
  POSTED: 'ثبت‌شده در دفتر کل',
  PUBLISHED: 'منتشرشده',
  ARCHIVED: 'بایگانی‌شده',
};

const methodLabel: Record<string, string> = {
  QUANTITY: 'بر مبنای مقدار',
  WEIGHT: 'بر مبنای وزن',
  VOLUME: 'بر مبنای حجم',
  PURCHASE_VALUE: 'بر مبنای ارزش خرید',
  DIRECT_ALLOCATION: 'تخصیص مستقیم',
};

const ref = (v?: string | null) => (
  <bdi dir="ltr" className="break-all font-mono text-xs">
    {v || '—'}
  </bdi>
);

function Field({
  name,
  label,
  value,
  onChange,
  required = false,
}: {
  name: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm" htmlFor={name}>
        {label}
      </label>
      <input
        id={name}
        data-testid={name}
        className={fieldClass}
        dir="ltr"
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export default function LandedCostView() {
  const books = useAccountingBooks();
  const accounts = useAccounts(books.bookId);
  const [tab, setTab] = useState<Tab>('documents');
  const [note, setNote] = useNotice();
  const [busy, setBusy] = useState(false);

  const [categories, setCategories] = useState<api.LandedCostCategory[]>([]);
  const [policies, setPolicies] = useState<api.LandedCostPolicy[]>([]);
  const [docs, setDocs] = useState<api.LandedCostDocument[]>([]);
  const [layers, setLayers] = useState<InventoryLayer[]>([]);
  const [detail, setDetail] = useState<api.LandedCostDocumentDetail | null>(null);
  const [preview, setPreview] = useState<api.LandedCostPreviewItem[] | null>(null);
  const [recon, setRecon] = useState<api.LandedCostReconciliation | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!books.bookId) return;
    const b = books.bookId;
    setError(null);
    Promise.all([
      api.fetchLandedCostCategories().catch(() => ({ items: [] })),
      api.fetchLandedCostPolicies(b).catch(() => ({ items: [] })),
      api.fetchLandedCostDocuments(b).catch(() => ({ items: [] })),
      fetchInventoryLayers(b).catch(() => ({ items: [] })),
      api.fetchLandedCostReconciliation(b).catch(() => null),
    ])
      .then(([cats, pols, ds, ls, rc]) => {
        setCategories(cats.items);
        setPolicies(pols.items);
        setDocs(ds.items);
        setLayers(ls.items);
        setRecon(rc);
      })
      .catch((e) => setError(accountingErrorMessage(e)));
  }, [books.bookId]);

  useEffect(load, [load]);

  const openDocument = useCallback(
    (id: string) => {
      if (!books.bookId) return;
      api
        .fetchLandedCostDocument(books.bookId, id)
        .then((d) => {
          setDetail(d);
          setPreview(null);
        })
        .catch((e) => setError(accountingErrorMessage(e)));
    },
    [books.bookId]
  );

  const act = async (
    kind: 'policy' | 'document',
    id: string,
    action: string,
    success: string,
    body: object = {}
  ) => {
    if (!books.bookId || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === 'policy') {
        await api.landedCostPolicyAction(
          books.bookId,
          id,
          action as 'validate' | 'approve' | 'publish',
          body
        );
      } else {
        await api.landedCostDocumentAction(
          books.bookId,
          id,
          action as 'submit' | 'validate' | 'approve' | 'post',
          body
        );
      }
      setNote(success);
      if (detail?.document.id === id) openDocument(id);
      load();
    } catch (e) {
      setError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  /* ------------------------------------------------- create-document state */
  const [docNumber, setDocNumber] = useState('');
  const [supplierRef, setSupplierRef] = useState('');
  const [businessDate, setBusinessDate] = useState('');
  const [lineDrafts, setLineDrafts] = useState<
    { categoryId: string; amount: string; method: string }[]
  >([{ categoryId: '', amount: '', method: '' }]);
  const [targets, setTargets] = useState<{ receiptMovementId: string; basisValue: string }[]>([
    { receiptMovementId: '', basisValue: '' },
  ]);

  const createDocument = async () => {
    if (!books.bookId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createLandedCostDocument(books.bookId, {
        documentNumber: docNumber,
        supplierRef: supplierRef || undefined,
        businessDate,
        currencyCode: 'IRR',
        lines: lineDrafts.map((l) => ({
          categoryId: l.categoryId,
          amount: l.amount,
          ...(l.method ? { method: l.method as api.LandedCostMethod } : {}),
        })),
        receipts: targets.map((t) => ({
          receiptMovementId: t.receiptMovementId,
          ...(t.basisValue ? { basisValue: t.basisValue } : {}),
        })),
      });
      setNote('سند هزینه تحمیلی ایجاد شد.');
      setDocNumber('');
      setSupplierRef('');
      setLineDrafts([{ categoryId: '', amount: '', method: '' }]);
      setTargets([{ receiptMovementId: '', basisValue: '' }]);
      openDocument(res.documentId);
      setTab('documents');
      load();
    } catch (e) {
      setError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const runPreview = async () => {
    if (!books.bookId || !detail || busy) return;
    setBusy(true);
    try {
      const res = await api.previewLandedCostDocument(books.bookId, detail.document.id);
      setPreview(res.items);
    } catch (e) {
      setError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  /* ------------------------------------------------------------ category */
  const [catCode, setCatCode] = useState('');
  const [catTitle, setCatTitle] = useState('');
  const [catCapitalizable, setCatCapitalizable] = useState('YES');
  const [catMethod, setCatMethod] = useState('QUANTITY');
  const [catExpense, setCatExpense] = useState('');
  const createCategory = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.createLandedCostCategory({
        code: catCode,
        title: catTitle,
        capitalizable: catCapitalizable === 'YES',
        defaultMethod: catMethod as api.LandedCostMethod,
        ...(catExpense ? { expenseAccountId: catExpense } : {}),
      });
      setNote('رده هزینه ایجاد شد.');
      setCatCode('');
      setCatTitle('');
      setCatExpense('');
      load();
    } catch (e) {
      setError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  /* ------------------------------------------------------------- policy */
  const [polClearing, setPolClearing] = useState('');
  const [polCogs, setPolCogs] = useState('');
  const [polFrom, setPolFrom] = useState('');
  const createPolicy = async () => {
    if (!books.bookId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.createLandedCostPolicy(books.bookId, {
        clearingAccountId: polClearing,
        ...(polCogs ? { cogsAdjustmentAccountId: polCogs } : {}),
        effectiveFrom: polFrom,
      });
      setNote('نسخه جدید سیاست ایجاد شد — پیش از انتشار باید اعتبارسنجی و تأیید شود.');
      setPolClearing('');
      setPolCogs('');
      setPolFrom('');
      load();
    } catch (e) {
      setError(accountingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const accountTitle = (id?: string | null) => {
    if (!id) return '—';
    const a = accounts.find((x) => x.accountIdentityId === id);
    return a ? `${toPersianDigits(a.code)} — ${a.title}` : id.slice(0, 8);
  };

  const layerLabel = (movementId: string) => {
    const l = layers.find((x) => x.sourceMovementId === movementId);
    if (!l) return movementId.slice(0, 8);
    return `رسید ${movementId.slice(0, 8)} — ${toPersianDigits(l.quantityReceived)} × ${amount(l.unitCost)}`;
  };

  const consumedWarning = (a: { inventoryAmount: string; cogsAmount: string }) =>
    a.cogsAmount !== '0' && Number(a.cogsAmount) > 0;

  return (
    <div dir="rtl" className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <FinancialPageHeading
        title="هزینه‌های تحمیلی موجودی"
        description="سرمایه‌ای‌سازی هزینه‌های حمل، بیمه، گمرک و سایر مخارج مستقیم خرید بر بهای تمام‌شده موجودی"
        actions={<BookPicker books={books.books} bookId={books.bookId} onChange={books.setBookId} />}
        testId="landed-cost-heading"
      />
      <AccountingGate
        loading={books.loading}
        error={books.error}
        forbidden={books.forbidden}
        books={books.books}
        onRetry={books.retry}
      >
        <div className="flex flex-wrap gap-2" role="tablist">
          {(Object.keys(tabs) as Tab[]).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              data-testid={`tab-${t}`}
              className={tab === t ? primaryButtonClass : secondaryButtonClass}
              onClick={() => setTab(t)}
            >
              {tabs[t]}
            </button>
          ))}
        </div>
        <Notice note={note} />
        {error && (
          <p className="text-sm text-red-600" data-testid="landed-cost-error">
            {error}
          </p>
        )}

        {/* -------------------------------------------------------- documents */}
        {tab === 'documents' && (
          <div className="space-y-4">
            <FinancialCard testId="landed-cost-documents">
              <DataTable
                testId="documents-table"
                rows={docs}
                rowKey={(d) => d.id}
                columns={[
                  { title: 'شماره سند', render: (d) => <bdi dir="ltr">{d.documentNumber}</bdi> },
                  { title: 'تاریخ', render: (d) => toPersianDigits(dateLabel(d.businessDate)) },
                  { title: 'مبلغ کل', render: (d) => amount(d.totalAmount) },
                  { title: 'قابل سرمایه‌ای شدن', render: (d) => amount(d.capitalizableAmount) },
                  { title: 'هزینه', render: (d) => amount(d.expenseAmount) },
                  { title: 'نسخه سیاست', render: (d) => toPersianDigits(String(d.policyVersionNumber ?? '—')) },
                  { title: 'وضعیت', render: (d) => states[d.status] ?? d.status },
                  {
                    title: '',
                    render: (d) => (
                      <button
                        className={secondaryButtonClass}
                        data-testid={`open-${d.id}`}
                        onClick={() => openDocument(d.id)}
                      >
                        جزئیات
                      </button>
                    ),
                  },
                ]}
              />
              {docs.length === 0 && (
                <FinancialEmptyState message="هنوز سندی در این دفتر ثبت نشده است — از برگه «سند جدید» شروع کنید." />
              )}
            </FinancialCard>

            {detail && (
              <FinancialCard testId="document-detail">
                <FactGrid
                  facts={[
                    ['شماره سند', <bdi key="n" dir="ltr">{detail.document.documentNumber}</bdi>],
                    ['وضعیت', states[detail.document.status] ?? detail.document.status],
                    ['ارجاع تأمین‌کننده', ref(detail.document.supplierRef)],
                    ['نسخه سیاست اعمال‌شده', toPersianDigits(String(detail.document.policyVersionNumber ?? '—'))],
                    ['مبلغ کل', amount(detail.document.totalAmount)],
                    ['سند دفتر کل', ref(detail.document.postedEntryId)],
                  ]}
                />
                <div className="mt-4 flex flex-wrap gap-2">
                  {detail.document.status === 'DRAFT' && (
                    <button
                      className={primaryButtonClass}
                      data-testid="doc-submit"
                      disabled={busy}
                      onClick={() => act('document', detail.document.id, 'submit', 'سند ارسال شد.')}
                    >
                      ارسال
                    </button>
                  )}
                  {['DRAFT', 'SUBMITTED'].includes(detail.document.status) && (
                    <button
                      className={secondaryButtonClass}
                      data-testid="doc-preview"
                      disabled={busy}
                      onClick={runPreview}
                    >
                      پیش‌نمایش تخصیص
                    </button>
                  )}
                  {detail.document.status === 'SUBMITTED' && (
                    <button
                      className={primaryButtonClass}
                      data-testid="doc-validate"
                      disabled={busy}
                      onClick={() =>
                        act('document', detail.document.id, 'validate', 'تخصیص اعتبارسنجی و نسخه سیاست ثبت شد.')
                      }
                    >
                      اعتبارسنجی
                    </button>
                  )}
                  {detail.document.status === 'VALIDATED' && (
                    <button
                      className={primaryButtonClass}
                      data-testid="doc-approve"
                      disabled={busy}
                      onClick={() =>
                        act('document', detail.document.id, 'approve', 'سند تأیید شد.')
                      }
                    >
                      تأیید مستقل
                    </button>
                  )}
                  {detail.document.status === 'APPROVED' && (
                    <button
                      className={primaryButtonClass}
                      data-testid="doc-post"
                      disabled={busy}
                      onClick={() =>
                        act('document', detail.document.id, 'post', 'سند در دفتر کل ثبت شد.')
                      }
                    >
                      ثبت در دفتر کل
                    </button>
                  )}
                  {detail.document.postedEntryId && (
                    <Link
                      className={secondaryButtonClass}
                      data-testid="doc-journal"
                      href={`/home/financial/accounting/entries?book=${books.bookId}&entry=${detail.document.postedEntryId}`}
                    >
                      مشاهده سند دفتر کل
                    </Link>
                  )}
                </div>

                <h3 className="mt-6 text-sm font-semibold">سطور هزینه</h3>
                <DataTable
                  testId="lines-table"
                  rows={detail.lines}
                  rowKey={(l) => l.id}
                  columns={[
                    { title: 'رده', render: (l) => l.categoryCode },
                    { title: 'مبلغ', render: (l) => amount(l.amount) },
                    {
                      title: 'نوع',
                      render: (l) => (l.capitalizable ? 'قابل سرمایه‌ای شدن' : 'هزینه دوره'),
                    },
                    { title: 'روش تخصیص', render: (l) => methodLabel[l.method] ?? l.method },
                    { title: 'حساب هزینه', render: (l) => accountTitle(l.expenseAccountId) },
                  ]}
                />

                <h3 className="mt-6 text-sm font-semibold">تخصیص روی رسیدها</h3>
                {(detail.allocations.length > 0 || (preview && preview.length > 0)) && (
                  <DataTable
                    testId="allocations-table"
                    rows={(detail.allocations.length
                      ? detail.allocations
                      : (preview ?? [])) as api.LandedCostAllocation[]}
                    rowKey={(a) => a.id ?? `${a.lineId}-${a.receiptMovementId}`}
                    columns={[
                      { title: 'رسید', render: (a) => ref(a.receiptMovementId) },
                      { title: 'مبنا', render: (a) => amount(a.basis) },
                      { title: 'مخرج', render: (a) => amount(a.denominator) },
                      { title: 'سهم تخصیص', render: (a) => amount(a.allocatedAmount) },
                      { title: 'به موجودی', render: (a) => amount(a.inventoryAmount) },
                      { title: 'به بهای فروش‌رفته', render: (a) => amount(a.cogsAmount) },
                      { title: 'برگردانده‌شده', render: (a) => amount(a.reversedAmount ?? '0') },
                      {
                        title: 'هشدار',
                        render: (a) =>
                          consumedWarning(a) ? (
                            <span className="text-xs text-amber-600" data-testid="consumed-warning">
                              بخشی از کالا مصرف شده — سهم آن به بهای فروش‌رفته رفت
                            </span>
                          ) : (
                            '—'
                          ),
                      },
                    ]}
                  />
                )}
                {detail.allocations.length === 0 && !preview && (
                  <p className="mt-2 text-sm text-muted-foreground">
                    پس از اعتبارسنجی، تخصیص قطعی اینجا ثبت می‌شود — پیش‌نمایش را اجرا کنید.
                  </p>
                )}

                {detail.reversals.length > 0 && (
                  <>
                    <h3 className="mt-6 text-sm font-semibold">برگشت‌ها و یادداشت‌های اعتباری</h3>
                    <DataTable
                      testId="reversals-table"
                      rows={detail.reversals}
                      rowKey={(r) => r.id}
                      columns={[
                        { title: 'حرکت برگشت', render: (r) => ref(r.returnMovementId) },
                        { title: 'مقدار', render: (r) => amount(r.quantity) },
                        { title: 'مبلغ برگردانده‌شده', render: (r) => amount(r.amount) },
                        { title: 'سند دفتر کل', render: (r) => ref(r.journalEntryId) },
                      ]}
                    />
                  </>
                )}
              </FinancialCard>
            )}
          </div>
        )}

        {/* ----------------------------------------------------------- create */}
        {tab === 'create' && (
          <FinancialCard testId="create-document">
            <div className="grid gap-3 md:grid-cols-3">
              <Field name="doc-number" label="شماره سند" value={docNumber} onChange={setDocNumber} required />
              <Field name="doc-supplier-ref" label="ارجاع فاکتور تأمین‌کننده" value={supplierRef} onChange={setSupplierRef} />
              <Field name="doc-date" label="تاریخ سند (YYYY-MM-DD)" value={businessDate} onChange={setBusinessDate} required />
            </div>

            <h3 className="mt-5 text-sm font-semibold">سطور هزینه</h3>
            {lineDrafts.map((l, i) => (
              <div key={i} className="mt-2 grid items-end gap-2 md:grid-cols-4" data-testid={`line-${i}`}>
                <div>
                  <span id={`line-cat-label-${i}`} className="mb-1 block text-sm">
                    رده هزینه
                  </span>
                  <CoreSelect
                    value={l.categoryId}
                    onChange={(v) =>
                      setLineDrafts((s) => s.map((x, j) => (j === i ? { ...x, categoryId: v } : x)))
                    }
                    options={categories.map((c) => ({
                      value: c.id,
                      label: `${c.code} — ${c.title}${c.capitalizable ? '' : ' (هزینه)'}`,
                    }))}
                    ariaLabelledBy={`line-cat-label-${i}`}
                    testId={`line-cat-${i}`}
                  />
                </div>
                <Field
                  name={`line-amount-${i}`}
                  label="مبلغ"
                  value={l.amount}
                  onChange={(v) => setLineDrafts((s) => s.map((x, j) => (j === i ? { ...x, amount: v } : x)))}
                />
                <div>
                  <span id={`line-method-label-${i}`} className="mb-1 block text-sm">
                    روش تخصیص
                  </span>
                  <CoreSelect
                    value={l.method || ''}
                    onChange={(v) =>
                      setLineDrafts((s) => s.map((x, j) => (j === i ? { ...x, method: v } : x)))
                    }
                    options={[
                      { value: '', label: 'پیش‌فرض رده' },
                      ...Object.entries(methodLabel).map(([value, label]) => ({ value, label })),
                    ]}
                    ariaLabelledBy={`line-method-label-${i}`}
                    testId={`line-method-${i}`}
                  />
                </div>
                <button
                  className={secondaryButtonClass}
                  data-testid={`line-remove-${i}`}
                  onClick={() => setLineDrafts((s) => (s.length > 1 ? s.filter((_, j) => j !== i) : s))}
                >
                  حذف سطر
                </button>
              </div>
            ))}
            <button
              className={`${secondaryButtonClass} mt-2`}
              data-testid="line-add"
              onClick={() => setLineDrafts((s) => [...s, { categoryId: '', amount: '', method: '' }])}
            >
              افزودن سطر هزینه
            </button>

            <h3 className="mt-5 text-sm font-semibold">رسیدهای هدف</h3>
            {targets.map((t, i) => (
              <div key={i} className="mt-2 grid items-end gap-2 md:grid-cols-3" data-testid={`target-${i}`}>
                <div>
                  <span id={`target-rcpt-label-${i}`} className="mb-1 block text-sm">
                    رسید ارزش‌گذاری‌شده
                  </span>
                  <CoreSelect
                    value={t.receiptMovementId}
                    onChange={(v) =>
                      setTargets((s) => s.map((x, j) => (j === i ? { ...x, receiptMovementId: v } : x)))
                    }
                    options={layers.map((l) => ({
                      value: l.sourceMovementId,
                      label: layerLabel(l.sourceMovementId),
                    }))}
                    ariaLabelledBy={`target-rcpt-label-${i}`}
                    testId={`target-rcpt-${i}`}
                  />
                </div>
                <Field
                  name={`target-basis-${i}`}
                  label="مبنای تخصیص (وزن/حجم/مستقیم)"
                  value={t.basisValue}
                  onChange={(v) => setTargets((s) => s.map((x, j) => (j === i ? { ...x, basisValue: v } : x)))}
                />
                <button
                  className={secondaryButtonClass}
                  data-testid={`target-remove-${i}`}
                  onClick={() => setTargets((s) => (s.length > 1 ? s.filter((_, j) => j !== i) : s))}
                >
                  حذف رسید
                </button>
              </div>
            ))}
            <button
              className={`${secondaryButtonClass} mt-2`}
              data-testid="target-add"
              onClick={() => setTargets((s) => [...s, { receiptMovementId: '', basisValue: '' }])}
            >
              افزودن رسید
            </button>

            <div className="mt-5">
              <button
                className={primaryButtonClass}
                data-testid="create-submit"
                disabled={busy || !docNumber || !businessDate}
                onClick={createDocument}
              >
                ایجاد سند پیش‌نویس
              </button>
            </div>
          </FinancialCard>
        )}

        {/* --------------------------------------------------------- policies */}
        {tab === 'policies' && (
          <div className="space-y-4">
            <FinancialCard testId="policies-card">
              <DataTable
                testId="policies-table"
                rows={policies}
                rowKey={(p) => p.id}
                columns={[
                  { title: 'نسخه', render: (p) => toPersianDigits(String(p.versionNumber)) },
                  { title: 'از تاریخ', render: (p) => toPersianDigits(dateLabel(p.effectiveFrom)) },
                  { title: 'حساب تسویه', render: (p) => accountTitle(p.clearingAccountId) },
                  { title: 'حساب تعدیل بهای فروش‌رفته', render: (p) => accountTitle(p.cogsAdjustmentAccountId) },
                  { title: 'وضعیت', render: (p) => states[p.status] ?? p.status },
                  {
                    title: '',
                    render: (p) => (
                      <div className="flex gap-2">
                        {p.status === 'DRAFT' && (
                          <button className={secondaryButtonClass} data-testid={`pol-validate-${p.id}`} disabled={busy}
                            onClick={() => act('policy', p.id, 'validate', 'سیاست اعتبارسنجی شد.')}>
                            اعتبارسنجی
                          </button>
                        )}
                        {p.status === 'VALIDATED' && (
                          <button className={secondaryButtonClass} data-testid={`pol-approve-${p.id}`} disabled={busy}
                            onClick={() => act('policy', p.id, 'approve', 'سیاست تأیید شد.')}>
                            تأیید
                          </button>
                        )}
                        {p.status === 'APPROVED' && (
                          <button className={primaryButtonClass} data-testid={`pol-publish-${p.id}`} disabled={busy}
                            onClick={() => act('policy', p.id, 'publish', 'سیاست منتشر شد؛ نسخه پیشین بایگانی شد.')}>
                            انتشار
                          </button>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </FinancialCard>
            <FinancialCard testId="policy-create">
              <h3 className="mb-3 text-sm font-semibold">نسخه جدید سیاست</h3>
              <div className="grid gap-3 md:grid-cols-3">
                <div>
                  <span id="pol-clearing-label" className="mb-1 block text-sm">
                    حساب تسویه هزینه تحمیلی
                  </span>
                  <CoreSelect
                    value={polClearing}
                    onChange={setPolClearing}
                    options={accounts.map((a) => ({
                      value: a.accountIdentityId,
                      label: `${toPersianDigits(a.code)} — ${a.title}`,
                    }))}
                    ariaLabelledBy="pol-clearing-label"
                    testId="pol-clearing"
                  />
                </div>
                <div>
                  <span id="pol-cogs-label" className="mb-1 block text-sm">
                    حساب تعدیل بهای فروش‌رفته (اختیاری)
                  </span>
                  <CoreSelect
                    value={polCogs}
                    onChange={setPolCogs}
                    options={accounts.map((a) => ({
                      value: a.accountIdentityId,
                      label: `${toPersianDigits(a.code)} — ${a.title}`,
                    }))}
                    ariaLabelledBy="pol-cogs-label"
                    testId="pol-cogs"
                  />
                </div>
                <Field name="pol-from" label="از تاریخ (YYYY-MM-DD)" value={polFrom} onChange={setPolFrom} required />
              </div>
              <button className={`${primaryButtonClass} mt-3`} data-testid="pol-create" disabled={busy || !polClearing || !polFrom} onClick={createPolicy}>
                ایجاد نسخه پیش‌نویس
              </button>
            </FinancialCard>
          </div>
        )}

        {/* ------------------------------------------------------- categories */}
        {tab === 'categories' && (
          <div className="space-y-4">
            <FinancialCard testId="categories-card">
              <DataTable
                testId="categories-table"
                rows={categories}
                rowKey={(c) => c.id}
                columns={[
                  { title: 'کد', render: (c) => <bdi dir="ltr">{c.code}</bdi> },
                  { title: 'عنوان', render: (c) => c.title },
                  { title: 'نوع', render: (c) => (c.capitalizable ? 'قابل سرمایه‌ای شدن' : 'هزینه دوره') },
                  { title: 'روش پیش‌فرض', render: (c) => methodLabel[c.defaultMethod] ?? c.defaultMethod },
                  { title: 'حساب هزینه', render: (c) => accountTitle(c.expenseAccountId) },
                  { title: 'معالجه مالیاتی', render: (c) => c.taxTreatment },
                ]}
              />
            </FinancialCard>
            <FinancialCard testId="category-create">
              <h3 className="mb-3 text-sm font-semibold">رده هزینه جدید</h3>
              <div className="grid gap-3 md:grid-cols-3">
                <Field name="cat-code" label="کد" value={catCode} onChange={setCatCode} required />
                <Field name="cat-title" label="عنوان" value={catTitle} onChange={setCatTitle} required />
                <div>
                  <span id="cat-cap-label" className="mb-1 block text-sm">
                    نوع هزینه
                  </span>
                  <CoreSelect
                    value={catCapitalizable}
                    onChange={setCatCapitalizable}
                    options={[
                      { value: 'YES', label: 'قابل سرمایه‌ای شدن' },
                      { value: 'NO', label: 'هزینه دوره' },
                    ]}
                    ariaLabelledBy="cat-cap-label"
                    testId="cat-capitalizable"
                  />
                </div>
                <div>
                  <span id="cat-method-label" className="mb-1 block text-sm">
                    روش تخصیص پیش‌فرض
                  </span>
                  <CoreSelect
                    value={catMethod}
                    onChange={setCatMethod}
                    options={Object.entries(methodLabel).map(([value, label]) => ({ value, label }))}
                    ariaLabelledBy="cat-method-label"
                    testId="cat-method"
                  />
                </div>
                <div>
                  <span id="cat-expense-label" className="mb-1 block text-sm">
                    حساب هزینه (برای هزینه دوره)
                  </span>
                  <CoreSelect
                    value={catExpense}
                    onChange={setCatExpense}
                    options={accounts.map((a) => ({
                      value: a.accountIdentityId,
                      label: `${toPersianDigits(a.code)} — ${a.title}`,
                    }))}
                    ariaLabelledBy="cat-expense-label"
                    testId="cat-expense"
                  />
                </div>
              </div>
              <button className={`${primaryButtonClass} mt-3`} data-testid="cat-create" disabled={busy || !catCode || !catTitle} onClick={createCategory}>
                ایجاد رده
              </button>
            </FinancialCard>
          </div>
        )}

        {/* -------------------------------------------------------- reconcile */}
        {tab === 'reconcile' && (
          <FinancialCard testId="reconcile-card">
            {!recon?.configured ? (
              <FinancialEmptyState message="سیاست هزینه تحمیلی منتشرشده‌ای در این دفتر وجود ندارد — ابتدا یک نسخه منتشر کنید." />
            ) : (
              <FactGrid
                facts={[
                  ['مانده حساب تسویه در دفتر کل', amount(recon.clearingBalance ?? '0')],
                  ['اسناد ثبت‌شده', toPersianDigits(String(recon.documents ?? 0))],
                  ['مجموع تخصیص‌یافته', amount(recon.allocated ?? '0')],
                  ['مجموع برگردانده‌شده', amount(recon.reversed ?? '0')],
                ]}
              />
            )}
          </FinancialCard>
        )}
      </AccountingGate>
    </div>
  );
}
