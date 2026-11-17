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
  primaryButtonClass,
  dangerButtonClass,
  accountingErrorMessage,
} from './accounting-ui';
import { subledgerApi, type SubledgerSide } from './subledger';
import type { SubledgerInvoice } from '@/lib/accounting-api';
import * as invApi from '@/lib/inventory-valuation-api';
import {
  inventoryDecimalLabel,
  subtractInventoryDecimalStrings,
} from '@/lib/inventory-valuation-format';
import { dateLabel, moneyLabel } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { useNotice, Notice, fieldClass, secondaryButtonClass } from './accounting-ui';

export default function SubledgerInvoiceDetailView({
  side,
  invoiceId,
}: {
  side: SubledgerSide;
  invoiceId: string;
}) {
  const api = subledgerApi(side);
  const params = useSearchParams();
  const booksState = useAccountingBooks();
  const { books } = booksState;
  const accounts = useAccounts(booksState.bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();
  const bookId = booksState.bookId ?? params.get('book');

  const [invoice, setInvoice] = useState<SubledgerInvoice | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!bookId) return;
    setLoading(true);
    setError(null);
    api.getInvoice(bookId, invoiceId)
      .then((r) => setInvoice(r.invoice))
      .catch(setError)
      .finally(() => setLoading(false));
  }, [bookId, invoiceId, api]);

  useEffect(() => {
    Promise.resolve().then(load);
  }, [load]);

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

  const status = invoice?.status;
  const noun = side === 'ap' ? 'فاکتور خرید' : 'فاکتور فروش';

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="invoice-heading"
        title={invoice ? `${noun} ${invoice.invoiceNumber}` : noun}
        description="جزئیات سند و عملیات چرخه عمر"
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
        {invoice ? (
          <div className="space-y-6">
            <FinancialCard testId="invoice-facts">
              <FactGrid
                facts={[
                  ['شماره', invoice.invoiceNumber],
                  ['طرف حساب', invoice.partyName ?? invoice.partyNameSnapshot ?? invoice.partyId],
                  ['تاریخ', dateLabel(invoice.businessDate)],
                  ['سررسید', dateLabel(invoice.dueDate)],
                  ['ارز', invoice.currencyCode],
                  ['مبلغ کل', moneyLabel(invoice.totalAmount)],
                  ['مالیات', moneyLabel(invoice.taxTotal)],
                  ['مانده', moneyLabel(invoice.outstanding)],
                  ['وضعیت', <AccountingStatusPill key="s" status={invoice.status} />],
                  ['سند دفتر کل', invoice.postedEntryId ?? '—'],
                  ['مرجع طرف', invoice.partyRefSnapshot ?? '—'],
                ]}
              />
            </FinancialCard>

            <FinancialCard testId="invoice-lines">
              <DataTable
                rowKey={(r) => String((r as { lineNo: number }).lineNo)}
                columns={[
                  { title: 'ردیف', render: (r) => toPersianDigits((r as { lineNo: number }).lineNo) },
                  { title: 'حساب', render: (r) => accountTitle((r as { accountIdentityId: string }).accountIdentityId) },
                  { title: 'مبلغ', render: (r) => moneyLabel((r as { amount: string }).amount) },
                  { title: 'شرح', render: (r) => (r as { description?: string }).description ?? '—' },
                  {
                    title: 'ردیف خرید',
                    render: (r) =>
                      (r as { purchaseLineId?: string | null }).purchaseLineId ? (
                        <bdi dir="ltr" className="break-all font-mono text-xs">
                          {(r as { purchaseLineId?: string | null }).purchaseLineId}
                        </bdi>
                      ) : (
                        '—'
                      ),
                  },
                ]}
                rows={(invoice.lines ?? [])}
              />
            </FinancialCard>

            {side === 'ap' &&
              (invoice.lines ?? []).some((l) => l.purchaseLineId) && (
                <GrniMatchingCard
                  bookId={bookId!}
                  invoice={invoice}
                  canMatch={can('financial.inventoryval.post')}
                  onMatched={() => {
                    setNotice('تطبیق از سرور تأیید شد.');
                    load();
                  }}
                />
              )}

            <FinancialCard testId="invoice-actions">
              <h2 className="mb-3 text-base font-semibold">عملیات</h2>
              <ActionBar>
                {status === 'DRAFT' && can(api.managePerm) && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.submitInvoice(bookId!, invoiceId), 'ارسال شد')}
                    data-testid="submit-invoice"
                  >
                    ارسال برای تأیید
                  </button>
                )}
                {status === 'SUBMITTED' && can(api.approvePerm) && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.approveInvoice(bookId!, invoiceId), 'تأیید شد')}
                    data-testid="approve-invoice"
                  >
                    تأیید
                  </button>
                )}
                {status === 'APPROVED' && can(api.managePerm) && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.postInvoice(bookId!, invoiceId), 'ثبت قطعی شد')}
                    data-testid="post-invoice"
                  >
                    ثبت قطعی
                  </button>
                )}
                {['DRAFT', 'SUBMITTED'].includes(status ?? '') && can(api.managePerm) && (
                  <button
                    className={dangerButtonClass}
                    disabled={busy}
                    onClick={() => act(() => api.voidInvoice(bookId!, invoiceId), 'باطل شد')}
                    data-testid="void-invoice"
                  >
                    ابطال
                  </button>
                )}
                {status === 'POSTED' && (
                  <span className="text-xs text-muted-foreground" data-testid="posted-immutable">
                    سند ثبت قطعی قابل ویرایش نیست؛ اصلاح فقط از مسیر مجاز دفتر کل انجام می‌شود.
                  </span>
                )}
              </ActionBar>
              <Notice note={notice} />
            {actionError && (
                <p className="mt-3 text-sm text-destructive" data-testid="invoice-action-error">
                  {actionError}
                </p>
              )}
            </FinancialCard>
          </div>
        ) : (
          <FinancialEmptyState testId="invoice-empty" message={`${noun}ی یافت نشد.`} />
        )}
      </AccountingGate>
    </div>
  );
}

