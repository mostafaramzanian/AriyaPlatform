'use client';

import { useCallback, useEffect, useState } from 'react';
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
  DataTable,
  FactGrid,
  ActionBar,
  fieldClass,
  primaryButtonClass,
  secondaryButtonClass,
  dangerButtonClass,
  accountingErrorMessage,
} from './accounting-ui';
import {
  fetchEntry,
  submitEntry,
  approveEntry,
  postEntry,
  voidEntry,
  reverseEntry,
  approveAdjustment,
  adjustEntry,
  type JournalEntry,
} from '@/lib/accounting-api';
import { dateLabel, moneyLabel, ENTRY_TYPE_LABELS } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { useNotice, Notice } from './accounting-ui';

/**
 * One journal entry: its lines, its provenance, and the lifecycle actions its
 * STATUS permits. A posted entry renders no edit affordance — reversal and
 * adjustment are the ONLY write paths, through their own authorized routes.
 */
export default function AccountingEntryDetailView({ entryId }: { entryId: string }) {
  const booksState = useAccountingBooks();
  return (
    <AccountingEntryBook
      key={`${booksState.bookId ?? 'none'}:${entryId}`}
      booksState={booksState}
      entryId={entryId}
    />
  );
}
function AccountingEntryBook({
  booksState,
  entryId,
}: {
  booksState: ReturnType<typeof useAccountingBooks>;
  entryId: string;
}) {
  const { books, bookId, setBookId } = booksState;
  const registers = useRegisters(bookId);
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();

  const [revision, refresh] = useState(0);
  const [result, setResult] = useState<{
    revision: number;
    entry: JournalEntry | null;
    error: unknown;
  } | null>(null);
  const entry = result?.revision === revision ? result.entry : null;
  const error = result?.revision === revision ? result.error : null;
  const loading = Boolean(bookId && result?.revision !== revision);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [voidReason, setVoidReason] = useState('');
  const [reverseReason, setReverseReason] = useState('');
  const [reverseDate, setReverseDate] = useState('');
  const [showVoid, setShowVoid] = useState(false);
  const [showReverse, setShowReverse] = useState(false);
  const [showAdjust, setShowAdjust] = useState(false);
  const [adjustReason, setAdjustReason] = useState('');
  // One key per form mount: a retry of THIS adjustment replays it; a genuinely new
  // adjustment gets a fresh key when the page remounts. (Step E stable-idempotency rule.)
  const [adjustKey] = useState(() => crypto.randomUUID());
  const [adjustDate, setAdjustDate] = useState('');
  const [adjustLines, setAdjustLines] = useState<
    { accountIdentityId: string; debit: string; credit: string; description: string }[]
  >([{ accountIdentityId: '', debit: '', credit: '', description: '' }]);

  const load = useCallback(() => refresh((v) => v + 1), []);

  useEffect(() => {
    if (!bookId) return;
    let live = true;
    fetchEntry(bookId, entryId)
      .then((entry) => {
        if (live) setResult({ revision, entry, error: null });
      })
      .catch((error: unknown) => {
        if (live) setResult({ revision, entry: null, error });
      });
    return () => {
      live = false;
    };
  }, [bookId, entryId, revision]);

  const act = async (fn: () => Promise<unknown>, okMessage: string) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      setNotice(okMessage);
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

  const status = entry?.status;
  const canManage = can('financial.ledger.draft');
  const canApprove = can('financial.ledger.approve');
  const canPost = can('financial.ledger.post');
  const canReverse = can('financial.ledger.reverse');
  const canAdjust = can('financial.ledger.adjust');

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="entry-heading"
        title={`سند ${entry ? toPersianDigits(entry.entryNumber) : ''}`}
        description="جزئیات سند روزنامه و عملیات چرخه عمر"
        actions={<BookPicker books={books} bookId={bookId} onChange={setBookId} />}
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
        {entry && (
          <div className="space-y-6">
            <FinancialCard testId="entry-facts">
              <FactGrid
                facts={[
                  ['شماره سند', toPersianDigits(entry.entryNumber)],
                  ['تاریخ سند', dateLabel(entry.businessDate)],
                  ['وضعیت', <AccountingStatusPill key="s" status={entry.status} />],
                  ['نوع', ENTRY_TYPE_LABELS[entry.entryType] ?? entry.entryType],
                  [
                    'دفتر روزنامه',
                    registers.find((r) => r.id === entry.journalId)?.name ?? entry.journalId,
                  ],
                  ['شرح', entry.description ?? '—'],
                  [
                    'منشأ',
                    entry.sourceType ? (
                      <bdi dir="ltr">{`${entry.sourceType} / ${entry.sourceId ?? '—'}`}</bdi>
                    ) : (
                      '—'
                    ),
                  ],
                  [
                    'نسخه قاعده',
                    entry.ruleVersion ? <bdi dir="ltr">{entry.ruleVersion}</bdi> : '—',
                  ],
                  ['ایجادکننده', entry.createdByUserId ?? '—'],
                  ['تأییدکننده', entry.approvedByUserId ?? '—'],
                ]}
              />
            </FinancialCard>

            <FinancialCard testId="entry-lines">
              <DataTable
                rowKey={(r) => String((r as { lineNo: number }).lineNo)}
                columns={[
                  {
                    title: 'ردیف',
                    render: (r) => toPersianDigits((r as { lineNo: number }).lineNo),
                  },
                  {
                    title: 'حساب',
                    render: (r) =>
                      accountTitle((r as { accountIdentityId: string }).accountIdentityId),
                  },
                  { title: 'بدهکار', render: (r) => moneyLabel((r as { debit: string }).debit) },
                  {
                    title: 'بستانکار',
                    render: (r) => moneyLabel((r as { credit: string }).credit),
                  },
                  {
                    title: 'شرح',
                    render: (r) => (r as { description?: string }).description ?? '—',
                  },
                ]}
                rows={entry.lines ?? []}
              />
            </FinancialCard>

            <FinancialCard testId="entry-actions">
              <h2 className="mb-3 text-base font-semibold">عملیات</h2>
              <ActionBar>
                {status === 'DRAFT' && canManage && (
                  <>
                    <button
                      className={primaryButtonClass}
                      disabled={busy}
                      onClick={() => act(() => submitEntry(bookId!, entryId), 'سند ارسال شد')}
                      data-testid="submit-entry"
                    >
                      ارسال برای تأیید
                    </button>
                    <button
                      className={dangerButtonClass}
                      onClick={() => setShowVoid(true)}
                      data-testid="void-entry-open"
                    >
                      ابطال پیش‌نویس
                    </button>
                  </>
                )}
                {status === 'SUBMITTED' && canApprove && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => approveEntry(bookId!, entryId), 'سند تأیید شد')}
                    data-testid="approve-entry"
                  >
                    تأیید سند
                  </button>
                )}
                {status === 'APPROVED' && canPost && (
                  <button
                    className={primaryButtonClass}
                    disabled={busy}
                    onClick={() => act(() => postEntry(bookId!, entryId), 'سند ثبت قطعی شد')}
                    data-testid="post-entry"
                  >
                    ثبت قطعی
                  </button>
                )}
                {status === 'POSTED' && (canReverse || canAdjust) && (
                  <>
                    {canReverse && (
                      <button
                        className={secondaryButtonClass}
                        onClick={() => setShowReverse(true)}
                        data-testid="reverse-open"
                      >
                        ابطال سند (Reversal)
                      </button>
                    )}
                    {canAdjust && (
                      <button
                        className={secondaryButtonClass}
                        onClick={() => setShowAdjust(true)}
                        data-testid="adjust-open"
                      >
                        اصلاح سند
                      </button>
                    )}
                  </>
                )}
                {status === 'POSTED' && (
                  <span className="text-xs text-muted-foreground" data-testid="posted-immutable">
                    سند ثبت قطعی قابل ویرایش نیست؛ اصلاح فقط از مسیر ابطال یا سند اصلاحی مجاز است.
                  </span>
                )}
              </ActionBar>
              <Notice note={notice} />
              {actionError && (
                <p className="mt-3 text-sm text-destructive" data-testid="action-error">
                  {actionError}
                </p>
              )}

              {showVoid && (
                <div className="mt-4 flex flex-wrap items-end gap-2" data-testid="void-form">
                  <input
                    className={`${fieldClass} w-72`}
                    placeholder="دلیل ابطال"
                    value={voidReason}
                    onChange={(e) => setVoidReason(e.target.value)}
                    data-testid="void-reason"
                  />
                  <button
                    className={dangerButtonClass}
                    disabled={busy || !voidReason}
                    onClick={() =>
                      act(() => voidEntry(bookId!, entryId, voidReason), 'سند باطل شد')
                    }
                    data-testid="void-confirm"
                  >
                    ابطال
                  </button>
                </div>
              )}

              {showReverse && (
                <div className="mt-4 flex flex-wrap items-end gap-2" data-testid="reverse-form">
                  <input
                    type="date"
                    className={fieldClass}
                    value={reverseDate}
                    onChange={(e) => setReverseDate(e.target.value)}
                    data-testid="reverse-date"
                  />
                  <input
                    className={`${fieldClass} w-72`}
                    placeholder="دلیل ابطال سند"
                    value={reverseReason}
                    onChange={(e) => setReverseReason(e.target.value)}
                    data-testid="reverse-reason"
                  />
                  <button
                    className={dangerButtonClass}
                    disabled={busy || !reverseDate || !reverseReason}
                    onClick={() =>
                      act(
                        () =>
                          reverseEntry(bookId!, entryId, {
                            reason: reverseReason,
                            businessDate: reverseDate,
                            // Stable key for this logical action — retries replay, never double-post.
                            idempotencyKey: `ui:reverse:${entryId}`,
                          }),
                        'سند ابطال شد'
                      )
                    }
                    data-testid="reverse-confirm"
                  >
                    ثبت ابطال
                  </button>
                </div>
              )}

              {showAdjust && (
                <div className="mt-4 space-y-2" data-testid="adjust-form">
                  <div className="flex flex-wrap items-end gap-2">
                    <input
                      type="date"
                      className={fieldClass}
                      value={adjustDate}
                      onChange={(e) => setAdjustDate(e.target.value)}
                      data-testid="adjust-date"
                    />
                    <input
                      className={`${fieldClass} w-72`}
                      placeholder="دلیل اصلاح"
                      value={adjustReason}
                      onChange={(e) => setAdjustReason(e.target.value)}
                      data-testid="adjust-reason"
                    />
                  </div>
                  {adjustLines.map((l, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <select
                        className={fieldClass}
                        value={l.accountIdentityId}
                        onChange={(e) =>
                          setAdjustLines((ls) =>
                            ls.map((x, j) =>
                              j === i ? { ...x, accountIdentityId: e.target.value } : x
                            )
                          )
                        }
                        data-testid={`adjust-line-${i}-account`}
                      >
                        <option value="">حساب…</option>
                        {accounts.map((a) => (
                          <option key={a.accountIdentityId} value={a.accountIdentityId}>
                            {a.code} — {a.title}
                          </option>
                        ))}
                      </select>
                      <input
                        placeholder="بدهکار"
                        className={`${fieldClass} w-36`}
                        value={l.debit}
                        onChange={(e) =>
                          setAdjustLines((ls) =>
                            ls.map((x, j) => (j === i ? { ...x, debit: e.target.value } : x))
                          )
                        }
                        data-testid={`adjust-line-${i}-debit`}
                      />
                      <input
                        placeholder="بستانکار"
                        className={`${fieldClass} w-36`}
                        value={l.credit}
                        onChange={(e) =>
                          setAdjustLines((ls) =>
                            ls.map((x, j) => (j === i ? { ...x, credit: e.target.value } : x))
                          )
                        }
                        data-testid={`adjust-line-${i}-credit`}
                      />
                      <button
                        type="button"
                        className={secondaryButtonClass}
                        onClick={() =>
                          setAdjustLines((ls) => [
                            ...ls,
                            { accountIdentityId: '', debit: '', credit: '', description: '' },
                          ])
                        }
                        data-testid="adjust-add-line"
                      >
                        + خط
                      </button>
                    </div>
                  ))}
                  <button
                    className={primaryButtonClass}
                    disabled={busy || !adjustDate || !adjustReason}
                    data-testid="adjust-confirm"
                    onClick={() =>
                      act(async () => {
                        const approval = await approveAdjustment(bookId!, entryId, adjustReason);
                        await adjustEntry(bookId!, entryId, {
                          reason: adjustReason,
                          businessDate: adjustDate,
                          idempotencyKey: adjustKey,
                          approvalId: approval.approvalId,
                          lines: adjustLines
                            .filter((l) => l.accountIdentityId)
                            .map((l) => ({
                              accountIdentityId: l.accountIdentityId,
                              debit: l.debit || '0',
                              credit: l.credit || '0',
                            })),
                        });
                      }, 'سند اصلاحی ثبت شد')
                    }
                  >
                    تأیید و ثبت سند اصلاحی
                  </button>
                </div>
              )}
            </FinancialCard>
          </div>
        )}
      </AccountingGate>
    </div>
  );
}
