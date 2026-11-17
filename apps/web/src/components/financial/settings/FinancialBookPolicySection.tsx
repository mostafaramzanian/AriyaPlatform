'use client';

import * as React from 'react';

import { FinancialBadge, FinancialCard } from '@/components/financial/financial-ui';
import {
  actOnAccountingRulesVersion,
  createAccountingRulesDraft,
  fetchAccountingRuleVersions,
  fetchAuthorizedBooks,
  fetchEffectiveBookPolicy,
  type AccountingBookListing,
  type AccountingRulesAct,
  type AccountingRulesVersion,
  type EffectiveBookPolicy,
} from '@/lib/financial-book-policy-api';
import {
  fetchFinancialPolicyCatalogue,
  fetchFinancialPolicyOverview,
  type FinancialPolicyCatalogue,
  type FinancialPolicyReference,
} from '@/lib/financial-policy-api';
import {
  financialConfigurationStatusLabel,
  financialConfigurationStatusTone,
  financialErrorMessage,
} from '@/lib/financial-labels';

/**
 * FL-015 — «نگاشت رویداد به حساب» برای سازمان و هر دفتر حسابداری.
 *
 * EVERY CONTROL CALLS A REAL ROUTE (`financial-book-policy-api.ts`). The Book list, the Book's legal
 * entity, framework and chart, the effective source and every `can*` flag come from the server; the
 * screen decides nothing. Buttons follow the server's `can*` flags, and the server re-checks every act
 * (four-eyes approval, Book access, chart compatibility).
 */

const AREA = 'event-account-mapping' as const;

type Findings = { code: string; message: string }[];

