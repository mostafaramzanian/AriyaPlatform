/**
 * PHASE W1-UI (Stitch port, second generation): the visual language of the RE-CUT inventory
 * screens, transcribed once from the zip's token sheet
 * (`stitch_/aria_enterprise_wms/DESIGN.md` plus the `tailwind.config` embedded in each design).
 *
 * THE FILE NAME IS HISTORICAL — the STOCK screen was the first surface re-cut, so these tokens
 * landed here. The TRANSFER screen's design (`stitch_/_5/code.html`) ships the SAME sheet: the
 * same colour ramp, the same typescale, the same radii. That is precisely why both screens
 * compose THIS module instead of growing a second copy of `var(--im-s3)` and `var(--im-grnt)` — one
 * transcription, two screens, and no chance of the module drifting back into two palettes. The
 * few per-screen recipes (the two ledgers' grid widths) are named for their screen and
 * documented where they are declared.
 *
 * WHY A SECOND TOKEN MODULE INSTEAD OF EXTENDING `inventory-theme.ts`: the re-cut screens speak
 * a DIFFERENT palette — the
 * Material-3 WMS ramp (`var(--im-s1c)` canvas, `var(--im-s3d)` container, `var(--im-prit)` primary,
 * `var(--im-grnt)` tertiary) rather than the module's indigo graduation (`var(--im-bg)` / `var(--im-s2)` /
 * `var(--im-pri3)`). Folding the new ramp into the shared file would silently repaint the six
 * screens that were NOT re-cut, which is a change nobody asked for. So the tokens live
 * here, the re-cut views compose them, and the module's chrome (sidebar, top bar) is
 * untouched.
 *
 * SAME RULE AS `inventory-theme.ts`: every value is transcribed ONCE. A view names an
 * intent (`ST_CARD`, `ST_TYPE.kpi`) instead of a hex — the seventh screen must not invent
 * a slightly different `var(--im-s3)`.
 *
 * WHAT IS *NOT* TRANSCRIBED, AND WHY: the zip renders its icons with the Material Symbols
 * font, which this app does not load (`lucide-react` is the platform's icon set — see every
 * other inventory view). The icons are therefore chosen by MEANING by the view; their SIZE,
 * COLOUR and POSITION come from here. The zip's Tailwind-CDN spacing scale
 * (`space-xs 0.25rem` … `space-xl 1.75rem`) is expressed with the platform's own scale
 * (`gap-1` … `gap-7`), because the app has no `space-*` utilities.
 *
 * RTL: logical utilities only (`ps-`, `pe-`, `ms-`, `me-`, `start-`, `end-`). The design is
 * Persian-first and this module mounts inside `dir="rtl"`.
 */

// ---------------------------------------------------------------------------
// PALETTE — the zip's `tailwind.config.theme.extend.colors`
// ---------------------------------------------------------------------------

export const ST_COLOR = {
  /** Level 0 — the screen canvas (`surface` / `background` / `surface-dim` are one value). */
  canvas: 'var(--im-s1c)',
  /** The lowest step — table footers. */
  lowest: 'var(--im-s0)',
  /** Level 2 — the panels, banners and KPI cards (`surface-container-low`). */
  panel: 'var(--im-s3)',
  /** Level 3 — the controls INSIDE a panel: selects, inputs, table head, chips. */
  control: 'var(--im-s3d)',
  controlHover: 'var(--im-elev)',
  /** Level 4 — the densest surfaces (icon buttons inside a control). */
  controlStrong: 'var(--im-elev2)',
  /** Secondary action tool (`surface-container-high` on the zip's tool buttons). */
  tool: 'var(--im-s3d)',
  toolHover: 'var(--im-elev2)',
  /** Text. */
  onSurface: 'var(--im-fgd)',
  onSurfaceVariant: 'var(--im-fg3)',
  outline: 'var(--im-mut2)',
  outlineVariant: 'var(--im-outl)',
  /** Accents. */
  primary: 'var(--im-prit)',
  primaryContainer: 'var(--im-pri)',
  onPrimaryContainer: 'var(--im-onpri)',
  inversePrimary: 'var(--im-pri4)',
  primaryFixedDim: 'var(--im-prit)',
  secondary: 'var(--im-cynt)',
  tertiary: 'var(--im-grnt)',
  error: 'var(--im-errt)',
} as const;

/** rgba() twins of the accents, for the glows and soft fills the design floats. */
export const ST_GLOW = {
  primary: 'var(--im-prita6)',
  primarySoft: 'var(--im-pria35)',
  primarySoftHover: 'var(--im-pria55)',
  primaryRing: 'var(--im-prita4)',
  tertiarySoft: 'var(--im-grnta15)',
  tertiaryGlow: 'var(--im-grnta25)',
  errorSoft: 'var(--im-errta12)',
} as const;

// ---------------------------------------------------------------------------
// TYPESCALE — the zip's `fontSize` map, verbatim
// ---------------------------------------------------------------------------

