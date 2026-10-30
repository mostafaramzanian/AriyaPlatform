'use client';

import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  CircleDollarSign,
  Download,
  GitBranch,
  Layers,
  Map as MapIcon,
  Maximize2,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Search,
  Users,
  X,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useDismissableOverlay } from '@/hooks/use-dismissable-overlay';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreEmpty, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import { Select, type SelectOption } from '@/components/ui/select';
import {
  fetchHrOrganizationTree,
  hrRecordStatusLabel,
  type HrOrganizationNode,
  type HrOrganizationUnit,
  type HrOrganizationUnitKind,
} from '@/lib/hr-api';
import { formatJalali } from '@/lib/jalali';
import { HrRecordStatusBadge } from './hr-ui';

/**
 * The full-canvas organization studio — `/admin/hr/organization/chart`.
 *
 * Same read contract as `/admin/hr/organization`: `hr.organization.read` gates the
 * whole surface, `hr.organization.manage` only unlocks the two action links. The
 * canvas is a VIEW on the same tree the list page draws — zooming, filtering and
 * collapsing never write; the only mutations still live on the manage-gated
 * routes behind the buttons at the bottom of the inspector.
 */

const ORGANIZATION_READ = 'hr.organization.read';
const ORGANIZATION_MANAGE = 'hr.organization.manage';

const UNIT_KIND_LABELS: Record<HrOrganizationUnitKind, string> = {
  OPERATIONAL: 'عملیاتی',
  STAFF: 'ستادی',
};

const faNum = (n: number) => n.toLocaleString('fa-IR');
const faPercent = (n: number) => `${Math.round(n * 100).toLocaleString('fa-IR')}٪`;

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 1.8;
const ZOOM_STEP = 0.15;

type StudioLayout = 'vertical' | 'horizontal' | 'matrix';

function flatten(nodes: readonly HrOrganizationNode[]): HrOrganizationUnit[] {
  const out: HrOrganizationUnit[] = [];
  for (const node of nodes) {
    const { children, ...unit } = node;
    out.push(unit);
    out.push(...flatten(children));
  }
  return out;
}

/** A unit's subtree count of units (children only, not the node itself). */
function descendants(node: HrOrganizationNode): number {
  return node.children.reduce((acc, child) => acc + 1 + descendants(child), 0);
}

