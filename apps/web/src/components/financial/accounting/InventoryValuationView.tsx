'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AccountingGate,
  BookPicker,
  FinancialCard,
  FinancialPageHeading,
  fieldClass,
  primaryButtonClass,
  secondaryButtonClass,
  useAccountingBooks,
  useAccounts,
  usePermissions,
  accountingErrorMessage,
} from './accounting-ui';
import { CoreSelect } from '@/components/core/CoreSelect';
import * as api from '@/lib/inventory-valuation-api';
import { dateLabel } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import {
  inventoryDecimalLabel,
  subtractInventoryDecimalStrings,
  sumInventoryDecimalStrings,
} from '@/lib/inventory-valuation-format';

const tabs = {
  overview: 'نمای کلی',
  policies: 'سیاست‌ها',
  receipts: 'رسید کالا',
  issues: 'حواله خروج',
  layers: 'لایه‌های بها',
  runs: 'اجرای ارزش‌گذاری',
  grni: 'دریافت‌های فاکتورنشده',
  reconcile: 'تطبیق موجودی',
  operations: 'عملیات انتقال رویداد',
};
type Tab = keyof typeof tabs;
const states: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  VALIDATED: 'اعتبارسنجی‌شده',
  APPROVED: 'تأییدشده',
  PUBLISHED: 'منتشرشده',
  ARCHIVED: 'بایگانی‌شده',
  CALCULATED: 'محاسبه‌شده',
  POSTED: 'ثبت‌شده در دفتر کل',
  ACCRUED: 'دریافت‌شده و فاکتورنشده',
  PARTIALLY_MATCHED: 'تطبیق جزئی',
  MATCHED_PARTIAL: 'تطبیق جزئی',
  CLEARED: 'تسویه‌شده',
  // Integration delivery lifecycle (inbox + per-book deliveries).
  RECEIVED: 'دریافت‌شده',
  PROCESSING: 'در حال پردازش',
  PROCESSED: 'پردازش‌شده',
  UNVALUED: 'در انتظار مبنای بها',
  FAILED: 'ناموفق',
  DEAD_LETTER: 'متوقف‌شده پایانی',
  PARTIALLY_COMPLETED: 'تکمیل جزئی',
  PENDING: 'در انتظار',
  RETRY_WAIT: 'در انتظار تلاش دوباره',
  BLOCKED: 'مسدود — نیازمند اصلاح پیکربندی',
  QUARANTINED: 'قرنطینه',
};
const failureCategoryLabel: Record<string, string> = {
  TRANSIENT: 'خطای موقت',
  CONFIGURATION: 'نقص پیکربندی',
  VALIDATION: 'داده نامعتبر',
};
const methodLabel = (v?: string) =>
  v === 'FIFO'
    ? 'اولین صادره از اولین وارده'
    : v === 'WEIGHTED_AVERAGE'
      ? 'میانگین موزون'
      : 'تعریف نشده';