export const ST_TYPE = {
  /** `headline-xl` 2rem/2.75rem 700 — the page title. */
  headlineXl: 'text-[2rem] leading-[2.75rem] font-bold tracking-tight',
  /** `headline-lg` 1.5rem/2.25rem 700. */
  headlineLg: 'text-[1.5rem] leading-[2.25rem] font-bold',
  /** `headline-md` 1.125rem/1.75rem 600 — panel titles and the cell figures. */
  headlineMd: 'text-[1.125rem] leading-[1.75rem] font-semibold',
  /** `body-lg` 1rem/1.625rem 400. */
  bodyLg: 'text-[1rem] leading-[1.625rem]',
  /** `body-md` 0.875rem/1.5rem 400 — the subtitle under every title. */
  bodyMd: 'text-[0.875rem] leading-[1.5rem]',
  /** `body-sm` 0.75rem/1.25rem 400 — table cells and hints. */
  bodySm: 'text-[0.75rem] leading-[1.25rem]',
  /** `label-lg` 0.875rem/1.25rem 600 — button and control labels. */
  labelLg: 'text-[0.875rem] leading-[1.25rem] font-semibold',
  /** `label-md` 0.75rem/1rem 500 — field captions. */
  labelMd: 'text-[0.75rem] leading-[1rem] font-medium',
  /** `label-sm` 0.6875rem/0.875rem 500 — pills, table head, meta rows. */
  labelSm: 'text-[0.6875rem] leading-[0.875rem] font-medium',
  /** `kpi-display` 2.25rem/2.5rem 800 — the only oversized figure in the design. */
  kpi: 'text-[2.25rem] leading-[2.5rem] font-extrabold'
} as const;

/** The zip's single monospace intent (SKU codes, quantities in a table, time). */
export const ST_MONO = 'font-mono';

// ---------------------------------------------------------------------------
// SURFACES
// ---------------------------------------------------------------------------

/**
 * The screen's Level-0 canvas. `dark` is PART OF THE TOKEN, not decoration: this screen
 * hosts dialogs from `inventory-shared.tsx` that speak theme-relative utilities
 * (`bg-card`, `border-border`), and the design is a fixed dark surface.
 */
export const ST_SHELL =
  'relative w-full overflow-x-hidden bg-[var(--im-s1c)] px-4 py-6 text-[var(--im-fgd)] md:px-6 md:py-8';

/** A floating panel — the filter bar, the table card, a KPI card (Level 2). */
export const ST_PANEL = 'rounded-2xl bg-[var(--im-s3)] shadow-md';

/** The banner block that opens the screen (Level 2, with atmosphere). */
export const ST_BANNER = `${ST_PANEL} relative flex flex-col justify-between gap-2 overflow-hidden px-5 py-3.5 md:flex-row md:items-center`;

/** The table card: no padding of its own — its header, body and footer bracket it. */
export const ST_TABLE_CARD = `${ST_PANEL} flex flex-col overflow-hidden shadow-xl`;

/** Decorative blurred blob (the design floats one behind the banner). */
export const ST_GLOW_BLOB = 'pointer-events-none absolute h-36 w-36 rounded-full blur-2xl';

// ---------------------------------------------------------------------------
// CONTROLS
// ---------------------------------------------------------------------------

/** Field captions — the design labels every control, including the search box. */
export const ST_LABEL =
  'mb-1.5 ms-1 block text-[0.75rem] leading-[1rem] font-medium text-[var(--im-mut2)]';

/** Select / input shell: `surface-container`, focus ring, 44px tall. */
export const ST_FIELD =
  'h-11 w-full rounded-xl bg-[var(--im-s3d)] text-[var(--im-fgd)] text-[0.75rem] leading-[1.25rem] outline-none transition-all placeholder:text-[var(--im-mut2)] focus:bg-[var(--im-elev)] focus:shadow-[0_0_0_2px_var(--im-prita4)]';

/** The same field, as a `CoreSelect` trigger (the native control stays accessible). */
export const ST_SELECT_TRIGGER = `flex items-center justify-between gap-2 pe-10 ps-8 text-right ${ST_FIELD}`;

/** Icon button — row actions, table-header tools, chips. */
export const ST_ICON_BTN =
  'shrink-0 rounded-lg p-1.5 text-[var(--im-mut2)] transition-colors hover:bg-[var(--im-s3d)] hover:text-[var(--im-fgd)] focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--im-prita4)] disabled:cursor-not-allowed disabled:opacity-50';

/** Secondary action tool — «تازه‌سازی», «تعدیل موجودی», «خروج کالا». */
export const ST_TOOL_BTN =
  'group flex items-center gap-1 rounded-xl px-3 py-2.5 text-[0.875rem] leading-[1.25rem] font-semibold shadow-sm transition-all active:scale-95 focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--im-prita4)] disabled:cursor-not-allowed disabled:opacity-50';

