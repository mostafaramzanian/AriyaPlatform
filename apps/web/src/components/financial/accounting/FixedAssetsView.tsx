'use client';

/**
 * PHASE 7B — FIXED ASSETS Persian surface (`FL-033`).
 *
 * Every control calls the real backend (`fixed-assets-api.ts`); the server
 * remains the guard — permission flags only decide which buttons render.
 * Valuation is per-book: acquisition prepares a book valuation plus its
 * ACQUISITION event (DRAFT → APPROVED → POSTED). Depreciation rides the run
 * pipeline DRAFT → CALCULATED → VALIDATED → APPROVED → POSTED (REVERSED via a
 * compensating entry). Money is a decimal string end to end.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  AccountingGate,
  ActionBar,
  BookPicker,
  CoreSelect,
  DataTable,
  FactGrid,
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
import {
  FA_EVENT_KIND_LABELS,
  FA_EVENT_STATUS_LABELS,
  FA_METHOD_LABELS,
  dateLabel,
  faAssetStatusLabel,
  faAssetStatusTone,
  faBookStatusLabel,
  faBookStatusTone,
  faRunStatusLabel,
  faRunStatusTone,
  moneyLabel,
} from '@/lib/accounting-labels';
import {
  acquireAsset,
  approveEvent,
  approveRun,
  calculateRun,
  createAsset,
  createCategory,
  createRun,
  disposeAsset,
  fetchAsset,
  fetchAssets,
  fetchCategories,
  fetchReconciliation,
  fetchRun,
  fetchRuns,
  impairAsset,
  postEvent,
  postRun,
  reverseRun,
  revalueAsset,
  transferAsset,
  validateRun,
  type DepreciationMethod,
  type DepreciationRunWire,
  type FixedAssetCategoryWire,
  type FixedAssetWire,
  type ReconciliationWire,
} from '@/lib/fixed-assets-api';
import { fetchPeriods, type AccountingPeriod } from '@/lib/accounting-api';
import { toPersianDigits } from '@/lib/digits';

const TABS = [
  { id: 'assets', label: 'ثبت دارایی' },
  { id: 'runs', label: 'اجرای استهلاک' },
  { id: 'reconcile', label: 'تطبیق با دفتر کل' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export default function FixedAssetsView() {
  const booksState = useAccountingBooks();
  const bookId = booksState.bookId;
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const [tab, setTab] = useState<TabId>('assets');
  const [note, setNote] = useNotice();
  const [error, setError] = useState<string | null>(null);

  const [categories, setCategories] = useState<FixedAssetCategoryWire[]>([]);
  const [assets, setAssets] = useState<FixedAssetWire[]>([]);
  const [runs, setRuns] = useState<DepreciationRunWire[]>([]);
  const [runDetail, setRunDetail] = useState<DepreciationRunWire | null>(null);
  const [recon, setRecon] = useState<ReconciliationWire | null>(null);
  const [periods, setPeriods] = useState<AccountingPeriod[]>([]);

  const [selected, setSelected] = useState<FixedAssetWire | null>(null);
  const [events, setEvents] = useState<Awaited<ReturnType<typeof fetchAsset>>['events']>([]);

  const [assetForm, setAssetForm] = useState({ assetNumber: '', name: '', categoryId: '', location: '' });
  const [catForm, setCatForm] = useState({ code: '', title: '' });
  const [acqForm, setAcqForm] = useState({
    assetAccountId: '',
    accumDepAccountId: '',
    depExpenseAccountId: '',
    clearingAccountId: '',
    acquisitionCost: '',
    residualValue: '0',
    usefulLifeMonths: '60',
    method: 'STRAIGHT_LINE' as DepreciationMethod,
    inServiceDate: '',
  });
  const [transferForm, setTransferForm] = useState({ toLocation: '', toCustodianRef: '', reason: '' });
  const [adjForm, setAdjForm] = useState({ kind: 'IMPAIRMENT', amount: '', accountId: '', proceeds: '', gainId: '', lossId: '', reason: '' });
  const [runPeriod, setRunPeriod] = useState('');
  const [reverseReason, setReverseReason] = useState('');

  const fail = (e: unknown) => setError(accountingErrorMessage(e));
  const ok = (m: string) => {
    setError(null);
    setNote(m);
  };

  const refresh = useCallback(() => {
    if (!bookId) return;
    fetchCategories(bookId).then((r) => setCategories(r.items)).catch(() => setCategories([]));
    fetchAssets(bookId).then((r) => setAssets(r.items)).catch(fail);
    fetchRuns(bookId).then((r) => setRuns(r.items)).catch(() => setRuns([]));
    fetchPeriods(bookId).then((r) => setPeriods(r.items)).catch(() => setPeriods([]));
  }, [bookId]);

  useEffect(refresh, [refresh]);

  const openAsset = async (assetId: string) => {
    if (!bookId) return;
    try {
      const res = await fetchAsset(bookId, assetId);
      setSelected(res.asset);
      setEvents(res.events);
    } catch (e) {
      fail(e);
    }
  };

  const accountOptions = accounts.map((a) => ({
    value: a.accountIdentityId,
    label: `${a.code} — ${a.title}`,
  }));

  const book = selected?.books?.[0];

  return (
    <div dir="rtl" className="space-y-6 p-6" data-testid="fixed-assets-view">
      <FinancialPageHeading
        title="دارایی‌های ثابت"
        description="ثبت، استهلاک و تطبیق دارایی‌های ثابت با دفتر کل"
        actions={<BookPicker books={booksState.books} bookId={bookId} onChange={booksState.setBookId} />}
      />
      <AccountingGate
        loading={booksState.loading}
        error={booksState.error}
        forbidden={booksState.forbidden}
        books={booksState.books}
        onRetry={booksState.retry}
      >
        <div className="flex gap-2 border-b border-border" data-testid="fa-tabs">
          {TABS.map((t) => (
            <button
              key={t.id}
              data-testid={`fa-tab-${t.id}`}
              className={`px-4 py-2 text-sm font-medium ${
                tab === t.id ? 'border-b-2 border-primary text-primary' : 'text-muted-foreground'
              }`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {error && (
          <p className="text-sm text-destructive" data-testid="fa-error">
            {error}
          </p>
        )}
        <Notice note={note} />

        {tab === 'assets' && (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-4">
              <FinancialCard>
                <h2 className="mb-4 text-base font-semibold">فهرست دارایی‌ها</h2>
                <DataTable
                  testId="fa-assets-table"
                  columns={[
                    { title: 'شماره', render: (a: FixedAssetWire) => a.assetNumber },
                    { title: 'نام', render: (a) => a.name },
                    { title: 'طبقه', render: (a) => a.category?.title ?? '—' },
                    {
                      title: 'وضعیت',
                      render: (a) => (
                        <FinancialBadge tone={faAssetStatusTone(a.status)} testId={`fa-asset-status-${a.id}`}>
                          {faAssetStatusLabel(a.status)}
                        </FinancialBadge>
                      ),
                    },
                    {
                      title: '',
                      render: (a) => (
                        <button
                          className={secondaryButtonClass}
                          data-testid={`fa-asset-open-${a.id}`}
                          onClick={() => openAsset(a.id)}
                        >
                          جزئیات
                        </button>
                      ),
                    },
                  ]}
                  rows={assets}
                  rowKey={(a) => a.id}
                />
                {assets.length === 0 && (
                  <FinancialEmptyState testId="fa-assets-empty" message="دارایی ثابتی ثبت نشده است." />
                )}
              </FinancialCard>

              {can('financial.fixedassets.manage') && (
                <FinancialCard>
                  <h2 className="mb-4 text-base font-semibold">دارایی جدید</h2>
                  <div className="grid gap-3 md:grid-cols-2" data-testid="fa-new-asset-form">
                    <input
                      className={fieldClass}
                      placeholder="شماره دارایی"
                      data-testid="fa-new-asset-number"
                      value={assetForm.assetNumber}
                      onChange={(e) => setAssetForm((f) => ({ ...f, assetNumber: e.target.value }))}
                    />
                    <input
                      className={fieldClass}
                      placeholder="نام دارایی"
                      data-testid="fa-new-asset-name"
                      value={assetForm.name}
                      onChange={(e) => setAssetForm((f) => ({ ...f, name: e.target.value }))}
                    />
                    <div>
                      <label htmlFor="fa-new-asset-category" className="mb-1 block text-xs text-muted-foreground">
                        طبقه دارایی
                      </label>
                      <CoreSelect
                        value={assetForm.categoryId}
                        onChange={(v) => setAssetForm((f) => ({ ...f, categoryId: v }))}
                        options={[
                          { value: '', label: 'بدون طبقه' },
                          ...categories.map((c) => ({ value: c.id, label: `${c.code} — ${c.title}` })),
                        ]}
                        ariaLabelledBy="fa-new-asset-category"
                        testId="fa-new-asset-category"
                      />
                    </div>
                    <input
                      className={fieldClass}
                      placeholder="محل استقرار"
                      data-testid="fa-new-asset-location"
                      value={assetForm.location}
                      onChange={(e) => setAssetForm((f) => ({ ...f, location: e.target.value }))}
                    />
                  </div>
                  <ActionBar>
                    <button
                      className={primaryButtonClass}
                      data-testid="fa-new-asset-submit"
                      onClick={async () => {
                        if (!bookId) return;
                        try {
                          const res = await createAsset(bookId, {
                            assetNumber: assetForm.assetNumber,
                            name: assetForm.name,
                            categoryId: assetForm.categoryId || undefined,
                            location: assetForm.location || undefined,
                          });
                          setAssetForm({ assetNumber: '', name: '', categoryId: '', location: '' });
                          refresh();
                          ok(`دارایی ثبت شد (${res.assetId.slice(0, 8)})`);
                        } catch (e) {
                          fail(e);
                        }
                      }}
                    >
                      ثبت دارایی
                    </button>
                  </ActionBar>
                </FinancialCard>
              )}

              {can('financial.fixedassets.manage') && (
                <FinancialCard>
                  <h2 className="mb-4 text-base font-semibold">طبقه جدید</h2>
                  <div className="grid gap-3 md:grid-cols-2">
                    <input
                      className={fieldClass}
                      placeholder="کد طبقه"
                      data-testid="fa-new-category-code"
                      value={catForm.code}
                      onChange={(e) => setCatForm((f) => ({ ...f, code: e.target.value }))}
                    />
                    <input
                      className={fieldClass}
                      placeholder="عنوان طبقه"
                      data-testid="fa-new-category-title"
                      value={catForm.title}
                      onChange={(e) => setCatForm((f) => ({ ...f, title: e.target.value }))}
                    />
                  </div>
                  <ActionBar>
                    <button
                      className={secondaryButtonClass}
                      data-testid="fa-new-category-submit"
                      onClick={async () => {
                        if (!bookId) return;
                        try {
                          await createCategory(bookId, catForm);
                          setCatForm({ code: '', title: '' });
                          refresh();
                          ok('طبقه دارایی ثبت شد');
                        } catch (e) {
                          fail(e);
                        }
                      }}
                    >
                      ثبت طبقه
                    </button>
                  </ActionBar>
                </FinancialCard>
              )}
            </div>

            <div className="space-y-4">
              {selected ? (
                <>
                  <FinancialCard>
                    <h2 className="mb-4 text-base font-semibold">{`دارایی ${selected.assetNumber}`}</h2>
                    <FactGrid
                      facts={[
                        ['نام', selected.name],
                        ['وضعیت', faAssetStatusLabel(selected.status)],
                        ['طبقه', selected.category?.title ?? '—'],
                        ['محل استقرار', selected.location ?? '—'],
                        ['امانتی', selected.custodianRef ?? '—'],
                        ['تاریخ بهره‌برداری', dateLabel(selected.inServiceDate)],
                        ...(book
                          ? ([
                              ['بهای تمام‌شده', moneyLabel(book.acquisitionCost)],
                              ['ارزش اسقاط', moneyLabel(book.residualValue)],
                              ['عمر مفید (ماه)', toPersianDigits(String(book.usefulLifeMonths))],
                              ['روش استهلاک', FA_METHOD_LABELS[book.method] ?? book.method],
                              ['استهلاک انباشته', moneyLabel(book.accumulatedDepreciation)],
                              ['کاهش ارزش', moneyLabel(book.impairmentTotal)],
                              ['تجدید ارزیابی', moneyLabel(book.revaluationTotal)],
                              [
                                'وضعیت دفتری',
                                <FinancialBadge
                                  key="bs"
                                  tone={faBookStatusTone(book.status)}
                                  testId="fa-book-status"
                                >
                                  {faBookStatusLabel(book.status)}
                                </FinancialBadge>,
                              ],
                            ] as [string, ReactNode][])
                          : []),
                      ]}
                    />
                  </FinancialCard>

                  {!book && can('financial.fixedassets.acquisition.manage') && (
                    <FinancialCard>
                      <h2 className="mb-4 text-base font-semibold">تحصیل در این دفتر</h2>
                      <div className="grid gap-3 md:grid-cols-2" data-testid="fa-acquire-form">
                        {(
                          [
                            ['assetAccountId', 'حساب دارایی'],
                            ['accumDepAccountId', 'حساب استهلاک انباشته'],
                            ['depExpenseAccountId', 'حساب هزینه استهلاک'],
                            ['clearingAccountId', 'حساب واسط تحصیل'],
                          ] as const
                        ).map(([key, label]) => (
                          <div key={key}>
                            <label htmlFor={`fa-acquire-${key}`} className="mb-1 block text-xs text-muted-foreground">
                              {label}
                            </label>
                            <CoreSelect
                              value={acqForm[key]}
                              onChange={(v) => setAcqForm((f) => ({ ...f, [key]: v }))}
                              options={[{ value: '', label: 'انتخاب کنید' }, ...accountOptions]}
                              ariaLabelledBy={`fa-acquire-${key}`}
                              testId={`fa-acquire-${key}`}
                            />
                          </div>
                        ))}
                        <input
                          className={fieldClass}
                          placeholder="بهای تمام‌شده"
                          data-testid="fa-acquire-cost"
                          value={acqForm.acquisitionCost}
                          onChange={(e) => setAcqForm((f) => ({ ...f, acquisitionCost: e.target.value }))}
                        />
                        <input
                          className={fieldClass}
                          placeholder="ارزش اسقاط"
                          data-testid="fa-acquire-residual"
                          value={acqForm.residualValue}
                          onChange={(e) => setAcqForm((f) => ({ ...f, residualValue: e.target.value }))}
                        />
                        <input
                          className={fieldClass}
                          placeholder="عمر مفید (ماه)"
                          data-testid="fa-acquire-life"
                          value={acqForm.usefulLifeMonths}
                          onChange={(e) => setAcqForm((f) => ({ ...f, usefulLifeMonths: e.target.value }))}
                        />
                        <div>
                          <label htmlFor="fa-acquire-method" className="mb-1 block text-xs text-muted-foreground">
                            روش استهلاک
                          </label>
                          <CoreSelect
                            value={acqForm.method}
                            onChange={(v) => setAcqForm((f) => ({ ...f, method: v as DepreciationMethod }))}
                            options={[
                              { value: 'STRAIGHT_LINE', label: FA_METHOD_LABELS.STRAIGHT_LINE },
                              { value: 'DECLINING_BALANCE', label: FA_METHOD_LABELS.DECLINING_BALANCE },
                            ]}
                            ariaLabelledBy="fa-acquire-method"
                            testId="fa-acquire-method"
                          />
                        </div>
                        <input
                          className={fieldClass}
                          type="date"
                          data-testid="fa-acquire-date"
                          value={acqForm.inServiceDate}
                          onChange={(e) => setAcqForm((f) => ({ ...f, inServiceDate: e.target.value }))}
                        />
                      </div>
                      <ActionBar>
                        <button
                          className={primaryButtonClass}
                          data-testid="fa-acquire-submit"
                          onClick={async () => {
                            if (!bookId || !selected) return;
                            try {
                              const res = await acquireAsset(bookId, {
                                assetId: selected.id,
                                assetAccountId: acqForm.assetAccountId,
                                accumDepAccountId: acqForm.accumDepAccountId,
                                depExpenseAccountId: acqForm.depExpenseAccountId,
                                clearingAccountId: acqForm.clearingAccountId,
                                acquisitionCost: acqForm.acquisitionCost,
                                residualValue: acqForm.residualValue || '0',
                                usefulLifeMonths: Number(acqForm.usefulLifeMonths),
                                method: acqForm.method,
                                inServiceDate: acqForm.inServiceDate,
                              });
                              await openAsset(selected.id);
                              ok(`رویداد تحصیل ایجاد شد (${res.eventId.slice(0, 8)}) — در انتظار تأیید`);
                            } catch (e) {
                              fail(e);
                            }
                          }}
                        >
                          ایجاد رویداد تحصیل
                        </button>
                      </ActionBar>
                    </FinancialCard>
                  )}

                  {selected.status !== 'DISPOSED' && can('financial.fixedassets.manage') && (
                    <FinancialCard>
                      <h2 className="mb-4 text-base font-semibold">انتقال</h2>
                      <div className="grid gap-3 md:grid-cols-3">
                        <input
                          className={fieldClass}
                          placeholder="محل جدید"
                          data-testid="fa-transfer-location"
                          value={transferForm.toLocation}
                          onChange={(e) => setTransferForm((f) => ({ ...f, toLocation: e.target.value }))}
                        />
                        <input
                          className={fieldClass}
                          placeholder="امانتی جدید"
                          data-testid="fa-transfer-custodian"
                          value={transferForm.toCustodianRef}
                          onChange={(e) => setTransferForm((f) => ({ ...f, toCustodianRef: e.target.value }))}
                        />
                        <input
                          className={fieldClass}
                          placeholder="علت"
                          data-testid="fa-transfer-reason"
                          value={transferForm.reason}
                          onChange={(e) => setTransferForm((f) => ({ ...f, reason: e.target.value }))}
                        />
                      </div>
                      <ActionBar>
                        <button
                          className={secondaryButtonClass}
                          data-testid="fa-transfer-submit"
                          onClick={async () => {
                            if (!bookId || !selected) return;
                            try {
                              await transferAsset(bookId, selected.id, {
                                toLocation: transferForm.toLocation || undefined,
                                toCustodianRef: transferForm.toCustodianRef || undefined,
                                reason: transferForm.reason || undefined,
                              });
                              await openAsset(selected.id);
                              refresh();
                              ok('انتقال ثبت شد');
                            } catch (e) {
                              fail(e);
                            }
                          }}
                        >
                          ثبت انتقال
                        </button>
                      </ActionBar>
                    </FinancialCard>
                  )}

                  {book && book.status !== 'DRAFT' && book.status !== 'DISPOSED' && can('financial.fixedassets.adjustment.manage') && (
                    <FinancialCard>
                      <h2 className="mb-4 text-base font-semibold">تعدیل ارزش / واگذاری</h2>
                      <div className="grid gap-3 md:grid-cols-2" data-testid="fa-adjust-form">
                        <div>
                          <label htmlFor="fa-adjust-kind" className="mb-1 block text-xs text-muted-foreground">
                            نوع رویداد
                          </label>
                          <CoreSelect
                            value={adjForm.kind}
                            onChange={(v) => setAdjForm((f) => ({ ...f, kind: v }))}
                            options={[
                              { value: 'IMPAIRMENT', label: FA_EVENT_KIND_LABELS.IMPAIRMENT },
                              { value: 'REVALUATION', label: FA_EVENT_KIND_LABELS.REVALUATION },
                              { value: 'DISPOSAL', label: FA_EVENT_KIND_LABELS.DISPOSAL },
                            ]}
                            ariaLabelledBy="fa-adjust-kind"
                            testId="fa-adjust-kind"
                          />
                        </div>
                        {adjForm.kind === 'DISPOSAL' ? (
                          <>
                            <input
                              className={fieldClass}
                              placeholder="مبلغ فروش"
                              data-testid="fa-dispose-proceeds"
                              value={adjForm.proceeds}
                              onChange={(e) => setAdjForm((f) => ({ ...f, proceeds: e.target.value }))}
                            />
                            <div>
                              <label htmlFor="fa-dispose-proceeds-acct" className="mb-1 block text-xs text-muted-foreground">
                                حساب دریافت وجه
                              </label>
                              <CoreSelect
                                value={adjForm.accountId}
                                onChange={(v) => setAdjForm((f) => ({ ...f, accountId: v }))}
                                options={[{ value: '', label: 'انتخاب کنید' }, ...accountOptions]}
                                ariaLabelledBy="fa-dispose-proceeds-acct"
                                testId="fa-dispose-proceeds-acct"
                              />
                            </div>
                            <div>
                              <label htmlFor="fa-dispose-gain" className="mb-1 block text-xs text-muted-foreground">
                                حساب سود واگذاری
                              </label>
                              <CoreSelect
                                value={adjForm.gainId}
                                onChange={(v) => setAdjForm((f) => ({ ...f, gainId: v }))}
                                options={[{ value: '', label: 'انتخاب کنید' }, ...accountOptions]}
                                ariaLabelledBy="fa-dispose-gain"
                                testId="fa-dispose-gain"
                              />
                            </div>
                            <div>
                              <label htmlFor="fa-dispose-loss" className="mb-1 block text-xs text-muted-foreground">
                                حساب زیان واگذاری
                              </label>
                              <CoreSelect
                                value={adjForm.lossId}
                                onChange={(v) => setAdjForm((f) => ({ ...f, lossId: v }))}
                                options={[{ value: '', label: 'انتخاب کنید' }, ...accountOptions]}
                                ariaLabelledBy="fa-dispose-loss"
                                testId="fa-dispose-loss"
                              />
                            </div>
                          </>
                        ) : (
                          <>
                            <input
                              className={fieldClass}
                              placeholder="مبلغ"
                              data-testid="fa-adjust-amount"
                              value={adjForm.amount}
                              onChange={(e) => setAdjForm((f) => ({ ...f, amount: e.target.value }))}
                            />
                            <div>
                              <label htmlFor="fa-adjust-account" className="mb-1 block text-xs text-muted-foreground">
                                {adjForm.kind === 'IMPAIRMENT' ? 'حساب زیان کاهش ارزش' : 'حساب مازاد تجدید ارزیابی'}
                              </label>
                              <CoreSelect
                                value={adjForm.accountId}
                                onChange={(v) => setAdjForm((f) => ({ ...f, accountId: v }))}
                                options={[{ value: '', label: 'انتخاب کنید' }, ...accountOptions]}
                                ariaLabelledBy="fa-adjust-account"
                                testId="fa-adjust-account"
                              />
                            </div>
                          </>
                        )}
                        <input
                          className={fieldClass}
                          placeholder="علت"
                          data-testid="fa-adjust-reason"
                          value={adjForm.reason}
                          onChange={(e) => setAdjForm((f) => ({ ...f, reason: e.target.value }))}
                        />
                      </div>
                      <ActionBar>
                        <button
                          className={secondaryButtonClass}
                          data-testid="fa-adjust-submit"
                          onClick={async () => {
                            if (!bookId || !book) return;
                            try {
                              if (adjForm.kind === 'IMPAIRMENT') {
                                await impairAsset(bookId, {
                                  assetBookId: book.id,
                                  amount: adjForm.amount,
                                  lossAccountId: adjForm.accountId,
                                  reason: adjForm.reason || undefined,
                                });
                              } else if (adjForm.kind === 'REVALUATION') {
                                await revalueAsset(bookId, {
                                  assetBookId: book.id,
                                  amount: adjForm.amount,
                                  surplusAccountId: adjForm.accountId,
                                  reason: adjForm.reason || undefined,
                                });
                              } else {
                                await disposeAsset(bookId, {
                                  assetBookId: book.id,
                                  proceeds: adjForm.proceeds,
                                  proceedsAccountId: adjForm.accountId,
                                  gainAccountId: adjForm.gainId || undefined,
                                  lossAccountId: adjForm.lossId || undefined,
                                  reason: adjForm.reason || undefined,
                                });
                              }
                              await openAsset(selected!.id);
                              ok('رویداد ایجاد شد — در انتظار تأیید');
                            } catch (e) {
                              fail(e);
                            }
                          }}
                        >
                          ایجاد رویداد
                        </button>
                      </ActionBar>
                    </FinancialCard>
                  )}

                  <FinancialCard>
                    <h2 className="mb-4 text-base font-semibold">رویدادها</h2>
                    <DataTable
                      testId="fa-events-table"
                      columns={[
                        { title: 'نوع', render: (e: (typeof events)[number]) => FA_EVENT_KIND_LABELS[e.kind] ?? e.kind },
                        { title: 'وضعیت', render: (e) => FA_EVENT_STATUS_LABELS[e.status] ?? e.status },
                        { title: 'تاریخ', render: (e) => dateLabel(e.createdAt) },
                        {
                          title: 'اقدام',
                          render: (e) => (
                            <div className="flex gap-2">
                              {e.status === 'DRAFT' &&
                                (can('financial.fixedassets.acquisition.approve') ||
                                  can('financial.fixedassets.adjustment.approve')) && (
                                  <button
                                    className={secondaryButtonClass}
                                    data-testid={`fa-event-approve-${e.id}`}
                                    onClick={async () => {
                                      if (!bookId) return;
                                      try {
                                        await approveEvent(bookId, e.id);
                                        await openAsset(e.assetId);
                                        ok('رویداد تأیید شد');
                                      } catch (err) {
                                        fail(err);
                                      }
                                    }}
                                  >
                                    تأیید
                                  </button>
                                )}
                              {e.status === 'APPROVED' &&
                                (can('financial.fixedassets.acquisition.approve') ||
                                  can('financial.fixedassets.adjustment.approve')) && (
                                  <button
                                    className={primaryButtonClass}
                                    data-testid={`fa-event-post-${e.id}`}
                                    onClick={async () => {
                                      if (!bookId) return;
                                      try {
                                        await postEvent(bookId, e.id);
                                        await openAsset(e.assetId);
                                        refresh();
                                        ok('رویداد ثبت قطعی شد');
                                      } catch (err) {
                                        fail(err);
                                      }
                                    }}
                                  >
                                    ثبت قطعی
                                  </button>
                                )}
                            </div>
                          ),
                        },
                      ]}
                      rows={events}
                      rowKey={(e) => e.id}
                    />
                  </FinancialCard>
                </>
              ) : (
                <FinancialEmptyState testId="fa-no-asset" message="یک دارایی را از فهرست انتخاب کنید." />
              )}
            </div>
          </div>
        )}

        {tab === 'runs' && (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-4">
              <FinancialCard>
                <h2 className="mb-4 text-base font-semibold">اجراهای استهلاک</h2>
                {can('financial.fixedassets.depreciation.calculate') && (
                  <div className="mb-4 flex items-end gap-3">
                    <div className="flex-1">
                      <label htmlFor="fa-run-period" className="mb-1 block text-xs text-muted-foreground">
                        دوره مالی
                      </label>
                      <CoreSelect
                        value={runPeriod}
                        onChange={setRunPeriod}
                        options={[
                          { value: '', label: 'انتخاب کنید' },
                          ...periods.map((p) => ({
                            value: p.id,
                            label: `دوره ${toPersianDigits(String(p.periodNumber))} — ${dateLabel(p.startDate)} تا ${dateLabel(p.endDate)}`,
                          })),
                        ]}
                        ariaLabelledBy="fa-run-period"
                        testId="fa-run-period"
                      />
                    </div>
                    <button
                      className={primaryButtonClass}
                      data-testid="fa-run-create"
                      onClick={async () => {
                        if (!bookId || !runPeriod) return;
                        try {
                          const res = await createRun(bookId, runPeriod);
                          refresh();
                          ok(res.existing ? 'اجرای موجود برای این دوره بازگردانده شد' : 'اجرا ایجاد شد');
                        } catch (e) {
                          fail(e);
                        }
                      }}
                    >
                      ایجاد اجرا
                    </button>
                  </div>
                )}
                <DataTable
                  testId="fa-runs-table"
                  columns={[
                    { title: 'دوره', render: (r: DepreciationRunWire) => dateLabel(r.businessDate) },
                    {
                      title: 'وضعیت',
                      render: (r) => (
                        <FinancialBadge tone={faRunStatusTone(r.status)} testId={`fa-run-status-${r.id}`}>
                          {faRunStatusLabel(r.status)}
                        </FinancialBadge>
                      ),
                    },
                    { title: 'جمع استهلاک', render: (r) => moneyLabel(r.totalAmount) },
                    {
                      title: '',
                      render: (r) => (
                        <button
                          className={secondaryButtonClass}
                          data-testid={`fa-run-open-${r.id}`}
                          onClick={async () => {
                            if (!bookId) return;
                            try {
                              const res = await fetchRun(bookId, r.id);
                              setRunDetail(res.run);
                            } catch (e) {
                              fail(e);
                            }
                          }}
                        >
                          جزئیات
                        </button>
                      ),
                    },
                  ]}
                  rows={runs}
                  rowKey={(r) => r.id}
                />
                {runs.length === 0 && (
                  <FinancialEmptyState testId="fa-runs-empty" message="اجرای استهلاکی ثبت نشده است." />
                )}
              </FinancialCard>
            </div>
            <div className="space-y-4">
              {runDetail ? (
                <FinancialCard>
                  <h2 className="mb-4 text-base font-semibold">{`اجرا — ${dateLabel(runDetail.businessDate)}`}</h2>
                  <FactGrid
                    facts={[
                      [
                        'وضعیت',
                        <FinancialBadge key="rs" tone={faRunStatusTone(runDetail.status)} testId="fa-run-detail-status">
                          {faRunStatusLabel(runDetail.status)}
                        </FinancialBadge>,
                      ],
                      ['جمع استهلاک', moneyLabel(runDetail.totalAmount)],
                      ['سند ثبت‌شده', runDetail.postedEntryId ? runDetail.postedEntryId.slice(0, 8) : '—'],
                    ]}
                  />
                  <DataTable
                    testId="fa-run-lines"
                    columns={[
                      { title: 'دارایی', render: (l: NonNullable<DepreciationRunWire['lines']>[number]) => l.assetNumber },
                      { title: 'روش', render: (l) => FA_METHOD_LABELS[l.method] ?? l.method },
                      { title: 'مبنا', render: (l) => moneyLabel(l.basisBefore) },
                      { title: 'استهلاک دوره', render: (l) => moneyLabel(l.amount) },
                      { title: 'انباشته پس', render: (l) => moneyLabel(l.accumAfter) },
                      { title: 'مانده قابل استهلاک', render: (l) => moneyLabel(l.remainingAfter) },
                    ]}
                    rows={runDetail.lines ?? []}
                    rowKey={(l) => l.id}
                  />
                  <ActionBar>
                    {runDetail.status === 'DRAFT' && can('financial.fixedassets.depreciation.calculate') && (
                      <button
                        className={primaryButtonClass}
                        data-testid="fa-run-calculate"
                        onClick={async () => {
                          try {
                            await calculateRun(bookId!, runDetail.id);
                            const r = await fetchRun(bookId!, runDetail.id);
                            setRunDetail(r.run);
                            refresh();
                            ok('محاسبه انجام شد');
                          } catch (e) {
                            fail(e);
                          }
                        }}
                      >
                        محاسبه
                      </button>
                    )}
                    {runDetail.status === 'CALCULATED' && can('financial.fixedassets.depreciation.calculate') && (
                      <button
                        className={secondaryButtonClass}
                        data-testid="fa-run-validate"
                        onClick={async () => {
                          try {
                            await validateRun(bookId!, runDetail.id);
                            const r = await fetchRun(bookId!, runDetail.id);
                            setRunDetail(r.run);
                            ok('اعتبارسنجی شد');
                          } catch (e) {
                            fail(e);
                          }
                        }}
                      >
                        اعتبارسنجی
                      </button>
                    )}
                    {runDetail.status === 'VALIDATED' && can('financial.fixedassets.depreciation.approve') && (
                      <button
                        className={secondaryButtonClass}
                        data-testid="fa-run-approve"
                        onClick={async () => {
                          try {
                            await approveRun(bookId!, runDetail.id);
                            const r = await fetchRun(bookId!, runDetail.id);
                            setRunDetail(r.run);
                            ok('تأیید شد');
                          } catch (e) {
                            fail(e);
                          }
                        }}
                      >
                        تأیید
                      </button>
                    )}
                    {runDetail.status === 'APPROVED' && can('financial.fixedassets.depreciation.execute') && (
                      <button
                        className={primaryButtonClass}
                        data-testid="fa-run-post"
                        onClick={async () => {
                          try {
                            await postRun(bookId!, runDetail.id);
                            const r = await fetchRun(bookId!, runDetail.id);
                            setRunDetail(r.run);
                            refresh();
                            ok('اجرا ثبت قطعی شد');
                          } catch (e) {
                            fail(e);
                          }
                        }}
                      >
                        ثبت قطعی
                      </button>
                    )}
                    {runDetail.status === 'POSTED' && can('financial.fixedassets.depreciation.execute') && (
                      <>
                        <input
                          className={fieldClass + ' max-w-xs'}
                          placeholder="علت برگشت"
                          data-testid="fa-run-reverse-reason"
                          value={reverseReason}
                          onChange={(e) => setReverseReason(e.target.value)}
                        />
                        <button
                          className={dangerButtonClass}
                          data-testid="fa-run-reverse"
                          onClick={async () => {
                            try {
                              await reverseRun(bookId!, runDetail.id, reverseReason);
                              const r = await fetchRun(bookId!, runDetail.id);
                              setRunDetail(r.run);
                              refresh();
                              ok('اجرا برگشت داده شد');
                            } catch (e) {
                              fail(e);
                            }
                          }}
                        >
                          برگشت اجرا
                        </button>
                      </>
                    )}
                  </ActionBar>
                </FinancialCard>
              ) : (
                <FinancialEmptyState testId="fa-no-run" message="یک اجرا را از فهرست انتخاب کنید." />
              )}
            </div>
          </div>
        )}

        {tab === 'reconcile' && (
          <FinancialCard>
            <h2 className="mb-4 text-base font-semibold">تطبیق ثبت دارایی با دفتر کل</h2>
            <div className="mb-3">
              <button
                className={secondaryButtonClass}
                data-testid="fa-reconcile-run"
                onClick={async () => {
                  if (!bookId) return;
                  try {
                    const res = await fetchReconciliation(bookId);
                    setRecon(res.reconciliation);
                  } catch (e) {
                    fail(e);
                  }
                }}
              >
                اجرای تطبیق
              </button>
            </div>
            {recon ? (
              <>
                <div className="mb-4" data-testid="fa-reconcile-result">
                  <FinancialBadge
                    tone={recon.reconciled ? 'ok' : 'danger'}
                    testId="fa-reconcile-badge"
                  >
                    {recon.reconciled ? 'ثبت و دفتر کل هماهنگ است' : 'مغایرت شناسایی شد'}
                  </FinancialBadge>
                </div>
                <DataTable
                  testId="fa-reconcile-rows"
                  columns={[
                    { title: 'دارایی', render: (r: ReconciliationWire['rows'][number]) => r.assetNumber },
                    { title: 'وضعیت', render: (r) => faBookStatusLabel(r.status) },
                    { title: 'مبنا', render: (r) => moneyLabel(r.basis) },
                    { title: 'استهلاک انباشته', render: (r) => moneyLabel(r.accumulatedDepreciation) },
                    { title: 'ارزش دفتری', render: (r) => moneyLabel(r.nbv) },
                  ]}
                  rows={recon.rows}
                  rowKey={(r) => r.assetBookId}
                />
                {recon.discrepancies.length > 0 && (
                  <DataTable
                    testId="fa-reconcile-discrepancies"
                    columns={[
                      { title: 'حساب', render: (d) => d.accountIdentityId.slice(0, 8) },
                      { title: 'ثبت', render: (d) => moneyLabel(d.register) },
                      { title: 'دفتر کل', render: (d) => moneyLabel(d.gl) },
                      { title: 'مغایرت', render: (d) => moneyLabel(d.diff) },
                    ]}
                    rows={recon.discrepancies}
                    rowKey={(d) => d.accountIdentityId}
                  />
                )}
              </>
            ) : (
              <FinancialEmptyState testId="fa-reconcile-empty" message="برای مشاهده، تطبیق را اجرا کنید." />
            )}
          </FinancialCard>
        )}
      </AccountingGate>
    </div>
  );
}
