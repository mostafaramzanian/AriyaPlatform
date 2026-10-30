'use client';

import * as React from 'react';
import { ChevronLeft, Search } from 'lucide-react';

import { toPersianDigits } from '@/lib/calendar-api';
import type { InventoryTone } from '@/lib/inventory-labels';

import {
  IM_ACCENT,
  IM_BADGE,
  IM_BADGE_BASE,
  IM_BTN,
  IM_BTN_SM,
  IM_CARD,
  IM_CARD_HOVER,
  IM_CHIP,
  IM_CHIP_BASE,
  IM_FIELD,
  IM_GLOW,
  IM_ICON_BADGE,
  IM_ICON_BADGE_LG,
  IM_PANEL,
  IM_SHELL,
  IM_TABLE,
  IM_TABLE_SCROLL,
  IM_TBODY,
  IM_TD,
  IM_TH,
  IM_THEAD_ROW,
  IM_TR,
  IM_TRACK,
  IM_TRACK_FILL,
  IM_TYPE,
  type InventoryAccent,
} from './inventory-theme';

/**
 * Phase W1-UI (Stitch port): the Inventory module's shared surfaces.
 *
 * Every screen in the redesign is assembled from these five shapes — the hero banner,
 * the KPI card, the action tile, the data panel (header + scrollable table) and the
 * status pill. Keeping them here is what makes six screens look like one product: the
 * alternative (each view hand-rolling its own card classes) is exactly how the old
 * module drifted into four different table styles.
 *
 * These are PRESENTATION ONLY. They own no data, no fetching and no permissions —
 * a screen decides what to render, these decide how it looks. `inventory-ui.tsx`
 * keeps the older presentational helpers (badges, pagination, feedback) that the
 * un-redesigned surfaces still use.
 */

// ---------------------------------------------------------------------------
// SHELL + PAGE HERO
// ---------------------------------------------------------------------------

/**
 * The module's Level-0 canvas. Mounted by every view so the WMS palette cannot leak
 * into (or be diluted by) the platform chrome around it.
 */
export function InventoryShell({
  children,
  testId,
}: {
  children: React.ReactNode;
  testId?: string;
}) {
  // No layout classes of its own: `IM_SHELL` already carries the canvas, the column
  // flow and the responsive padding — one description of the Level-0 surface.
  return (
    <div data-testid={testId} className={IM_SHELL}>
      {children}
    </div>
  );
}

/**
 * The hero banner every screen opens with: status dot, module eyebrow, page title,
 * description and the screen's action toolbar.
 *
 * `glow` renders the two atmospheric blobs the design places behind the banner —
 * decorative only, so it is `aria-hidden` and pointer-inert.
 */