/** The primary affordance — «+ ورود کالا» (the design's gradient fill). */
export const ST_PRIMARY_BTN =
  'flex items-center gap-1 rounded-xl bg-gradient-to-r from-[var(--im-pri)] to-[var(--im-pri4)] px-5 py-2.5 text-[0.875rem] leading-[1.25rem] font-semibold text-white shadow-[0_4px_16px_var(--im-pria35)] transition-all hover:shadow-[0_4px_22px_var(--im-pria55)] active:scale-95 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50';

/** The compact pagination pill (`قبلی` / `بعدی`). */
export const ST_PAGE_BTN =
  'rounded-lg bg-[var(--im-s3d)] px-2.5 py-1 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-fgd)] transition-colors hover:bg-[var(--im-elev)] disabled:cursor-not-allowed disabled:opacity-50';

// ---------------------------------------------------------------------------
// TABLE — the zip's `min-w-[1020px]` ledger grid
// ---------------------------------------------------------------------------

/**
 * THE RESPONSIVE CONTRACT OF THIS DESIGN, IN ONE TOKEN: the ledger keeps its nine columns
 * and scrolls INSIDE its own card (`min-w-[1020px]` + `overflow-x-auto`) instead of
 * collapsing into cards on a phone. That is what the zip does, and it is what keeps the
 * page itself free of horizontal overflow at 390px.
 */
export const ST_TABLE_SCROLL = 'w-full overflow-x-auto';
export const ST_TABLE = 'w-full min-w-[1020px] border-collapse text-right im-sticky-end im-sticky-s3';
/**
 * THE TRANSFER REGISTER'S GRID — six columns, so it needs less width than the nine-column
 * balance ledger above. Same reason for a minimum at all: the design keeps the table's columns
 * and scrolls the CARD sideways on a phone, which is what leaves the page itself — and the
 * harness's 390px assertion — free of horizontal overflow.
 */
export const ST_TRANSFER_TABLE = 'w-full min-w-[980px] border-collapse text-right im-sticky-end im-sticky-s3';
/**
 * THE LEDGER'S GRID — the widest of the module's tables: EIGHT columns (نوع گردش | کالا و مشخصات |
 * انبار / محل | مقدار | مقدار پایه | منبع گردش / سند | زمان ثبت | عملیات سند), two of which hold a
 * two-line cell. Same responsive contract as the two above: the columns stay and the CARD scrolls,
 * so the page itself never overflows at 390px.
 */
export const ST_LEDGER_TABLE = 'w-full min-w-[1180px] border-collapse text-right im-sticky-end im-sticky-s3';
export const ST_THEAD_ROW =
  'bg-[var(--im-s3d)] text-[0.6875rem] leading-[0.875rem] font-medium tracking-wide text-[var(--im-mut2)]';
/**
 * ALIGNMENT IS THE CELL'S, NEVER THE TOKEN'S: these two carry no `text-*` utility on purpose.
 * Two competing `text-align` classes on one element are resolved by Tailwind's stylesheet
 * order rather than by the order they were written, which is how a "centered" figure ends up
 * right-aligned in production and centered in review. Each cell names its own alignment.
 */
export const ST_TH = 'whitespace-nowrap px-3 py-3 font-medium';
export const ST_TBODY = 'text-[0.75rem] leading-[1.25rem]';
export const ST_TR = 'group transition-colors hover:bg-[var(--im-s3d)]';
export const ST_TD = 'px-3 py-4 align-middle text-[var(--im-fg3)]';

// ---------------------------------------------------------------------------
// PILLS AND CHIPS
// ---------------------------------------------------------------------------

export const ST_PILL_BASE =
  'inline-flex items-center rounded-full px-3 py-1 text-[0.6875rem] leading-[0.875rem] font-medium';

/** `var(--im-grnt)` at 15% — the "available" figure and the verified banner's badge. */
export const ST_PILL_AVAILABLE = `${ST_PILL_BASE} bg-[var(--im-grnta15)] font-bold text-[var(--im-grnt)] shadow-[0_0_10px_var(--im-grnta15)]`;
/** A neutral counter (`۷ ردیف`) on a control surface. */
export const ST_PILL_MUTED = `${ST_PILL_BASE} bg-[var(--im-s3d)] text-[var(--im-fg3)]`;
/** The live-data badge beside the title. */
export const ST_PILL_LIVE = `${ST_PILL_BASE} bg-[var(--im-elev)] px-2.5 py-0.5 text-[var(--im-prit)]`;

/** Preset/search chip in the filter panel. */
export const ST_CHIP =
  'rounded-full px-3 py-1 text-[0.6875rem] leading-[0.875rem] font-medium transition-all';
export const ST_CHIP_ON = `${ST_CHIP} bg-[var(--im-pri)] font-semibold text-[var(--im-onpri)]`;
export const ST_CHIP_OFF = `${ST_CHIP} bg-[var(--im-s3d)] text-[var(--im-fg3)] hover:bg-[var(--im-elev)] hover:text-[var(--im-fgd)]`;