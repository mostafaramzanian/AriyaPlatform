'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  useAccountingBooks,
  AccountingGate,
  BookPicker,
  AccountingStatusPill,
  useRegisters,
  useAccounts,
  usePermissions,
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
import { createEntry, fetchEntries, type JournalEntry } from '@/lib/accounting-api';
import { dateLabel, moneyLabel, ENTRY_TYPE_LABELS } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { useNotice, Notice } from './accounting-ui';

interface DraftLine {
  accountIdentityId: string;
  debit: string;
  credit: string;
  description: string;
}
const EMPTY_LINE: DraftLine = { accountIdentityId: '', debit: '', credit: '', description: '' };

/** Decimal-string → 1e-4 scaled integer for the balance PREVIEW only. The
 *  server re-validates the wire strings; this only tells the user "not yet"
 *  before they submit. Presentation math, not accounting math. */
function scaledSum(lines: DraftLine[], side: 'debit' | 'credit'): bigint {
  let total = 0n;
  for (const l of lines) {
    const v = l[side].trim();
    if (!v) continue;
    const [int, frac = ''] = v.split('.');
    total += BigInt(int) * 10000n + BigInt((frac + '0000').slice(0, 4));
  }
  return total;
}

export default function AccountingLedgerView() {
  const router = useRouter();
  const booksState = useAccountingBooks();
  const { books, bookId, setBookId } = booksState;
  const registers = useRegisters(bookId);
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();
  const canWrite = can('financial.ledger.draft');

  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [listError, setListError] = useState<unknown>(null);
  const [listLoading, setListLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [journalFilter, setJournalFilter] = useState('');

  const [journalId, setJournalId] = useState('');
  const [businessDate, setBusinessDate] = useState('');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([{ ...EMPTY_LINE }, { ...EMPTY_LINE }]);
  const [creating, setCreating] = useState(false);
  // One key per form mount — a retry of this same draft replays it instead of creating
  // a second entry (Step E stable-idempotency rule).
  const [createKey] = useState(() => crypto.randomUUID());
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!bookId) return;
    let live = true;
    setListLoading(true);
    setListError(null);
    fetchEntries(bookId, {
      status: statusFilter || undefined,
      journalId: journalFilter || undefined,
    })
      .then((r) => live && setEntries(r.items))
      .catch((e) => live && setListError(e))
      .finally(() => live && setListLoading(false));
    return () => {
      live = false;
    };
  }, [bookId, statusFilter, journalFilter]);

  const debitSum = scaledSum(lines, 'debit');
  const creditSum = scaledSum(lines, 'credit');
  const balanced = debitSum > 0n && debitSum === creditSum;

  const setLine = (i: number, patch: Partial<DraftLine>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const accountOptions = useMemo(
    () => accounts.map((a) => ({ value: a.accountIdentityId, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const onCreate = async () => {
    if (!bookId || creating) return;
    setCreating(true);
    setFormError(null);
    try {
      const res = await createEntry({
        bookId,
        journalId,
        businessDate,
        description: description || undefined,
        idempotencyKey: createKey,
        lines: lines
          .filter((l) => l.accountIdentityId)
          .map((l) => ({
            accountIdentityId: l.accountIdentityId,
            debit: l.debit || '0',
            credit: l.credit || '0',
            description: l.description || undefined,
          })),
      });
      setNotice('سند پیش‌نویس ایجاد شد');
      router.push(`/home/financial/accounting/entries/${res.entry.entryId}?book=${bookId}`);
    } catch (e) {
      setFormError(accountingErrorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="gl-heading"
        title="دفتر کل"
        description="اسناد روزنامه، ثبت و گردش چرخه عمر سند"
        actions={<BookPicker books={books} bookId={bookId} onChange={setBookId} />}
      />
      <AccountingGate
        loading={booksState.loading}
        error={booksState.error}
        forbidden={booksState.forbidden}
        books={books}
        onRetry={booksState.retry}
      >
        <FinancialCard testId="gl-filters" className="mb-6">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <div>
              <span id="gl-status-label" className="mb-1 block text-sm">
                وضعیت
              </span>
              <CoreSelect
                value={statusFilter}
                onChange={setStatusFilter}
                ariaLabelledBy="gl-status-label"
                testId="gl-status-filter"
                options={[
                  { value: '', label: 'همه' },
                  { value: 'DRAFT', label: 'پیش‌نویس' },
                  { value: 'SUBMITTED', label: 'ارسال‌شده' },
                  { value: 'APPROVED', label: 'تأییدشده' },
                  { value: 'POSTED', label: 'ثبت قطعی' },
                ]}
              />
            </div>
            <div>
              <span id="gl-journal-label" className="mb-1 block text-sm">
                دفتر روزنامه
              </span>
              <CoreSelect
                value={journalFilter}
                onChange={setJournalFilter}
                ariaLabelledBy="gl-journal-label"
                testId="gl-journal-filter"
                options={[
                  { value: '', label: 'همه' },
                  ...registers.map((r) => ({ value: r.id, label: r.name })),
                ]}
              />
            </div>
          </div>
        </FinancialCard>

        <FinancialCard testId="gl-list" className="mb-6">
          {listError ? (
            <FinancialEmptyState
              testId="gl-list-error"
              message={accountingErrorMessage(listError)}
            />
          ) : !listLoading && entries.length === 0 ? (
            <FinancialEmptyState testId="gl-empty" message="سندی یافت نشد." />
          ) : (
            <DataTable
              testId="gl-entries-table"
              rowKey={(e) => String(e.id)}
              columns={[
                {
                  title: 'شماره سند',
                  render: (e) => toPersianDigits(String((e as JournalEntry).entryNumber)),
                },
                {
                  title: 'تاریخ',
                  render: (e) => dateLabel((e as JournalEntry).businessDate),
                },
                {
                  title: 'شرح',
                  render: (e) => (e as JournalEntry).description ?? '—',
                },
                {
                  title: 'نوع',
                  render: (e) =>
                    ENTRY_TYPE_LABELS[(e as JournalEntry).entryType] ??
                    (e as JournalEntry).entryType,
                },
                {
                  title: 'وضعیت',
                  render: (e) => <AccountingStatusPill status={(e as JournalEntry).status} />,
                },
                {
                  title: '',
                  render: (e) => (
                    <button
                      type="button"
                      className="text-sm text-primary hover:underline"
                      data-testid={`entry-link-${(e as JournalEntry).id}`}
                      onClick={() =>
                        router.push(
                          `/home/financial/accounting/entries/${(e as JournalEntry).id}?book=${bookId}`
                        )
                      }
                    >
                      مشاهده
                    </button>
                  ),
                },
              ]}
              rows={entries}
            />
          )}
        </FinancialCard>

        {canWrite && (
          <FinancialCard testId="gl-create">
            <h2 className="mb-4 text-base font-semibold">ایجاد سند پیش‌نویس</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <span id="gl-new-journal-label" className="mb-1 block text-sm">
                  دفتر روزنامه <span className="text-destructive">*</span>
                </span>
                <CoreSelect
                  value={journalId}
                  onChange={setJournalId}
                  ariaLabelledBy="gl-new-journal-label"
                  testId="new-entry-journal"
                  options={[
                    { value: '', label: 'انتخاب کنید…' },
                    ...registers.map((r) => ({ value: r.id, label: r.name })),
                  ]}
                />
              </div>
              <label className="flex flex-col gap-1 text-sm">
                <span>
                  تاریخ سند <span className="text-destructive">*</span>
                </span>
                <input
                  type="date"
                  className={fieldClass}
                  value={businessDate}
                  onChange={(e) => setBusinessDate(e.target.value)}
                  data-testid="new-entry-date"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span>شرح</span>
                <input
                  className={fieldClass}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  data-testid="new-entry-description"
                />
              </label>
            </div>

            <div className="mt-4 space-y-2" data-testid="entry-lines">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_140px_140px_1fr_auto]">
                  <CoreSelect
                    value={l.accountIdentityId}
                    onChange={(v) => setLine(i, { accountIdentityId: v })}
                    options={[{ value: '', label: 'حساب…' }, ...accountOptions]}
                    ariaLabel={`حساب خط ${toPersianDigits(i + 1)}`}
                    testId={`line-${i}-account`}
                  />
                  <input
                    placeholder="بدهکار"
                    inputMode="decimal"
                    className={fieldClass}
                    value={l.debit}
                    onChange={(e) => setLine(i, { debit: e.target.value })}
                    data-testid={`line-${i}-debit`}
                  />
                  <input
                    placeholder="بستانکار"
                    inputMode="decimal"
                    className={fieldClass}
                    value={l.credit}
                    onChange={(e) => setLine(i, { credit: e.target.value })}
                    data-testid={`line-${i}-credit`}
                  />
                  <input
                    placeholder="شرح خط"
                    className={fieldClass}
                    value={l.description}
                    onChange={(e) => setLine(i, { description: e.target.value })}
                    data-testid={`line-${i}-description`}
                  />
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                    disabled={lines.length <= 2}
                    data-testid={`line-${i}-remove`}
                  >
                    حذف
                  </button>
                </div>
              ))}
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => setLines((ls) => [...ls, { ...EMPTY_LINE }])}
                data-testid="add-line"
              >
                افزودن خط
              </button>
            </div>

            <div
              className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm"
              data-testid="balance-preview"
            >
              <span>
                جمع بدهکار: <b>{moneyLabel((Number(debitSum) / 10000).toFixed(4))}</b> — جمع
                بستانکار: <b>{moneyLabel((Number(creditSum) / 10000).toFixed(4))}</b>
              </span>
              <span className={balanced ? 'text-emerald-600' : 'text-amber-600'}>
                {balanced ? 'سند تراز است' : 'سند تراز نیست'}
              </span>
            </div>

            <Notice note={notice} />
            {formError && (
              <p className="mt-3 text-sm text-destructive" data-testid="form-error">
                {formError}
              </p>
            )}
            <button
              type="button"
              className={`${primaryButtonClass} mt-4`}
              onClick={onCreate}
              disabled={creating || !journalId || !businessDate || !balanced}
              data-testid="create-entry"
            >
              {creating ? 'در حال ثبت…' : 'ایجاد سند'}
            </button>
          </FinancialCard>
        )}
      </AccountingGate>
    </div>
  );
}
