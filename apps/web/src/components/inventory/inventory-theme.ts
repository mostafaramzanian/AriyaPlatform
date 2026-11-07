/**
 * Phase W1-UI (Stitch port): the Inventory module's visual language.
 *
 * WHY A TOKEN MODULE INSTEAD OF INLINE UTILITIES: the five Stitch screens are one
 * design — one Level-0 canvas, one Level-2 glass card, one Level-4 modal, one pill
 * vocabulary, one typescale. Scattering those hexes across six view files is how a
 * redesign rots: the seventh screen invents a slightly different card and nobody can
 * tell which of sixteen `var(--im-s2)` copies is the real one. Every value here is
 * transcribed ONCE from the zip's own token sheet (`stitch/aria_enterprise_wms/
 * DESIGN.md`) and composed by the shared primitives, so a view names an intent
 * (`IM_PANEL`, `IM_TYPE.kpi`) instead of a colour.
 *
 * DEVIATION FROM THE ZIP, DELIBERATELY: the platform owns the chrome (sidebar, top
 * bar) in its own tokens, and the module styles only the surface it is mounted in.
 * A module that repainted the platform shell would drag every unrelated screen into
 * the WMS palette, so the module renders its own canvas (var(--im-bg)) inside the content
 * area and leaves navigation alone.
 *
 * RTL: logical utilities only (`ps-`, `pe-`, `ms-`, `me-`, `start-`, `end-`) — the
 * design is Persian-first and the module mounts inside `dir="rtl"`.
 */

import type { InventoryTone } from '@/lib/inventory-labels';

// ---------------------------------------------------------------------------
// PALETTE — DESIGN.md "Elevation & Depth" + "Components"
// ---------------------------------------------------------------------------

export const IM_COLOR = {
  /** Level 0 — the app canvas. */
  canvas: 'var(--im-bg)',
  /** Level 1 — sidebar / top navigation bars. */
  frame: 'var(--im-s1)',
  /** Level 2 — cards and data tables. */
  card: 'var(--im-s2)',
  cardBorder: 'var(--im-wha07)',
  /** Row hover and the divider tint under it. */
  rowHover: 'var(--im-s2h)',
  divider: 'var(--im-wha04)',
  /** Level 3 — dropdowns and popovers. */
  popover: 'var(--im-s3b)',
  popoverBorder: 'var(--im-inda2)',
  /** Level 4 — modals and flyouts. */
  modal: 'var(--im-s2c)',
  modalBorder: 'var(--im-wha12)',
  backdrop: 'var(--im-scrim75)',
  /** Form fields. */
  field: 'var(--im-s1b)',
  fieldBorder: 'var(--im-wha1)',
  /** Secondary "action tool" buttons. */
  tool: 'var(--im-s3e)',
  toolHover: 'var(--im-s4)',
  /** Accents. */
  indigo: 'var(--im-pri3)',
  indigoHover: 'var(--im-pri5)',
  indigoSoft: 'var(--im-pri2)',
  cyan: 'var(--im-cyn)',
  emerald: 'var(--im-grn)',
  amber: 'var(--im-amb)',
  rose: 'var(--im-err)',
  /** Text. */
  onSurface: 'var(--im-fg)',
  onSurfaceVariant: 'var(--im-mut)',
  outline: 'var(--im-faint)',
} as const;

/** Inline SVG strokes (the distribution donut) cannot read Tailwind classes. */
export const IM_CHART_STOPS = [
  IM_COLOR.indigo,
  IM_COLOR.cyan,
  IM_COLOR.emerald,
  IM_COLOR.amber,
] as const;

// ---------------------------------------------------------------------------
// SURFACES (elevation) AND MOTION
// ---------------------------------------------------------------------------

/**
 * The module's Level-0 canvas. Every view's root element carries this.
 *
 * The palette now follows the platform theme: every colour literal is a `var(--im-*)`
 * token whose light and dark values live in `globals.css`. The module no longer pins
 * itself to dark — the `dark` class was removed from the shell so semantic Tailwind
 * tokens (`bg-card`, `text-foreground`) resolve to the user's selected theme while
 * the custom surfaces flip through the same `--im-*` switch. The
 * screens built on it are full of theme-relative utilities (`border-border`,
 * `text-muted-foreground`, `bg-background`, `hover:bg-accent`) and of `dark:` pairs
 * written for a dark surface. Scoping Tailwind's `dark` class onto this subtree makes
 * every one of those resolve to its dark value inside the module, whatever the user
 * chose for the rest of the admin, so no screen has to re-state the palette and none
 * can drift back to light. The alternative — rewriting each of those utilities
 * per screen — is how the module ended up with two visual languages in the first
 * place.
 */
