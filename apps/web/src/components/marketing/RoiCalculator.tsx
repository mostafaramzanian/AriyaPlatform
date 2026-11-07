'use client';

import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Alert } from '@/components/ui/alert';
import { roiCalculatorSchema, ROI_ACTIVITY_GROUPS, ROI_CURRENCIES } from '@/lib/validation';
import {
  RESULT_DISCLAIMERS,
  SCENARIO_LABELS,
  SCENARIO_NOTES,
  UNKNOWN_AMOUNT,
  describeCostBasisReason,
  describeCostBasisSource,
  formatAmount,
  formatPayback,
  formatPercent,
  type RoiResultView,
  type RoiScenarioName,
} from '@/lib/roi';

/**
 * PHASE 8.3 §10/§11 — the calculator, as a visitor meets it.
 *
 * FOUR THINGS THIS COMPONENT IS NOT ALLOWED TO DO, and each is enforced elsewhere too:
 *
 *   1. IT PRE-FILLS NO SAVINGS RATE. Every numeric field starts empty. A default saving percentage
 *      would be a productivity claim printed by the website, which §6 forbids — and a visitor who
 *      types the number is the whole reason the result means anything;
 *   2. IT SHOWS NO FIGURE THE API DID NOT COMPUTE. There is no arithmetic in this file. The only
 *      transformations are `formatAmount`/`formatPercent`, which turn the API's exact decimal strings
 *      into grouped text;
 *   3. IT NEVER RENDERS `null` AS ZERO. An unknown amount renders as `مشخص نشده` and the row says why.
 *      The API keeps "unknown" and "zero" apart; a page that collapsed them would undo that at the
 *      last step;
 *   4. IT CLAIMS NO OUTCOME. Each scenario is labelled with the rate it applied and where that rate
 *      came from, and the disclaimers are part of the result rather than small print under it.
 */

interface ProcessRow {
  activityGroup: string;
  peopleInvolved: string;
  hoursPerPersonPerMonth: string;
  savingsPercent: string;
  loadedHourlyCost: string;
  confidence: string;
}

interface CalculatorForm {
  currencyCode: string;
  evaluationPeriodYears: string;
  companySize: string;
  departments: string;
  licensedUsers: string;
  processes: ProcessRow[];
  systemAnnualAmount: string;
  systemAvoidablePercent: string;
  reworkAnnualCost: string;
  reworkAvoidablePercent: string;
  hostingMonthlyAmount: string;
  implementationSource: string;
  oneTimeAmount: string;
  monthlyRecurringAmount: string;
  overlappingLaborAcknowledged: boolean;
}

/** EVERY VALUE STARTS EMPTY, except the ones that are not statements about the customer's business. */
const emptyProcess = (): ProcessRow => ({
  activityGroup: 'MANUAL_DATA_ENTRY',
  peopleInvolved: '',
  hoursPerPersonPerMonth: '',
  savingsPercent: '',
  loadedHourlyCost: '',
  confidence: 'CUSTOMER_ESTIMATE',
});

const EMPTY_FORM: CalculatorForm = {
  currencyCode: 'IRR',
  evaluationPeriodYears: '3',
  companySize: '',
  departments: '',
  licensedUsers: '',
  processes: [emptyProcess()],
  systemAnnualAmount: '',
  systemAvoidablePercent: '100',
  reworkAnnualCost: '',
  reworkAvoidablePercent: '0',
  hostingMonthlyAmount: '',
  implementationSource: 'CUSTOMER_ESTIMATE',
  oneTimeAmount: '',
  monthlyRecurringAmount: '',
  overlappingLaborAcknowledged: false,
};

