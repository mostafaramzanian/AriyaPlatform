'use client';

import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { toPersianDigits } from '@/lib/calendar-api';
import type {
  InventoryCountStatus,
  InventoryItemType,
  InventoryMovementKind,
  InventoryTransferStatus,
  InventoryWarehouseStatus,
} from '@/lib/inventory-api';
import {
  inventoryCountStatusLabel,
  inventoryCountStatusTone,
  inventoryItemTypeLabel,
  inventoryItemTypeTone,
  inventoryMovementKindLabel,
  inventoryMovementKindTone,
  inventoryTransferStatusLabel,
  inventoryTransferStatusTone,
  inventoryWarehouseStatusLabel,
  inventoryWarehouseStatusTone,
  type InventoryTone,
} from '@/lib/inventory-labels';

import { IM_BADGE, IM_BADGE_BASE, IM_BTN, IM_CARD, IM_CHIP, IM_CHIP_BASE, IM_TYPE } from './inventory-theme';

/**
 * Phase W1-UI: the small building blocks the Inventory screens share — a
 * module-local copy of the Commerce/HR pattern, byte-identical classes, its own
 * vocabularies (the same boundary rule `commerce-ui.tsx` documents: no
 * cross-module presentation imports).
 *
 * Phase W1-UI (Stitch port): the tones now resolve to the WMS pill vocabulary in
 * `inventory-theme.ts` instead of the platform's emerald/sky/amber set — one palette
 * for the whole module, so a status pill looks the same on the dashboard, in a table
 * row and inside a modal.
 */

/** Tone → the module's bordered pill classes (see `IM_BADGE`). */
const TONE_CLASSES: Record<InventoryTone, string> = IM_BADGE;