export const IM_SHELL = 'relative w-full bg-[var(--im-bg)] text-[var(--im-fg)] flex flex-col gap-4 p-4 md:gap-6 md:p-6';

/** Level-1 frame — the module's sticky toolbars and section bars. */
export const IM_FRAME = 'border-[var(--im-wha05)] bg-[var(--im-s1)]';

/** Level-2 card: 1px glass border + ambient shadow. */
export const IM_CARD =
  'rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s2)] shadow-[0_8px_24px_-4px_var(--im-sha45)]';

/** Level-2 card that reacts to the pointer (module tiles). */
export const IM_CARD_HOVER =
  'transition-colors duration-200 hover:border-[var(--im-inda28)] hover:bg-[var(--im-s2h)]';

/** A Level-2 card carrying the content padding the design uses for panels. */
export const IM_PANEL = `${IM_CARD} p-5`;

/** Level-3 popover (dropdown panels). */
export const IM_POPOVER =
  'rounded-[0.75rem] border border-[var(--im-inda2)] bg-[var(--im-s3b)] shadow-[0_16px_40px_-8px_var(--im-sha6)] backdrop-blur-[12px]';

/** Level-4 modal panel. */
export const IM_MODAL =
  'my-auto max-h-[calc(100dvh-2rem)] w-full overflow-y-auto rounded-[1rem] border border-[var(--im-wha12)] bg-[var(--im-s2c)] shadow-[0_24px_64px_-12px_var(--im-sha7)]';

/** Level-4 backdrop: atmospheric overlay + 8px blur. */
export const IM_BACKDROP =
  'fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-[var(--im-scrim75)] p-4 backdrop-blur-[8px]';

/** The one focus treatment the design defines for interactive triggers. */
export const IM_FOCUS =
  'focus-visible:outline-none focus-visible:border-[var(--im-pri3)] focus-visible:ring-[3px] focus-visible:ring-[var(--im-inda28)]';

/** Ambient colour blob — the decorative halo behind hero/module surfaces. */
export const IM_GLOW = 'pointer-events-none absolute rounded-full blur-3xl';

/** Hides the scrollbar inside a scroll viewport (the design's own scrollbar rule). */
export const IM_SCROLL_HIDE = 'scrollbar-hide';

// ---------------------------------------------------------------------------
// TYPOGRAPHY — DESIGN.md `typography`
// ---------------------------------------------------------------------------

export const IM_TYPE = {
  headlineXl: 'text-[2rem] leading-[2.75rem] font-bold tracking-tight',
  headlineLg: 'text-[1.5rem] leading-[2.25rem] font-bold tracking-tight',
  headlineLgMobile: 'text-[1.25rem] leading-[1.875rem] font-bold tracking-tight',
  headlineMd: 'text-[1.125rem] leading-[1.75rem] font-semibold',
  bodyLg: 'text-[1rem] leading-[1.625rem] font-normal',
  bodyMd: 'text-[0.875rem] leading-[1.5rem] font-normal',
  bodySm: 'text-[0.75rem] leading-[1.25rem] font-normal',
  labelLg: 'text-[0.875rem] leading-[1.25rem] font-semibold',
  labelMd: 'text-[0.75rem] leading-[1rem] font-medium',
  labelSm: 'text-[0.6875rem] leading-[0.875rem] font-medium',
  kpi: 'text-[2.25rem] leading-[2.5rem] font-extrabold tabular-nums tracking-tight',
} as const;

/** Monospace document identifiers — «#TR-۹۴۲۰۱». */
export const IM_MONO = 'font-mono text-[0.75rem] leading-[1rem] font-medium tracking-tight';

// ---------------------------------------------------------------------------
// ACCENT ROLES — the four hues the module tiles and KPI cards are coded with
// ---------------------------------------------------------------------------

export type InventoryAccent = 'primary' | 'secondary' | 'tertiary' | 'neutral';

export const IM_ACCENT: Record<
  InventoryAccent,
  { soft: string; solid: string; text: string; bar: string }