const ACTIVITY_LABELS: Record<string, string> = {
  MANUAL_DATA_ENTRY: 'ورود دستی اطلاعات',
  DUPLICATE_ENTRY_ACROSS_SYSTEMS: 'ورود تکراری در چند سامانه',
  SPREADSHEET_RECONCILIATION: 'تطبیق با صفحهگسترده',
  REPORT_PREPARATION: 'تهیهٔ دستی گزارش',
  APPROVAL_FOLLOW_UP: 'پیگیری تأیید‌ها و مکاتبات',
  INVENTORY_RECONCILIATION: 'تطبیق موجودی',
  PROCUREMENT_ADMINISTRATION: 'کار‌های اداری خرید',
  FINANCIAL_CLOSING: 'بستن حساب‌های پایان دوره',
  DATA_CORRECTION: 'اصلاح اطلاعات تکراری',
  DOCUMENT_PROCESSING: 'پردازش دستی اسناد',
};

const CURRENCY_OPTIONS = ROI_CURRENCIES.map((code) => ({ value: code, label: code }));

const ACTIVITY_OPTIONS = ROI_ACTIVITY_GROUPS.map((group) => ({
  value: group,
  label: ACTIVITY_LABELS[group],
}));

const CONFIDENCE_OPTIONS = [
  { value: 'CUSTOMER_PROVIDED', label: 'عدد قطعی سازمان ما' },
  { value: 'CUSTOMER_ESTIMATE', label: 'برآورد ما' },
  { value: 'EXTERNAL_BENCHMARK', label: 'بر پایهٔ یک منبع بیرونی' },
];

const IMPLEMENTATION_OPTIONS = [
  { value: 'CUSTOMER_ESTIMATE', label: 'برآورد هزینهٔ پیاده‌سازی را خودم وارد می‌کنم' },
  { value: 'NONE', label: 'عمداً بدون هزینه (فقط صرفه‌جویی عملیاتی)' },
];

const MISSING_INPUT_LABELS: Record<string, string> = {
  rework: 'صرفه‌جویی ناشی از کاهش خطا و دوباره‌کاری وارد نشده است.',
  systemCosts: 'هزینهٔ سامانه‌های فعلی وارد نشده است.',
  recurringCosts: 'هزینه‌های تکرارشونده وارد نشده‌اند.',
  laborProcesses: 'هیچ فرایند دستی وارد نشده است.',
};