export function InventoryBadge({
  tone,
  children,
  testId,
}: {
  tone: InventoryTone;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      className={`${IM_BADGE_BASE} ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}

export function InventoryWarehouseStatusBadge({ status }: { status: InventoryWarehouseStatus }) {
  return (
    <InventoryBadge tone={inventoryWarehouseStatusTone(status)} testId={`inventory-status-${status}`}>
      {inventoryWarehouseStatusLabel(status)}
    </InventoryBadge>
  );
}

export function InventoryItemTypeBadge({ type }: { type: InventoryItemType }) {
  return (
    <InventoryBadge tone={inventoryItemTypeTone(type)} testId={`inventory-item-type-${type}`}>
      {inventoryItemTypeLabel(type)}
    </InventoryBadge>
  );
}

export function InventoryMovementKindBadge({ kind }: { kind: InventoryMovementKind }) {
  return (
    <InventoryBadge tone={inventoryMovementKindTone(kind)} testId={`inventory-kind-${kind}`}>
      {inventoryMovementKindLabel(kind)}
    </InventoryBadge>
  );
}

export function InventoryTransferStatusBadge({ status }: { status: InventoryTransferStatus }) {
  return (
    <InventoryBadge
      tone={inventoryTransferStatusTone(status)}
      testId={`inventory-transfer-status-${status}`}
    >
      {inventoryTransferStatusLabel(status)}
    </InventoryBadge>
  );
}

export function InventoryCountStatusBadge({ status }: { status: InventoryCountStatus }) {
  return (
    <InventoryBadge tone={inventoryCountStatusTone(status)} testId={`inventory-count-status-${status}`}>
      {inventoryCountStatusLabel(status)}
    </InventoryBadge>
  );
}

/**
 * The borderless in-cell chip: the redesigned tables are dense, and a bordered pill
 * in every row turns a ledger into a wall of outlines. Same tone vocabulary as the
 * badges, minus the border.
 */
export function InventoryChip({
  tone,
  children,
  testId,
}: {
  tone: InventoryTone;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <span data-testid={testId} className={`${IM_CHIP_BASE} ${IM_CHIP[tone]}`}>
      {children}
    </span>
  );
}

/** Movement kind as a chip — the ledger's «نوع عملیات» column. */
export function InventoryMovementKindChip({ kind }: { kind: InventoryMovementKind }) {
  return (
    <InventoryChip tone={inventoryMovementKindTone(kind)} testId={`inventory-kind-${kind}`}>
      {inventoryMovementKindLabel(kind)}
    </InventoryChip>
  );
}

/** Transfer status as a chip — the transfer list's «وضعیت» column. */
export function InventoryTransferStatusChip({ status }: { status: InventoryTransferStatus }) {
  return (
    <InventoryChip tone={inventoryTransferStatusTone(status)} testId={`inventory-transfer-status-${status}`}>
      {inventoryTransferStatusLabel(status)}
    </InventoryChip>
  );
}

export function InventoryPageHeading({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-col gap-3 md:mb-5 md:flex-row md:items-center md:justify-between">
      <div>
        <h2 className={`${IM_TYPE.headlineLg} text-[var(--im-fg)]`}>{title}</h2>
        {description && <p className={`${IM_TYPE.bodyMd} mt-1 text-[var(--im-mut)]`}>{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function InventoryCard({
  title,
  children,
  className = '',
  testId,
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      className={`${IM_CARD} p-4 md:p-5 ${className}`}
    >
      {title && <h3 className={`${IM_TYPE.headlineMd} mb-4 text-[var(--im-fg)]`}>{title}</h3>}
      {children}
    </section>
  );
}

export function InventorySectionHeading({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
      <div>
        <h4 className={`${IM_TYPE.labelLg} text-[var(--im-fg)]`}>{title}</h4>
        {description && <p className={`${IM_TYPE.bodySm} mt-1 text-[var(--im-mut)]`}>{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function InventoryFeedback({
  message,
  tone = 'ok',
  testId,
}: {
  message: string | null;
  tone?: InventoryTone;
  testId?: string;
}) {
  if (!message) return null;
  return (
    <p
      role="status"
      aria-live="polite"
      data-testid={testId}
      className={`mt-3 rounded-[0.5rem] border px-3 py-2 text-[0.75rem] leading-[1.25rem] ${TONE_CLASSES[tone]}`}
    >
      {message}
    </p>
  );
}

export function InventoryEmptyState({
  message,
  action,
  testId,
}: {
  message: string;
  action?: React.ReactNode;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="rounded-[1rem] border border-dashed border-[var(--im-wha12)] bg-[var(--im-s2)] px-4 py-10 text-center"
    >
      <p className={`${IM_TYPE.bodySm} text-[var(--im-mut)]`}>{message}</p>
      {action && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}

export function InventorySummaryMetric({
  label,
  value,
  hint,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  testId?: string;
}) {
  return (
    <div data-testid={testId} className={`${IM_CARD} p-4`}>
      <p className={`${IM_TYPE.bodySm} text-[var(--im-mut)]`}>{label}</p>
      <p className={`${IM_TYPE.kpi} mt-1 text-[var(--im-fg)]`}>{value}</p>
      {hint && <p className={`${IM_TYPE.labelSm} mt-1 text-[var(--im-faint)]`}>{hint}</p>}
    </div>
  );
}

export function InventoryPagination({
  page,
  pageSize,
  total,
  onPageChange,
  disabled = false,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const hasPrevious = page > 1;
  const hasNext = page < totalPages;

  if (totalPages <= 1) return null;

  return (
    <nav
      aria-label="صفحه‌بندی"
      data-testid="inventory-pagination"
      className="mt-4 flex flex-wrap items-center justify-between gap-3"
    >
      <button
        type="button"
        data-testid="inventory-page-prev"
        aria-label="صفحه قبلی"
        disabled={!hasPrevious || disabled}
        onClick={() => onPageChange(page - 1)}
        className={IM_BTN.toolSm}
      >
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        قبلی
      </button>
      <span className="text-[0.75rem] text-[var(--im-mut)]" data-testid="inventory-page-indicator">
        صفحه {toPersianDigits(page)} از {toPersianDigits(totalPages)} — {toPersianDigits(total)} مورد
      </span>
      <button
        type="button"
        data-testid="inventory-page-next"
        aria-label="صفحه بعدی"
        disabled={!hasNext || disabled}
        onClick={() => onPageChange(page + 1)}
        className={IM_BTN.toolSm}
      >
        بعدی
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </nav>
  );
}