function describeError(err: unknown): { message: string; findings: Findings } {
  const details = (err as { details?: { code?: unknown; findings?: unknown } }).details;
  const code = typeof details?.code === 'string' ? details.code : undefined;
  const findings = Array.isArray(details?.findings)
    ? (details.findings as { code?: unknown; message?: unknown }[]).map((finding) => ({
        code: String(finding.code ?? ''),
        message: financialErrorMessage(String(finding.code ?? ''), String(finding.message ?? '')),
      }))
    : [];
  return {
    message: financialErrorMessage(code, err instanceof Error ? err.message : 'درخواست انجام نشد.'),
    findings,
  };
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function FinancialBookPolicySection({ canManage }: { canManage: boolean }) {
  const [listing, setListing] = React.useState<AccountingBookListing | null>(null);
  const [bookId, setBookId] = React.useState('');
  const [businessDate, setBusinessDate] = React.useState(today());
  const [effective, setEffective] = React.useState<EffectiveBookPolicy | null>(null);
  const [tenantVersions, setTenantVersions] = React.useState<AccountingRulesVersion[]>([]);
  const [bookVersions, setBookVersions] = React.useState<AccountingRulesVersion[]>([]);
  const [catalogue, setCatalogue] = React.useState<FinancialPolicyCatalogue | null>(null);
  const [reference, setReference] = React.useState<FinancialPolicyReference | null>(null);
  const [error, setError] = React.useState<{ message: string; findings: Findings } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const book = listing?.books.find((entry) => entry.accountingBookId === bookId) ?? null;

  // Only the latest request may write state: a slower, older answer (e.g. for a half-typed date)
  // must never overwrite a newer one.
  const generation = React.useRef(0);
  const reload = React.useCallback(async () => {
    const mine = ++generation.current;
    // A half-typed date is not a question to ask the server; wait for a complete calendar day.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return;
    setError(null);
    try {
      const tenant = await fetchAccountingRuleVersions(null);
      const [versions, resolved] = bookId
        ? await Promise.all([
            fetchAccountingRuleVersions(bookId),
            fetchEffectiveBookPolicy(bookId, AREA, businessDate),
          ])
        : [[], null];
      if (mine !== generation.current) return;
      setTenantVersions(tenant);
      setBookVersions(versions);
      setEffective(resolved);
    } catch (err) {
      if (mine === generation.current) setError(describeError(err));
    }
  }, [bookId, businessDate]);

  React.useEffect(() => {
    let active = true;
    Promise.all([
      fetchAuthorizedBooks(),
      fetchFinancialPolicyCatalogue(),
      fetchFinancialPolicyOverview(),
    ])
      .then(([books, loadedCatalogue, overview]) => {
        if (!active) return;
        setListing(books);
        setCatalogue(loadedCatalogue);
        setReference(overview.reference);
        if (books.books[0]) setBookId(books.books[0].accountingBookId);
      })
      .catch((err: unknown) => {
        if (active) setError(describeError(err));
      });
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  async function act(
    version: AccountingRulesVersion,
    which: AccountingRulesAct,
    publishDay?: string
  ) {
    setBusy(true);
    setError(null);
    try {
      await actOnAccountingRulesVersion(
        version.book ? bookId : null,
        version.id,
        which,
        publishDay
      );
      await reload();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-core-gap" data-testid="financial-book-policy-section">
      <FinancialCard>
        <h3 className="mb-3 text-sm font-semibold text-foreground">سیاست مؤثر دفتر حسابداری</h3>
        <div className="grid gap-3 md:grid-cols-3">
          <div className="space-y-1">
            <span id="financial-book-select-label" className="text-xs text-muted-foreground">
              دفتر حسابداری
            </span>
            <select
              aria-labelledby="financial-book-select-label"
              data-testid="financial-book-select"
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
              value={bookId}
              onChange={(event) => setBookId(event.target.value)}
            >
              {listing?.books.length ? null : <option value="">دفتری در دسترس شما نیست</option>}
              {listing?.books.map((entry) => (
                <option key={entry.accountingBookId} value={entry.accountingBookId}>
                  {entry.legalEntityName} — {entry.framework}
                </option>
              ))}
            </select>
          </div>
          <label className="space-y-1 text-xs text-muted-foreground">
            <span>تاریخ مبنا (YYYY-MM-DD)</span>
            <input
              data-testid="financial-book-business-date"
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
              value={businessDate}
              onChange={(event) => setBusinessDate(event.target.value)}
            />
          </label>
          {book ? (
            <dl className="space-y-1 text-xs" data-testid="financial-book-identity">
              <div>
                <dt className="inline text-muted-foreground">شخصیت حقوقی: </dt>
                <dd className="inline">{book.legalEntityName}</dd>
              </div>
              <div>
                <dt className="inline text-muted-foreground">چارچوب: </dt>
                <dd className="inline">{book.framework}</dd>
              </div>
              <div>
                <dt className="inline text-muted-foreground">کدینگ دفتر: </dt>
                <dd className="inline font-mono">{book.chartVersionId}</dd>
              </div>
            </dl>
          ) : null}
        </div>
        {listing?.unavailable.length ? (
          <p
            className="mt-2 text-xs text-muted-foreground"
            data-testid="financial-book-unavailable"
          >
            {listing.unavailable.length} دفتر به‌دلیل تکمیل‌نبودن اطلاعات در فهرست نیامده است.
          </p>
        ) : null}
        {effective ? <EffectivePolicy effective={effective} /> : null}
      </FinancialCard>

      {error ? (
        <div
          role="alert"
          data-testid="financial-book-policy-error"
          className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <p>{error.message}</p>
          {error.findings.length ? (
            <ul className="mt-1 list-inside list-disc text-xs">
              {error.findings.map((finding, index) => (
                <li key={`${finding.code}-${index}`}>{finding.message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <VersionList
        title="نسخه‌های سازمان"
        testId="financial-tenant-rule-versions"
        versions={tenantVersions}
        canManage={canManage}
        busy={busy}
        onAct={act}
      />
      <VersionList
        title={
          book
            ? `نسخه‌های اختصاصی دفتر ${book.legalEntityName} — ${book.framework}`
            : 'نسخه‌های اختصاصی دفتر'
        }
        testId="financial-book-rule-versions"
        versions={bookVersions}
        canManage={canManage}
        busy={busy}
        onAct={act}
      />

      {canManage && catalogue && reference ? (
        <DraftForm
          catalogue={catalogue}
          reference={reference}
          book={book}
          busy={busy}
          onCreate={async (scope, input) => {
            setBusy(true);
            setError(null);
            try {
              await createAccountingRulesDraft(scope === 'BOOK' ? bookId : null, input);
              await reload();
            } catch (err) {
              setError(describeError(err));
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : null}
    </div>
  );
}

function EffectivePolicy({ effective }: { effective: EffectiveBookPolicy }) {
  const resolution = effective.resolution;
  return (
    <div
      className="mt-3 space-y-2 rounded-xl border border-border p-3 text-sm"
      data-testid="financial-book-effective"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">منبع سیاست مؤثر:</span>
        {resolution.outcome === 'RESOLVED' ? (
          <FinancialBadge tone={resolution.source === 'BOOK' ? 'info' : 'ok'}>
            {resolution.source === 'BOOK' ? 'نسخهٔ اختصاصی دفتر' : 'ارث‌بری از سازمان'}
          </FinancialBadge>
        ) : (
          <FinancialBadge tone="danger">سیاست معتبری وجود ندارد</FinancialBadge>
        )}
        <FinancialBadge tone={effective.book.chartAccepted ? 'ok' : 'muted'}>
          {effective.book.chartAccepted
            ? 'کدینگ دفتر پذیرفته شده است'
            : 'کدینگ دفتر هنوز پذیرفته نشده است'}
        </FinancialBadge>
      </div>
      {resolution.outcome === 'RESOLVED' && effective.governingVersion ? (
        <p data-testid="financial-book-effective-version">
          نسخهٔ {effective.governingVersion.versionNumber} —{' '}
          <span className="font-mono text-xs">{effective.governingVersion.id}</span>
          {effective.governingVersion.accountingRules ? (
            <>
              {' '}
              · کدینگ:{' '}
              <span className="font-mono text-xs">
                {effective.governingVersion.accountingRules.chartVersionId}
              </span>
            </>
          ) : null}
        </p>
      ) : null}
      {resolution.outcome === 'REFUSED' ? (
        <p className="text-destructive" data-testid="financial-book-effective-refusal">
          {financialErrorMessage(resolution.code, resolution.reason)}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground" data-testid="financial-book-journal-register">
        دفتر روزنامه:{' '}
        {effective.journalRegister.outcome === 'RESOLVED'
          ? 'از نسخهٔ اختصاصی همین دفتر تعیین شده است.'
          : 'برای این دفتر تعیین نشده است؛ دفتر روزنامه از سازمان به ارث نمی‌رسد.'}
      </p>
    </div>
  );
}

function VersionList({
  title,
  testId,
  versions,
  canManage,
  busy,
  onAct,
}: {
  title: string;
  testId: string;
  versions: AccountingRulesVersion[];
  canManage: boolean;
  busy: boolean;
  onAct: (
    version: AccountingRulesVersion,
    act: AccountingRulesAct,
    publishDay?: string
  ) => Promise<void>;
}) {
  const [publishDay, setPublishDay] = React.useState(today());
  return (
    <FinancialCard>
      <h3 className="mb-3 text-sm font-semibold text-foreground">{title}</h3>
      {versions.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid={`${testId}-empty`}>
          نسخه‌ای ثبت نشده است.
        </p>
      ) : (
        <ul className="space-y-2" data-testid={testId}>
          {versions.map((version) => (
            <li
              key={version.id}
              className="rounded-xl border border-border p-3 text-sm"
              data-testid={`${testId}-row`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">نسخهٔ {version.versionNumber}</span>
                <FinancialBadge tone={financialConfigurationStatusTone(version.status)}>
                  {financialConfigurationStatusLabel(version.status)}
                </FinancialBadge>
                <span className="text-xs text-muted-foreground">
                  از {version.effectiveFrom ?? '—'} تا {version.effectiveTo ?? 'بدون پایان'}
                  {version.returnToTenantFrom
                    ? ` · بازگشت به سیاست سازمان: ${version.returnToTenantFrom}`
                    : ''}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                سازنده: <span className="font-mono">{version.createdByUserId ?? '—'}</span>
                {version.approvedByUserId ? (
                  <>
                    {' '}
                    · تأییدکننده: <span className="font-mono">{version.approvedByUserId}</span>
                  </>
                ) : null}
                {version.accountingRules ? (
                  <>
                    {' '}
                    · اثر محتوا:{' '}
                    <span className="font-mono">{version.accountingRules.digest.slice(0, 12)}</span>
                  </>
                ) : null}
              </p>
              {canManage ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {version.canValidate ? (
                    <button
                      type="button"
                      disabled={busy}
                      className="rounded-lg border px-2 py-1 text-xs"
                      onClick={() => void onAct(version, 'validate')}
                    >
                      اعتبارسنجی
                    </button>
                  ) : null}
                  {version.canApprove ? (
                    <button
                      type="button"
                      disabled={busy}
                      className="rounded-lg border px-2 py-1 text-xs"
                      onClick={() => void onAct(version, 'approve')}
                    >
                      تأیید
                    </button>
                  ) : null}
                  {version.canPublish ? (
                    <>
                      <input
                        aria-label="تاریخ شروع اعتبار"
                        className="w-32 rounded-lg border px-2 py-1 text-xs"
                        data-testid="financial-rules-publish-day"
                        value={publishDay}
                        onChange={(event) => setPublishDay(event.target.value)}
                      />
                      <button
                        type="button"
                        disabled={busy}
                        className="rounded-lg border px-2 py-1 text-xs"
                        onClick={() => void onAct(version, 'publish', publishDay)}
                      >
                        انتشار
                      </button>
                    </>
                  ) : null}
                  {version.canArchive ? (
                    <button
                      type="button"
                      disabled={busy}
                      className="rounded-lg border px-2 py-1 text-xs"
                      onClick={() => void onAct(version, 'archive')}
                    >
                      بایگانی
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </FinancialCard>
  );
}

function DraftForm({
  catalogue,
  reference,
  book,
  busy,
  onCreate,
}: {
  catalogue: FinancialPolicyCatalogue;
  reference: FinancialPolicyReference;
  book: AccountingBookListing['books'][number] | null;
  busy: boolean;
  onCreate: (
    scope: 'TENANT' | 'BOOK',
    input: Parameters<typeof createAccountingRulesDraft>[1]
  ) => Promise<void>;
}) {
  const [scope, setScope] = React.useState<'TENANT' | 'BOOK'>('TENANT');
  const [eventKey, setEventKey] = React.useState(catalogue.sourceEvents[0]?.key ?? '');
  const [debit, setDebit] = React.useState('');
  const [credit, setCredit] = React.useState('');
  const [journalId, setJournalId] = React.useState('');
  const [effectiveFrom, setEffectiveFrom] = React.useState(today());
  const [overrideEnd, setOverrideEnd] = React.useState('');
  const [returnDay, setReturnDay] = React.useState('');

  if (!reference.available) {
    return (
      <FinancialCard>
        <h3 className="mb-3 text-sm font-semibold text-foreground">پیش‌نویس جدید</h3>
        <p className="text-sm text-muted-foreground">
          {financialErrorMessage(reference.code, reference.message)}
        </p>
      </FinancialCard>
    );
  }
  const event = catalogue.sourceEvents.find((entry) => entry.key === eventKey) ?? null;
  const chartVersionId = scope === 'BOOK' && book ? book.chartVersionId : reference.chartVersionId;
  const chartDiffers =
    scope === 'BOOK' && book !== null && book.chartVersionId !== reference.chartVersionId;

  return (
    <FinancialCard>
      <h3 className="mb-3 text-sm font-semibold text-foreground">پیش‌نویس جدید نگاشت</h3>
      <form
        className="grid gap-3 md:grid-cols-2"
        data-testid="financial-rules-draft-form"
        onSubmit={(formEvent) => {
          formEvent.preventDefault();
          if (!event) return;
          void onCreate(scope, {
            areaKey: AREA,
            chartVersionId,
            mappings: [
              {
                sourceContext: event.sourceContext,
                sourceType: event.sourceType,
                sourceState: event.sourceState,
                journalId: scope === 'BOOK' ? journalId.trim() : null,
                amountSource: event.amountSource,
                effectiveFrom,
                lines: [
                  { role: 'DEBIT', accountIdentityId: debit },
                  { role: 'CREDIT', accountIdentityId: credit },
                ],
              },
            ],
            ...(scope === 'BOOK'
              ? { effectiveTo: overrideEnd, returnToTenantFrom: returnDay }
              : {}),
          });
        }}
      >
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>سطح نسخه</span>
          <select
            className="w-full rounded-xl border px-3 py-2 text-sm"
            data-testid="financial-rules-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as 'TENANT' | 'BOOK')}
          >
            <option value="TENANT">سازمان</option>
            <option value="BOOK" disabled={!book}>
              نسخهٔ اختصاصی دفتر انتخاب‌شده
            </option>
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>رویداد مبدأ</span>
          <select
            className="w-full rounded-xl border px-3 py-2 text-sm"
            data-testid="financial-rules-event"
            value={eventKey}
            onChange={(e) => setEventKey(e.target.value)}
          >
            {catalogue.sourceEvents.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.title}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>حساب بدهکار</span>
          <select
            required
            className="w-full rounded-xl border px-3 py-2 text-sm"
            data-testid="financial-rules-debit"
            value={debit}
            onChange={(e) => setDebit(e.target.value)}
          >
            <option value="">انتخاب کنید</option>
            {reference.postingAccounts.map((account) => (
              <option key={account.accountIdentityId} value={account.accountIdentityId}>
                {account.code} — {account.title}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>حساب بستانکار</span>
          <select
            required
            className="w-full rounded-xl border px-3 py-2 text-sm"
            data-testid="financial-rules-credit"
            value={credit}
            onChange={(e) => setCredit(e.target.value)}
          >
            <option value="">انتخاب کنید</option>
            {reference.postingAccounts.map((account) => (
              <option key={account.accountIdentityId} value={account.accountIdentityId}>
                {account.code} — {account.title}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>شروع اعتبار نگاشت (YYYY-MM-DD)</span>
          <input
            className="w-full rounded-xl border px-3 py-2 text-sm"
            data-testid="financial-rules-effective-from"
            value={effectiveFrom}
            onChange={(e) => setEffectiveFrom(e.target.value)}
          />
        </label>
        <p className="text-xs text-muted-foreground md:col-span-2">
          کدینگ این نسخه: <span className="font-mono">{chartVersionId}</span>
          {chartDiffers
            ? ' — کدینگ دفتر با کدینگ منتشرشدهٔ سازمان متفاوت است و فهرست حساب‌ها ممکن است معتبر نباشد.'
            : ''}
        </p>
        {scope === 'BOOK' ? (
          <>
            <label className="space-y-1 text-xs text-muted-foreground">
              <span>شناسهٔ دفتر روزنامهٔ همین دفتر</span>
              <input
                required
                className="w-full rounded-xl border px-3 py-2 font-mono text-sm"
                data-testid="financial-rules-journal"
                value={journalId}
                onChange={(e) => setJournalId(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              <span>پایان نسخهٔ اختصاصی (YYYY-MM-DD)</span>
              <input
                required
                className="w-full rounded-xl border px-3 py-2 text-sm"
                data-testid="financial-rules-override-end"
                value={overrideEnd}
                onChange={(e) => setOverrideEnd(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs text-muted-foreground">
              <span>تاریخ بازگشت به سیاست سازمان (YYYY-MM-DD)</span>
              <input
                required
                className="w-full rounded-xl border px-3 py-2 text-sm"
                data-testid="financial-rules-return-day"
                value={returnDay}
                onChange={(e) => setReturnDay(e.target.value)}
              />
            </label>
          </>
        ) : null}
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={busy || !event}
            data-testid="financial-rules-draft-submit"
            className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            ثبت پیش‌نویس
          </button>
        </div>
      </form>
    </FinancialCard>
  );
}