> = {
  primary: {
    soft: 'bg-[var(--im-inda2)] text-[var(--im-pri2)]',
    solid: 'bg-[var(--im-pri3)] text-white',
    text: 'text-[var(--im-pri2)]',
    bar: 'bg-[var(--im-pri3)]',
  },
  secondary: {
    soft: 'bg-[var(--im-cyn2a18)] text-[var(--im-cyn)]',
    solid: 'bg-[var(--im-cyn)] text-[var(--im-cynbg)]',
    text: 'text-[var(--im-cyn)]',
    bar: 'bg-[var(--im-cyn)]',
  },
  tertiary: {
    soft: 'bg-[var(--im-grna18)] text-[var(--im-grn)]',
    solid: 'bg-[var(--im-grn)] text-[var(--im-grnbg)]',
    text: 'text-[var(--im-grn)]',
    bar: 'bg-[var(--im-grn)]',
  },
  neutral: {
    soft: 'bg-[var(--im-wha08)] text-[var(--im-mut)]',
    solid: 'bg-[var(--im-s3e)] text-[var(--im-fg)]',
    text: 'text-[var(--im-mut)]',
    bar: 'bg-[var(--im-outl2)]',
  },
};

/** The square icon badge every KPI and module tile opens with. */
export const IM_ICON_BADGE = 'flex h-10 w-10 items-center justify-center rounded-[0.75rem]';
export const IM_ICON_BADGE_LG = 'flex h-12 w-12 items-center justify-center rounded-[0.75rem]';

// ---------------------------------------------------------------------------
// STATUS PILLS — DESIGN.md "Status Badges & Pills"
// ---------------------------------------------------------------------------

export const IM_BADGE_BASE =
  'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-3 py-1 text-[0.6875rem] leading-[0.875rem] font-medium';

export const IM_BADGE: Record<InventoryTone, string> = {
  ok: 'border-[var(--im-grna25)] bg-[var(--im-grna12)] text-[var(--im-grn)]',
  warn: 'border-[var(--im-amba25)] bg-[var(--im-amba12)] text-[var(--im-amb)]',
  danger: 'border-[var(--im-erra25)] bg-[var(--im-erra12)] text-[var(--im-err)]',
  info: 'border-[var(--im-cyn2a25)] bg-[var(--im-cyn2a12)] text-[var(--im-cyn)]',
  muted: 'border-[var(--im-wha12)] bg-[var(--im-wha06)] text-[var(--im-mut)]',
};

/** Borderless micro-chip used inside table cells (movement kind, receipt state). */
export const IM_CHIP: Record<InventoryTone, string> = {
  ok: 'bg-[var(--im-grna18)] text-[var(--im-grn)]',
  warn: 'bg-[var(--im-amba18)] text-[var(--im-amb)]',
  danger: 'bg-[var(--im-erra18)] text-[var(--im-err)]',
  info: 'bg-[var(--im-cyn2a18)] text-[var(--im-cyn)]',
  muted: 'bg-[var(--im-wha08)] text-[var(--im-mut)]',
};

export const IM_CHIP_BASE =
  'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-medium';

// ---------------------------------------------------------------------------
// BUTTONS — DESIGN.md "Buttons"
// ---------------------------------------------------------------------------

export const IM_BTN = {
  /** Solid indigo with the inner top highlight and indigo drop shadow. */
  primary:
    'inline-flex items-center justify-center gap-2 rounded-[0.5rem] bg-[var(--im-pri3)] px-4 py-2.5 text-[0.875rem] leading-[1.25rem] font-semibold text-white shadow-[0_4px_12px_var(--im-inda35),inset_0_1px_0_var(--im-wha2)] transition-colors hover:bg-[var(--im-pri5)] disabled:cursor-not-allowed disabled:opacity-50',
  /** Secondary "action tool". */
  tool: 'inline-flex items-center justify-center gap-2 rounded-[0.5rem] border border-[var(--im-wha1)] bg-[var(--im-s3e)] px-4 py-2.5 text-[0.875rem] leading-[1.25rem] font-medium text-[var(--im-fg)] transition-colors hover:border-[var(--im-pri3)] hover:bg-[var(--im-s4)] disabled:cursor-not-allowed disabled:opacity-50',
  /** Tertiary ghost action (inline table actions, «بار‌گذاری بیشتر»). */
  ghost:
    'inline-flex items-center justify-center gap-1.5 rounded-[0.5rem] px-3 py-2 text-[0.75rem] leading-[1rem] font-medium text-[var(--im-mut)] transition-colors hover:bg-[var(--im-wha06)] hover:text-[var(--im-fg)] disabled:cursor-not-allowed disabled:opacity-50',
  /** Destructive ghost — rose label, tinted hover. */
  danger:
    'inline-flex items-center justify-center gap-1.5 rounded-[0.5rem] px-3 py-2 text-[0.75rem] leading-[1rem] font-medium text-[var(--im-err)] transition-colors hover:bg-[var(--im-erra15)] disabled:cursor-not-allowed disabled:opacity-50',
  /** Icon-only tool button for dense toolbars. */
  icon: 'inline-flex h-9 w-9 items-center justify-center rounded-[0.5rem] border border-[var(--im-wha1)] bg-[var(--im-s3e)] text-[var(--im-mut)] transition-colors hover:border-[var(--im-pri3)] hover:text-[var(--im-fg)] disabled:cursor-not-allowed disabled:opacity-50',
  /** Compact tool button — pagination and dense toolbars. */
  toolSm:
    'inline-flex items-center justify-center gap-1.5 rounded-[0.5rem] border border-[var(--im-wha1)] bg-[var(--im-s3e)] px-3 py-1.5 text-[0.75rem] leading-[1rem] font-medium text-[var(--im-fg)] transition-colors hover:border-[var(--im-pri3)] hover:bg-[var(--im-s4)] disabled:cursor-not-allowed disabled:opacity-50',
} as const;