const amount = inventoryDecimalLabel;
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
  type = 'text',
  required = false,
}: {
  name: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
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
        type={type}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
function Records<T extends { id?: string; itemId?: string; warehouseId?: string | null }>({
  rows,
  columns,
}: {
  rows: T[];
  columns: { label: string; render: (r: T) => React.ReactNode }[];
}) {
  if (!rows.length)
    return <p className="py-6 text-muted-foreground">موردی برای نمایش وجود ندارد.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.label} className="whitespace-nowrap border-b p-3">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? (r.itemId ? `${r.itemId}:${r.warehouseId ?? ''}` : i)}>
              {columns.map((c) => (
                <td key={c.label} className="border-b border-border/50 p-3 align-top">
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export default function InventoryValuationView() {
  const books = useAccountingBooks();
  return <InventoryValuationBook key={books.bookId ?? 'none'} books={books} />;
}
function InventoryValuationBook({ books }: { books: ReturnType<typeof useAccountingBooks> }) {
  const { bookId } = books;
  const activeBook = useRef(bookId);
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const canRead = can('financial.inventoryval.read') && can('financial.ledger.operations');
  const permit = (p: string) =>
    can(`financial.inventoryval.${p}`) && can('financial.ledger.operations');
  const [tab, setTab] = useState<Tab>('overview');
  const [data, setData] = useState<{
    bookId: string;
    revision: number;
    policies: api.InventoryPolicy[];
    layers: api.InventoryLayer[];
    balances: api.InventoryBalance[];
    runs: api.InventoryRun[];
    grni: api.InventoryGrni[];
    recon: api.InventoryReconciliation;
  } | null>(null);
  const [loadFailure, setLoadFailure] = useState<{ revision: number; message: string } | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [postingResult, setPostingResult] = useState<{
    entryId?: string | null;
    layerId?: string;
    grniId?: string | null;
    cost?: string;
    replayed?: boolean;
  } | null>(null);
  const [revision, refresh] = useState(0);
  const [policy, setPolicy] = useState<api.InventoryPolicyInput>({
    method: 'FIFO',
    effectiveFrom: '',
    inventoryAccountId: '',
    grniAccountId: '',
    cogsAccountId: '',
    writeOffAccountId: '',
  });
  const [receiptMovement, setReceiptMovement] = useState<Record<string, string>>({});
  const [issueMovement, setIssueMovement] = useState<Record<string, string>>({});
  const movement = tab === 'issues' ? issueMovement : receiptMovement;
  const setMovement = tab === 'issues' ? setIssueMovement : setReceiptMovement;
  const [runForm, setRunForm] = useState({ periodId: '', businessDate: '' });
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof api.fetchInventoryRun>> | null>(
    null
  );
  const [grniFilter, setGrniFilter] = useState({
    status: '',
    purchaseLineId: '',
    supplierRef: '',
  });
  const [grniDetailId, setGrniDetailId] = useState('');
  const [grniMatches, setGrniMatches] = useState<api.InventoryGrniMatch[] | null>(null);
  const [matchForm, setMatchForm] = useState({
    id: '',
    apInvoiceId: '',
    apInvoiceLineId: '',
    quantity: '',
    invoiceAmount: '',
  });
  // Operations surface — tenant-scoped, fetched independently of book data.
  const [ops, setOps] = useState<{
    revision: number;
    items: api.InboxEvent[];
    health: api.IntegrationHealth[];
  } | null>(null);
  const [opsFailure, setOpsFailure] = useState<{ revision: number; message: string } | null>(null);
  const [opsDetail, setOpsDetail] = useState<api.InboxEventDetail | null>(null);
  const canOps = can('financial.ledger.operations');
  useEffect(() => {
    activeBook.current = bookId;
    return () => {
      activeBook.current = null;
    };
  }, [bookId]);
  useEffect(() => {
    let live = true;
    if (!bookId || !canRead) return;
    Promise.all([
      api.fetchInventoryPolicies(bookId),
      api.fetchInventoryLayers(bookId),
      api.fetchInventoryRuns(bookId),
      api.fetchInventoryGrni(bookId),
      api.fetchInventoryReconciliation(bookId),
      api.fetchInventoryBalances(bookId),
    ])
      .then(([p, l, r, g, recon, balances]) => {
        if (live)
          setData({
            bookId,
            revision,
            policies: p.items,
            layers: l.items,
            balances: balances.items,
            runs: r.items,
            grni: g.items,
            recon,
          });
      })
      .catch((e) => {
        if (live) setLoadFailure({ revision, message: accountingErrorMessage(e) });
      });
    return () => {
      live = false;
    };
  }, [bookId, canRead, revision, tab]);
  useEffect(() => {
    let live = true;
    if (tab !== 'operations' || !canRead) return;
    Promise.all([api.fetchIntegrationInbox(), api.fetchIntegrationHealth()])
      .then(([inbox, health]) => {
        if (live) setOps({ revision, items: inbox.items, health: health.items });
      })
      .catch((e) => {
        if (live) setOpsFailure({ revision, message: accountingErrorMessage(e) });
      });
    return () => {
      live = false;
    };
  }, [tab, canRead, revision]);
  const reload = () => {
    setError('');
    refresh((v) => v + 1);
  };
  const act = async (fn: () => Promise<unknown>, confirm = false) => {
    if (
      busy ||
      !bookId ||
      (confirm && !window.confirm('این عملیات اثر مالی یا انتشار تنظیمات دارد. آیا ادامه می‌دهید؟'))
    )
      return;
    setBusy(true);
    setError('');
    setMessage('');
    const requestedBook = bookId;
    try {
      await fn();
      if (activeBook.current === requestedBook) {
        setMessage('پاسخ عملیات از سرور دریافت شد.');
        reload();
      }
    } catch (e) {
      if (activeBook.current !== requestedBook) return;
      const code = (e as { details?: { code?: string } }).details?.code;
      const messages: Record<string, string> = {
        ACCOUNTING_INVENTORY_INSUFFICIENT_STOCK:
          'موجودی ارزش‌گذاری‌شده کافی نیست یا مصرف هم‌زمان رخ داده است. موجودی را بررسی کنید.',
        ACCOUNTING_INVENTORY_CONFIGURATION_REQUIRED:
          'سیاست منتشرشده یا حساب معتبر برای این دفتر وجود ندارد. تنظیمات مالی را بررسی کنید.',
        ACCOUNTING_REQUIRES_CONFIGURATION:
          'حساب موردنیاز برای ثبت انحراف قیمت تعریف نشده است. تنظیمات مالی را تکمیل کنید.',
        ACCOUNTING_INVENTORY_STATE_INVALID:
          'وضعیت رکورد اجازه این عملیات را نمی‌دهد. اطلاعات را تازه‌سازی کنید.',
        ACCOUNTING_INVENTORY_SNAPSHOT_STALE:
          'مانده ارزش‌گذاری پس از محاسبه تغییر کرده است. اجرای تازه‌ای ایجاد کنید و تأیید مستقل بگیرید.',
        ACCOUNTING_INVENTORY_INVALID:
          'اطلاعات ارزش‌گذاری معتبر نیست. مقدار، تاریخ و شناسه‌ها را بررسی کنید.',
        ACCOUNTING_SELF_APPROVAL_FORBIDDEN:
          'تهیه‌کننده نمی‌تواند درخواست خود را تأیید کند. تأیید کاربر مستقل لازم است.',
      };
      setError((code && messages[code]) || accountingErrorMessage(e));
    } finally {
      if (activeBook.current === requestedBook) setBusy(false);
    }
  };
  const current = canRead && data?.bookId === bookId && data.revision === revision ? data : null;
  const loadError = loadFailure?.revision === revision ? loadFailure.message : '';
  const loading = Boolean(bookId && canRead && !current && !loadError);
  const published = current?.policies.find((p) => p.status === 'PUBLISHED');
  const currencyCode = books.books.find((b) => b.id === bookId)?.functionalCurrencyCode;
  const journalRef = (id?: string | null) =>
    id && bookId ? (
      <Link
        className="text-primary underline underline-offset-4"
        data-testid={`inv-journal-${id}`}
        href={`/home/financial/accounting/entries/${encodeURIComponent(id)}?book=${encodeURIComponent(bookId)}`}
        aria-label="مشاهده سند دفتر کل"
      >
        {ref(id)}
      </Link>
    ) : (
      ref(id)
    );
  const outstandingGrni = current
    ? sumInventoryDecimalStrings(
        current.grni.filter((g) => g.status === 'ACCRUED').map((g) => g.accruedAmount)
      )
    : null;
  const setM = (key: string, value: string) => setMovement((m) => ({ ...m, [key]: value }));
  const accountFields = {
    inventoryAccountId: 'حساب موجودی',
    grniAccountId: 'حساب دریافت‌های فاکتورنشده',
    cogsAccountId: 'حساب بهای تمام‌شده فروش',
    writeOffAccountId: 'حساب هزینه اسقاط',
    purchaseVarianceAccountId: 'حساب انحراف قیمت (اختیاری)',
  } as const;
  return (
    <div dir="rtl" className="space-y-4 p-4 md:p-6" data-testid="inventory-valuation">
      <FinancialPageHeading
        title="ارزش‌گذاری موجودی"
        description="ارزش مالی موجودی در دفتر حسابداری؛ مستقل از ثبت مقدار فیزیکی انبار"
        actions={
          <BookPicker
            books={books.books}
            bookId={bookId}
            onChange={(id) => {
              if (!busy) books.setBookId(id);
            }}
          />
        }
      />
      <AccountingGate
        loading={books.loading}
        error={books.error}
        forbidden={books.forbidden || !canRead}
        books={books.books}
        onRetry={books.retry}
      >
        <div
          role="note"
          className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
        >
          رویدادهای انبار به‌صورت خودکار و بادوام به حسابداری رسیده و برای هر دفتر دارای سیاست
          منتشرشده پردازش می‌شوند. وضعیت رسید و تلاش‌های دوباره را در بخش «عملیات انتقال رویداد»
          ببینید.
        </div>
        <nav aria-label="بخش‌های ارزش‌گذاری" className="flex flex-wrap gap-2">
          {Object.entries(tabs).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={tab === key}
              className={tab === key ? primaryButtonClass : secondaryButtonClass}
              onClick={() => {
                setTab(key as Tab);
                setMessage('');
              }}
              data-testid={`inv-tab-${key}`}
            >
              {label}
            </button>
          ))}
        </nav>
        {(error || loadError) && (
          <div role="alert" className="text-destructive">
            {error || loadError}
            <button className={secondaryButtonClass} onClick={reload}>
              تلاش دوباره
            </button>
          </div>
        )}
        {message && <p role="status">{message}</p>}
        {postingResult && (
          <FinancialCard testId="inv-posting-result">
            <h2 className="mb-3 font-semibold">نتیجه ثبت مالی</h2>
            <dl className="grid gap-3 md:grid-cols-2">
              <div>
                <dt>سند دفتر کل</dt>
                <dd>{journalRef(postingResult.entryId)}</dd>
              </div>
              <div>
                <dt>لایه بها</dt>
                <dd>{ref(postingResult.layerId)}</dd>
              </div>
              <div>
                <dt>تعهد دریافت فاکتورنشده</dt>
                <dd>{ref(postingResult.grniId)}</dd>
              </div>
              {postingResult.cost != null && (
                <div>
                  <dt>بهای خروج طبق محاسبه سرور</dt>
                  <dd>{amount(postingResult.cost)}</dd>
                </div>
              )}
              {postingResult.replayed != null && (
                <div>
                  <dt>درخواست تکراری</dt>
                  <dd>{postingResult.replayed ? 'بله؛ اثر تکراری ثبت نشد.' : 'خیر'}</dd>
                </div>
              )}
            </dl>
          </FinancialCard>
        )}
        {loading && <p role="status">در حال بارگذاری اطلاعات…</p>}
        {current && (
          <FinancialCard>
            <h2 className="mb-4 text-base font-semibold">{tabs[tab]}</h2>
            {(tab === 'overview' || tab === 'reconcile') && (
              <div className="grid gap-4 md:grid-cols-3">
                <div className="rounded-xl border p-4">
                  <p>دفتر فعال</p>
                  {ref(bookId)}
                  <p className="mt-3">روش: {methodLabel(published?.method)}</p>
                  <p>آخرین اجرا: {states[current.runs[0]?.status] ?? 'بدون اجرا'}</p>
                  <p>ارز مبالغ: {ref(currencyCode)}</p>
                </div>
                {current.recon.configured ? (
                  <>
                    <div className="rounded-xl border p-4">
                      <p>ارزش موجودی حسابداری</p>
                      <strong>{amount(current.recon.valuedTotal)}</strong>
                      <p>مانده دفتر کل: {amount(current.recon.glBalance)}</p>
                    </div>
                    <div className="rounded-xl border p-4">
                      <p>اختلاف: {amount(current.recon.variance)}</p>
                      <strong>{current.recon.reconciled ? 'هماهنگ' : 'دارای مغایرت'}</strong>
                    </div>
                  </>
                ) : (
                  <p role="alert">
                    سیاست منتشرشده برای این دفتر وجود ندارد. تنظیمات ارزش‌گذاری را تکمیل کنید.
                  </p>
                )}
                <div className="rounded-xl border p-4">
                  <p>تعهدهای دریافت تسویه‌نشده</p>
                  <strong>{amount(outstandingGrni)}</strong>
                  <p className="text-xs text-muted-foreground">
                    جمع مبالغ تعهدهای دارای وضعیت تسویه‌نشده؛ معادل مانده حساب دفتر کل نیست.
                  </p>
                </div>
                <p className="text-sm text-muted-foreground md:col-span-3">
                  گزارش تفکیکی بهای تمام‌شده فروش، مانده تصویر دفتر کل و جزئیات مصرف لایه‌ها در
                  قرارداد فعلی ارائه نمی‌شود.
                </p>
              </div>
            )}
            {tab === 'policies' && (
              <>
                {permit('policy.manage') && (
                  <form
                    data-testid="inv-policy-form"
                    className="mb-6 grid gap-3 md:grid-cols-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void act(() => api.createInventoryPolicy(bookId!, policy));
                    }}
                  >
                    <div>
                      <span id="inv-method-label" className="mb-1 block text-sm">
                        روش ارزش‌گذاری
                      </span>
                      <CoreSelect
                        value={policy.method}
                        onChange={(v) =>
                          setPolicy((p) => ({ ...p, method: v as api.ValuationMethod }))
                        }
                        testId="inv-policy-method"
                        ariaLabelledBy="inv-method-label"
                        options={(['FIFO', 'WEIGHTED_AVERAGE'] as const).map((v) => ({
                          value: v,
                          label: methodLabel(v),
                        }))}
                      />
                    </div>
                    <Field
                      name="inv-effective-from"
                      label="تاریخ شروع اثر (میلادی)"
                      type="date"
                      required
                      value={policy.effectiveFrom}
                      onChange={(v) => setPolicy((p) => ({ ...p, effectiveFrom: v }))}
                    />
                    <Field
                      name="inv-effective-to"
                      label="تاریخ پایان اثر (میلادی، اختیاری)"
                      type="date"
                      value={policy.effectiveTo ?? ''}
                      onChange={(v) => setPolicy((p) => ({ ...p, effectiveTo: v || undefined }))}
                    />
                    {Object.entries(accountFields).map(([key, label]) => (
                      <div key={key}>
                        <span id={`inv-${key}-label`} className="mb-1 block text-sm">
                          {label}
                        </span>
                        <CoreSelect
                          value={policy[key as keyof typeof accountFields] ?? ''}
                          onChange={(v) => setPolicy((p) => ({ ...p, [key]: v || undefined }))}
                          testId={`inv-policy-${key}`}
                          ariaLabelledBy={`inv-${key}-label`}
                          options={[
                            { value: '', label: 'انتخاب حساب' },
                            ...accounts.map((a) => ({
                              value: a.accountIdentityId,
                              label: `${a.code} — ${a.title}`,
                            })),
                          ]}
                        />
                      </div>
                    ))}
                    <button
                      disabled={
                        busy ||
                        Object.keys(accountFields)
                          .slice(0, 4)
                          .some((k) => !policy[k as keyof typeof accountFields])
                      }
                      className={primaryButtonClass}
                    >
                      ایجاد پیش‌نویس سیاست
                    </button>
                  </form>
                )}
                <Records
                  rows={current.policies}
                  columns={[
                    { label: 'نسخه', render: (p) => toPersianDigits(p.versionNumber) },
                    { label: 'روش', render: (p) => methodLabel(p.method) },
                    { label: 'وضعیت', render: (p) => states[p.status] ?? p.status },
                    { label: 'شروع اثر', render: (p) => dateLabel(p.effectiveFrom) },
                    {
                      label: 'عملیات',
                      render: (p) => (
                        <div className="flex gap-2">
                          {(p.status === 'DRAFT' && permit('policy.manage')
                            ? ['validate']
                            : p.status === 'VALIDATED' && permit('policy.approve')
                              ? ['approve']
                              : p.status === 'APPROVED' && permit('policy.approve')
                                ? ['publish']
                                : []
                          ).map((a) => (
                            <button
                              key={a}
                              data-testid={`inv-policy-${a}-${p.id}`}
                              disabled={busy}
                              className={secondaryButtonClass}
                              onClick={() =>
                                act(
                                  () =>
                                    api.inventoryPolicyAction(
                                      bookId!,
                                      p.id,
                                      a as 'validate' | 'approve' | 'publish'
                                    ),
                                  a === 'publish'
                                )
                              }
                            >
                              {
                                {
                                  validate: 'اعتبارسنجی',
                                  approve: 'تأیید مستقل',
                                  publish: 'انتشار',
                                }[a as 'validate']
                              }
                            </button>
                          ))}
                        </div>
                      ),
                    },
                  ]}
                />
              </>
            )}
            {(tab === 'receipts' || tab === 'issues') &&
              (permit('post') ? (
                <form
                  className="grid gap-3 md:grid-cols-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const input = {
                      movementId: movement.movementId,
                      itemId: movement.itemId,
                      warehouseId: movement.warehouseId,
                      quantity: movement.quantity,
                      businessDate: movement.businessDate,
                      sourceType: movement.sourceType || undefined,
                      sourceId: movement.sourceId || undefined,
                    };
                    void act(async () => {
                      const result =
                        tab === 'receipts'
                          ? await api.postInventoryReceipt(bookId!, {
                              ...input,
                              unitCost: movement.unitCost,
                              receiptLineId: movement.receiptLineId || undefined,
                              purchaseLineId: movement.purchaseLineId || undefined,
                              purchaseDocumentId: movement.purchaseDocumentId || undefined,
                            })
                          : await api.postInventoryIssue(bookId!, {
                              ...input,
                              expense: movement.expense === 'WRITE_OFF' ? 'WRITE_OFF' : 'COGS',
                            });
                      setPostingResult(result);
                    }, true);
                  }}
                >
                  <p className="text-sm md:col-span-2">
                    شناسه حرکت واقعی را وارد کنید. برای تلاش دوباره همان شناسه را نگه دارید؛ شناسه
                    ساختگی تولید نمی‌شود. مبالغ به ارز دفتر هستند.
                  </p>
                  {Object.entries({
                    movementId: 'شناسه حرکت',
                    itemId: 'شناسه کالا',
                    warehouseId: 'شناسه انبار',
                    quantity: 'مقدار',
                    businessDate: 'تاریخ عملیات (میلادی)',
                    ...(tab === 'receipts'
                      ? {
                          unitCost: 'بهای واحد',
                          receiptLineId: 'شناسه ردیف رسید (اختیاری)',
                          purchaseLineId: 'شناسه ردیف خرید (اختیاری)',
                          purchaseDocumentId: 'شناسه سند خرید (اختیاری)',
                        }
                      : {}),
                    sourceType: 'نوع مرجع (اختیاری)',
                    sourceId: 'شناسه مرجع (اختیاری)',
                  }).map(([key, label]) => (
                    <Field
                      key={key}
                      name={`inv-${tab}-${key}`}
                      label={label}
                      type={key === 'businessDate' ? 'date' : 'text'}
                      required={[
                        'movementId',
                        'itemId',
                        'warehouseId',
                        'quantity',
                        'businessDate',
                        'unitCost',
                      ].includes(key)}
                      value={movement[key] ?? ''}
                      onChange={(v) => setM(key, v)}
                    />
                  ))}
                  {tab === 'issues' && (
                    <div>
                      <span id="inv-expense-label">نوع هزینه</span>
                      <CoreSelect
                        value={movement.expense ?? 'COGS'}
                        onChange={(v) => setM('expense', v)}
                        ariaLabelledBy="inv-expense-label"
                        options={[
                          { value: 'COGS', label: 'بهای تمام‌شده فروش' },
                          { value: 'WRITE_OFF', label: 'هزینه اسقاط' },
                        ]}
                      />
                    </div>
                  )}
                  <button className={primaryButtonClass} disabled={busy || !published}>
                    {tab === 'receipts' ? 'ثبت مالی رسید' : 'ثبت مالی حواله'}
                  </button>
                </form>
              ) : (
                <p>شما مجوز ثبت مالی حرکت را ندارید.</p>
              ))}
            {tab === 'layers' && (
              <>
                <h3 className="mb-3 font-semibold">مانده‌های ارزش‌گذاری حسابداری</h3>
                <p className="mb-3 text-sm text-muted-foreground">
                  این مقادیر جایگزین موجودی فیزیکی سامانه انبار نیستند. در روش میانگین موزون، تخصیص
                  مصرف به لایه‌های دریافت در قرارداد فعلی ارائه نمی‌شود؛ مانده معتبر ارزش‌گذاری در
                  جدول زیر نمایش داده می‌شود.
                </p>
                <Records
                  rows={current.balances}
                  columns={[
                    { label: 'کالا', render: (b) => ref(b.itemId) },
                    { label: 'انبار', render: (b) => ref(b.warehouseId) },
                    { label: 'مقدار ارزش‌گذاری‌شده', render: (b) => amount(b.quantity) },
                    { label: 'ارزش ثبت‌شده', render: (b) => amount(b.value) },
                  ]}
                />
                <h3 className="my-3 font-semibold">لایه‌های دریافت</h3>
                <Records
                  rows={current.layers}
                  columns={[
                    { label: 'مرجع دریافت', render: (l) => ref(l.sourceMovementId) },
                    { label: 'کالا', render: (l) => ref(l.itemId) },
                    { label: 'انبار', render: (l) => ref(l.warehouseId) },
                    { label: 'مقدار دریافت', render: (l) => amount(l.quantityReceived) },
                    {
                      label: 'مقدار باقی‌مانده',
                      render: (l) =>
                        published?.method === 'FIFO'
                          ? amount(l.quantityRemaining)
                          : 'مانده تراز را ببینید',
                    },
                    { label: 'بهای واحد', render: (l) => amount(l.unitCost) },
                    { label: 'تاریخ', render: (l) => dateLabel(l.businessDate) },
                    { label: 'نسخه سیاست', render: (l) => ref(l.policyVersionId) },
                  ]}
                />
              </>
            )}
            {tab === 'runs' && (
              <>
                {permit('run.calculate') && (
                  <form
                    className="mb-4 grid gap-3 md:grid-cols-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void act(() => api.createInventoryRun(bookId!, runForm));
                    }}
                  >
                    <Field
                      name="inv-period"
                      label="شناسه دوره"
                      required
                      value={runForm.periodId}
                      onChange={(v) => setRunForm((f) => ({ ...f, periodId: v }))}
                    />
                    <Field
                      name="inv-run-date"
                      label="تاریخ اجرا (میلادی)"
                      type="date"
                      required
                      value={runForm.businessDate}
                      onChange={(v) => setRunForm((f) => ({ ...f, businessDate: v }))}
                    />
                    <button className={primaryButtonClass} disabled={busy}>
                      ایجاد اجرا
                    </button>
                  </form>
                )}
                <Records
                  rows={current.runs}
                  columns={[
                    { label: 'شناسه', render: (r) => ref(r.id) },
                    { label: 'وضعیت', render: (r) => states[r.status] ?? r.status },
                    { label: 'ارزش ثبت‌شده', render: (r) => amount(r.totalValue) },
                    { label: 'سند دفتر کل', render: (r) => journalRef(r.postedEntryId) },
                    {
                      label: 'عملیات',
                      render: (r) => (
                        <div className="flex flex-wrap gap-2">
                          <button
                            className={secondaryButtonClass}
                            disabled={busy}
                            onClick={() =>
                              act(async () => {
                                setDetail(await api.fetchInventoryRun(bookId!, r.id));
                              })
                            }
                          >
                            جزئیات
                          </button>
                          {(r.status === 'DRAFT' && permit('run.calculate')
                            ? ['calculate']
                            : r.status === 'CALCULATED' && permit('run.calculate')
                              ? ['validate']
                              : r.status === 'VALIDATED' && permit('run.approve')
                                ? ['approve']
                                : r.status === 'APPROVED' && permit('run.execute')
                                  ? ['post']
                                  : []
                          ).map((a) => (
                            <button
                              key={a}
                              data-testid={`inv-run-${a}-${r.id}`}
                              disabled={busy}
                              className={secondaryButtonClass}
                              onClick={() =>
                                act(
                                  () =>
                                    api.inventoryRunAction(
                                      bookId!,
                                      r.id,
                                      a as 'calculate' | 'validate' | 'approve' | 'post'
                                    ),
                                  a === 'post'
                                )
                              }
                            >
                              {
                                {
                                  calculate: 'محاسبه',
                                  validate: 'اعتبارسنجی',
                                  approve: 'تأیید مستقل',
                                  post: 'ثبت در دفتر کل',
                                }[a as 'calculate']
                              }
                            </button>
                          ))}
                        </div>
                      ),
                    },
                  ]}
                />
                {detail && (
                  <Records
                    rows={detail.lines}
                    columns={[
                      { label: 'کالا', render: (l) => ref(l.itemId) },
                      { label: 'انبار', render: (l) => ref(l.warehouseId) },
                      { label: 'مقدار ارزش‌گذاری‌شده', render: (l) => amount(l.baseQuantity) },
                      { label: 'بهای واحد', render: (l) => amount(l.unitCost) },
                      { label: 'بهای کل', render: (l) => amount(l.totalCost) },
                    ]}
                  />
                )}
              </>
            )}
            {tab === 'grni' && (
              <>
                <p className="mb-4 text-sm text-muted-foreground">
                  تطبیق ردیف فاکتور خرید با کالای دریافت‌شده فاکتورنشده پشتیبانی می‌شود؛ تطبیق جزئی
                  یا کامل، با سقف مقدار باقی‌مانده و مبلغ خالص ردیف. مبالغ به ارز دفتر هستند و مالیات
                  از مبلغ تطبیق تفکیک می‌شود.
                </p>
                <div className="mb-4 grid gap-3 md:grid-cols-3" data-testid="inv-grni-filters">
                  <div>
                    <span id="inv-grni-status-label" className="mb-1 block text-sm">
                      وضعیت تطبیق
                    </span>
                    <CoreSelect
                      value={grniFilter.status}
                      onChange={(v) => setGrniFilter((f) => ({ ...f, status: v }))}
                      ariaLabelledBy="inv-grni-status-label"
                      options={[
                        { value: '', label: 'همه' },
                        { value: 'ACCRUED', label: states.ACCRUED },
                        { value: 'PARTIALLY_MATCHED', label: states.PARTIALLY_MATCHED },
                        { value: 'CLEARED', label: states.CLEARED },
                      ]}
                    />
                  </div>
                  <Field
                    name="inv-grni-filter-line"
                    label="شناسه ردیف خرید"
                    value={grniFilter.purchaseLineId}
                    onChange={(v) => setGrniFilter((f) => ({ ...f, purchaseLineId: v }))}
                  />
                  <Field
                    name="inv-grni-filter-supplier"
                    label="مرجع تأمین‌کننده"
                    value={grniFilter.supplierRef}
                    onChange={(v) => setGrniFilter((f) => ({ ...f, supplierRef: v }))}
                  />
                </div>
                <Records
                  rows={current.grni.filter(
                    (g) =>
                      (!grniFilter.status || g.status === grniFilter.status) &&
                      (!grniFilter.purchaseLineId ||
                        g.purchaseLineId.includes(grniFilter.purchaseLineId)) &&
                      (!grniFilter.supplierRef ||
                        (g.supplierRef ?? '').includes(grniFilter.supplierRef))
                  )}
                  columns={[
                    { label: 'رسید', render: (g) => ref(g.receiptLineId) },
                    { label: 'سند خرید', render: (g) => ref(g.purchaseDocumentId) },
                    { label: 'ردیف خرید', render: (g) => ref(g.purchaseLineId) },
                    { label: 'تأمین‌کننده', render: (g) => ref(g.supplierRef) },
                    { label: 'مقدار دریافت', render: (g) => amount(g.quantity) },
                    {
                      label: 'مقدار تطبیق‌شده',
                      render: (g) => amount(g.matchedQuantity ?? '0'),
                    },
                    {
                      label: 'مقدار باقی‌مانده',
                      render: (g) =>
                        amount(
                          subtractInventoryDecimalStrings(g.quantity, g.matchedQuantity ?? '0')
                        ),
                    },
                    { label: 'مبلغ تعهد', render: (g) => amount(g.accruedAmount) },
                    {
                      label: 'مبلغ تطبیق‌شده',
                      render: (g) => amount(g.matchedInvoiceAmount ?? '0'),
                    },
                    {
                      label: 'مبلغ باقی‌مانده',
                      render: (g) =>
                        amount(
                          subtractInventoryDecimalStrings(
                            g.accruedAmount,
                            g.matchedInvoiceAmount ?? '0'
                          )
                        ),
                    },
                    { label: 'اختلاف قیمت', render: (g) => amount(g.priceVarianceAmount) },
                    { label: 'وضعیت', render: (g) => states[g.status] ?? g.status },
                    {
                      label: 'عملیات',
                      render: (g) => (
                        <div className="flex flex-wrap gap-2">
                          <button
                            className={secondaryButtonClass}
                            data-testid={`inv-grni-detail-${g.id}`}
                            onClick={() => {
                              if (grniDetailId === g.id) {
                                setGrniDetailId('');
                                setGrniMatches(null);
                                return;
                              }
                              setGrniDetailId(g.id);
                              setGrniMatches(null);
                              void api
                                .fetchGrniMatches(bookId!, g.id)
                                .then((r) => setGrniMatches(r.items))
                                .catch((e) => setError(accountingErrorMessage(e)));
                            }}
                          >
                            جزئیات
                          </button>
                          {permit('post') &&
                          ['ACCRUED', 'PARTIALLY_MATCHED'].includes(g.status) ? (
                            <button
                              className={secondaryButtonClass}
                              data-testid={`inv-grni-match-${g.id}`}
                              onClick={() =>
                                setMatchForm({
                                  id: g.id,
                                  apInvoiceId: '',
                                  apInvoiceLineId: '',
                                  quantity: subtractInventoryDecimalStrings(
                                    g.quantity,
                                    g.matchedQuantity ?? '0'
                                  ) ?? '',
                                  invoiceAmount: subtractInventoryDecimalStrings(
                                    g.accruedAmount,
                                    g.matchedInvoiceAmount ?? '0'
                                  ) ?? '',
                                })
                              }
                            >
                              تطبیق با فاکتور
                            </button>
                          ) : (
                            journalRef(g.clearedEntryId)
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
                {grniDetailId &&
                  (() => {
                    const g = current.grni.find((x) => x.id === grniDetailId);
                    if (!g) return null;
                    return (
                      <div
                        className="mt-4 rounded border border-border/50 p-4"
                        data-testid="inv-grni-detail"
                      >
                        <h3 className="mb-3 font-semibold">جزئیات تعهد دریافت</h3>
                        <dl className="mb-4 grid gap-2 text-sm md:grid-cols-2">
                          {(
                            [
                              ['شناسه تعهد', g.id],
                              ['شناسه حرکت رسید', g.receiptLineId],
                              ['سند خرید', g.purchaseDocumentId],
                              ['ردیف خرید', g.purchaseLineId],
                              ['کالا', g.itemId],
                              ['انبار', g.warehouseId ?? '—'],
                              ['سند ثبت تعهد', g.accrualEntryId ?? '—'],
                              ['فاکتور تسویه‌کننده', g.clearedByInvoiceId ?? '—'],
                            ] as const
                          ).map(([k, v]) => (
                            <div key={k} className="flex gap-2">
                              <dt className="text-muted-foreground">{k}:</dt>
                              <dd>{ref(v)}</dd>
                            </div>
                          ))}
                        </dl>
                        <h4 className="mb-2 text-sm font-semibold">تاریخچه تطبیق</h4>
                        {grniMatches === null ? (
                          <p className="py-3 text-sm text-muted-foreground">در حال دریافت…</p>
                        ) : (
                          <Records
                            rows={grniMatches}
                            columns={[
                              { label: 'فاکتور', render: (m) => ref(m.apInvoiceId) },
                              { label: 'ردیف فاکتور', render: (m) => ref(m.apInvoiceLineId) },
                              { label: 'مقدار', render: (m) => amount(m.quantity) },
                              { label: 'مبلغ فاکتور', render: (m) => amount(m.invoiceAmount) },
                              { label: 'مبلغ تعهد', render: (m) => amount(m.accrualAmount) },
                              { label: 'اختلاف قیمت', render: (m) => amount(m.varianceAmount) },
                              {
                                label: 'سند اختلاف',
                                render: (m) => journalRef(m.varianceEntryId),
                              },
                              { label: 'تاریخ', render: (m) => dateLabel(m.createdAt) },
                            ]}
                          />
                        )}
                      </div>
                    );
                  })()}
                {matchForm.id && permit('post') && (
                  <form
                    className="mt-4 grid gap-3 md:grid-cols-3"
                    data-testid="inv-grni-match-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const { id, ...input } = matchForm;
                      void act(async () => {
                        const result = await api.matchInventoryGrni(bookId!, id, input);
                        setPostingResult(result);
                        setMatchForm({
                          id: '',
                          apInvoiceId: '',
                          apInvoiceLineId: '',
                          quantity: '',
                          invoiceAmount: '',
                        });
                        setGrniMatches(null);
                      }, true);
                    }}
                  >
                    <p className="text-sm md:col-span-3">
                      مقدار و مبلغ پیش‌فرض، باقی‌مانده تعهد است و قابل کاهش برای تطبیق جزئی است؛
                      تأیید نهایی با سرور است.
                    </p>
                    {(
                      [
                        'apInvoiceId',
                        'apInvoiceLineId',
                        'quantity',
                        'invoiceAmount',
                      ] as const
                    ).map((k) => (
                      <Field
                        key={k}
                        name={`inv-match-${k}`}
                        label={
                          {
                            apInvoiceId: 'شناسه فاکتور خرید',
                            apInvoiceLineId: 'شناسه ردیف فاکتور',
                            quantity: 'مقدار تطبیق',
                            invoiceAmount: 'مبلغ خالص فاکتور',
                          }[k]
                        }
                        required
                        value={matchForm[k]}
                        onChange={(v) => setMatchForm((c) => ({ ...c, [k]: v }))}
                      />
                    ))}
                    <button disabled={busy} className={primaryButtonClass}>
                      ثبت تطبیق
                    </button>
                  </form>
                )}
              </>
            )}
          </FinancialCard>
        )}
        {tab === 'operations' && canRead && (
          <FinancialCard testId="inv-ops">
            <h2 className="mb-4 text-base font-semibold">عملیات انتقال رویداد به حسابداری</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              وضعیت رسید هر رویداد انبار به حسابداری و نتیجه پردازش آن به‌تفکیک هر دفتر. تلاش
              دوباره و قرنطینه فقط برای مجری عملیات دفتر فعال است.
            </p>
            {opsFailure?.revision === revision && (
              <div role="alert" className="text-destructive">
                {opsFailure.message}
                <button className={secondaryButtonClass} onClick={reload}>
                  تلاش دوباره
                </button>
              </div>
            )}
            {ops?.revision === revision ? (
              <>
                <div className="mb-4 grid gap-3 md:grid-cols-4" data-testid="inv-ops-health">
                  {ops.health
                    .filter((h) => h.status !== 'PROCESSED')
                    .map((h) => (
                      <div key={h.status} className="rounded-xl border p-3">
                        <p className="text-xs">{states[h.status] ?? h.status}</p>
                        <strong data-testid={`inv-ops-health-${h.status}`}>
                          {toPersianDigits(h.count)}
                        </strong>
                      </div>
                    ))}
                </div>
                {(canOps || can('financial.inventoryval.post')) && (
                  <button
                    data-testid="inv-ops-tick"
                    disabled={busy}
                    className={secondaryButtonClass}
                    onClick={() =>
                      void act(async () => {
                        const r = await api.integrationTick();
                        setMessage(
                          `چرخه پردازش اجرا شد — تلاش: ${toPersianDigits(r.claimed)}، تحویل: ${toPersianDigits(r.delivered)}، پردازش‌شده: ${toPersianDigits(r.processed)}`
                        );
                      })
                    }
                  >
                    اجرای چرخه پردازش
                  </button>
                )}
                <Records
                  rows={ops.items}
                  columns={[
                    { label: 'نوع رویداد', render: (r) => ref(r.eventType) },
                    {
                      label: 'وضعیت',
                      render: (r) => (
                        <span data-testid={`inv-ops-status-${r.id}`}>
                          {states[r.status] ?? r.status}
                        </span>
                      ),
                    },
                    { label: 'تلاش‌ها', render: (r) => toPersianDigits(r.attempts) },
                    {
                      label: 'تلاش بعدی',
                      render: (r) =>
                        r.nextRetryAt ? dateLabel(r.nextRetryAt) : '—',
                    },
                    { label: 'آخرین خطا', render: (r) => ref(r.lastError) },
                    {
                      label: 'عملیات',
                      render: (r) => (
                        <div className="flex flex-wrap gap-2">
                          <button
                            data-testid={`inv-ops-inspect-${r.id}`}
                            className={secondaryButtonClass}
                            onClick={() =>
                              void act(async () => {
                                setOpsDetail(await api.fetchIntegrationDetail(r.id));
                              })
                            }
                          >
                            جزئیات
                          </button>
                          {canOps && r.status !== 'PROCESSED' && (
                            <>
                              <button
                                data-testid={`inv-ops-requeue-${r.id}`}
                                disabled={busy}
                                className={secondaryButtonClass}
                                onClick={() =>
                                  void act(
                                    () =>
                                      api.requeueIntegrationEvent(r.id, {
                                        reason: 'operator requeue via UI',
                                      }),
                                    true
                                  )
                                }
                              >
                                تلاش دوباره
                              </button>
                              <button
                                data-testid={`inv-ops-quarantine-${r.id}`}
                                disabled={busy}
                                className={secondaryButtonClass}
                                onClick={() =>
                                  void act(
                                    () =>
                                      api.quarantineIntegrationEvent(r.id, {
                                        reason: 'operator quarantine via UI',
                                      }),
                                    true
                                  )
                                }
                              >
                                قرنطینه
                              </button>
                            </>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
                {opsDetail && (
                  <div
                    data-testid="inv-ops-detail"
                    className="mt-4 rounded-xl border p-4"
                  >
                    <h3 className="mb-3 font-semibold">پردازش به‌تفکیک دفتر</h3>
                    <dl className="mb-3 grid gap-2 text-sm md:grid-cols-3">
                      <div>
                        <dt>شناسه رویداد منشأ</dt>
                        <dd>{ref(opsDetail.inbox.sourceEventId)}</dd>
                      </div>
                      <div>
                        <dt>شناسه همبستگی</dt>
                        <dd>{ref(opsDetail.inbox.correlationId)}</dd>
                      </div>
                      <div>
                        <dt>حرکت منشأ</dt>
                        <dd>{ref(opsDetail.inbox.sourceMovementId)}</dd>
                      </div>
                    </dl>
                    <Records
                      rows={opsDetail.deliveries}
                      columns={[
                        { label: 'دفتر', render: (d) => ref(d.bookId) },
                        {
                          label: 'سیاست / روش',
                          render: (d) =>
                            `نسخه ${toPersianDigits(d.policyVersion)} — ${methodLabel(d.method)}`,
                        },
                        {
                          label: 'وضعیت',
                          render: (d) => (
                            <span data-testid={`inv-ops-delivery-status-${d.id}`}>
                              {states[d.status] ?? d.status}
                            </span>
                          ),
                        },
                        {
                          label: 'دسته خطا',
                          render: (d) =>
                            d.failureCategory
                              ? `${failureCategoryLabel[d.failureCategory] ?? d.failureCategory} (${d.failureCode ?? '—'})`
                              : '—',
                        },
                        { label: 'تلاش‌ها', render: (d) => toPersianDigits(d.attempts) },
                        {
                          label: 'سند دفتر کل',
                          render: (d) => journalRef(d.journalEntryId),
                        },
                        {
                          label: 'بازیابی دستی',
                          render: (d) =>
                            d.replayCount
                              ? `${toPersianDigits(d.replayCount)} بار — ${ref(d.replayedBy)}`
                              : '—',
                        },
                        {
                          label: 'عملیات',
                          render: (d) =>
                            canOps && d.status !== 'PROCESSED' ? (
                              <button
                                data-testid={`inv-ops-delivery-requeue-${d.id}`}
                                disabled={busy}
                                className={secondaryButtonClass}
                                onClick={() =>
                                  void act(
                                    () =>
                                      api
                                        .requeueIntegrationEvent(d.inboxId, {
                                          bookId: d.bookId,
                                          reason: 'operator per-book requeue via UI',
                                        })
                                        .then(() =>
                                          api
                                            .fetchIntegrationDetail(d.inboxId)
                                            .then(setOpsDetail)
                                        ),
                                    true
                                  )
                                }
                              >
                                تلاش دوباره این دفتر
                              </button>
                            ) : (
                              '—'
                            ),
                        },
                      ]}
                    />
                  </div>
                )}
              </>
            ) : (
              !opsFailure && <p role="status">در حال بارگذاری اطلاعات…</p>
            )}
          </FinancialCard>
        )}
      </AccountingGate>
    </div>
  );
}