export function InventoryPageHero({
  eyebrow,
  title,
  description,
  actions,
  testId,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actions?: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      className={`${IM_CARD} relative overflow-hidden bg-[var(--im-s1)] p-5 md:p-6`}
    >
      <div aria-hidden="true" className={`${IM_GLOW} -left-16 -top-16 h-80 w-80 bg-[var(--im-inda1)]`} />
      <div aria-hidden="true" className={`${IM_GLOW} -bottom-20 end-1/4 h-64 w-64 bg-[var(--im-cyn2a1)]`} />
      <div className="relative z-10 flex flex-col justify-between gap-4 md:flex-row md:items-center">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 rounded-full bg-[var(--im-grn)] shadow-[0_0_8px_var(--im-grnta6)]"
            />
            <span className={`${IM_TYPE.labelSm} tracking-wide text-[var(--im-pri2)]`}>{eyebrow}</span>
          </div>
          <h1 className={`${IM_TYPE.headlineXl} text-[var(--im-fg)]`}>{title}</h1>
          <p className={`${IM_TYPE.bodyMd} max-w-2xl text-[var(--im-mut)]`}>{description}</p>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">{actions}</div>}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// KPI CARD
// ---------------------------------------------------------------------------

/**
 * The metric card: eyebrow + icon badge, the oversized tabular figure, a trailing
 * trend/limit pill and a baseline footnote — the four-row anatomy the design repeats
 * four times on the dashboard.
 */
export function InventoryKpiCard({
  label,
  value,
  icon,
  accent = 'primary',
  valuePill,
  footnote,
  extra,
  testId,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  accent?: InventoryAccent;
  valuePill?: React.ReactNode;
  footnote?: React.ReactNode;
  extra?: React.ReactNode;
  testId?: string;
}) {
  const tone = IM_ACCENT[accent];
  return (
    <div
      data-testid={testId}
      className={`${IM_CARD} ${IM_CARD_HOVER} relative flex flex-col justify-between overflow-hidden p-4`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={`${IM_TYPE.bodySm} text-[var(--im-mut)]`}>{label}</span>
        <span className={`${IM_ICON_BADGE} ${tone.soft}`} aria-hidden="true">
          {icon}
        </span>
      </div>
      <div className="mt-3 flex items-baseline justify-between gap-2">
        <span className={`${IM_TYPE.kpi} text-[var(--im-fg)]`}>{value}</span>
        {valuePill}
      </div>
      {extra && <div className="mt-3 flex flex-col gap-1">{extra}</div>}
      {footnote && (
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--im-wha04)] pt-2 text-[var(--im-faint)]">
          {footnote}
        </div>
      )}
    </div>
  );
}

/** The small trend / capacity pill that sits beside a KPI figure. */
export function InventoryValuePill({ tone, children }: { tone: InventoryTone; children: React.ReactNode }) {
  return <span className={`${IM_BADGE_BASE} ${IM_BADGE[tone]}`}>{children}</span>;
}

/** The thin utilisation bar under KPI card 3. */
export function InventoryTrack({ percent, accent = 'secondary' }: { percent: number; accent?: InventoryAccent }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className={IM_TRACK}>
      <div
        className={`${IM_TRACK_FILL} ${IM_ACCENT[accent].bar}`}
        style={{ width: `${clamped}%` }}
        role="progressbar"
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// ACTION TILE — the six module entries on the dashboard
// ---------------------------------------------------------------------------

/**
 * A navigation tile: icon badge, title, description and the tile's footer pair.
 *
 * Rendered as an `<a>` when `href` is given — the dashboard case, where the target is
 * a real route, so middle-click and keyboard both work — and as a `<button>`
 * otherwise, which is how the ledger's inline actions stay operable.
 */
export function InventoryModuleTile({
  href,
  onClick,
  accent = 'primary',
  icon,
  title,
  description,
  footnoteLeft,
  footnoteRight,
  testId,
}: {
  href?: string;
  onClick?: () => void;
  accent?: InventoryAccent;
  icon: React.ReactNode;
  title: string;
  description: string;
  footnoteLeft?: React.ReactNode;
  footnoteRight?: React.ReactNode;
  testId?: string;
}) {
  const tone = IM_ACCENT[accent];
  const shared = `${IM_CARD} ${IM_CARD_HOVER} group relative flex w-full flex-col justify-between overflow-hidden p-5 text-right`;

  const body = (
    <>
      <div aria-hidden="true" className={`${IM_GLOW} -bottom-8 -right-8 h-24 w-24 ${tone.bar} opacity-20`} />
      <div className="relative flex items-start justify-between gap-2">
        <span className={`${IM_ICON_BADGE_LG} ${tone.soft}`} aria-hidden="true">
          {icon}
        </span>
        <ChevronLeft
          aria-hidden="true"
          className={`h-5 w-5 text-[var(--im-faint)] transition-transform duration-200 group-hover:-translate-x-1`}
        />
      </div>
      <div className="relative mt-5">
        <h3 className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>{title}</h3>
        <p className={`${IM_TYPE.bodySm} mt-1 text-[var(--im-mut)]`}>{description}</p>
      </div>
      {(footnoteLeft || footnoteRight) && (
        <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--im-wha04)] pt-2 text-[var(--im-faint)]">
          <span className={IM_TYPE.labelSm}>{footnoteLeft}</span>
          <span className={`${IM_TYPE.labelSm} ${tone.text}`}>{footnoteRight}</span>
        </div>
      )}
    </>
  );

  if (href) {
    return (
      <a data-testid={testId} href={href} className={shared}>
        {body}
      </a>
    );
  }
  return (
    <button data-testid={testId} type="button" onClick={onClick} className={shared}>
      {body}
    </button>
  );
}

