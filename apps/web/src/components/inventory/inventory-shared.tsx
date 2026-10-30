'use client';

import * as React from 'react';

import { CoreSelect } from '@/components/core/CoreSelect';
import { useDismissableOverlay } from '@/hooks/use-dismissable-overlay';
import {
  fetchItems,
  fetchWarehouseLocations,
  fetchWarehouses,
  type InventoryItem,
  type InventoryLocation,
  type InventoryWarehouse,
} from '@/lib/inventory-api';

import { InventoryButton } from './inventory-kit';
import { IM_BACKDROP, IM_FIELD, IM_LABEL, IM_MODAL, IM_TYPE } from './inventory-theme';

/**
 * Phase W1-UI: the shared seams every Inventory surface uses — one accessible
 * dialog shell (the CommerceConfirmDialog contract: focus in, trap, restore,
 * Escape and an empty-backdrop click dismiss, both ignored while pending), one
 * confirm variant, the lookup caches every picker reads from, and the small
 * form primitives.
 */

// ---------------------------------------------------------------------------
// DIALOG SHELL — same a11y contract as CommerceConfirmDialog, generic body
// ---------------------------------------------------------------------------

export function InventoryDialog({
  open,
  title,
  children,
  footer,
  onClose,
  pending = false,
  testId,
  labelledBy = 'inventory-dialog-title',
  wide = false,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
  pending?: boolean;
  testId?: string;
  labelledBy?: string;
  wide?: boolean;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const openerRef = React.useRef<HTMLElement | null>(null);

  // The platform dismissal rule: Escape (document-level, LIFO) and the empty backdrop,
  // neither of which acts while a request is in flight.
  const { backdropProps } = useDismissableOverlay({
    open,
    disabled: pending,
    onDismiss: onClose,
  });

  React.useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = containerRef.current;
    const target = node?.querySelector<HTMLElement>(
      'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
    );
    (target ?? node)?.focus();
    return () => {
      openerRef.current?.focus?.();
    };
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const node = containerRef.current;
    if (!node) return;
    const focusable = Array.from(
      node.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      )
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !node.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  return (
    <div
      className={IM_BACKDROP}
      {...backdropProps}
      onKeyDown={handleKeyDown}
      data-testid={testId}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        className={`${wide ? 'max-w-2xl' : 'max-w-md'} ${IM_MODAL} p-5`}
      >
        <h2 id={labelledBy} className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>
          {title}
        </h2>
        <div className="mt-4">{children}</div>
        {footer && <div className="mt-5 flex flex-wrap items-center justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

/** The destructive/high-impact variant — consequences box, pending lock, Escape rule. */
export function InventoryConfirmDialog({
  open,
  title,
  description,
  consequences,
  confirmLabel,
  cancelLabel = 'انصراف',
  confirmTone = 'primary',
  pending = false,
  onConfirm,
  onCancel,
  testId,
}: {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  consequences?: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  confirmTone?: 'primary' | 'danger';
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
}) {
  return (
    <InventoryDialog
      open={open}
      title={title}
      onClose={onCancel}
      pending={pending}
      testId={testId}
      footer={
        <>
          <InventoryButton variant="tool" onClick={onCancel} disabled={pending}>
            {cancelLabel}
          </InventoryButton>
          <InventoryButton
            onClick={onConfirm}
            disabled={pending}
            aria-busy={pending}
            data-testid="inventory-confirm"
            className={
              confirmTone === 'danger'
                ? 'bg-[var(--im-err)] shadow-[0_4px_12px_var(--im-erra35),inset_0_1px_0_var(--im-wha2)] hover:bg-[var(--im-err2)]'
                : ''
            }
          >
            {pending ? 'در حال انجام…' : confirmLabel}
          </InventoryButton>
        </>
      }
    >
      {description && <div className={`${IM_TYPE.bodyMd} text-[var(--im-mut)]`}>{description}</div>}
      {consequences && (
        <div className="mt-3 rounded-[0.5rem] border border-[var(--im-wha1)] bg-[var(--im-s1b)] px-3 py-2 text-[0.75rem] leading-[1.25rem] text-[var(--im-fg)]">
          {consequences}
        </div>
      )}
    </InventoryDialog>
  );
}

// ---------------------------------------------------------------------------
// FORM PRIMITIVES
// ---------------------------------------------------------------------------

export function InventoryField({
  label,
  htmlFor,
  required = false,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  required?: boolean;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-3">
      <label htmlFor={htmlFor} className={`${IM_LABEL}`}>
        {label}
        {required && <span className="text-[var(--im-err)]"> *</span>}
      </label>
      {children}
      {hint && <p className="mt-1 text-[0.6875rem] leading-[0.875rem] text-[var(--im-faint)]">{hint}</p>}
    </div>
  );
}

/**
 * The module's raw input styling, for the few fields that are not built on the
 * platform `Input` (date/number rows inside the posting forms). Same field recipe as
 * `IM_FIELD`, exported so a call site never re-types the colours.
 */
export const INVENTORY_INPUT_CLASS = IM_FIELD;

// ---------------------------------------------------------------------------
// LOOKUPS — warehouses, items, and per-warehouse locations, cached per view
// ---------------------------------------------------------------------------

export function useInventoryLookups(active: boolean) {
  const [warehouses, setWarehouses] = React.useState<InventoryWarehouse[]>([]);
  const [items, setItems] = React.useState<InventoryItem[]>([]);
  const [settled, setSettled] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [reloadToken, setReloadToken] = React.useState(0);

  React.useEffect(() => {
    if (!active) return;
    let cancelled = false;
    Promise.all([
      fetchWarehouses({ page: 1, pageSize: 200 }),
      // Pickers offer only items the ledger will actually accept postings for —
      // the server default (`activeOnly` unset) is exactly that population.
      fetchItems({ page: 1, pageSize: 200 }),
    ])
      .then(([wh, it]) => {
        if (cancelled) return;
        setWarehouses(wh.items);
        setItems(it.items);
        setError(null);
        setSettled(true);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setError(err.message);
        setSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [active, reloadToken]);

  const loading = active && !settled;

  const warehousesById = React.useMemo(() => {
    const map = new Map<string, InventoryWarehouse>();
    for (const w of warehouses) map.set(w.id, w);
    return map;
  }, [warehouses]);

  const itemsById = React.useMemo(() => {
    const map = new Map<string, InventoryItem>();
    for (const i of items) map.set(i.id, i);
    return map;
  }, [items]);

  return {
    warehouses,
    items,
    warehousesById,
    itemsById,
    loading,
    error,
    reload: () => setReloadToken((t) => t + 1),
  };
}

/** Per-warehouse locations, keyed by warehouse id — for pickers and labels. */
export function useWarehouseLocations(warehouseId: string | null) {
  const [cache, setCache] = React.useState<{ for: string | null; rows: InventoryLocation[] }>({
    for: null,
    rows: [],
  });

  React.useEffect(() => {
    if (!warehouseId) return;
    let cancelled = false;
    fetchWarehouseLocations(warehouseId)
      .then((rows) => {
        if (!cancelled) setCache({ for: warehouseId, rows });
      })
      .catch(() => {
        if (!cancelled) setCache({ for: warehouseId, rows: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [warehouseId]);

  const locations = warehouseId === cache.for ? cache.rows : [];
  const loading = !!warehouseId && warehouseId !== cache.for;
  return { locations, loading };
}

// ---------------------------------------------------------------------------
// PICKERS — warehouse/location/item selects backed by the lookups
// ---------------------------------------------------------------------------

export function WarehousePicker({
  value,
  onChange,
  warehouses,
  id,
  disabled = false,
  includeInactive = false,
  testId,
}: {
  value: string;
  onChange: (id: string) => void;
  warehouses: InventoryWarehouse[];
  id: string;
  disabled?: boolean;
  includeInactive?: boolean;
  testId?: string;
}) {
  const options = warehouses
    .filter((w) => includeInactive || w.status === 'ACTIVE')
    .map((w) => ({ value: w.id, label: `${w.code} — ${w.name}` }));
  return (
    <CoreSelect
      id={id}
      value={value}
      onChange={onChange}
      disabled={disabled}
      testId={testId}
      options={[{ value: '', label: 'انتخاب انبار…' }, ...options]}
    />
  );
}

export function LocationPicker({
  value,
  onChange,
  locations,
  id,
  disabled = false,
  testId,
}: {
  value: string;
  onChange: (id: string) => void;
  locations: InventoryLocation[];
  id: string;
  disabled?: boolean;
  testId?: string;
}) {
  const options = locations
    .filter((l) => l.status === 'ACTIVE')
    .map((l) => ({ value: l.id, label: `${l.code}${l.name ? ` — ${l.name}` : ''}` }));
  return (
    <CoreSelect
      id={id}
      value={value}
      onChange={onChange}
      disabled={disabled}
      testId={testId}
      options={[{ value: '', label: 'سطح انبار (بدون محل)' }, ...options]}
    />
  );
}

export function ItemPicker({
  value,
  onChange,
  items,
  id,
  disabled = false,
  stockedOnly = false,
  testId,
}: {
  value: string;
  onChange: (id: string) => void;
  items: InventoryItem[];
  id: string;
  disabled?: boolean;
  stockedOnly?: boolean;
  testId?: string;
}) {
  const options = items
    .filter((i) => (!stockedOnly || i.itemType === 'STOCKED') && i.status === 'ACTIVE')
    .map((i) => ({ value: i.id, label: `${i.sku} — ${i.name}` }));
  return (
    <CoreSelect
      id={id}
      value={value}
      onChange={onChange}
      disabled={disabled}
      testId={testId}
      options={[{ value: '', label: 'انتخاب کالا…' }, ...options]}
    />
  );
}

/** The units a chosen item may move in: base unit plus declared ratios. */
export function unitsForItem(item: InventoryItem | undefined): Array<{ value: string; label: string }> {
  if (!item) return [];
  const options = [{ value: item.baseUnit, label: `${item.baseUnit} (واحد پایه)` }];
  for (const unit of item.units ?? []) {
    options.push({ value: unit.unit, label: `${unit.unit} (هر ${unit.unit} = ${unit.ratioToBase} ${item.baseUnit})` });
  }
  return options;
}

// ---------------------------------------------------------------------------
// PAGED EXPORT — fetch the complete filtered set, never a silent first page
// ---------------------------------------------------------------------------

const EXPORT_PAGE_SIZE = 200;
/** Hard bound: at most 25 sequential reads — beyond that the user narrows filters. */
const EXPORT_MAX_ROWS = 5000;

/**
 * Walks a list endpoint page by page until every row matching the caller's
 * filters has been retrieved. Requests run SEQUENTIALLY — no fan-out. If the
 * filtered population exceeds `EXPORT_MAX_ROWS` the result is flagged
 * `truncated` so the screen can say so instead of pretending completeness.
 */
export async function fetchAllInventoryPages<T>(
  fetchPage: (page: number, pageSize: number) => Promise<{ items: T[]; total: number }>
): Promise<{ items: T[]; total: number; truncated: boolean }> {
  const first = await fetchPage(1, EXPORT_PAGE_SIZE);
  const items = [...first.items];
  let page = 1;
  while (items.length < first.total && items.length < EXPORT_MAX_ROWS) {
    page += 1;
    const next = await fetchPage(page, EXPORT_PAGE_SIZE);
    if (next.items.length === 0) break;
    items.push(...next.items);
  }
  return { items, total: first.total, truncated: items.length < first.total };
}
