'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AccountingGate,
  BookPicker,
  DataTable,
  Notice,
  fieldClass,
  primaryButtonClass,
  secondaryButtonClass,
  dangerButtonClass,
  useAccountingBooks,
  useNotice,
  useRegisters,
  accountingErrorMessage,
} from './accounting-ui';
import { FinancialCard, FinancialEmptyState, FinancialPageHeading } from '../financial-ui';
import { CoreSelect } from '@/components/core/CoreSelect';
import * as api from '@/lib/cost-allocation-api';
import { fetchPeriods, type AccountingPeriod } from '@/lib/accounting-api';
import { fetchFinancialPolicyOverview, type FinancialPolicyReference } from '@/lib/financial-policy-api';
import { dateLabel } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { inventoryDecimalLabel as amount } from '@/lib/inventory-valuation-format';

const tabs = {
  values: 'مقادیر ابعاد تحلیلی',
  policies: 'سیاست‌های تخصیص',
  runs: 'اجراهای تخصیص',
  reports: 'گزارش عملکرد',
};
type Tab = keyof typeof tabs;

const states: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  ACTIVE: 'فعال',
  CALCULATED: 'محاسبه‌شده',
  VALIDATED: 'اعتبارسنجی‌شده',
  APPROVED: 'تأییدشده',
  POSTED: 'ثبت‌شده در دفتر کل',
  REVERSED: 'برگشت‌داده‌شده',
};