// ---------------------------------------------------------------------------
// PANEL + TABLE SHELL
// ---------------------------------------------------------------------------

/** A Level-2 content panel with the design's own padding. */
export function InventoryPanel({
  children,
  className = '',
  testId,
}: {
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className={`${IM_PANEL} ${className}`}>
      {children}
    </section>
  );
}

/**
 * The panel header: an icon + title on the inline start, an optional trailing link or
 * toolbar on the inline end — the row the design repeats above every table.
 */
export function InventoryPanelHeader({
  icon,
  title,
  trailing,
  className = '',
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  trailing?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 ${className}`}>
      <div className="flex items-center gap-2">
        {icon && (
          <span aria-hidden="true" className="text-[var(--im-cyn)]">
            {icon}
          </span>
        )}
        <h3 className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>{title}</h3>
      </div>
      {trailing}
    </div>
  );
}

/**
 * A horizontally scrollable table viewport. `IM_TABLE_SCROLL` carries
 * `scrollbar-hide` because the design hides the scrollbar inside these viewports;
 * the wheel and the keyboard still scroll (the container keeps `overflow-x-auto`),
 * which is the part that has to keep working.
 */
export function InventoryTableScroll({
  children,
  className = '',
  ariaBusy = false,
}: {
  children: React.ReactNode;
  className?: string;
  ariaBusy?: boolean;
}) {
  return (
    <div aria-busy={ariaBusy} className={`${IM_TABLE_SCROLL} ${className}`}>
      {children}
    </div>
  );
}

/** The canonical table: tinted header row + hairline-divided body. */
export function InventoryTable({
  children,
  testId,
}: {
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <table data-testid={testId} className={IM_TABLE}>
      {children}
    </table>
  );
}

export function InventoryTableHead({ columns }: { columns: React.ReactNode[] }) {
  return (
    <thead>
      <tr className={IM_THEAD_ROW}>
        {columns.map((column, index) => (
          <th key={index} scope="col" className={IM_TH}>
            {column}
          </th>
        ))}
      </tr>
    </thead>
  );
}

export function InventoryTableBody({ children }: { children: React.ReactNode }) {
  return <tbody className={IM_TBODY}>{children}</tbody>;
}

/** A row (`IM_TR` carries the divider and the `var(--im-s2h)` hover wash). */
export function InventoryTableRow({
  children,
  testId,
  className = '',
}: {
  children: React.ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <tr data-testid={testId} className={`${IM_TR} ${className}`}>
      {children}
    </tr>
  );
}

/** A cell, with the strong/id/muted variants the design uses for names and documents. */
export function InventoryCell({
  children,
  variant = 'default',
  className = '',
  colSpan,
}: {
  children?: React.ReactNode;
  variant?: 'default' | 'strong' | 'id' | 'muted';
  className?: string;
  colSpan?: number;
}) {
  const styles = {
    default: IM_TD,
    strong: `${IM_TD} font-medium text-[var(--im-fg)]`,
    id: `${IM_TD} font-mono text-[0.75rem] font-medium tracking-tight text-[var(--im-pri2)]`,
    muted: `${IM_TD} text-[var(--im-mut)]`,
  } as const;
  return (
    <td colSpan={colSpan} className={`${styles[variant]} ${className}`}>
      {children}
    </td>
  );
}

/** The empty/loading/error row that spans a table's whole width. */
export function InventoryTableStateRow({
  colSpan,
  children,
  testId,
}: {
  colSpan: number;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <tr>
      <td
        colSpan={colSpan}
        data-testid={testId}
        className="px-3 py-10 text-center text-[0.75rem] text-[var(--im-faint)]"
      >
        {children}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// TOOLBAR, FILTERS AND FIELDS
// ---------------------------------------------------------------------------

/**
 * The Level-1 filter bar: a darker frame above the table so the filter row reads as
 * chrome rather than as content. It owns the wrap behaviour, so no screen has to
 * re-decide how its filters collapse on a narrow viewport.
 */
export function InventoryToolbar({
  children,
  className = '',
  testId,
}: {
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className={`flex flex-wrap items-end gap-3 rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s1)] p-3 md:p-4 ${className}`}
    >
      {children}
    </div>
  );
}

/** The search field with the integrated leading icon. */
export function InventorySearchField({
  value,
  onChange,
  placeholder,
  id,
  testId,
  ariaLabel,
  className = '',
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  id?: string;
  testId?: string;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <div className={`relative ${className}`}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--im-faint)]"
      />
      <input
        id={id}
        type="search"
        value={value}
        disabled={disabled}
        aria-label={ariaLabel ?? placeholder}
        data-testid={testId}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className={`${IM_FIELD} ps-10`}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// STATUS PILLS
// ---------------------------------------------------------------------------

/** A bordered status pill (DESIGN.md "Status Badges & Pills"). */
export function InventoryStatusPill({
  tone,
  children,
  testId,
  className = '',
}: {
  tone: InventoryTone;
  children: React.ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <span data-testid={testId} className={`${IM_BADGE_BASE} ${IM_BADGE[tone]} ${className}`}>
      {children}
    </span>
  );
}

/**
 * The module's button. One component so a submit in a modal, a toolbar action and an
 * inline row action cannot drift apart — `variant` picks the design's button recipe
 * (`IM_BTN`), `dense` picks the compact footprint for rows.
 */
export function InventoryButton({
  variant = 'primary',
  dense = false,
  className = '',
  children,
  ...props
}: {
  variant?: 'primary' | 'tool' | 'ghost' | 'danger' | 'icon' | 'toolSm';
  dense?: boolean;
  children?: React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const base = IM_BTN[variant];
  return (
    <button type="button" {...props} className={`${base} ${dense ? IM_BTN_SM : ''} ${className}`}>
      {children}
    </button>
  );
}

/** The borderless in-cell chip — movement kinds and receipt states. */
export function InventoryStatusChip({
  tone,
  children,
  testId,
  title,
}: {
  tone: InventoryTone;
  children: React.ReactNode;
  testId?: string;
  title?: string;
}) {
  return (
    <span data-testid={testId} title={title} className={`${IM_CHIP_BASE} ${IM_CHIP[tone]}`}>
      {children}
    </span>
  );
}

// ---------------------------------------------------------------------------
// ALERT CARD
// ---------------------------------------------------------------------------

/**
 * The dashboard's status card: a headline with its icon, a standing advisory, and a
 * footer pair (state on the start, an action on the end). `tone` colours the ICON
 * only — the design never tints this surface, so an advisory cannot end up shouting
 * louder than the KPI figures above it.
 */
export function InventoryAlertCard({
  title,
  icon,
  tone = 'ok',
  children,
  footerStart,
  footerEnd,
  testId,
}: {
  title: string;
  icon: React.ReactNode;
  tone?: InventoryTone;
  children: React.ReactNode;
  footerStart?: React.ReactNode;
  footerEnd?: React.ReactNode;
  testId?: string;
}) {
  const text: Record<InventoryTone, string> = {
    ok: 'text-[var(--im-grn)]',
    warn: 'text-[var(--im-amb)]',
    danger: 'text-[var(--im-err)]',
    info: 'text-[var(--im-cyn)]',
    muted: 'text-[var(--im-mut)]',
  };
  return (
    <section
      data-testid={testId}
      className="flex flex-col gap-2 rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s3c)] p-4 shadow-[0_8px_24px_-4px_var(--im-sha45)]"
    >
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className={text[tone]}>
          {icon}
        </span>
        <h3 className={`${IM_TYPE.labelLg} text-[var(--im-fg)]`}>{title}</h3>
      </div>
      <p className={`${IM_TYPE.bodySm} leading-relaxed text-[var(--im-mut)]`}>{children}</p>
      {(footerStart || footerEnd) && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[var(--im-faint)]">
          <span className={IM_TYPE.labelSm}>{footerStart}</span>
          <span className={IM_TYPE.labelSm}>{footerEnd}</span>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// DISTRIBUTION DONUT
// ---------------------------------------------------------------------------

export interface InventoryDonutSlice {
  label: string;
  value: number;
  /** Percent of the whole, 0..100. */
  percent: number;
  color: string;
}

/**
 * The segmented donut the design uses for "distribution across warehouses".
 *
 * Four stacked SVG circles instead of a chart dependency: the design strokes one ring
 * on a 36-unit viewBox with r = 15.9155, so the circumference is exactly 100 and a
 * slice is `stroke-dasharray="<percent> 100"` starting where the previous ones ended.
 * `-rotate-90` moves the first dash to 12 o'clock. The geometry stays inspectable in
 * the markup and no library can drift from it.
 */
export function InventoryDonut({
  slices,
  centerValue,
  centerCaption,
  testId,
}: {
  slices: InventoryDonutSlice[];
  centerValue: string;
  centerCaption: string;
  testId?: string;
}) {
  const total = slices.reduce((sum, slice) => sum + slice.percent, 0);
  // Only renormalise when the caller's percentages genuinely overshoot 100 — a
  // rounding artefact must not silently rescale a chart that was already right.
  const safe = total > 100 ? slices.map((s) => ({ ...s, percent: (s.percent / total) * 100 })) : slices;
  // Cumulative dash offsets, computed once — no mutation inside the render map.
  const offsets = safe.map((_, i) => -safe.slice(0, i).reduce((sum, s) => sum + s.percent, 0));

  return (
    <div className="flex flex-col gap-3">
      <div className="my-2 flex items-center justify-center">
        <div className="relative flex h-36 w-36 items-center justify-center">
          <svg viewBox="0 0 36 36" className="h-full w-full -rotate-90" aria-hidden="true">
            <circle cx="18" cy="18" r="15.9155" fill="none" stroke="var(--im-elev2)" strokeWidth="3.8" />
            {safe.map((slice, i) => {
              const offset = offsets[i];
              return (
                <circle
                  key={slice.label}
                  cx="18"
                  cy="18"
                  r="15.9155"
                  fill="none"
                  stroke={slice.color}
                  strokeWidth="4.2"
                  strokeLinecap="round"
                  strokeDasharray={`${slice.percent} 100`}
                  strokeDashoffset={offset}
                />
              );
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className={`${IM_TYPE.headlineMd} font-bold text-[var(--im-fg)]`}>{centerValue}</span>
            <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>{centerCaption}</span>
          </div>
        </div>
      </div>
      <ul data-testid={testId} className="flex flex-col gap-1.5">
        {safe.map((slice) => (
          <li key={slice.label} className={`${IM_TYPE.labelSm} flex items-center justify-between gap-2`}>
            <span className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: slice.color }}
              />
              <span className="text-[var(--im-mut)]">
                {slice.label} ({toPersianDigits(Number(slice.percent.toFixed(1)))}٪)
              </span>
            </span>
            <span className="font-bold text-[var(--im-fg)]">
              {toPersianDigits(new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 2 }).format(slice.value))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}