function initials(name: string | null | undefined, fallback: string): string {
  const source = name?.trim() || fallback;
  const parts = source.split(/\s+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((p) => p[0])
    .join(' ');
}

// ---------------------------------------------------------------------------
// Node cards
// ---------------------------------------------------------------------------

/** Executive card used for roots and first-level units in the canvas layouts. */
function StudioNodeCard({
  node,
  isRoot,
  selected,
  dimmed,
  collapsed,
  onSelect,
  onToggleCollapse,
}: {
  node: HrOrganizationNode;
  isRoot?: boolean;
  selected: boolean;
  dimmed: boolean;
  collapsed?: boolean;
  onSelect: (node: HrOrganizationNode) => void;
  onToggleCollapse?: (id: string) => void;
}) {
  const Icon = isRoot ? Building2 : node.kind === 'STAFF' ? Users : GitBranch;
  return (
    <div className={`relative w-56 shrink-0 ${dimmed ? 'opacity-30' : ''}`}>
      <button
        type="button"
        data-testid={`studio-node-${node.code}`}
        onClick={() => onSelect(node)}
        className={`w-full rounded-2xl border p-3 text-right shadow-lg transition-all ${
          selected
            ? 'border-primary/70 bg-primary/15 shadow-primary/10'
            : 'border-border bg-card hover:border-primary/40'
        }`}
      >
        <span className="flex items-center justify-between text-[11px]">
          <span className="rounded-md bg-primary/15 px-1.5 py-0.5 font-medium text-primary" dir="ltr">
            {isRoot ? 'کد: ' : ''}
            {node.code}
          </span>
          <span className="flex items-center gap-1 text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {faNum(node.headcount ?? 0)} عضو
          </span>
        </span>
        <span className="mt-2.5 flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-xs font-bold text-primary">
            {Icon === Building2 ? (
              <Icon className="h-4 w-4" />
            ) : (
              initials(node.managerName, node.name)
            )}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-foreground">
              {node.managerName ?? node.name}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{node.name}</span>
          </span>
        </span>
        <span className="mt-2.5 flex items-center justify-between border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
          <span>
            {node.monthlyBudget
              ? `بودجه ماهانه: ${Number.parseInt(node.monthlyBudget, 10).toLocaleString('fa-IR')}`
              : node.location ?? ''}
          </span>
          <HrRecordStatusBadge status={node.status} />
        </span>
      </button>

      {node.children.length > 0 && onToggleCollapse && (
        <button
          type="button"
          aria-label={collapsed ? `بازکردن زیرمجموعه ${node.name}` : `جمع‌کردن زیرمجموعه ${node.name}`}
          data-testid={`studio-collapse-${node.code}`}
          onClick={() => onToggleCollapse(node.id)}
          className="absolute -bottom-3 start-1/2 z-10 flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground shadow hover:bg-primary hover:text-primary-foreground"
        >
          {collapsed ? <Plus className="h-3 w-3" /> : <Minus className="h-3 w-3" />}
        </button>
      )}
    </div>
  );
}

/** Compact leaf chip for depth ≥ 2, like the reference's small sub-branch cards. */
function StudioLeafChip({
  node,
  selected,
  dimmed,
  onSelect,
}: {
  node: HrOrganizationNode;
  isRoot?: boolean;
  selected: boolean;
  dimmed: boolean;
  collapsed?: boolean;
  onSelect: (node: HrOrganizationNode) => void;
  onToggleCollapse?: (id: string) => void;
}) {
  return (
    <button
      type="button"
      data-testid={`studio-node-${node.code}`}
      onClick={() => onSelect(node)}
      className={`w-40 rounded-xl border p-2 text-right transition-colors ${
        selected
          ? 'border-primary/70 bg-primary/15'
          : 'border-border bg-card hover:border-primary/40'
      } ${dimmed ? 'opacity-30' : ''}`}
    >
      <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
        <span className="truncate">{node.name}</span>
      </span>
      <span className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{faNum(node.headcount ?? 0)} نفر</span>
        <span>{node.status === 'ACTIVE' ? 'فعال' : 'غیرفعال'}</span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Layout renderers
// ---------------------------------------------------------------------------

interface RenderCtx {
  depth: number;
  selectedId: string | null;
  collapsedIds: ReadonlySet<string>;
  maxDepth: number;
  search: string;
  onSelect: (node: HrOrganizationNode) => void;
  onToggleCollapse: (id: string) => void;
}

function isDimmed(node: HrOrganizationNode, search: string): boolean {
  if (!search.trim()) return false;
  const q = search.trim();
  return !node.name.includes(q) && !node.code.toLowerCase().includes(q.toLowerCase());
}

/** Vertical layout: parent centered on top, children row underneath with connectors. */
function VerticalSubtree({ node, ctx }: { node: HrOrganizationNode; ctx: RenderCtx }) {
  const collapsed = ctx.collapsedIds.has(node.id);
  const hidden = ctx.maxDepth > 0 && ctx.depth >= ctx.maxDepth;
  if (hidden) return null;

  const kids = collapsed ? [] : node.children;
  const Card = ctx.depth >= 2 ? StudioLeafChip : StudioNodeCard;

  return (
    <div className="flex flex-col items-center">
      <Card
        node={node}
        isRoot={ctx.depth === 0}
        collapsed={collapsed}
        onToggleCollapse={ctx.onToggleCollapse}
        selected={ctx.selectedId === node.id}
        dimmed={isDimmed(node, ctx.search)}
        onSelect={ctx.onSelect}
      />
      {kids.length > 0 && (
        <>
          <span aria-hidden className="block h-6 w-px bg-border" />
          <div className="flex flex-wrap items-start justify-center gap-5">
            {kids.map((child) => (
              <div
                key={child.id}
                className="relative flex flex-col items-center pt-5 before:absolute before:top-0 before:start-1/2 before:h-5 before:w-px before:bg-border after:absolute after:top-0 after:h-px after:start-0 after:end-0 after:bg-border first:after:start-1/2 last:after:end-1/2 only:after:hidden"
              >
                <VerticalSubtree node={child} ctx={{ ...ctx, depth: ctx.depth + 1 }} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Horizontal layout: parent on the right (RTL start), children column to its left. */
function HorizontalSubtree({ node, ctx }: { node: HrOrganizationNode; ctx: RenderCtx }) {
  const collapsed = ctx.collapsedIds.has(node.id);
  const hidden = ctx.maxDepth > 0 && ctx.depth >= ctx.maxDepth;
  if (hidden) return null;

  const kids = collapsed ? [] : node.children;
  const Card = ctx.depth >= 2 ? StudioLeafChip : StudioNodeCard;

  return (
    <div className="flex items-center gap-0">
      <Card
        node={node}
        isRoot={ctx.depth === 0}
        collapsed={collapsed}
        onToggleCollapse={ctx.onToggleCollapse}
        selected={ctx.selectedId === node.id}
        dimmed={isDimmed(node, ctx.search)}
        onSelect={ctx.onSelect}
      />
      {kids.length > 0 && (
        <>
          <span aria-hidden className="block h-px w-6 shrink-0 bg-border" />
          <div className="flex flex-col justify-center gap-4">
            {kids.map((child) => (
              <div
                key={child.id}
                className="relative flex items-center ps-5 before:absolute before:start-0 before:top-1/2 before:h-px before:w-5 before:bg-border after:absolute after:start-0 after:top-0 after:bottom-0 after:w-px after:bg-border first:after:top-1/2 last:after:bottom-1/2 only:after:hidden"
              >
                <HorizontalSubtree node={child} ctx={{ ...ctx, depth: ctx.depth + 1 }} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The studio
// ---------------------------------------------------------------------------

export function HrOrganizationChartStudio() {
  const searchParams = useSearchParams();
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);

  const canRead = permissions.includes(ORGANIZATION_READ);
  const canManage = permissions.includes(ORGANIZATION_MANAGE);

  const [tree, setTree] = React.useState<{ roots: HrOrganizationNode[]; total: number } | null>(
    null,
  );
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<number | null>(null);

  const [layout, setLayout] = React.useState<StudioLayout>('vertical');
  const [zoom, setZoom] = React.useState(1);
  const [search, setSearch] = React.useState('');
  const [maxDepth, setMaxDepth] = React.useState(0); // 0 = همه سطوح
  const [selected, setSelected] = React.useState<HrOrganizationNode | null>(null);
  const [collapsedIds, setCollapsedIds] = React.useState<ReadonlySet<string>>(new Set());
  const [showMinimap, setShowMinimap] = React.useState(true);

  const canvasRef = React.useRef<HTMLDivElement | null>(null);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const inspectorRef = React.useRef<HTMLElement | null>(null);

  /*
   * THE PLATFORM DISMISSAL RULE for the inspector panel: Escape closes it (bound on
   * `document` by `useDismissableOverlay`, so it works wherever focus sits and only the
   * topmost popup reacts) and so does a click on any empty area of the canvas OUTSIDE the
   * panel. A click on a node still selects that node — the dismissal runs on `mousedown`,
   * the selection on the node's own click — so picking another unit never loses the
   * interaction the user was making.
   */
  useDismissableOverlay({ open: selected !== null, onDismiss: () => setSelected(null) });

  React.useEffect(() => {
    if (selected === null) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (inspectorRef.current?.contains(target)) return;
      setSelected(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [selected]);

  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let active = true;

    fetchHrOrganizationTree()
      .then((value) => {
        if (!active) return;
        setTree(value);
        // `?unit=CODE` seeds the inspector ONCE, from inside the fetch callback
        // (async — never a synchronous setState in the effect body).
        const code = searchParams.get('unit');
        if (code) {
          const find = (nodes: readonly HrOrganizationNode[]): HrOrganizationNode | null => {
            for (const n of nodes) {
              if (n.code === code) return n;
              const hit = find(n.children);
              if (hit) return hit;
            }
            return null;
          };
          const found = find(value.roots);
          if (found) setSelected(found);
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'دریافت چارت سازمانی با خطا مواجه شد.');
        setStatus(err instanceof CoreApiError ? err.status : null);
        setLoading(false);
      });

    return () => {
      active = false;
    };
    // The param seeds the selection once, inside the fetch resolution.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPermissionsLoading, canRead]);

  // Ctrl+K focuses the canvas search, like the reference's shortcut badge.
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const flatUnits = tree ? flatten(tree.roots) : [];
  const rootCount = tree?.roots.length ?? 0;
  const subCount = flatUnits.length - rootCount;
  const totalStaff = flatUnits.reduce((acc, u) => acc + (u.headcount ?? 0), 0);
  const totalPositions = flatUnits.reduce((acc, u) => acc + (u.positionsCount ?? 0), 0);
  const latestUpdate = flatUnits.reduce<string | null>(
    (acc, u) => (u.updatedAt > (acc ?? '') ? u.updatedAt : acc),
    null,
  );

  const clampZoom = (next: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
  const toggleCollapse = (id: string) =>
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const depthOptions: SelectOption[] = [
    { value: '0', label: 'عمق: همه سطوح سازمانی' },
    { value: '1', label: 'عمق: فقط سطح اول' },
    { value: '2', label: 'عمق: تا سطح دوم' },
    { value: '3', label: 'عمق: تا سطح سوم' },
  ];

  const exportTree = () => {
    if (!tree) return;
    const blob = new Blob([JSON.stringify(tree, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'organization-chart.json';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const toggleFullscreen = () => {
    const el = canvasRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  const ctx: RenderCtx = {
    depth: 0,
    selectedId: selected?.id ?? null,
    collapsedIds,
    maxDepth,
    search,
    onSelect: setSelected,
    onToggleCollapse: toggleCollapse,
  };

  if (isPermissionsLoading) return <CoreLoading lines={6} />;

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهده استودیوی چارت سازمانی به مجوز hr.organization.read نیاز دارید." />
    );
  }

  if (error && status === 403) {
    return <CoreForbidden message={error} />;
  }

  const childUnits = selected ? selected.children : [];
  const supervisorCadre = selected
    ? childUnits.filter((c) => c.managerName).slice(0, 4)
    : [];

  return (
    <div data-testid="hr-org-studio" className="space-y-4">
      {/* Floating glass top bar */}
      <div className="rounded-2xl border border-border bg-card/80 p-4 backdrop-blur">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          {/* Title + breadcrumb */}
          <div className="flex items-start gap-3">
            <Link
              href="/admin/hr/organization"
              data-testid="studio-back"
              aria-label="بازگشت به چارت سازمانی"
              className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowRight className="h-4 w-4" />
            </Link>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold text-foreground sm:text-xl">
                  استودیو نمای گسترده چارت سازمانی
                </h1>
                <span className="flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  نمای زنده تعاملی
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                نمای کامل ساختار سلسله‌مراتبی؛ زوم، فیلتر عمق و جستجوی زنده روی دادهٔ واقعی
              </p>
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                ref={searchRef}
                type="text"
                data-testid="studio-search"
                aria-label="جستجو در چارت"
                placeholder="جستجو: پست، نام، واحد…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-9 w-56 rounded-xl border border-border bg-background ps-9 pe-16 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
              />
              <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 rounded-md border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground" dir="ltr">
                Ctrl+K
              </span>
            </div>

            <div className="w-52">
              <Select
                id="studio-depth"
                name="studioDepth"
                aria-label="عمق نمایش"
                value={String(maxDepth)}
                options={depthOptions}
                onChange={(event) => setMaxDepth(Number(event.target.value))}
              />
            </div>

            {/* Layout pills */}
            <div
              className="inline-flex rounded-xl border border-border bg-muted/50 p-1"
              role="group"
              aria-label="حالت چیدمان"
            >
              {(
                [
                  ['vertical', 'درختی', Network],
                  ['horizontal', 'افقی', Layers],
                  ['matrix', 'ماتریسی', GitBranch],
                ] as const
              ).map(([mode, label, Icon]) => (
                <button
                  key={mode}
                  type="button"
                  data-testid={`studio-layout-${mode}`}
                  onClick={() => setLayout(mode)}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    layout === mode
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <Button
              type="button"
              data-testid="studio-export"
              onClick={exportTree}
              className="bg-muted text-foreground hover:bg-muted/80"
            >
              <Download className="h-4 w-4" />
              خروجی
            </Button>
            {canManage && (
              <Link href="/admin/hr/organization">
                <Button type="button" data-testid="studio-create-unit">
                  <Plus className="h-4 w-4" />
                  واحد جدید
                </Button>
              </Link>
            )}
          </div>
        </div>

        {/* Metric ribbon */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-sm">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" />
              دپارتمان‌های مادر: <strong className="text-foreground">{faNum(rootCount)} واحد</strong>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              زیرشاخه‌های تخصصی: <strong className="text-foreground">{faNum(subCount)} بخش</strong>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
              کل پرسنل شاغل: <strong className="text-foreground">{faNum(totalStaff)} نفر</strong>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              موقعیت‌های تعریف‌شده:{' '}
              <strong className="text-foreground" data-testid="studio-stat-positions">
                {faNum(totalPositions)} موقعیت
              </strong>
            </span>
          </div>
          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <span>
              آخرین به‌روزرسانی ساختار:{' '}
              {latestUpdate ? formatJalali(latestUpdate.slice(0, 10)) : '—'}
            </span>
            <button
              type="button"
              data-testid="studio-minimap-toggle"
              onClick={() => setShowMinimap((prev) => !prev)}
              className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 transition-colors hover:bg-muted hover:text-foreground"
            >
              <MapIcon className="h-3.5 w-3.5" />
              مینی‌مپ ناوبری
            </button>
          </div>
        </div>
      </div>

      {/* Canvas */}
      <div
        ref={canvasRef}
        className="relative min-h-[34rem] overflow-hidden rounded-2xl border border-border bg-background"
        style={{
          backgroundImage:
            'radial-gradient(circle, hsl(var(--border)) 1px, transparent 1px)',
          backgroundSize: '22px 22px',
        }}
        data-testid="studio-canvas"
      >
        {/* Zoom controls */}
        <div className="absolute start-4 top-4 z-20 flex flex-col items-center gap-1.5 rounded-xl border border-border bg-card/90 p-2 shadow backdrop-blur">
          <button
            type="button"
            aria-label="بزرگ‌نمایی"
            data-testid="studio-zoom-in"
            onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Plus className="h-4 w-4" />
          </button>
          <span
            data-testid="studio-zoom-level"
            className="min-w-11 text-center text-xs font-semibold text-foreground"
          >
            {faPercent(zoom)}
          </span>
          <button
            type="button"
            aria-label="کوچک‌نمایی"
            data-testid="studio-zoom-out"
            onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Minus className="h-4 w-4" />
          </button>
          <span className="my-0.5 h-px w-7 bg-border" />
          <button
            type="button"
            aria-label="تمام‌صفحه"
            data-testid="studio-fit"
            onClick={toggleFullscreen}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="بازنشانی نمای"
            data-testid="studio-zoom-reset"
            onClick={() => {
              setZoom(1);
              setCollapsedIds(new Set());
            }}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>

        {/* Legend overlay */}
        <div className="absolute end-4 top-4 z-20 flex flex-col gap-1.5 rounded-xl border border-border bg-card/90 px-3 py-2 text-[11px] text-muted-foreground shadow backdrop-blur">
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-primary" />
            ستاد اجرایی و مدیران ارشد
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            واحدهای عملیاتی
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
            واحدهای ستادی
          </span>
        </div>

        {/* Zoomable surface */}
        <div
          className="h-full min-h-[34rem] w-full overflow-auto p-10"
          data-testid="studio-viewport-wrap"
        >
          <div
            data-testid="studio-viewport"
            className="flex min-w-max flex-col items-center gap-8 transition-transform duration-150"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
          >
            {isLoading ? (
              <CoreLoading lines={6} />
            ) : !tree || tree.roots.length === 0 ? (
              <CoreEmpty message="هنوز واحد سازمانی ثبت نشده است." />
            ) : layout === 'matrix' ? (
              <div
                data-testid="studio-matrix"
                className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"
              >
                {flatUnits.map((u) => (
                  <StudioNodeCard
                    key={u.id}
                    node={{ ...u, children: [] }}
                    isRoot={!u.parentId}
                    selected={ctx.selectedId === u.id}
                    dimmed={isDimmed(u as HrOrganizationNode, search)}
                    collapsed={false}
                    onSelect={(n) => setSelected(n)}
                    onToggleCollapse={toggleCollapse}
                  />
                ))}
              </div>
            ) : layout === 'horizontal' ? (
              <div className="flex flex-col gap-6" data-testid="studio-horizontal">
                {tree.roots.map((root) => (
                  <HorizontalSubtree key={root.id} node={root} ctx={ctx} />
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-start justify-center gap-8" data-testid="studio-tree">
                {tree.roots.map((root) => (
                  <VerticalSubtree key={root.id} node={root} ctx={ctx} />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Inspector drawer — overlays the canvas inline-end edge */}
        {selected && (
          <aside
            data-testid="studio-inspector"
            ref={inspectorRef}
            className="absolute end-4 top-16 z-30 flex max-h-[calc(100%-6rem)] w-[22rem] flex-col overflow-y-auto rounded-2xl border border-border bg-card/95 p-4 shadow-2xl backdrop-blur"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <GitBranch className="h-4 w-4 text-primary" />
                مشخصات واحد منتخب
              </h2>
              <button
                type="button"
                aria-label="بستن پنل"
                data-testid="studio-inspector-close"
                onClick={() => setSelected(null)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-border bg-muted/30 p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="rounded-full bg-primary/15 px-2 py-0.5 font-medium text-primary">
                  واحد {UNIT_KIND_LABELS[selected.kind ?? 'OPERATIONAL']}
                </span>
                <span className="text-muted-foreground">
                  وضعیت: {hrRecordStatusLabel(selected.status)}
                </span>
              </div>
              <h3 className="mt-2 text-base font-bold text-foreground">{selected.name}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                مسئول ارشد: {selected.managerName ?? '—'}
              </p>
              {selected.responsibility && (
                <p className="mt-2 text-xs leading-6 text-muted-foreground">
                  {selected.responsibility}
                </p>
              )}
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border border-border bg-muted/30 py-2">
                <p className="text-[11px] text-muted-foreground">پرسنل فعال</p>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {faNum(selected.headcount ?? 0)}
                </p>
              </div>
              <div className="rounded-xl border border-border bg-muted/30 py-2">
                <p className="text-[11px] text-muted-foreground">موقعیت‌ها</p>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {faNum(selected.positionsCount ?? 0)}
                </p>
              </div>
              <div className="rounded-xl border border-border bg-muted/30 py-2">
                <p className="text-[11px] text-muted-foreground">زیرواحدها</p>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {faNum(descendants(selected))}
                </p>
              </div>
            </div>

            {/* Supervisory cadre: the managers of the direct children. */}
            {supervisorCadre.length > 0 && (
              <div className="mt-3 rounded-xl border border-border bg-muted/30 p-3">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">کادر سرپرستی و کلیدی</span>
                  <span className="text-primary">{faNum(supervisorCadre.length)} نفر</span>
                </div>
                <ul className="space-y-2">
                  {supervisorCadre.map((child) => (
                    <li key={child.id} className="flex items-center gap-2.5">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-[10px] font-bold text-primary">
                        {initials(child.managerName, child.name)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-foreground">
                          {child.managerName}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {child.name}
                        </span>
                      </span>
                      <button
                        type="button"
                        aria-label={`نمایش ${child.name}`}
                        onClick={() => setSelected(child)}
                        className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-primary"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {selected.monthlyBudget && (
              <div className="mt-3 rounded-xl border border-border bg-muted/30 p-3">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <CircleDollarSign className="h-3.5 w-3.5" />
                    سقف بودجه ماهانه
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
                  <div className="h-full w-full rounded-full bg-emerald-500/80" />
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground" dir="ltr">
                  {Number.parseInt(selected.monthlyBudget, 10).toLocaleString('fa-IR')} تومان
                </p>
              </div>
            )}

            <div className="mt-4 space-y-2 border-t border-border pt-3">
              {canManage && (
                <Link href="/admin/hr/organization" className="block">
                  <Button type="button" className="w-full" data-testid="studio-edit-structure">
                    ویرایش ساختار و پست‌های این واحد
                  </Button>
                </Link>
              )}
              <div className="flex gap-2">
                <Link href="/admin/hr/positions" className="flex-1">
                  <Button
                    type="button"
                    className="w-full bg-muted text-foreground hover:bg-muted/80"
                  >
                    <Plus className="h-4 w-4" />
                    ایجاد ردیف شغلی
                  </Button>
                </Link>
                <Button
                  type="button"
                  data-testid="studio-print"
                  onClick={() => window.print()}
                  className="flex-1 bg-muted text-foreground hover:bg-muted/80"
                >
                  حکم سازمانی
                </Button>
              </div>
            </div>
          </aside>
        )}

        {/* Minimap widget */}
        {showMinimap && (
          <div
            data-testid="studio-minimap"
            className="absolute bottom-4 start-4 z-20 w-44 rounded-xl border border-border bg-card/90 p-3 shadow backdrop-blur"
          >
            <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <MapIcon className="h-3 w-3" />
                نقشه هدایت‌گر نمای
              </span>
              <button
                type="button"
                aria-label="بستن مینی‌مپ"
                onClick={() => setShowMinimap(false)}
                className="rounded p-0.5 hover:bg-muted hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            <div className="flex h-20 flex-col items-center justify-center gap-1.5 rounded-lg border border-border bg-background/60 p-2">
              <span className="h-2 w-10 rounded-sm bg-primary/70" />
              <span className="flex gap-1">
                {tree?.roots
                  .flatMap((r) => r.children.slice(0, 4))
                  .slice(0, 4)
                  .map((c) => (
                    <span key={c.id} className="h-2 w-6 rounded-sm bg-primary/40" />
                  ))}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground">
              <span>موقعیت جاری: مرکز</span>
              <span>بزرگ‌نمایی: {faPercent(zoom)}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