/** Density modifier for row-level actions (`IM_BTN.ghost` + `IM_BTN_SM`). */
export const IM_BTN_SM = 'px-2 py-1 text-[0.6875rem] leading-[0.875rem]';

// ---------------------------------------------------------------------------
// FORM FIELDS — DESIGN.md "Form Fields & Inputs"
// ---------------------------------------------------------------------------

export const IM_FIELD =
  'w-full rounded-[0.5rem] border border-[var(--im-wha1)] bg-[var(--im-s1b)] px-4 py-2.5 text-[0.875rem] leading-[1.5rem] text-[var(--im-fg)] placeholder:text-[var(--im-faint)] transition-colors focus:border-[var(--im-pri3)] focus:outline-none focus:ring-[3px] focus:ring-[var(--im-inda2)] disabled:cursor-not-allowed disabled:opacity-50';

/** `CoreSelect` trigger styling — the same field, plus the chevron contract. */
export const IM_SELECT_TRIGGER = `flex w-full items-center justify-between gap-2 text-right ${IM_FIELD}`;

export const IM_LABEL = 'mb-1.5 block text-[0.75rem] leading-[1rem] font-medium text-[var(--im-mut)]';

/** Search field with the integrated leading icon. */
export const IM_SEARCH_WRAP = 'relative w-full';
export const IM_SEARCH_INPUT = `${IM_FIELD} ps-10`;
export const IM_SEARCH_ICON =
  'pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--im-faint)]';

// ---------------------------------------------------------------------------
// TABLES — DESIGN.md "Data Tables"
// ---------------------------------------------------------------------------

export const IM_TABLE_SCROLL = `w-full overflow-x-auto ${IM_SCROLL_HIDE}`;
export const IM_TABLE = 'w-full border-collapse text-right im-sticky-end';
export const IM_THEAD_ROW =
  'bg-[var(--im-wha04)] text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-faint)]';
export const IM_TH = 'whitespace-nowrap px-3 py-2.5 text-right font-medium';
export const IM_TBODY = 'text-[0.75rem] leading-[1.25rem]';
export const IM_TR = 'border-b border-[var(--im-wha04)] transition-colors hover:bg-[var(--im-s2h)]';
export const IM_TD = 'px-3 py-3 text-right align-middle text-[var(--im-fg2)]';
export const IM_TD_STRONG = `${IM_TD} font-medium text-[var(--im-fg)]`;

/** The document-identifier cell (mono, indigo). */
export const IM_TD_ID = `${IM_TD} ${IM_MONO} text-[var(--im-pri2)]`;

// ---------------------------------------------------------------------------
// MISC
// ---------------------------------------------------------------------------

/** Empty / loading / error row inside a table panel. */
export const IM_STATE_ROW = 'px-3 py-10 text-center text-[0.75rem] text-[var(--im-faint)]';

/** Thin capacity or progress track (KPI card 3, storage-utilisation bars). */
export const IM_TRACK = 'h-1.5 w-full overflow-hidden rounded-full bg-[var(--im-bg)]';
export const IM_TRACK_FILL = 'h-full rounded-full';

/** The section header row the design repeats above every panel/table. */
export const IM_SECTION_HEAD =
  'mb-3 flex flex-wrap items-center justify-between gap-2 text-[var(--im-fg)]';