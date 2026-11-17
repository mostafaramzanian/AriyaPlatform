'use client';

import { useEffect, useState } from 'react';
import {
  useAccountingBooks,
  AccountingGate,
  BookPicker,
  useAccounts,
  usePermissions,
  FinancialCard,
  FinancialPageHeading,
  FinancialEmptyState,
  CoreSelect,
  DataTable,
  fieldClass,
  primaryButtonClass,
  dangerButtonClass,
  accountingErrorMessage,
} from './accounting-ui';
import {
  fetchParties,
  createParty,
  deactivateParty,
  fetchApPartyBalance,
  fetchArPartyBalance,
  type AccountingParty,
} from '@/lib/accounting-api';
import { moneyLabel, PARTY_KIND_LABELS, PARTY_STATUS_LABELS } from '@/lib/accounting-labels';
import { useNotice, Notice } from './accounting-ui';

export default function AccountingPartiesView() {
  const booksState = useAccountingBooks();
  const { books, bookId, setBookId } = booksState;
  const accounts = useAccounts(bookId);
  const { can } = usePermissions();
  const [notice, setNotice] = useNotice();
  const canRead = can('financial.party.read');
  const canManage = can('financial.party.manage');

  const [kindFilter, setKindFilter] = useState('');
  const [parties, setParties] = useState<AccountingParty[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [balances, setBalances] = useState<Record<string, string>>({});

  const [kind, setKind] = useState<'CUSTOMER' | 'SUPPLIER' | 'OTHER'>('SUPPLIER');
  const [name, setName] = useState('');
  const [controlId, setControlId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!bookId || !canRead) return;
    setLoading(true);
    fetchParties(bookId, kindFilter || undefined)
      .then((r) => {
        setParties(r.items);
        // derived balances — best-effort, per-party
        r.items.forEach((p) => {
          const fetcher = p.kind === 'CUSTOMER' ? fetchArPartyBalance : fetchApPartyBalance;
          fetcher(bookId, p.id)
            .then((b) => setBalances((prev) => ({ ...prev, [p.id]: b.balance })))
            .catch(() => undefined);
        });
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, [bookId, kindFilter, refreshKey, canRead]);

  const onCreate = async () => {
    if (!bookId || creating) return;
    setCreating(true);
    setFormError(null);
    try {
      await createParty(bookId, {
        kind,
        name,
        controlAccountIdentityId: controlId,
      });
      setNotice('طرف حساب ایجاد شد');
      setName('');
      setControlId('');
      setRefreshKey((k) => k + 1);
    } catch (e) {
      setFormError(accountingErrorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="p-4 md:p-6" dir="rtl">
      <FinancialPageHeading
        testId="parties-heading"
        title="طرف حساب‌ها"
        description="مشتریان، تأمین‌کنندگان و سایر طرف‌های حسابداری — مشترک بین خرید و فروش"
        actions={<BookPicker books={books} bookId={bookId} onChange={setBookId} />}
      />
      <AccountingGate
        loading={booksState.loading}
        error={booksState.error}
        forbidden={booksState.forbidden}
        books={books}
        onRetry={booksState.retry}
      >
        <FinancialCard testId="party-filters" className="mb-6">
          <div className="w-64">
            <span id="party-kind-label" className="mb-1 block text-sm">نوع</span>
            <CoreSelect
              value={kindFilter}
              onChange={setKindFilter}
              ariaLabelledBy="party-kind-label"
              testId="party-kind-filter"
              options={[
                { value: '', label: 'همه' },
                { value: 'SUPPLIER', label: 'تأمین‌کننده' },
                { value: 'CUSTOMER', label: 'مشتری' },
                { value: 'OTHER', label: 'سایر' },
              ]}
            />
          </div>
        </FinancialCard>

        <FinancialCard testId="parties-list" className="mb-6">
          {error ? (
            <FinancialEmptyState testId="parties-error" message={accountingErrorMessage(error)} />
          ) : !loading && parties.length === 0 ? (
            <FinancialEmptyState testId="parties-empty" message="طرف حسابی یافت نشد." />
          ) : (
            <DataTable
              testId="parties-table"
              rowKey={(p) => String((p as AccountingParty).id)}
              columns={[
                { title: 'نام', render: (p) => (p as AccountingParty).name },
                {
                  title: 'نوع',
                  render: (p) =>
                    PARTY_KIND_LABELS[(p as AccountingParty).kind] ?? (p as AccountingParty).kind,
                },
                {
                  title: 'وضعیت',
                  render: (p) =>
                    PARTY_STATUS_LABELS[(p as AccountingParty).status] ??
                    (p as AccountingParty).status,
                },
                {
                  title: 'حساب کنترل',
                  render: (p) => {
                    const a = accounts.find(
                      (x) => x.accountIdentityId === (p as AccountingParty).controlAccountIdentityId
                    );
                    return a ? `${a.code} — ${a.title}` : (p as AccountingParty).controlAccountIdentityId;
                  },
                },
                {
                  title: 'مانده عملیاتی',
                  render: (p) => moneyLabel(balances[(p as AccountingParty).id] ?? ''),
                },
                {
                  title: '',
                  render: (p) =>
                    canManage && (p as AccountingParty).status === 'ACTIVE' ? (
                      <button
                        className={dangerButtonClass}
                        data-testid={`deactivate-${(p as AccountingParty).id}`}
                        onClick={() =>
                          deactivateParty(bookId!, (p as AccountingParty).id)
                            .then(() => {
                              setNotice('طرف حساب غیرفعال شد');
                              setRefreshKey((k) => k + 1);
                            })
                            .catch((e) => setError(e))
                        }
                      >
                        غیرفعال‌سازی
                      </button>
                    ) : null,
                },
              ]}
              rows={parties}
            />
          )}
        </FinancialCard>

        {canManage && (
          <FinancialCard testId="party-create">
            <h2 className="mb-4 text-base font-semibold">ایجاد طرف حساب</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div>
                <span id="new-party-kind" className="mb-1 block text-sm">
                  نوع <span className="text-destructive">*</span>
                </span>
                <CoreSelect
                  value={kind}
                  onChange={(v) => setKind(v as 'CUSTOMER' | 'SUPPLIER' | 'OTHER')}
                  ariaLabelledBy="new-party-kind"
                  testId="new-party-kind"
                  options={[
                    { value: 'SUPPLIER', label: 'تأمین‌کننده' },
                    { value: 'CUSTOMER', label: 'مشتری' },
                    { value: 'OTHER', label: 'سایر' },
                  ]}
                />
              </div>
              <label className="flex flex-col gap-1 text-sm">
                <span>
                  نام <span className="text-destructive">*</span>
                </span>
                <input
                  className={fieldClass}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="new-party-name"
                />
              </label>
              <div className="md:col-span-2">
                <span id="new-party-account" className="mb-1 block text-sm">
                  حساب کنترل <span className="text-destructive">*</span>
                </span>
                <CoreSelect
                  value={controlId}
                  onChange={setControlId}
                  ariaLabelledBy="new-party-account"
                  testId="new-party-control-account"
                  options={[
                    { value: '', label: 'انتخاب کنید…' },
                    ...accounts.map((a) => ({
                      value: a.accountIdentityId,
                      label: `${a.code} — ${a.title}`,
                    })),
                  ]}
                />
              </div>
            </div>
            <Notice note={notice} />
            {formError && (
              <p className="mt-3 text-sm text-destructive" data-testid="party-form-error">
                {formError}
              </p>
            )}
            <button
              className={`${primaryButtonClass} mt-4`}
              disabled={creating || !name || !controlId}
              onClick={onCreate}
              data-testid="create-party"
            >
              {creating ? 'در حال ثبت…' : 'ایجاد طرف حساب'}
            </button>
          </FinancialCard>
        )}
      </AccountingGate>
    </div>
  );
}
