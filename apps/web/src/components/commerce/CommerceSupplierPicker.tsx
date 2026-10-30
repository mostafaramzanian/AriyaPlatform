'use client';

import * as React from 'react';
import { Search } from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { commerceSupplierEntityTypeLabel } from '@/lib/commerce-labels';
import { fetchSuppliers, type SupplierListItem } from '@/lib/supplier-api';

/**
 * A compact supplier-typeahead for purchase forms.
 *
 * IT FILLS THE EXISTING OPAQUE FIELD, IT DOES NOT REPLACE IT. The purchase
 * document's `supplierId` stays exactly what C1 declared — an opaque string
 * the server stores verbatim — so legacy values and directory ids coexist
 * without a migration. Choosing a directory row COPIES its id into the
 * caller's field; the raw input beneath stays editable for a seller not
 * (yet) in the directory.
 *
 * THE SEARCH IS A SERVER SEARCH. Every keystroke (debounced) issues the
 * real `GET /commerce/suppliers?search=…&status=ACTIVE`, so a match beyond
 * the first page is still found; only ACTIVE suppliers are offered
 * (retirement is a directory decision, not a filter the form overrides),
 * and a `commerce.read` failure degrades to «در دسترس نیست» — the form is
 * never blocked by the picker.
 */
export function CommerceSupplierPicker({
  selectedId,
  onSelect,
}: {
  /** The value currently in the form's supplier field — highlighted if listed. */
  selectedId: string;
  /** Copies the chosen supplier's id into the form field. */
  onSelect: (supplierId: string) => void;
}) {
  const [term, setTerm] = React.useState('');
  // Results are KEYED BY THE QUERY that produced them — an empty term simply
  // does not match, so the effect never needs a synchronous `setResults(null)`
  // reset (`react-hooks/set-state-in-effect`).
  const [resultState, setResultState] = React.useState<{
    query: string;
    items: SupplierListItem[];
  } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    const trimmed = term.trim();
    if (trimmed === '') return;
    let cancelled = false;
    const handle = setTimeout(() => {
      void (async () => {
        try {
          const page = await fetchSuppliers({
            search: trimmed,
            status: 'ACTIVE',
            pageSize: 20,
          });
          if (!cancelled) {
            setResultState({ query: trimmed, items: page.items });
            setError(null);
          }
        } catch (err) {
          if (!cancelled) {
            setResultState({ query: trimmed, items: [] });
            setError(
              err instanceof CoreApiError ? err.message : 'جستجوی تأمین‌کنندگان ناموفق بود.'
            );
          }
        }
      })();
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [term]);

  const trimmedTerm = term.trim();
  const results =
    trimmedTerm !== '' && resultState !== null && resultState.query === trimmedTerm
      ? resultState.items
      : null;

  return (
    <div className="mb-2 space-y-1" data-testid="supplier-picker">
      <span className="block text-xs text-muted-foreground">
        انتخاب از دایرکتوری تأمین‌کنندگان (اختیاری — شناسه در فیلد پایین ثبت می‌شود)
      </span>
      <span className="flex items-center gap-2 rounded-xl border border-border px-3">
        <Search className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <input
          data-testid="supplier-picker-search"
          value={term}
          onChange={(event) => {
            setTerm(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder="نام یا نام شرکت تأمین‌کنندهٔ فعال…"
          className="h-9 w-full bg-transparent text-sm outline-none"
          autoComplete="off"
        />
      </span>

      {error && (
        <p data-testid="supplier-picker-error" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {open && results && results.length === 0 && !error && (
        <p data-testid="supplier-picker-empty" className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          تأمین‌کنندهٔ فعالی با این عبارت یافت نشد.
        </p>
      )}

      {open && results && results.length > 0 && (
        <ul
          data-testid="supplier-picker-results"
          className="max-h-56 overflow-y-auto rounded-xl border border-border"
        >
          {results.map((supplier) => (
            <li key={supplier.id}>
              <button
                type="button"
                data-testid={`supplier-picker-option-${supplier.id}`}
                onClick={() => {
                  onSelect(supplier.id);
                  setTerm(supplier.name);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm transition hover:bg-secondary ${
                  supplier.id === selectedId ? 'bg-secondary' : ''
                }`}
              >
                <span className="font-medium text-foreground">
                  {supplier.name}
                  {supplier.companyName ? ` — ${supplier.companyName}` : ''}
                </span>
                <span className="text-xs text-muted-foreground">
                  {commerceSupplierEntityTypeLabel(supplier.entityType)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