const drivers: Record<string, string> = {
  FIXED_PERCENTAGE: 'درصد ثابت',
  EXPLICIT_WEIGHT: 'وزن‌های صریح در هر اجرا',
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

type LevelRef = { levelIdentityId: string; ordinal: number; code: string; title: string };

export default function CostAllocationView() {
  const books = useAccountingBooks();
  const registers = useRegisters(books.bookId);
  const [tab, setTab] = useState<Tab>('values');
  const [note, setNote] = useNotice();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [reference, setReference] = useState<FinancialPolicyReference | null>(null);
  const [levels, setLevels] = useState<LevelRef[]>([]);
  const [periods, setPeriods] = useState<AccountingPeriod[]>([]);

  const [valueLevelId, setValueLevelId] = useState<string>('');
  const [values, setValues] = useState<api.DimensionValue[]>([]);
  const [newValue, setNewValue] = useState({ code: '', title: '', parentValueId: '', externalRef: '' });

  const [policies, setPolicies] = useState<api.AllocationPolicy[]>([]);
  const [newPolicy, setNewPolicy] = useState({
    name: '',
    journalCode: '',
    sourceAccount: '',
    sourceLevelIdentityId: '',
    targetLevelIdentityId: '',
    driver: 'FIXED_PERCENTAGE' as 'FIXED_PERCENTAGE' | 'EXPLICIT_WEIGHT',
    targets: [{ targetValueId: '', weight: '' }] as { targetValueId: string; weight: string }[],
  });

  const [runs, setRuns] = useState<api.AllocationRun[]>([]);
  const [newRun, setNewRun] = useState({ policyId: '', periodId: '', businessDate: '' });
  const [calcResult, setCalcResult] = useState<Record<string, api.CalculateResult>>({});
  const [explicitWeights, setExplicitWeights] = useState<Record<string, string>>({});

  const [reportLevelId, setReportLevelId] = useState('');
  const [reportValueId, setReportValueId] = useState('');
  const [actuals, setActuals] = useState<api.DimensionActualsReport | null>(null);
  const [drill, setDrill] = useState<api.DimensionJournalLineItem[] | null>(null);

  const load = useCallback(() => {
    if (!books.bookId) return;
    const b = books.bookId;
    setError(null);
    Promise.all([
      fetchFinancialPolicyOverview().then((o) => o.reference).catch(() => null),
      api.fetchAllocationPolicies(b).catch(() => ({ items: [] })),
      api.fetchAllocationRuns(b).catch(() => ({ items: [] })),
      fetchPeriods(b).catch(() => ({ items: [] as AccountingPeriod[] })),
    ])
      .then(([refData, pols, rs, ps]) => {
        setReference(refData);
        setLevels(refData && refData.available ? refData.dimensionLevels : []);
        setPolicies(pols.items);
        setRuns(rs.items);
        setPeriods(ps.items);
      })
      .catch((e) => setError(accountingErrorMessage(e)));
  }, [books.bookId]);

  useEffect(load, [load]);

  const loadValues = useCallback(
    (levelIdentityId: string) => {
      setValueLevelId(levelIdentityId);
      if (!levelIdentityId) return setValues([]);
      api
        .fetchDimensionValues(levelIdentityId, true)
        .then((res) => setValues(res.items))
        .catch((e) => setError(accountingErrorMessage(e)));
    },
    []
  );

  const targetValues = useMemo(() => {
    if (!reference || !reference.available) return [] as { valueId: string; code: string; title: string }[];
    return reference.dimensionValues.filter((v) => v.levelIdentityId === newPolicy.targetLevelIdentityId);
  }, [reference, newPolicy.targetLevelIdentityId]);

  const sourceValues = useMemo(() => {
    if (!reference || !reference.available) return [] as { valueId: string; code: string; title: string }[];
    return reference.dimensionValues.filter((v) => v.levelIdentityId === newPolicy.sourceLevelIdentityId);
  }, [reference, newPolicy.sourceLevelIdentityId]);

  const reportValues = useMemo(() => {
    if (!reference || !reference.available) return [] as { valueId: string; code: string; title: string }[];
    return reference.dimensionValues.filter((v) => v.levelIdentityId === reportLevelId);
  }, [reference, reportLevelId]);

  const activePolicies = useMemo(() => policies.filter((p) => p.status === 'ACTIVE'), [policies]);
  const openPeriods = useMemo(() => periods.filter((p) => p.status === 'OPEN'), [periods]);

  const act = useCallback(
    async (fn: () => Promise<unknown>, ok: string) => {
      if (busy) return;
      setBusy(true);
      try {
        await fn();
        setNote(ok);
        load();
      } catch (e) {
        setNote(accountingErrorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [busy, load, setNote]
  );

  const createValue = () =>
    act(async () => {
      await api.createDimensionValue(valueLevelId, {
        code: newValue.code.trim(),
        title: newValue.title.trim(),
        parentValueId: newValue.parentValueId || undefined,
        externalRef: newValue.externalRef.trim() || undefined,
      });
      setNewValue({ code: '', title: '', parentValueId: '', externalRef: '' });
      loadValues(valueLevelId);
      load();
    }, 'مقدار بُعد ایجاد شد.');

  const createPolicy = () =>
    act(async () => {
      if (!books.bookId) return;
      await api.createAllocationPolicy(books.bookId, {
        name: newPolicy.name.trim(),
        journalCode: newPolicy.journalCode,
        sourceAccounts: [newPolicy.sourceAccount],
        sourceLevelIdentityId: newPolicy.sourceLevelIdentityId,
        targetLevelIdentityId: newPolicy.targetLevelIdentityId,
        driver: newPolicy.driver,
        targets: newPolicy.targets.map((t) => ({
          targetValueId: t.targetValueId,
          weight: t.weight || '0',
        })),
      });
      setNewPolicy((p) => ({ ...p, name: '', targets: [{ targetValueId: '', weight: '' }] }));
    }, 'سیاست تخصیص ایجاد شد. فعال‌سازی آن به تأیید شخص دیگری نیاز دارد.');

  const createRun = () =>
    act(async () => {
      if (!books.bookId) return;
      await api.createAllocationRun(books.bookId, {
        policyId: newRun.policyId,
        periodId: newRun.periodId,
        businessDate: newRun.businessDate,
      });
      setNewRun({ policyId: '', periodId: '', businessDate: '' });
    }, 'اجرای تخصیص ایجاد شد.');

  const calculate = (runId: string, policyId: string) =>
    act(async () => {
      if (!books.bookId) return;
      const policy = policies.find((p) => p.id === policyId);
      const explicit =
        policy?.driver === 'EXPLICIT_WEIGHT'
          ? policy.targets.map((t) => ({
              targetValueId: t.targetValueId,
              weight: explicitWeights[`${runId}:${t.targetValueId}`] || '0',
            }))
          : undefined;
      const res = await api.calculateAllocationRun(books.bookId, runId, { explicitWeights: explicit });
      setCalcResult((m) => ({ ...m, [runId]: res }));
    }, 'تخصیص محاسبه شد.');

  const loadReport = () =>
    act(async () => {
      if (!books.bookId || !reportLevelId) return;
      const res = await api.fetchDimensionActuals(books.bookId, reportLevelId, reportValueId || null);
      setActuals(res);
      setDrill(null);
    }, 'گزارش به‌روزرسانی شد.');

  const loadDrill = (valueId: string) =>
    act(async () => {
      if (!books.bookId) return;
      const res = await api.fetchDimensionLines(books.bookId, reportLevelId, valueId);
      setDrill(res.items);
    }, 'سطرهای دفتر واکشی شد.');

  return (
    <AccountingGate
      loading={books.loading}
      error={books.error ?? error}
      forbidden={books.forbidden}
      books={books.books}
      onRetry={books.retry}
    >
      <FinancialPageHeading
        title="مراکز هزینه، پروژه‌ها و تخصیص هزینه"
        description="مدیریت مقادیر ابعاد تحلیلی، سیاست‌های تخصیص و گزارش عملکرد مدیریتی"
        actions={<BookPicker books={books.books} bookId={books.bookId} onChange={books.setBookId} />}
      />
      <Notice note={note} />

      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="بخش‌های تخصیص هزینه">
        {(Object.keys(tabs) as Tab[]).map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            data-testid={`tab-${k}`}
            className={tab === k ? primaryButtonClass : secondaryButtonClass}
            onClick={() => setTab(k)}
          >
            {tabs[k]}
          </button>
        ))}
      </div>

      {tab === 'values' && (
        <FinancialCard testId="dim-values"><h2 className="mb-4 text-base font-semibold">مقادیر ابعاد تحلیلی</h2>
          <div className="mb-4 grid gap-3 md:grid-cols-4">
            <div>
              <label className="mb-1 block text-sm" id="dim-level-label" htmlFor="dim-level">
                سطح بُعد
              </label>
              <CoreSelect
                ariaLabelledBy="dim-level-label"
                value={valueLevelId}
                onChange={loadValues}
                options={[
                  { value: '', label: '—' },
                  ...levels.map((l) => ({ value: l.levelIdentityId, label: `${l.code} — ${l.title}` })),
                ]}
                testId="dim-level"
              />
            </div>
          </div>

          {valueLevelId ? (
            <>
              <DataTable
                testId="dim-value-table"
                rowKey={(v: api.DimensionValue) => v.id}
                rows={values}
                columns={[
                  { title: 'کد', render: (v) => ref(v.code) },
                  { title: 'عنوان', render: (v) => v.title },
                  { title: 'ارجاع بیرونی', render: (v) => ref(v.externalRef) },
                  { title: 'وضعیت', render: (v) => (v.active ? 'فعال' : 'غیرفعال') },
                  {
                    title: 'اقدام',
                    render: (v) => (
                      <button
                        className={v.active ? dangerButtonClass : secondaryButtonClass}
                        data-testid={`dim-toggle-${v.code}`}
                        disabled={busy}
                        onClick={() =>
                          act(async () => {
                            await api.setDimensionValueActive(v.id, !v.active);
                            loadValues(valueLevelId);
                          }, v.active ? 'مقدار غیرفعال شد.' : 'مقدار فعال شد.')
                        }
                      >
                        {v.active ? 'غیرفعال‌سازی' : 'فعال‌سازی'}
                      </button>
                    ),
                  },
                ]}
              />
              {values.length === 0 && (
                <FinancialEmptyState testId="dim-value-empty" message="مقداری برای این سطح ثبت نشده است." />
              )}

              <div className="mt-4 grid gap-3 border-t border-border pt-4 md:grid-cols-5">
                <Field name="dim-code" label="کد" value={newValue.code} onChange={(v) => setNewValue((s) => ({ ...s, code: v }))} required />
                <Field name="dim-title" label="عنوان" value={newValue.title} onChange={(v) => setNewValue((s) => ({ ...s, title: v }))} required />
                <div>
                  <label className="mb-1 block text-sm" id="dim-parent-label" htmlFor="dim-parent">
                    مقدار مادر
                  </label>
                  <CoreSelect
                    ariaLabelledBy="dim-parent-label"
                    value={newValue.parentValueId}
                    onChange={(v) => setNewValue((s) => ({ ...s, parentValueId: v }))}
                    options={[
                      { value: '', label: '—' },
                      ...values.filter((v) => v.active).map((v) => ({ value: v.id, label: `${v.code} — ${v.title}` })),
                    ]}
                    testId="dim-parent"
                  />
                </div>
                <Field name="dim-extref" label="ارجاع بیرونی" value={newValue.externalRef} onChange={(v) => setNewValue((s) => ({ ...s, externalRef: v }))} />
                <div className="flex items-end">
                  <button
                    className={primaryButtonClass}
                    data-testid="dim-create"
                    disabled={busy || !newValue.code.trim() || !newValue.title.trim()}
                    onClick={createValue}
                  >
                    ایجاد مقدار
                  </button>
                </div>
              </div>
            </>
          ) : (
            <FinancialEmptyState testId="dim-no-level" message="یک سطح بُعد را برای مدیریت مقادیر انتخاب کنید." />
          )}
        </FinancialCard>
      )}

      {tab === 'policies' && (
        <FinancialCard testId="policies"><h2 className="mb-4 text-base font-semibold">سیاست‌های تخصیص</h2>
          <DataTable
            testId="policy-table"
            rowKey={(p: api.AllocationPolicy) => p.id}
            rows={policies}
            columns={[
              { title: 'نام', render: (p) => p.name },
              { title: 'ثبت', render: (p) => ref(p.journalCode) },
              { title: 'مبنای تخصیص', render: (p) => drivers[p.driver] ?? p.driver },
              { title: 'وضعیت', render: (p) => states[p.status] ?? p.status },
              {
                title: 'اقدام',
                render: (p) =>
                  p.status === 'DRAFT' ? (
                    <button
                      className={primaryButtonClass}
                      data-testid={`policy-activate-${p.id}`}
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          if (!books.bookId) return;
                          await api.activateAllocationPolicy(books.bookId, p.id);
                        }, 'سیاست فعال شد.')
                      }
                    >
                      فعال‌سازی
                    </button>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  ),
              },
            ]}
          />
          {policies.length === 0 && (
            <FinancialEmptyState testId="policy-empty" message="سیاست تخصیصی تعریف نشده است." />
          )}

          <div className="mt-4 grid gap-3 border-t border-border pt-4 md:grid-cols-3">
            <Field name="pol-name" label="نام سیاست" value={newPolicy.name} onChange={(v) => setNewPolicy((s) => ({ ...s, name: v }))} required />
            <div>
              <label className="mb-1 block text-sm" id="pol-journal-label" htmlFor="pol-journal">
                ثبت حسابداری
              </label>
              <CoreSelect
                ariaLabelledBy="pol-journal-label"
                value={newPolicy.journalCode}
                onChange={(v) => setNewPolicy((s) => ({ ...s, journalCode: v }))}
                options={[
                  { value: '', label: '—' },
                  ...registers.map((r) => ({ value: r.code, label: `${r.code} — ${r.name}` })),
                ]}
                testId="pol-journal"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm" id="pol-driver-label" htmlFor="pol-driver">
                مبنای تخصیص
              </label>
              <CoreSelect
                ariaLabelledBy="pol-driver-label"
                value={newPolicy.driver}
                onChange={(v) => setNewPolicy((s) => ({ ...s, driver: v as typeof s.driver }))}
                options={Object.entries(drivers).map(([value, label]) => ({ value, label }))}
                testId="pol-driver"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm" id="pol-srcacct-label" htmlFor="pol-srcacct">
                حساب مبدا
              </label>
              <CoreSelect
                ariaLabelledBy="pol-srcacct-label"
                value={newPolicy.sourceAccount}
                onChange={(v) => setNewPolicy((s) => ({ ...s, sourceAccount: v }))}
                options={[
                  { value: '', label: '—' },
                  ...(reference && reference.available ? reference.postingAccounts : []).map((a) => ({
                    value: a.accountIdentityId,
                    label: `${a.code} — ${a.title}`,
                  })),
                ]}
                testId="pol-srcacct"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm" id="pol-srclevel-label" htmlFor="pol-srclevel">
                بُعد مبدا (استخر)
              </label>
              <CoreSelect
                ariaLabelledBy="pol-srclevel-label"
                value={newPolicy.sourceLevelIdentityId}
                onChange={(v) => setNewPolicy((s) => ({ ...s, sourceLevelIdentityId: v }))}
                options={[
                  { value: '', label: '—' },
                  ...levels.map((l) => ({ value: l.levelIdentityId, label: `${l.code} — ${l.title}` })),
                ]}
                testId="pol-srclevel"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm" id="pol-tgtlevel-label" htmlFor="pol-tgtlevel">
                بُعد مقصد
              </label>
              <CoreSelect
                ariaLabelledBy="pol-tgtlevel-label"
                value={newPolicy.targetLevelIdentityId}
                onChange={(v) => setNewPolicy((s) => ({ ...s, targetLevelIdentityId: v }))}
                options={[
                  { value: '', label: '—' },
                  ...levels.map((l) => ({ value: l.levelIdentityId, label: `${l.code} — ${l.title}` })),
                ]}
                testId="pol-tgtlevel"
              />
            </div>
          </div>

          <div className="mt-3 space-y-2" data-testid="pol-targets">
            <p className="text-sm font-medium">مقصدهای تخصیص</p>
            {newPolicy.targets.map((t, i) => (
              <div key={i} className="grid gap-3 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-sm" id={`pol-tgt-${i}-label`} htmlFor={`pol-tgt-${i}`}>
                    مقدار مقصد {toPersianDigits(i + 1)}
                  </label>
                  <CoreSelect
                    ariaLabelledBy={`pol-tgt-${i}-label`}
                    value={t.targetValueId}
                    onChange={(v) =>
                      setNewPolicy((s) => {
                        const targets = [...s.targets];
                        targets[i] = { ...targets[i], targetValueId: v };
                        return { ...s, targets };
                      })
                    }
                    options={[
                      { value: '', label: '—' },
                      ...targetValues.map((v) => ({ value: v.valueId, label: `${v.code} — ${v.title}` })),
                    ]}
                    testId={`pol-tgt-${i}`}
                  />
                </div>
                <Field
                  name={`pol-w-${i}`}
                  label={newPolicy.driver === 'EXPLICIT_WEIGHT' ? 'وزن پایه (اختیاری)' : 'وزن'}
                  value={t.weight}
                  onChange={(v) =>
                    setNewPolicy((s) => {
                      const targets = [...s.targets];
                      targets[i] = { ...targets[i], weight: v };
                      return { ...s, targets };
                    })
                  }
                />
                <div className="flex items-end">
                  {i === newPolicy.targets.length - 1 ? (
                    <button
                      className={secondaryButtonClass}
                      data-testid="pol-add-target"
                      onClick={() => setNewPolicy((s) => ({ ...s, targets: [...s.targets, { targetValueId: '', weight: '' }] }))}
                    >
                      افزودن مقصد
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <button
            className={`${primaryButtonClass} mt-4`}
            data-testid="pol-create"
            disabled={
              busy ||
              !newPolicy.name.trim() ||
              !newPolicy.journalCode ||
              !newPolicy.sourceAccount ||
              !newPolicy.sourceLevelIdentityId ||
              !newPolicy.targetLevelIdentityId ||
              newPolicy.targets.some((t) => !t.targetValueId)
            }
            onClick={createPolicy}
          >
            ایجاد سیاست
          </button>
          {sourceValues.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              {toPersianDigits(sourceValues.length)} مقدار مجاز برای بُعد مبدا در نسخه منتشرشده وجود دارد.
            </p>
          )}
        </FinancialCard>
      )}

      {tab === 'runs' && (
        <FinancialCard testId="runs"><h2 className="mb-4 text-base font-semibold">اجراهای تخصیص</h2>
          <div className="mb-4 grid gap-3 md:grid-cols-4">
            <div>
              <label className="mb-1 block text-sm" id="run-policy-label" htmlFor="run-policy">
                سیاست فعال
              </label>
              <CoreSelect
                ariaLabelledBy="run-policy-label"
                value={newRun.policyId}
                onChange={(v) => setNewRun((s) => ({ ...s, policyId: v }))}
                options={[
                  { value: '', label: '—' },
                  ...activePolicies.map((p) => ({ value: p.id, label: p.name })),
                ]}
                testId="run-policy"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm" id="run-period-label" htmlFor="run-period">
                دوره مالی باز
              </label>
              <CoreSelect
                ariaLabelledBy="run-period-label"
                value={newRun.periodId}
                onChange={(v) => setNewRun((s) => ({ ...s, periodId: v }))}
                options={[
                  { value: '', label: '—' },
                  ...openPeriods.map((p) => ({
                    value: p.id,
                    label: `${toPersianDigits(p.periodNumber)} (${dateLabel(p.startDate)} تا ${dateLabel(p.endDate)})`,
                  })),
                ]}
                testId="run-period"
              />
            </div>
            <Field name="run-date" label="تاریخ سند (YYYY-MM-DD)" value={newRun.businessDate} onChange={(v) => setNewRun((s) => ({ ...s, businessDate: v }))} required />
            <div className="flex items-end">
              <button
                className={primaryButtonClass}
                data-testid="run-create"
                disabled={busy || !newRun.policyId || !newRun.periodId || !newRun.businessDate}
                onClick={createRun}
              >
                ایجاد اجرا
              </button>
            </div>
          </div>

          <DataTable
            testId="run-table"
            rowKey={(r: api.AllocationRun) => r.id}
            rows={runs}
            columns={[
              { title: 'سیاست', render: (r) => policies.find((p) => p.id === r.policyId)?.name ?? ref(r.policyId) },
              { title: 'تاریخ سند', render: (r) => toPersianDigits(dateLabel(r.businessDate)) },
              { title: 'مبلغ استخر', render: (r) => (r.poolAmount ? toPersianDigits(amount(r.poolAmount)) : '—') },
              { title: 'وضعیت', render: (r) => states[r.status] ?? r.status },
              {
                title: 'اقدام',
                render: (r) => {
                  const policy = policies.find((p) => p.id === r.policyId);
                  return (
                    <div className="flex flex-wrap gap-1">
                      {r.status === 'DRAFT' && (
                        <>
                          {policy?.driver === 'EXPLICIT_WEIGHT' &&
                            policy.targets.map((t) => (
                              <input
                                key={t.id}
                                data-testid={`run-w-${r.id}-${t.targetValueId}`}
                                className={`${fieldClass} w-20`}
                                dir="ltr"
                                placeholder="وزن"
                                value={explicitWeights[`${r.id}:${t.targetValueId}`] ?? ''}
                                onChange={(e) =>
                                  setExplicitWeights((m) => ({ ...m, [`${r.id}:${t.targetValueId}`]: e.target.value }))
                                }
                              />
                            ))}
                          <button
                            className={secondaryButtonClass}
                            data-testid={`run-calc-${r.id}`}
                            disabled={busy}
                            onClick={() => calculate(r.id, r.policyId)}
                          >
                            محاسبه
                          </button>
                        </>
                      )}
                      {r.status === 'CALCULATED' && (
                        <button
                          className={secondaryButtonClass}
                          data-testid={`run-validate-${r.id}`}
                          disabled={busy}
                          onClick={() => act(async () => { if (books.bookId) await api.runAction(books.bookId, r.id, 'validate'); }, 'اجرا اعتبارسنجی شد.')}
                        >
                          اعتبارسنجی
                        </button>
                      )}
                      {r.status === 'VALIDATED' && (
                        <button
                          className={secondaryButtonClass}
                          data-testid={`run-approve-${r.id}`}
                          disabled={busy}
                          onClick={() => act(async () => { if (books.bookId) await api.runAction(books.bookId, r.id, 'approve', { reason: 'تأیید از رابط کاربری' }); }, 'اجرا تأیید شد.')}
                        >
                          تأیید
                        </button>
                      )}
                      {r.status === 'APPROVED' && (
                        <button
                          className={primaryButtonClass}
                          data-testid={`run-post-${r.id}`}
                          disabled={busy}
                          onClick={() => act(async () => { if (books.bookId) await api.runAction(books.bookId, r.id, 'post'); }, 'اجرا در دفتر کل ثبت شد.')}
                        >
                          ثبت در دفتر کل
                        </button>
                      )}
                      {r.status === 'POSTED' && (
                        <button
                          className={dangerButtonClass}
                          data-testid={`run-reverse-${r.id}`}
                          disabled={busy}
                          onClick={() => act(async () => { if (books.bookId) await api.runAction(books.bookId, r.id, 'reverse', { reason: 'برگشت از رابط کاربری' }); }, 'اجرا برگشت داده شد.')}
                        >
                          برگشت
                        </button>
                      )}
                    </div>
                  );
                },
              },
            ]}
          />
          {runs.length === 0 && (
            <FinancialEmptyState testId="run-empty" message="اجرای تخصیصی ثبت نشده است." />
          )}
          {Object.entries(calcResult).map(([runId, res]) => (
            <div key={runId} className="mt-3 rounded-md border border-border p-3 text-xs" data-testid={`calc-${runId}`}>
              استخر: {toPersianDigits(amount(res.poolAmount))} — {toPersianDigits(res.sourceLines)} سطر مبدا
            </div>
          ))}
        </FinancialCard>
      )}

      {tab === 'reports' && (
        <FinancialCard testId="reports"><h2 className="mb-4 text-base font-semibold">گزارش عملکرد بُعد</h2>
          <div className="mb-4 grid gap-3 md:grid-cols-4">
            <div>
              <label className="mb-1 block text-sm" id="rep-level-label" htmlFor="rep-level">
                سطح بُعد
              </label>
              <CoreSelect
                ariaLabelledBy="rep-level-label"
                value={reportLevelId}
                onChange={(v) => {
                  setReportLevelId(v);
                  setReportValueId('');
                  setActuals(null);
                  setDrill(null);
                }}
                options={[
                  { value: '', label: '—' },
                  ...levels.map((l) => ({ value: l.levelIdentityId, label: `${l.code} — ${l.title}` })),
                ]}
                testId="rep-level"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm" id="rep-value-label" htmlFor="rep-value">
                مقدار (خالی = تخصیص‌نیافته)
              </label>
              <CoreSelect
                ariaLabelledBy="rep-value-label"
                value={reportValueId}
                onChange={(v) => setReportValueId(v)}
                options={[
                  { value: '', label: 'تخصیص‌نیافته' },
                  ...reportValues.map((v) => ({ value: v.valueId, label: `${v.code} — ${v.title}` })),
                ]}
                testId="rep-value"
              />
            </div>
            <div className="flex items-end">
              <button
                className={primaryButtonClass}
                data-testid="rep-load"
                disabled={busy || !reportLevelId}
                onClick={loadReport}
              >
                نمایش گزارش
              </button>
            </div>
          </div>

          {actuals && (
            <>
              <div className="mb-3 grid gap-3 text-sm md:grid-cols-4" data-testid="rep-summary">
                <div>بدهکار: {toPersianDigits(amount(actuals.totalDebit))}</div>
                <div>بستانکار: {toPersianDigits(amount(actuals.totalCredit))}</div>
                <div>درآمد: {toPersianDigits(amount(actuals.revenue))}</div>
                <div>هزینه: {toPersianDigits(amount(actuals.expense))}</div>
                <div>حاشیه مشارکت: {toPersianDigits(amount(actuals.contribution))}</div>
                <div>درصد حاشیه: {actuals.marginPercent !== null ? toPersianDigits(actuals.marginPercent) : '—'}</div>
              </div>
              <DataTable
                testId="rep-table"
                rowKey={(r: api.DimensionActualsRow) => r.accountIdentityId}
                rows={actuals.rows}
                columns={[
                  { title: 'حساب', render: (r) => `${r.accountCode} — ${r.accountTitle}` },
                  { title: 'بدهکار', render: (r) => toPersianDigits(amount(r.debit)) },
                  { title: 'بستانکار', render: (r) => toPersianDigits(amount(r.credit)) },
                  { title: 'خالص', render: (r) => toPersianDigits(amount(r.net)) },
                  { title: 'سطرها', render: (r) => toPersianDigits(r.lineCount) },
                ]}
              />
              {actuals.valueId && (
                <button
                  className={`${secondaryButtonClass} mt-3`}
                  data-testid="rep-drill"
                  disabled={busy}
                  onClick={() => loadDrill(actuals.valueId!)}
                >
                  نمایش سطرهای دفتر
                </button>
              )}
            </>
          )}
          {!actuals && (
            <FinancialEmptyState testId="rep-empty" message="سطح و مقدار بُعد را انتخاب کنید تا گزارش ساخته شود." />
          )}

          {drill && (
            <div className="mt-4 border-t border-border pt-4" data-testid="rep-drill-table">
              <DataTable
                rowKey={(l: api.DimensionJournalLineItem) => l.lineId}
                rows={drill}
                columns={[
                  { title: 'سند', render: (l) => ref(l.entryNumber) },
                  { title: 'تاریخ', render: (l) => toPersianDigits(dateLabel(l.businessDate)) },
                  { title: 'حساب', render: (l) => `${l.code} — ${l.title}` },
                  { title: 'بدهکار', render: (l) => toPersianDigits(amount(l.debit)) },
                  { title: 'بستانکار', render: (l) => toPersianDigits(amount(l.credit)) },
                ]}
              />
            </div>
          )}
        </FinancialCard>
      )}
    </AccountingGate>
  );
}