const grniStateLabel: Record<string, string> = {
  ACCRUED: 'دریافت‌شده و فاکتورنشده',
  PARTIALLY_MATCHED: 'تطبیق جزئی',
  MATCHED_PARTIAL: 'تطبیق جزئی',
  CLEARED: 'تسویه‌شده',
};
const grniRef = (v?: string | null) => (
  <bdi dir="ltr" className="break-all font-mono text-xs">
    {v || '—'}
  </bdi>
);

function GrniMatchingCard({
  bookId,
  invoice,
  canMatch,
  onMatched,
}: {
  bookId: string;
  invoice: SubledgerInvoice;
  canMatch: boolean;
  onMatched: () => void;
}) {
  const purchaseLines = (invoice.lines ?? []).filter((l) => l.purchaseLineId);
  const [accruals, setAccruals] = useState<Record<string, invApi.InventoryGrni[]>>({});
  const [matches, setMatches] = useState<Record<string, invApi.InventoryGrniMatch[]>>({});
  const [loadError, setLoadError] = useState('');
  const [matchError, setMatchError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<{
    grniId: string;
    lineId: string;
    quantity: string;
    invoiceAmount: string;
  } | null>(null);

  const load = useCallback(() => {
    setLoadError('');
    const ids = [...new Set(purchaseLines.map((l) => l.purchaseLineId!))];
    Promise.all(
      ids.map((id) =>
        invApi.fetchInventoryGrni(bookId, { purchaseLineId: id }).then((r) => [id, r.items] as const)
      )
    )
      .then(async (pairs) => {
        const acc: Record<string, invApi.InventoryGrni[]> = {};
        for (const [id, items] of pairs) acc[id] = items;
        setAccruals(acc);
        const all = pairs.flatMap(([, items]) => items);
        const matchPairs = await Promise.all(
          all.map((g) => invApi.fetchGrniMatches(bookId, g.id).then((r) => [g.id, r.items] as const))
        );
        const mm: Record<string, invApi.InventoryGrniMatch[]> = {};
        for (const [id, items] of matchPairs) mm[id] = items;
        setMatches(mm);
      })
      .catch((e) => setLoadError(accountingErrorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, invoice.id]);

  useEffect(() => {
    Promise.resolve().then(load);
  }, [load]);

  const submit = () => {
    if (!form) return;
    if (
      !window.confirm('این عملیات اثر مالی دارد و پس از تأیید سرور ثبت می‌شود. آیا ادامه می‌دهید؟')
    )
      return;
    setBusy(true);
    setMatchError('');
    invApi
      .matchInventoryGrni(bookId, form.grniId, {
        apInvoiceId: invoice.id,
        apInvoiceLineId: form.lineId,
        quantity: form.quantity,
        invoiceAmount: form.invoiceAmount,
      })
      .then(() => {
        setForm(null);
        load();
        onMatched();
      })
      .catch((e) => setMatchError(accountingErrorMessage(e)))
      .finally(() => setBusy(false));
  };

  return (
    <FinancialCard testId="grni-matching">
      <h2 className="mb-3 text-base font-semibold">تطبیق با کالای دریافت‌شده فاکتورنشده</h2>
      {loadError && (
        <p className="mb-3 text-sm text-destructive" data-testid="grni-load-error">
          {loadError}
        </p>
      )}
      {purchaseLines.map((line) => {
        const rows = accruals[line.purchaseLineId!] ?? [];
        return (
          <div key={line.id} className="mb-6" data-testid={`grni-line-${line.id}`}>
            <h3 className="mb-2 text-sm font-semibold">
              ردیف {toPersianDigits(line.lineNo)} — ردیف خرید {grniRef(line.purchaseLineId)}
            </h3>
            <dl className="mb-3 grid gap-2 text-sm md:grid-cols-3">
              <div className="flex gap-2">
                <dt className="text-muted-foreground">مقدار فاکتور:</dt>
                <dd>{inventoryDecimalLabel(line.quantity)}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-muted-foreground">بهای واحد:</dt>
                <dd>{inventoryDecimalLabel(line.unitPrice)}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="text-muted-foreground">مبلغ خالص ردیف:</dt>
                <dd>{inventoryDecimalLabel(line.amount)}</dd>
              </div>
            </dl>
            {!rows.length ? (
              <p className="py-2 text-sm text-muted-foreground">
                تعهد دریافت فاکتورنشده‌ای برای این ردیف یافت نشد.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-sm">
                  <thead>
                    <tr>
                      {[
                        'رسید',
                        'سند خرید',
                        'مقدار دریافت',
                        'مقدار تطبیق‌شده',
                        'مقدار باقی‌مانده',
                        'مبلغ تعهد',
                        'مبلغ تطبیق‌شده',
                        'اختلاف قیمت',
                        'وضعیت',
                        'عملیات',
                      ].map((h) => (
                        <th key={h} className="whitespace-nowrap border-b p-2">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((g) => (
                      <tr key={g.id}>
                        <td className="border-b border-border/50 p-2">{grniRef(g.receiptLineId)}</td>
                        <td className="border-b border-border/50 p-2">
                          {grniRef(g.purchaseDocumentId)}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {inventoryDecimalLabel(g.quantity)}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {inventoryDecimalLabel(g.matchedQuantity ?? '0')}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {inventoryDecimalLabel(
                            subtractInventoryDecimalStrings(g.quantity, g.matchedQuantity ?? '0')
                          )}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {inventoryDecimalLabel(g.accruedAmount)}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {inventoryDecimalLabel(g.matchedInvoiceAmount ?? '0')}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {inventoryDecimalLabel(g.priceVarianceAmount)}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {grniStateLabel[g.status] ?? g.status}
                        </td>
                        <td className="border-b border-border/50 p-2">
                          {canMatch &&
                          invoice.status === 'POSTED' &&
                          ['ACCRUED', 'PARTIALLY_MATCHED'].includes(g.status) ? (
                            <button
                              type="button"
                              className={secondaryButtonClass}
                              data-testid={`grni-match-open-${g.id}`}
                              onClick={() =>
                                setForm({
                                  grniId: g.id,
                                  lineId: line.id,
                                  quantity:
                                    subtractInventoryDecimalStrings(
                                      g.quantity,
                                      g.matchedQuantity ?? '0'
                                    ) ?? '',
                                  invoiceAmount:
                                    subtractInventoryDecimalStrings(
                                      g.accruedAmount,
                                      g.matchedInvoiceAmount ?? '0'
                                    ) ?? '',
                                })
                              }
                            >
                              تطبیق
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <h4 className="mb-1 mt-3 text-sm font-semibold">سوابق تخصیص این فاکتور</h4>
            {rows
              .flatMap((g) => matches[g.id] ?? [])
              .filter((m) => m.apInvoiceId === invoice.id && m.apInvoiceLineId === line.id)
              .map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap gap-4 border-b border-border/30 py-1 text-sm"
                  data-testid={`grni-match-${m.id}`}
                >
                  <span>
                    تعهد {grniRef(m.grniAccrualId)} — مقدار{' '}
                    {inventoryDecimalLabel(m.quantity)}، مبلغ فاکتور{' '}
                    {inventoryDecimalLabel(m.invoiceAmount)}، مبلغ تعهد{' '}
                    {inventoryDecimalLabel(m.accrualAmount)}، اختلاف{' '}
                    {inventoryDecimalLabel(m.varianceAmount)}
                  </span>
                  {m.varianceEntryId && <span>سند اختلاف: {grniRef(m.varianceEntryId)}</span>}
                  <span className="text-muted-foreground">{dateLabel(m.createdAt)}</span>
                </div>
              ))}
          </div>
        );
      })}
      {form && (
        <form
          className="mt-4 grid gap-3 md:grid-cols-3"
          data-testid="grni-match-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <p className="text-sm md:col-span-3">
            مقادیر پیش‌فرض، باقی‌مانده تعهد است؛ برای تطبیق جزئی کاهش دهید. تأیید نهایی و محاسبه
            اختلاف قیمت با سرور است.
          </p>
          {(['quantity', 'invoiceAmount'] as const).map((k) => (
            <div key={k}>
              <label className="mb-1 block text-sm" htmlFor={`grni-match-${k}`}>
                {k === 'quantity' ? 'مقدار تطبیق' : 'مبلغ خالص فاکتور'}
              </label>
              <input
                id={`grni-match-${k}`}
                data-testid={`grni-match-${k}`}
                className={fieldClass}
                dir="ltr"
                required
                value={form[k]}
                onChange={(e) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f))}
              />
            </div>
          ))}
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            ثبت تطبیق
          </button>
          {matchError && (
            <p className="text-sm text-destructive md:col-span-3" data-testid="grni-match-error">
              {matchError}
            </p>
          )}
        </form>
      )}
    </FinancialCard>
  );
}
