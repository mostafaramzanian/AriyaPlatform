'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CoreLoading, CoreError, CoreForbidden, CoreEmpty } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { FinancialCard, FinancialBadge, FinancialPageHeading, FinancialEmptyState } from '@/components/financial/financial-ui';
import { fetchBooks, fetchRegisters, fetchAccounts, type AccountingBook, type AccountingAccount } from '@/lib/accounting-api';
import { accountingErrorMessage, accountingStatusLabel, accountingStatusTone } from '@/lib/accounting-labels';
import { toPersianDigits } from '@/lib/digits';
import { useAuth } from '@/components/providers/AuthProvider';
import { useCorePermissions } from '@/components/core/useCorePermissions';

export {
  CoreLoading,
  CoreError,
  CoreForbidden,
  CoreEmpty,
  CoreSelect,
  FinancialCard,
  FinancialPageHeading,
  FinancialEmptyState,
  accountingErrorMessage,
};

/** The shared field look — same class the check-request surface uses. */
export const fieldClass =
  'h-10 w-full rounded-xl border border-border bg-background px-3 text-sm disabled:bg-secondary disabled:text-muted-foreground';

export const primaryButtonClass =
  'h-10 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50';
export const secondaryButtonClass =
  'h-10 rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-secondary disabled:opacity-50';
export const dangerButtonClass =
  'h-10 rounded-xl border border-destructive/40 bg-background px-4 text-sm font-medium text-destructive transition hover:bg-destructive/10 disabled:opacity-50';

/* ------------------------------- status pill -------------------------------- */

export function AccountingStatusPill({ status }: { status?: string }) {
  return (
    <FinancialBadge tone={accountingStatusTone(status)} testId={`status-${status ?? 'none'}`}>
      {accountingStatusLabel(status)}
    </FinancialBadge>
  );
}

/* -------------------------------- book picker -------------------------------- */

export function useAccountingBooks() {
  /* A `?book=<id>` deep link outranks the alphabetical default — detail pages
   * navigate here with the source book in the query string. */
  const queryBook = useSearchParams().get('book');
  const [books, setBooks] = useState<AccountingBook[]>([]);
  const [bookId, setBookId] = useState<string | null>(queryBook);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [forbidden, setForbidden] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let live = true;
    fetchBooks()
      .then((res) => {
        if (!live) return;
        const active = res.items.filter((b) => b.status === 'ACTIVE');
        setBooks(active);
        setBookId((prev) => {
          const candidate = prev ?? queryBook;
          if (candidate && active.some((b) => b.id === candidate)) return candidate;
          return active[0]?.id ?? null;
        });
      })
      .catch((e) => {
        if (!live) return;
        if ((e as { status?: number })?.status === 403) setForbidden(true);
        else setError(e);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [reloadKey]);

  return {
    books,
    bookId,
    setBookId,
    loading,
    error,
    forbidden,
    retry: () => {
      setError(null);
      setForbidden(false);
      setLoading(true);
      setReloadKey((k) => k + 1);
    },
  };
}

export function BookPicker({
  books,
  bookId,
  onChange,
}: {
  books: AccountingBook[];
  bookId: string | null;
  onChange: (id: string) => void;
}) {
  if (books.length <= 1) return null;
  return (
    <div className="w-64">
      <CoreSelect
        value={bookId ?? ''}
        onChange={onChange}
        options={books.map((b) => ({
          value: b.id,
          label: `${toPersianDigits(b.functionalCurrencyCode)} — ${b.id.slice(0, 8)}`,
        }))}
        ariaLabel="دفتر حسابداری"
        testId="book-picker"
      />
    </div>
  );
}

export function AccountingGate({
  loading,
  error,
  forbidden,
  books,
  onRetry,
  children,
}: {
  loading: boolean;
  error: unknown;
  forbidden: boolean;
  books: AccountingBook[];
  onRetry?: () => void;
  children: ReactNode;
}) {
  if (loading) return <CoreLoading lines={6} />;
  if (forbidden) return <CoreForbidden />;
  if (error)
    return <CoreError message={accountingErrorMessage(error)} onRetry={onRetry} />;
  if (books.length === 0)
    return (
      <FinancialEmptyState
        testId="accounting-no-book"
        message="دفتر حسابداری فعالی برای این سازمان تعریف نشده است — REQUIRES_CONFIGURATION"
      />
    );
  return <>{children}</>;
}

/* ------------------------------ register/account select --------------------- */

export function useRegisters(bookId: string | null) {
  const [items, setItems] = useState<{ id: string; code: string; name: string }[]>([]);
  useEffect(() => {
    if (!bookId) return;
    fetchRegisters(bookId)
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [bookId]);
  return items;
}

/** The book's posting-capable accounts — the ONLY set a line picker may offer,
 *  because it is the set the writer itself validates against. */
export function useAccounts(bookId: string | null) {
  const [accounts, setAccounts] = useState<AccountingAccount[]>([]);
  useEffect(() => {
    if (!bookId) return;
    fetchAccounts(bookId)
      .then((r) => setAccounts(r.items))
      .catch(() => setAccounts([]));
  }, [bookId]);
  return accounts;
}

/* --------------------------------- rbac ------------------------------------ */

/** Presentation-only permission check — the server remains the guard. */
export function usePermissions() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);
  const can = (perm: string) => rbac.permissions.includes(perm);
  return { rbac, can };
}

/* ------------------------------ shared helpers ------------------------------- */

export function FactGrid({ facts }: { facts: [string, ReactNode][] }) {
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-3">
      {facts.map(([label, value]) => (
        <div key={label} className="space-y-1">
          <div className="text-xs text-muted-foreground">{label}</div>
          <div className="font-medium text-foreground">{value}</div>
        </div>
      ))}
    </div>
  );
}

export function ActionBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

/** Inline success note — the check-request surface's pattern: state, not a toast lib. */
export function useNotice() {
  return useState<string | null>(null);
}

export function Notice({ note }: { note: string | null }) {
  if (!note) return null;
  return (
    <p className="mt-3 text-sm text-emerald-600" data-testid="action-success">
      {note}
    </p>
  );
}

/** A plain data table in the project's table look — generic so callers pass
 *  their own row type and renders stay typed. */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  testId,
}: {
  columns: { title: string; render: (row: Row) => ReactNode }[];
  rows: Row[];
  rowKey: (row: Row) => string;
  testId?: string;
}) {
  return (
    <div className="overflow-x-auto" data-testid={testId}>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-right text-xs text-muted-foreground">
            {columns.map((c) => (
              <th key={c.title} className="px-3 py-2 font-medium">
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-b border-border/60 last:border-0">
              {columns.map((c, i) => (
                <td key={i} className="px-3 py-2 align-middle">
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