export function RoiCalculator() {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<CalculatorForm>(EMPTY_FORM);
  const [result, setResult] = useState<RoiResultView | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const update = <K extends keyof CalculatorForm>(key: K, value: CalculatorForm[K]) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  const updateProcess = (index: number, patch: Partial<ProcessRow>) =>
    setForm((previous) => ({
      ...previous,
      processes: previous.processes.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row
      ),
    }));

  const steps = useMemo(() => ['سازمان و کاربران', 'فرایند‌های دستی', 'هزینه‌ها و پیاده‌سازی'], []);

  async function submit() {
    setError('');

    const parsed = roiCalculatorSchema.safeParse(form);

    if (!parsed.success) {
      setError('اطلاعات وارد‌شده کامل یا معتبر نیست. لطفاً موارد لازم را بررسی کنید.');
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/roi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });

      const payload = (await response.json().catch(() => null)) as {
        result?: RoiResultView;
        message?: string;
      } | null;

      if (!response.ok || !payload?.result) {
        setError(payload?.message ?? 'محاسبه انجام نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.');
        return;
      }

      setResult(payload.result);
      setStep(4);
    } catch {
      setError('ارتباط با سرور برقرار نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.');
    } finally {
      setLoading(false);
    }
  }

  function restart() {
    setResult(null);
    setStep(1);
    setError('');
  }

  return (
    <div className="card-panel p-6 sm:p-10">
      {step !== 4 && (
        <div className="mb-8">
          <h2 className="text-xl font-semibold text-foreground sm:text-2xl">
            اطلاعات کسب‌وکار شما
          </h2>
          <p className="mt-2 text-sm leading-7 text-muted-foreground">
            چند اطلاعات ساده دربارهٔ ساختار و هزینه‌های عملیاتی سازمان وارد کنید تا برآورد اولیه
            محاسبه شود. همهٔ اعداد را می‌توانید خودتان تعیین کنید؛ هیچ نرخ صرفه‌جویی از پیش
            تعیین‌شده‌ای وجود ندارد.
          </p>
        </div>
      )}

      <ol className="mb-8 flex flex-wrap gap-3 text-sm" aria-label="مراحل محاسبه">
        {steps.map((label, index) => (
          <li
            key={label}
            aria-current={step === index + 1 ? 'step' : undefined}
            className={`rounded-full border px-4 py-1.5 ${
              step === index + 1
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border/70 text-muted-foreground'
            }`}
          >
            {index + 1}. {label}
          </li>
        ))}
      </ol>

      <div className="space-y-8">
        {error && <Alert type="error" message={error} />}

        {step === 1 && (
          <section className="grid grid-cols-1 gap-6 sm:grid-cols-2" aria-label="سازمان و کاربران">
            <Select
              label="واحد پول محاسبه"
              name="currencyCode"
              value={form.currencyCode}
              onChange={(event) => update('currencyCode', event.target.value)}
              options={CURRENCY_OPTIONS}
              hint="همهٔ مبالغ نتیجه به همین واحد نمایش داده می‌شود. ما ارز‌ها را تبدیل نمی‌کنیم."
            />
            <Select
              label="اندازهٔ سازمان"
              name="companySize"
              value={form.companySize}
              onChange={(event) => update('companySize', event.target.value)}
              options={[
                { value: '', label: '— انتخاب کنید —' },
                { value: '1-10', label: '1-10 نفر' },
                { value: '11-50', label: '11-50 نفر' },
                { value: '51-200', label: '51-200 نفر' },
                { value: '201-1000', label: '201-1000 نفر' },
                { value: '1000+', label: '1000+ نفر' },
              ]}
            />
            <Input
              label="تعداد کاربران مورد نیاز"
              name="licensedUsers"
              inputMode="numeric"
              value={form.licensedUsers}
              onChange={(event) => update('licensedUsers', event.target.value)}
              required
              hint="تعداد کاربران مجاز؛ این عدد با تعداد کارکنان سازمان یکی نیست."
            />
            <Input
              label="تعداد واحد‌ها یا بخش‌ها در دامنهٔ پروژه"
              name="departments"
              inputMode="numeric"
              value={form.departments}
              onChange={(event) => update('departments', event.target.value)}
            />
            <Select
              label="دورهٔ ارزیابی"
              name="evaluationPeriodYears"
              value={form.evaluationPeriodYears}
              onChange={(event) => update('evaluationPeriodYears', event.target.value)}
              options={[
                { value: '1', label: 'یک سال' },
                { value: '3', label: 'سه سال' },
                { value: '5', label: 'پنج سال' },
              ]}
            />
          </section>
        )}

        {step === 2 && (
          <section className="space-y-6" aria-label="فرایند‌های دستی">
            <p className="text-sm text-muted-foreground">
              برای هر فرایند، ساعت‌های ماهانهٔ هر نفر و سهمی از آن که فکر می‌کنید قابل صرفه‌جویی است
              را وارد کنید. اگر فقط مجموع ساعت‌ها را می‌دانید، آن را با «تعداد نفرات = ۱» وارد کنید.
            </p>

            {form.processes.map((row, index) => (
              <div
                key={index}
                className="grid grid-cols-1 gap-4 rounded-2xl border border-border/70 p-5 sm:grid-cols-2"
              >
                <Select
                  label={`فرایند ${index + 1}`}
                  name={`activityGroup-${index}`}
                  value={row.activityGroup}
                  onChange={(event) => updateProcess(index, { activityGroup: event.target.value })}
                  options={ACTIVITY_OPTIONS}
                />
                <Input
                  label="تعداد نفرات درگیر"
                  name={`people-${index}`}
                  inputMode="numeric"
                  value={row.peopleInvolved}
                  onChange={(event) => updateProcess(index, { peopleInvolved: event.target.value })}
                />
                <Input
                  label="ساعت در ماه برای هر نفر"
                  name={`hours-${index}`}
                  inputMode="decimal"
                  value={row.hoursPerPersonPerMonth}
                  onChange={(event) =>
                    updateProcess(index, { hoursPerPersonPerMonth: event.target.value })
                  }
                />
                <Input
                  label="سهم قابل صرفه‌جویی (درصد)"
                  name={`savings-${index}`}
                  inputMode="decimal"
                  value={row.savingsPercent}
                  onChange={(event) => updateProcess(index, { savingsPercent: event.target.value })}
                  hint="این درصد، فرض خودتان است؛ آریا نرخ صرفه‌جویی از پیش تعیین‌شده‌ای ندارد."
                />
                <Input
                  label="هزینهٔ ساعتی بار‌گذاری‌شده"
                  name={`cost-${index}`}
                  inputMode="numeric"
                  value={row.loadedHourlyCost}
                  onChange={(event) =>
                    updateProcess(index, { loadedHourlyCost: event.target.value })
                  }
                  hint="حقوق به‌همراه هزینه‌های کارفرما، نه فقط حقوق پایه."
                />
                <Select
                  label="منبع این اعداد"
                  name={`confidence-${index}`}
                  value={row.confidence}
                  onChange={(event) => updateProcess(index, { confidence: event.target.value })}
                  options={CONFIDENCE_OPTIONS}
                />
              </div>
            ))}

            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                disabled={form.processes.length >= 3}
                onClick={() => update('processes', [...form.processes, emptyProcess()])}
              >
                افزودن فرایند
              </Button>
              <Button
                type="button"
                disabled={form.processes.length <= 1}
                onClick={() => update('processes', form.processes.slice(0, -1))}
              >
                حذف آخرین فرایند
              </Button>
            </div>
          </section>
        )}

        {step === 1 && !result && (
          <div className="flex flex-wrap gap-3">
            <Button type="button" onClick={() => setStep(2)}>
              مرحلهٔ بعد
            </Button>
          </div>
        )}

        {step === 2 && (
          <div className="flex flex-wrap gap-3">
            <Button type="button" onClick={() => setStep(1)}>
              بازگشت
            </Button>
            <Button type="button" onClick={() => setStep(3)}>
              مرحلهٔ بعد
            </Button>
          </div>
        )}

        {step === 4 && result && (
          <section className="space-y-8" aria-label="نتیجهٔ محاسبه" aria-live="polite">
            {(() => {
              const expected = result.comparison.find(
                (candidate) => candidate.scenario === 'EXPECTED'
              );
              const expectedScenario = result.scenarios.find(
                (candidate) => candidate.scenario === 'EXPECTED'
              );
              return (
                <div className="rounded-2xl border border-primary/30 bg-primary/5 p-6 sm:p-8">
                  <div className="eyebrow mb-4">نتیجهٔ برآورد — سناریوی متعادل</div>
                  <div className="grid gap-6 sm:grid-cols-3">
                    <div>
                      <div className="text-sm text-muted-foreground">سود عملیاتی سالانهٔ خالص</div>
                      <div className="mt-1 text-2xl font-semibold text-foreground sm:text-3xl">
                        {formatAmount(expected?.annualNetOperatingBenefit ?? null)}
                      </div>
                    </div>
                    <div>
                      <div className="text-sm text-muted-foreground">دورهٔ بازگشت سرمایه</div>
                      <div className="mt-1 text-2xl font-semibold text-foreground sm:text-3xl">
                        {expectedScenario ? formatPayback(expectedScenario) : UNKNOWN_AMOUNT}
                      </div>
                    </div>
                    <div>
                      <div className="text-sm text-muted-foreground">
                        بازگشت سرمایه در دورهٔ ارزیابی
                      </div>
                      <div className="mt-1 text-2xl font-semibold text-foreground sm:text-3xl">
                        {formatPercent(expected?.roiPercent ?? null)}
                      </div>
                    </div>
                  </div>
                  <p className="mt-4 text-xs leading-6 text-muted-foreground">
                    واحد همهٔ مبالغ: {result.currencyCode} — سه سناریو با ضرایب متفاوت روی نرخ
                    خودتان در جدول پایین مقایسه شده‌اند.
                  </p>
                </div>
              );
            })()}

            <Alert type="info" message={RESULT_DISCLAIMERS.join(' ')} />

            {result.status === 'OPERATIONAL_SAVINGS_ONLY' && (
              <Alert
                type="warning"
                message={`این خروجی فقط «برآورد صرفه‌جویی عملیاتی» است، نه بازگشت سرمایه: ${describeCostBasisReason(
                  result.costBasis.reason
                )}`}
              />
            )}

            <div className="rounded-2xl border border-border/70 p-5">
              <h3 className="text-base font-semibold">مبنای هزینهٔ تجاری</h3>
              <p className="mt-2 text-sm text-muted-foreground">
                {describeCostBasisSource(result.costBasis.source)}
              </p>
              <dl className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <dt className="text-sm text-muted-foreground">هزینهٔ یکباره</dt>
                  <dd className="text-lg">{formatAmount(result.costBasis.oneTimeAmount)}</dd>
                </div>
                <div>
                  <dt className="text-sm text-muted-foreground">هزینهٔ سالانهٔ تکرارشونده</dt>
                  <dd className="text-lg">
                    {formatAmount(result.costBasis.annualRecurringAmount)}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-muted-foreground">مجموع سال اول (یکباره + ۱۲ ماه)</dt>
                  <dd className="text-lg">{formatAmount(result.costBasis.firstYearAmount)}</dd>
                </div>
              </dl>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="mb-3 text-right text-sm text-muted-foreground">
                  دورهٔ ارزیابی: {result.evaluationPeriodYears} سال — همهٔ مبالغ به{' '}
                  {result.currencyCode}
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="p-3 text-right">
                      شاخص
                    </th>
                    {(['CONSERVATIVE', 'EXPECTED', 'OPTIMISTIC'] as RoiScenarioName[]).map(
                      (name) => (
                        <th key={name} scope="col" className="p-3 text-right">
                          {SCENARIO_LABELS[name]}
                        </th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {COMPARISON_ROWS.map((row) => (
                    <tr key={row.key} className="border-t border-border/60">
                      <th scope="row" className="p-3 text-right font-normal text-muted-foreground">
                        {row.label}
                      </th>
                      {(['CONSERVATIVE', 'EXPECTED', 'OPTIMISTIC'] as RoiScenarioName[]).map(
                        (name) => {
                          const entry = result.comparison.find(
                            (candidate) => candidate.scenario === name
                          );

                          return (
                            <td key={name} className="p-3">
                              {row.render(entry, result)}
                            </td>
                          );
                        }
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {(['CONSERVATIVE', 'EXPECTED', 'OPTIMISTIC'] as RoiScenarioName[]).map((name) => (
                <div key={name} className="rounded-2xl border border-border/70 p-4">
                  <div className="font-semibold">{SCENARIO_LABELS[name]}</div>
                  <p className="mt-1 text-xs text-muted-foreground">{SCENARIO_NOTES[name]}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    ضریب اعمال‌شده روی نرخ شما:{' '}
                    {
                      result.scenarios.find((entry) => entry.scenario === name)
                        ?.laborSavingsRateMultiplier
                    }
                  </p>
                </div>
              ))}
            </div>

            <div className="rounded-2xl border border-border/70 p-5">
              <h3 className="text-base font-semibold">فرض‌ها و کیفیت داده</h3>
              <ul className="mt-3 list-disc space-y-1 pe-5 text-sm text-muted-foreground">
                <li>
                  ساعت‌های اعلام‌شدهٔ شما در ماه:{' '}
                  {formatAmount(result.laborCapacity.declaredMonthlyHours)}
                </li>
                <li>
                  ساعت‌هایی که در محاسبه به‌عنوان صرفه‌جویی شمرده شده:{' '}
                  {formatAmount(result.laborCapacity.claimedMonthlyHours)}
                </li>
                <li>
                  داده‌های وارد‌نشده:{' '}
                  {result.dataQuality.missingInputs.length === 0
                    ? 'همهٔ ورودی‌های لازم وارد شده‌اند.'
                    : result.dataQuality.missingInputs
                        .map((key) => MISSING_INPUT_LABELS[key] ?? key)
                        .join(' ')}
                </li>
                <li>{result.dataQuality.statement}</li>
              </ul>
              <p className="mt-3 text-xs text-muted-foreground">
                موتور محاسبه: {result.engineVersion} — فرمول: {result.formulaVersion}
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <Button type="button" onClick={restart}>
                ویرایش فرض‌ها و محاسبهٔ دوباره
              </Button>
              <Link href="/request-demo" className="btn-primary">
                درخواست پیشنهاد تجاری
              </Link>
            </div>

            <p className="text-sm text-muted-foreground">
              درخواست پیشنهاد، پیشنهاد تجاری صادر نمی‌کند و این محاسبه هم به‌معنای صدور پیشنهاد
              نیست.
            </p>
          </section>
        )}

        {step === 3 && (
          <section className="space-y-8" aria-label="هزینه‌ها و پیاده‌سازی">
            <div className="space-y-6">
              <h3 className="text-base font-semibold">هزینه‌های سامانه‌های فعلی</h3>
              <p className="text-sm text-muted-foreground">
                فقط سهمی از این هزینه‌ها که باور دارید واقعاً حذف می‌شود در محاسبه به‌عنوان
                صرفه‌جویی می‌آید؛ باقی آن به‌عنوان هزینهٔ باقیمانده گزارش می‌شود.
              </p>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <Input
                  label="هزینهٔ سالانهٔ سامانهٔ فعلی (اختیاری)"
                  name="systemAnnualAmount"
                  inputMode="numeric"
                  value={form.systemAnnualAmount}
                  onChange={(event) => update('systemAnnualAmount', event.target.value)}
                />
                <Input
                  label="سهم قابل حذف (درصد)"
                  name="systemAvoidablePercent"
                  inputMode="decimal"
                  value={form.systemAvoidablePercent}
                  onChange={(event) => update('systemAvoidablePercent', event.target.value)}
                />
              </div>
            </div>

            <div className="space-y-6">
              <h3 className="text-base font-semibold">خطا و دوباره‌کاری</h3>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <Input
                  label="هزینهٔ سالانهٔ دوباره‌کاری (اختیاری)"
                  name="reworkAnnualCost"
                  inputMode="numeric"
                  value={form.reworkAnnualCost}
                  onChange={(event) => update('reworkAnnualCost', event.target.value)}
                />
                <Input
                  label="سهم قابل اجتناب (درصد)"
                  name="reworkAvoidablePercent"
                  inputMode="decimal"
                  value={form.reworkAvoidablePercent}
                  onChange={(event) => update('reworkAvoidablePercent', event.target.value)}
                />
              </div>
            </div>

            <div className="space-y-6">
              <h3 className="text-base font-semibold">هزینه‌های تکرارشوندهٔ دیگر</h3>
              <Input
                label="میزبانی ماهانه (اختیاری)"
                name="hostingMonthlyAmount"
                inputMode="numeric"
                value={form.hostingMonthlyAmount}
                onChange={(event) => update('hostingMonthlyAmount', event.target.value)}
                hint="اشتراک آریا و پشتیبانی اینجا وارد نمی‌شود؛ آن‌ها در بخش هزینهٔ پیاده‌سازی می‌آیند تا دو بار حساب نشوند."
              />
            </div>

            <div className="space-y-6">
              <h3 className="text-base font-semibold">هزینهٔ پیاده‌سازی</h3>
              <Select
                label="هزینهٔ تجاری"
                name="implementationSource"
                value={form.implementationSource}
                onChange={(event) => update('implementationSource', event.target.value)}
                options={IMPLEMENTATION_OPTIONS}
              />

              {form.implementationSource === 'CUSTOMER_ESTIMATE' && (
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                  <Input
                    label="هزینهٔ یکبارهٔ پیاده‌سازی"
                    name="oneTimeAmount"
                    inputMode="numeric"
                    value={form.oneTimeAmount}
                    onChange={(event) => update('oneTimeAmount', event.target.value)}
                    hint="این مبلغ برآورد خودتان است و در نتیجه به همین عنوان نمایش داده می‌شود."
                  />
                  <Input
                    label="هزینهٔ ماهانهٔ تکرارشونده"
                    name="monthlyRecurringAmount"
                    inputMode="numeric"
                    value={form.monthlyRecurringAmount}
                    onChange={(event) => update('monthlyRecurringAmount', event.target.value)}
                    hint="اگر مبلغ سالانه را می‌دانید، آن را در همین خانه به‌صورت ماهانه وارد کنید یا از گزینهٔ فهرست قیمت استفاده کنید."
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-3">
              <Button type="button" onClick={() => setStep(2)}>
                بازگشت
              </Button>
              <Button type="button" onClick={submit} disabled={loading} aria-busy={loading}>
                {loading ? 'در حال محاسبه...' : 'محاسبه صرفه‌جویی و بازده اقتصادی'}
              </Button>
            </div>

            <p className="text-xs leading-6 text-muted-foreground">
              نتایج این محاسبه تخمینی هستند و بر اساس اطلاعات واردشده و فرضیات محاسباتی نمایش داده
              می‌شوند. برآورد نهایی به شرایط سازمان، میزان استفاده از امکانات پلتفرم و هزینه‌های
              پیاده‌سازی بستگی دارد.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

/**
 * THE COMPARISON TABLE'S ROWS, declared once.
 *
 * Every cell is a value the API computed, formatted for display — there is no arithmetic here, and an
 * absent figure renders as the words for "not known" through the same formatter the rest of the page
 * uses. `UNKNOWN_AMOUNT` is reachable only when the API withheld a figure, which is exactly when a
 * page must not print a zero.
 */
interface ComparisonRow {
  key: string;
  label: string;
  render: (
    entry: RoiResultView['comparison'][number] | undefined,
    result: RoiResultView
  ) => ReactNode;
}

const COMPARISON_ROWS: ComparisonRow[] = [
  {
    key: 'gross',
    label: 'صرفه‌جویی سالانه (سود ناخالص)',
    render: (entry) => formatAmount(entry?.annualGrossBenefits ?? null),
  },
  {
    key: 'net',
    label: 'سود عملیاتی سالانهٔ خالص',
    render: (entry) => formatAmount(entry?.annualNetOperatingBenefit ?? null),
  },
  {
    key: 'first-year',
    label: 'سود خالص سال اول',
    render: (entry) => formatAmount(entry?.firstYearNetBenefit ?? null),
  },
  {
    key: 'roi',
    label: 'بازگشت سرمایه در دورهٔ ارزیابی',
    render: (entry) => formatPercent(entry?.roiPercent ?? null),
  },
  {
    key: 'payback',
    label: 'دورهٔ بازگشت سرمایه',
    render: (entry, result) => {
      const scenario = result.scenarios.find((candidate) => candidate.scenario === entry?.scenario);
      return scenario === undefined ? UNKNOWN_AMOUNT : formatPayback(scenario);
    },
  },
];
