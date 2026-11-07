'use client';

import * as React from 'react';
import Link from 'next/link';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, type SelectOption } from '@/components/ui/select';
import {
  HR_DEFAULT_PAGE_SIZE,
  createHrUnit,
  fetchHrOrganizationSummary,
  fetchHrOrganizationTree,
  fetchHrUnits,
  hrRecordStatusLabel,
  setHrUnitStatus,
  updateHrUnit,
  type HrOrganizationNode,
  type HrOrganizationSummary,
  type HrOrganizationTree,
  type HrOrganizationUnit,
  type HrOrganizationUnitKind,
  type HrRecordStatus,
} from '@/lib/hr-api';
import {
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Expand,
  ExternalLink,
  Filter,
  FoldVertical,
  GitBranch,
  Hand,
  Info,
  LayoutGrid,
  Map,
  MapPin,
  Minus,
  Network,
  Pencil,
  Plus,
  Search,
  UnfoldVertical,
  Users,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { HrCard, HrNotice, HrRecordStatusBadge } from './hr-ui';


/**
 * Phase 51-HR-2: the organization chart — `/home/hr/organization`.
 *
 * ONE READ PERMISSION, ONE WRITE PERMISSION, EXACTLY AS THE CONTROLLER DECLARES THEM:
 * `hr.organization.read` gates the tree (`GET /hr/organization`), the summary and the paged
 * unit list (`GET /hr/organization/units`); `hr.organization.manage` gates create, re-parent,
 * rename and the (de)activation route. Hiding a control is presentation only — the backend
 * refuses every write without the manage grant regardless of what this screen renders.
 *
 * BOTH READS ARE USED BECAUSE THEY ANSWER DIFFERENT QUESTIONS. The TREE is what the chart
 * draws and it is bounded (the server refuses to assemble an unbounded hierarchy); the PAGED
 * LIST is what the search box and the status filter query. Filtering a tree client-side would
 * show a child whose parent was filtered out — a hierarchy with a hole in it — so the search
 * and the status filter drive the LIST, and the tree stays the unfiltered chart.
 *
 * A UNIT IS RETIRED, NEVER DELETED. There is no delete route in the API and none here: an
 * employment interval still points at the unit it was held in, so «غیر‌فعال» is the end of the
 * lifecycle and the row stays addressable.
 */

const ORGANIZATION_READ = 'hr.organization.read';
const ORGANIZATION_MANAGE = 'hr.organization.manage';

const SEARCH_DEBOUNCE_MS = 350;

/** The fields this screen edits. `code` is deliberately not editable after create. */
interface UnitForm {
  code: string;
  name: string;
  parentId: string;
  kind: HrOrganizationUnitKind | '';
  managerName: string;
  location: string;
  monthlyBudget: string;
  responsibility: string;
}

const EMPTY_UNIT_FORM: UnitForm = {
  code: '',
  name: '',
  parentId: '',
  kind: '',
  managerName: '',
  location: '',
  monthlyBudget: '',
  responsibility: '',
};

/** عملیاتی / ستادی labels for the kind select and the chart legend. */
const UNIT_KIND_LABELS: Record<HrOrganizationUnitKind, string> = {
  OPERATIONAL: 'عملیاتی',
  STAFF: 'ستادی',
};

const faNum = (n: number) => n.toLocaleString('fa-IR');

/** «۱۲ نفر»-style headcount caption; an unset count shows a dash, never a fake zero claim. */
function headcountLabel(unit: HrOrganizationUnit): string {
  return unit.headcount !== undefined ? `${faNum(unit.headcount)} پرسنل` : '—';
}

/** Whole-toman budget as «۱٬۴۰۰٬۰۰۰٬۰۰۰ تومان», or «—» when no ceiling is recorded. */
function budgetLabel(unit: HrOrganizationUnit): string {
  if (!unit.monthlyBudget) return '—';
  const value = Number.parseInt(unit.monthlyBudget, 10);
  return Number.isFinite(value) ? `${value.toLocaleString('fa-IR')} تومان` : '—';
}

/** The list filters. Both are omitted from the query when blank, never sent empty. */
interface Filters {
  search: string;
  status: HrRecordStatus | '';
}

const EMPTY_FILTERS: Filters = { search: '', status: '' };

/** A blank select value is "no parent" — a ROOT unit, which is absence, not a null field. */
function orUndefined(value: string): string | undefined {
  return value.length > 0 ? value : undefined;
}

/**
 * Accent palette per legend: دفتر مرکزی → primary, واحد‌های فنی (kind OPERATIONAL)
 * → secondary blue, واحد‌های ستادی و عملیاتی (kind STAFF) → emerald.
 */
type NodeAccent = 'primary' | 'secondary' | 'tertiary';

function nodeAccent(node: HrOrganizationNode, isRoot: boolean): NodeAccent {
  if (isRoot) return 'primary';
  if (node.kind === 'OPERATIONAL') return 'secondary';
  if (node.kind === 'STAFF') return 'tertiary';
  return 'primary';
}

const ACCENT: Record<
  NodeAccent,
  { icon: string; text: string; dot: string; hover: string; soft: string }
> = {
  primary: {
    icon: 'bg-primary/20 text-primary',
    text: 'text-primary',
    dot: 'bg-primary',
    hover: 'hover:border-primary/50',
    soft: 'bg-primary/10',
  },
  secondary: {
    icon: 'bg-blue-500/20 text-blue-400',
    text: 'text-blue-400',
    dot: 'bg-blue-500',
    hover: 'hover:border-blue-500/50',
    soft: 'bg-blue-500/10',
  },
  tertiary: {
    icon: 'bg-emerald-500/20 text-emerald-400',
    text: 'text-emerald-400',
    dot: 'bg-emerald-500',
    hover: 'hover:border-emerald-500/50',
    soft: 'bg-emerald-500/10',
  },
};

/** The node glyph as a ready element — building for roots, users for ستادی, branch else. */
function unitIconEl(node: HrOrganizationNode, isRoot: boolean, className: string) {
  if (isRoot) return <Building2 className={className} />;
  if (node.kind === 'STAFF') return <Users className={className} />;
  return <GitBranch className={className} />;
}

/** Whether the in-chart quick search dims this node (null set = search is empty). */
function dimmedBy(matchIds: ReadonlySet<string> | null, id: string): string {
  if (matchIds === null) return '';
  return matchIds.has(id) ? 'ring-1 ring-primary/60' : 'opacity-40';
}

/** Root-tier card (depth 0): wide horizontal card with status pill + headcount chip. */
function RootNodeCard({
  node,
  selectedId,
  onSelect,
  matchIds,
}: {
  node: HrOrganizationNode;
  selectedId: string | null;
  onSelect: (unit: HrOrganizationUnit) => void;
  matchIds: ReadonlySet<string> | null;
}) {
  const selected = selectedId === node.id;
  const accent = ACCENT.primary;
  return (
    <button
      type="button"
      data-testid={`hr-org-select-${node.code}`}
      onClick={() => onSelect(node)}
      className={`flex w-80 items-center justify-between gap-4 rounded-xl p-3 text-right shadow-md transition-all ${
        selected ? 'bg-muted ring-2 ring-primary/50' : 'bg-card hover:bg-muted/70'
      } ${dimmedBy(matchIds, node.id)}`}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${accent.icon}`}>
          {unitIconEl(node, true, 'h-5 w-5')}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground">{node.name}</span>
            <span
              className={`rounded bg-muted px-1.5 py-0.5 text-[10.5px] font-bold ${accent.text}`}
              dir="ltr"
            >
              {node.code}
            </span>
          </span>
          <span className="mt-0.5 flex items-center gap-1 text-[11.5px] text-muted-foreground">
            <Users className="h-3 w-3" />
            <span className="truncate">{node.managerName ?? 'بدون سرپرست'}</span>
          </span>
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <HrRecordStatusBadge status={node.status} />
        <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${accent.icon}`}>
          {headcountLabel(node)}
        </span>
      </span>
    </button>
  );
}

/** Tier-2 card (depth 1): icon + code chip + status dot, name, manager|headcount footer. */
function BranchNodeCard({
  node,
  selectedId,
  onSelect,
  matchIds,
}: {
  node: HrOrganizationNode;
  selectedId: string | null;
  onSelect: (unit: HrOrganizationUnit) => void;
  matchIds: ReadonlySet<string> | null;
}) {
  const selected = selectedId === node.id;
  const accent = ACCENT[nodeAccent(node, false)];
  return (
    <button
      type="button"
      data-testid={`hr-org-select-${node.code}`}
      onClick={() => onSelect(node)}
      className={`w-full rounded-xl border p-3 text-right shadow-sm transition-all ${
        selected
          ? 'border-primary/60 bg-primary/10 ring-1 ring-primary/50'
          : `border-border/60 bg-muted/30 hover:bg-muted/60 ${accent.hover}`
      } ${dimmedBy(matchIds, node.id)}`}
    >
      <span className="mb-1.5 flex items-center justify-between">
        <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${accent.icon}`}>
          {unitIconEl(node, false, 'h-4 w-4')}
        </span>
        <span className="flex items-center gap-1.5">
          <span
            className={`rounded bg-muted px-1.5 py-0.5 text-[10.5px] font-bold ${accent.text}`}
            dir="ltr"
          >
            {node.code}
          </span>
          <span
            className={`h-2 w-2 rounded-full ${node.status === 'ACTIVE' ? accent.dot : 'bg-muted-foreground/40'}`}
          />
        </span>
      </span>
      <span className="block truncate text-sm font-semibold text-foreground">{node.name}</span>
      <span className="mt-2 flex items-center justify-between border-t border-border/40 pt-1.5 text-[11.5px] text-muted-foreground">
        <span className="truncate">{node.managerName ?? '—'}</span>
        <span className={`rounded bg-muted px-1.5 py-0.5 font-semibold ${accent.text}`}>
          {headcountLabel(node)}
        </span>
      </span>
    </button>
  );
}

/** Tier-3+ leaf pill: name on top, «N نفر • CODE» caption below. */
function LeafNodeCard({
  node,
  selectedId,
  onSelect,
  matchIds,
}: {
  node: HrOrganizationNode;
  selectedId: string | null;
  onSelect: (unit: HrOrganizationUnit) => void;
  matchIds: ReadonlySet<string> | null;
}) {
  const selected = selectedId === node.id;
  const accent = ACCENT[nodeAccent(node, false)];
  return (
    <button
      type="button"
      data-testid={`hr-org-select-${node.code}`}
      onClick={() => onSelect(node)}
      className={`flex w-full flex-col rounded-lg border p-2 text-right transition-colors ${
        selected
          ? 'border-primary/60 bg-primary/10'
          : `border-border/50 bg-muted/20 ${accent.hover}`
      } ${dimmedBy(matchIds, node.id)}`}
    >
      <span className="truncate text-[11.5px] font-semibold text-foreground">{node.name}</span>
      <span className="mt-0.5 flex items-center gap-1 text-[10.5px] text-muted-foreground">
        <span>{headcountLabel(node)}</span>
        <span aria-hidden>•</span>
        <span dir="ltr">{node.code}</span>
      </span>
    </button>
  );
}

/** The «N دپارتمان تابعه» collapse/expand badge pinned under a node card. */
function CollapseBadge({
  node,
  collapsed,
  onToggle,
}: {
  node: HrOrganizationNode;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={`hr-org-collapse-${node.code}`}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className="z-10 -mt-2.5 inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[10.5px] font-medium text-primary shadow-sm transition-colors hover:bg-muted"
    >
      {collapsed ? <Plus className="h-3 w-3" /> : <Minus className="h-3 w-3" />}
      {faNum(node.children.length)} دپارتمان تابعه
    </button>
  );
}

/**
 * One chart node rendered recursively as a centered column.
 *
 * Depth drives the card anatomy exactly like the reference: depth 0 is the wide
 * root card, depth 1 the branch card, and depth ≥2 the compact pill. The
 * connectors are pure CSS — a vertical stub drops from every child into the
 * sibling bus (`after`, clipped to half-width on the first/last child, hidden
 * for an only child), and a second stub joins the bus to the parent.
 * `data-depth` is the contract the spec asserts NESTING on.
 */
function TreeNode({
  node,
  depth,
  depthLimit,
  collapsedIds,
  selectedId,
  onSelect,
  onToggleCollapse,
  matchIds,
}: {
  node: HrOrganizationNode;
  depth: number;
  depthLimit: number;
  collapsedIds: ReadonlySet<string>;
  selectedId: string | null;
  onSelect: (unit: HrOrganizationUnit) => void;
  onToggleCollapse: (id: string) => void;
  matchIds: ReadonlySet<string> | null;
}) {
  const collapsed = collapsedIds.has(node.id);
  const showChildren = node.children.length > 0 && !collapsed && depth + 1 < depthLimit;
  const Card = depth === 0 ? RootNodeCard : depth === 1 ? BranchNodeCard : LeafNodeCard;

  return (
    <div
      data-testid={`hr-org-node-${node.code}`}
      data-depth={depth}
      className="flex flex-col items-center"
    >
      <Card node={node} selectedId={selectedId} onSelect={onSelect} matchIds={matchIds} />
      {node.children.length > 0 && depth + 1 < depthLimit && (
        <CollapseBadge
          node={node}
          collapsed={collapsed}
          onToggle={() => onToggleCollapse(node.id)}
        />
      )}
      {showChildren && (
        <>
          {/* Vertical stem from this node down to the children bus. */}
          <span aria-hidden className="block h-5 w-px bg-border" />
          {/* No wrap: the canvas scrolls horizontally, tiers stay one visual row. */}
          <ul className="flex flex-nowrap items-start justify-center gap-4">
            {node.children.map((child) => (
              <li
                key={child.id}
                className={`relative flex flex-col items-center pt-4 ${depth + 1 === 1 ? 'w-52' : 'w-40'} before:absolute before:top-0 before:start-1/2 before:h-4 before:w-px before:bg-border after:absolute after:top-0 after:h-px after:start-0 after:end-0 after:bg-border first:after:start-1/2 last:after:end-1/2 only:after:hidden`}
              >
                <TreeNode
                  node={child}
                  depth={depth + 1}
                  depthLimit={depthLimit}
                  collapsedIds={collapsedIds}
                  selectedId={selectedId}
                  onSelect={onSelect}
                  onToggleCollapse={onToggleCollapse}
                  matchIds={matchIds}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Flattens the tree so a parent picker offers every unit without a second request. */
function flattenTree(nodes: readonly HrOrganizationNode[]): HrOrganizationUnit[] {
  const out: HrOrganizationUnit[] = [];
  for (const node of nodes) {
    const { children, ...unit } = node;
    out.push(unit);
    out.push(...flattenTree(children));
  }
  return out;
}

/**
 * The create/edit form.
 *
 * `code` IS EDITABLE ONLY ON CREATE, and that is the API's rule, not a UI preference:
 * `UpdateOrganizationUnitDto` accepts `name` and `parentId` and nothing else, so an update
 * payload carrying `code` would be rejected by the global `forbidNonWhitelisted` pipe. A form
 * that offered the field would promise an edit the contract refuses, which is why the input
 * is rendered only for `create` and its value is never sent on save.
 */
function UnitFormPanel({
  mode,
  unit,
  presetParentId = '',
  parentOptions,
  isSaving,
  error,
  onCancel,
  onSubmit,
}: {
  mode: 'create' | 'edit';
  /** The unit being edited; absent while creating. */
  unit: HrOrganizationUnit | null;
  /** Pre-selected parent for «افزودن زیرواحد»; blank means the root. */
  presetParentId?: string;
  parentOptions: SelectOption[];
  isSaving: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (form: UnitForm) => void;
}) {
  const [form, setForm] = React.useState<UnitForm>(() =>
    mode === 'edit' && unit
      ? {
          code: unit.code,
          name: unit.name,
          parentId: unit.parentId ?? '',
          kind: unit.kind ?? '',
          managerName: unit.managerName ?? '',
          location: unit.location ?? '',
          monthlyBudget: unit.monthlyBudget ?? '',
          responsibility: unit.responsibility ?? '',
        }
      : { ...EMPTY_UNIT_FORM, parentId: presetParentId },
  );
  const [localError, setLocalError] = React.useState<string | null>(null);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setLocalError(null);

    if (form.name.trim().length === 0) {
      setLocalError('نام واحد را وارد کنید.');
      return;
    }

    if (mode === 'create' && form.code.trim().length === 0) {
      setLocalError('کد واحد را وارد کنید.');
      return;
    }

    onSubmit(form);
  };

  return (
    <div className="mb-6">
      <HrCard
        title={mode === 'create' ? 'واحد سازمانی جدید' : `ویرایش واحد ${unit?.code ?? ''}`}
        testId={mode === 'create' ? 'hr-unit-create-panel' : 'hr-unit-edit-panel'}
      >
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          {mode === 'create' && (
            <Input
              id="hr-unit-code"
              name="code"
              label="کد واحد"
              placeholder="بزرگ‌حروف، رقم، . _ / -"
              value={form.code}
              onChange={(event) => setForm((prev) => ({ ...prev, code: event.target.value }))}
              required
            />
          )}

          <Input
            id="hr-unit-name"
            name="name"
            label="نام واحد"
            value={form.name}
            onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
            required
          />

          <Select
            id="hr-unit-parent"
            name="parentId"
            label="واحد بالادستی"
            value={form.parentId}
            options={parentOptions}
            onChange={(event) => setForm((prev) => ({ ...prev, parentId: event.target.value }))}
          />

          <Select
            id="hr-unit-kind"
            name="kind"
            label="نوع واحد"
            value={form.kind}
            options={[
              { value: '', label: 'بدون نوع' },
              { value: 'OPERATIONAL', label: UNIT_KIND_LABELS.OPERATIONAL },
              { value: 'STAFF', label: UNIT_KIND_LABELS.STAFF },
            ]}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, kind: event.target.value as UnitForm['kind'] }))
            }
          />

          <Input
            id="hr-unit-manager"
            name="managerName"
            label="سرپرست دپارتمان"
            placeholder="مثلاً: دکتر سهراب کیانی"
            value={form.managerName}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, managerName: event.target.value }))
            }
          />

          <Input
            id="hr-unit-location"
            name="location"
            label="موقعیت فیزیکی"
            placeholder="مثلاً: برج نگین، طبقه ۸"
            value={form.location}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, location: event.target.value }))
            }
          />

          <Input
            id="hr-unit-budget"
            name="monthlyBudget"
            label="سقف بودجه ماهانه (تومان)"
            placeholder="مثلاً: 1400000000"
            inputMode="numeric"
            dir="ltr"
            value={form.monthlyBudget}
            onChange={(event) =>
              setForm((prev) => ({
                ...prev,
                monthlyBudget: event.target.value.replace(/[^0-9]/g, ''),
              }))
            }
          />

          <div className="sm:col-span-2">
            <Input
              id="hr-unit-responsibility"
              name="responsibility"
              label="مسئولیت اصلی"
              placeholder="یک خط: نقش این واحد در سازمان"
              value={form.responsibility}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, responsibility: event.target.value }))
              }
            />
          </div>

          <p className="text-xs text-muted-foreground sm:col-span-2">
            {mode === 'create'
              ? 'خالی گذاشتن «واحد بالادستی» یعنی این واحد در ریشه چارت قرار می‌گیرد.'
              : 'جابه‌جایی زیر یک واحد جدید، وابستگی حلقه‌ای ایجاد نمی‌کند؛ سرور چنین درخواستی را رد می‌کند.'}
          </p>

          {(localError ?? error) && <HrNotice tone="error" message={localError ?? error ?? ''} />}

          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button
              type="submit"
              disabled={isSaving}
              data-testid={mode === 'create' ? 'hr-unit-create-submit' : 'hr-unit-edit-submit'}
            >
              {isSaving ? 'در حال ذخیره...' : 'ذخیره'}
            </Button>
            <Button
              type="button"
              onClick={onCancel}
              disabled={isSaving}
              className="bg-muted text-foreground hover:bg-muted/80"
            >
              انصراف
            </Button>
          </div>
        </form>
      </HrCard>
    </div>
  );
}

/**
 * The organization chart.
 *
 * THE CHART AND THE TABLE ARE TWO READS ON PURPOSE. `GET /hr/organization` returns the whole
 * tenant hierarchy nested and bounded — that is what a chart needs — while
 * `GET /hr/organization/units` is the paged, filterable read a table needs. Filtering the
 * tree client-side would leave a node whose parent had been filtered out, i.e. a hierarchy
 * with a hole in it; so the search box and the status filter drive the LIST and the chart
 * stays the unfiltered whole.
 *
 * A WRITE REFRESHES BOTH. `reload()` bumps one token that both effects depend on, so a
 * renamed unit cannot stay stale in the chart while the table shows the new name.
 */
export function HrOrganizationView() {
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);

  const canRead = permissions.includes(ORGANIZATION_READ);
  const canManage = permissions.includes(ORGANIZATION_MANAGE);

  const [tree, setTree] = React.useState<HrOrganizationTree | null>(null);
  /**
   * `tree === null` means "nothing to draw", which is true BOTH before the first answer and
   * after a failed one. Without this flag a failed chart read would spin forever, so the
   * card would claim to be loading while the screen below already reported the failure.
   */
  const [isTreeLoading, setTreeLoading] = React.useState(true);
  const [items, setItems] = React.useState<HrOrganizationUnit[]>([]);
  const [total, setTotal] = React.useState(0);
  const [selected, setSelected] = React.useState<HrOrganizationUnit | null>(null);

  const [query, setQuery] = React.useState<{ filters: Filters; page: number }>({
    filters: EMPTY_FILTERS,
    page: 1,
  });
  const [searchInput, setSearchInput] = React.useState('');

  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<number | null>(null);
  // Re-arms loading/cleared/error-status in the list retry and the mutation
  // handlers (same commit as the token bump), and arms the tree read too —
  // so neither effect needs an in-effect setter reset. First mount is covered
  // by both initial loading flags (`isLoading`, `isTreeLoading`).
  const { token: reloadToken, reload: reloadList } = useReloadToken(setLoading, setError);

  const [panel, setPanel] = React.useState<'create' | 'edit' | null>(null);
  /** Pre-selected parent when «افزودن زیرواحد» opens the create form. */
  const [createParentId, setCreateParentId] = React.useState('');
  /** The chart canvas mode: the hierarchy graph (نمای درختی) or a card grid (نمای کارتی). */
  const [viewMode, setViewMode] = React.useState<'tree' | 'cards'>('tree');
  /** Collapsed node ids — «N دپارتمان تابعه» badges and جمع‌کردن همه drive this. */
  const [collapsedIds, setCollapsedIds] = React.useState<ReadonlySet<string>>(new Set());
  /** Rendered depth: «سطح ۱-۲» shows root+branches, «سطح ۱-۳» adds the pill tier. */
  const [depthLimit, setDepthLimit] = React.useState<2 | 3>(3);
  /** Canvas zoom percent; the wrapper scrolls when the scaled content overflows. */
  const [chartZoom, setChartZoom] = React.useState(100);
  /** In-canvas quick search — highlights matches and dims the rest, never prunes. */
  const [chartSearch, setChartSearch] = React.useState('');
  const canvasOuterRef = React.useRef<HTMLDivElement | null>(null);
  const canvasInnerRef = React.useRef<HTMLDivElement | null>(null);
  const [summary, setSummary] = React.useState<HrOrganizationSummary | null>(null);
  const [isSaving, setSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [rowError, setRowError] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const reload = React.useCallback(() => {
    reloadList();
    setStatus(null);
    // The chart re-arms alongside the list: its effect has no other trigger.
    setTreeLoading(true);
  }, [reloadList]);

  // A query change is a NEW read: re-arm the list in the same commit the
  // change commits. The comparison is field-wise — `applyFilter` and the
  // debounce path mint fresh objects even for no-op changes, and arming
  // without a following fetch would strand the spinner. The fields mirror the
  // list effect's dependency list, and both effects early-return on unsettled
  // permissions without touching state, so no arm is needed for the gate
  // transition. The debounce path changes `query` from a timer, so no event
  // handler can arm it there.
  const [prevQuery, setPrevQuery] = React.useState(query);
  const queryInputsChanged =
    prevQuery.page !== query.page ||
    prevQuery.filters.search !== query.filters.search ||
    prevQuery.filters.status !== query.filters.status;
  if (queryInputsChanged) {
    setPrevQuery(query);
    setLoading(true);
    setError(null);
    setStatus(null);
  }

  /** A filter change is a NEW query, never a new page of the old one. */
  const applyFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    // A no-op write would still mint a fresh `query` identity without changing
    // any field; only a real change arms — the render adjustment above covers
    // any incidental page reset it carries (page → 1) as well.
    if (query.filters[key] !== value) {
      setLoading(true);
      setError(null);
      setStatus(null);
    }
    setQuery((prev) => ({ filters: { ...prev.filters, [key]: value }, page: 1 }));
  };

  // Typing does not fire a request per keystroke.
  React.useEffect(() => {
    const handle = setTimeout(() => {
      setQuery((prev) =>
        prev.filters.search === searchInput
          ? prev
          : { filters: { ...prev.filters, search: searchInput }, page: 1 },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [searchInput]);

  // The chart. Deliberately NOT keyed on the filters — see the component doc.
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let active = true;

    fetchHrOrganizationTree()
      .then((result) => {
        if (!active) return;
        setTree(result);
        setTreeLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setTree(null);
        setTreeLoading(false);
        setError(err instanceof Error ? err.message : 'دریافت چارت سازمانی با خطا مواجه شد.');
        setStatus(err instanceof CoreApiError ? err.status : null);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isPermissionsLoading, canRead, reloadToken]);

  // The strip counters («مجموع واحد‌ها»/«کل شاغلین») come from the same live
  // summary the HR home screen renders — a failed summary must never block the
  // page, so it degrades to hidden rather than an error.
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let active = true;

    fetchHrOrganizationSummary()
      .then((result) => {
        if (active) setSummary(result);
      })
      .catch(() => {
        if (active) setSummary(null);
      });

    return () => {
      active = false;
    };
  }, [isPermissionsLoading, canRead, reloadToken]);

  // The paged, filterable list.
  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let active = true;

    fetchHrUnits({
      search: query.filters.search,
      status: orUndefined(query.filters.status) as HrRecordStatus | undefined,
      page: query.page,
      pageSize: HR_DEFAULT_PAGE_SIZE,
    })
      .then((page) => {
        if (!active) return;
        setItems(page.items);
        setTotal(page.total);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setItems([]);
        setTotal(0);
        setError(err instanceof Error ? err.message : 'دریافت فهرست واحد‌ها با خطا مواجه شد.');
        setStatus(err instanceof CoreApiError ? err.status : null);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    isPermissionsLoading,
    canRead,
    query.filters.search,
    query.filters.status,
    query.page,
    reloadToken,
  ]);

  /**
   * The parent picker offers every unit EXCEPT the one being edited.
   *
   * A unit cannot be its own parent, and the server additionally refuses any re-parent that
   * would create a cycle (409) with a database trigger behind it. Excluding the edited unit
   * here is not the guarantee — it just removes the one obviously-wrong option.
   */
  const parentOptions: SelectOption[] = [
    { value: '', label: 'بدون واحد بالادستی (ریشه چارت)' },
    ...(tree ? flattenTree(tree.roots) : [])
      .filter((unit) => unit.id !== (panel === 'edit' && selected ? selected.id : ''))
      .map((unit) => ({ value: unit.id, label: `${unit.name} (${unit.code})` })),
  ];

  const handleCreate = (form: UnitForm) => {
    setSaving(true);
    setFormError(null);

    // An absent parent is ABSENCE: the field is omitted, never sent as `null` or `''`, so the
    // unit lands at the root exactly as `CreateOrganizationUnitDto` intends.
    createHrUnit({
      code: form.code.trim(),
      name: form.name.trim(),
      ...(form.parentId.length > 0 ? { parentId: form.parentId } : {}),
      ...(form.kind !== '' ? { kind: form.kind } : {}),
      ...(form.managerName.trim() ? { managerName: form.managerName.trim() } : {}),
      ...(form.location.trim() ? { location: form.location.trim() } : {}),
      ...(form.monthlyBudget.trim() ? { monthlyBudget: form.monthlyBudget.trim() } : {}),
      ...(form.responsibility.trim() ? { responsibility: form.responsibility.trim() } : {}),
    })
      .then((created) => {
        setSaving(false);
        setPanel(null);
        setNotice(`واحد «${created.name}» ایجاد شد.`);
        reload();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setFormError(err instanceof Error ? err.message : 'ایجاد واحد سازمانی با خطا مواجه شد.');
      });
  };

  const handleUpdate = (form: UnitForm) => {
    if (!selected) return;

    setSaving(true);
    setFormError(null);

    // `code` is deliberately NOT in this payload: `UpdateOrganizationUnitDto` has no such
    // field, and the global `forbidNonWhitelisted` pipe would reject the whole request.
    // `parentId: null` is how the API detaches a unit to the root — absence means "leave it".
    // A profile field is sent only when the operator touched it: non-empty sends the
    // new value, emptied-while-previously-set sends `null` (the API's "clear this
    // label"), and untouched sends nothing — so a payload never smuggles a field.
    const clearable = (value: string, previous: string | null | undefined) =>
      value.trim().length > 0
        ? value.trim()
        : previous != null && previous.length > 0
          ? null
          : undefined;

    updateHrUnit(selected.id, {
      name: form.name.trim(),
      parentId: form.parentId.length > 0 ? form.parentId : null,
      ...(form.kind !== '' && form.kind !== (selected.kind ?? '')
        ? { kind: form.kind }
        : {}),
      ...(clearable(form.managerName, selected.managerName) !== undefined
        ? { managerName: clearable(form.managerName, selected.managerName) }
        : {}),
      ...(clearable(form.location, selected.location) !== undefined
        ? { location: clearable(form.location, selected.location) }
        : {}),
      ...(clearable(form.monthlyBudget, selected.monthlyBudget) !== undefined
        ? { monthlyBudget: clearable(form.monthlyBudget, selected.monthlyBudget) }
        : {}),
      ...(clearable(form.responsibility, selected.responsibility) !== undefined
        ? { responsibility: clearable(form.responsibility, selected.responsibility) }
        : {}),
    })
      .then((updated) => {
        setSaving(false);
        setPanel(null);
        setSelected(updated);
        setNotice(`واحد «${updated.name}» به‌روزرسانی شد.`);
        reload();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setFormError(
          err instanceof Error ? err.message : 'به‌روزرسانی واحد سازمانی با خطا مواجه شد.',
        );
      });
  };

  /** A unit is RETIRED, never deleted — there is no delete route in the API. */
  const handleToggleStatus = (unit: HrOrganizationUnit) => {
    const next: HrRecordStatus = unit.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';

    setBusyId(unit.id);
    setRowError(null);

    setHrUnitStatus(unit.id, next)
      .then((updated) => {
        setBusyId(null);
        setNotice(`وضعیت واحد «${updated.name}» به ${hrRecordStatusLabel(updated.status)} تغییر کرد.`);
        reload();
      })
      .catch((err: unknown) => {
        setBusyId(null);
        setRowError(err instanceof Error ? err.message : 'تغییر وضعیت واحد با خطا مواجه شد.');
      });
  };

  /**
   * In-canvas search is a HIGHLIGHT, never a filter: pruning the tree would cut
   * a matched child off from its ancestors, so matches keep their ancestors'
   * visibility and non-matches dim instead of disappearing. A match is name,
   * code or supervisor; `null` means the box is empty and nothing dims.
   * Declared BEFORE the early returns — a hook must never be conditional.
   */
  const chartMatchIds = React.useMemo(() => {
    const q = chartSearch.trim();
    if (q.length === 0 || !tree) return null;
    const hits = new Set<string>();
    for (const unit of flattenTree(tree.roots)) {
      const haystack = `${unit.name} ${unit.code} ${unit.managerName ?? ''}`;
      if (haystack.includes(q)) hits.add(unit.id);
    }
    return hits;
  }, [chartSearch, tree]);

  const pageCount = Math.max(1, Math.ceil(total / HR_DEFAULT_PAGE_SIZE));
  const hasFilters = query.filters.search.trim().length > 0 || query.filters.status.length > 0;
  const parentName = selected?.parentId
    ? (flattenTree(tree?.roots ?? []).find((unit) => unit.id === selected.parentId)?.name ??
      selected.parentId)
    : null;

  const statusOptions: SelectOption[] = [
    { value: '', label: 'همه وضعیت‌ها' },
    { value: 'ACTIVE', label: hrRecordStatusLabel('ACTIVE') },
    { value: 'INACTIVE', label: hrRecordStatusLabel('INACTIVE') },
  ];

  if (isPermissionsLoading) return <CoreLoading lines={5} />;

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهده چارت سازمانی به مجوز hr.organization.read نیاز دارید." />
    );
  }

  // A server-side 403 replaces the WHOLE surface — no tree card, filters or
  // pagination around the denial (platform rule: no access → no partial UI).
  if (error && status === 403) {
    return <CoreForbidden message={error} />;
  }
  // The detail card answers "how many زیرواحد?" from the tree, and the stats
  // strip reuses the same flattened read.
  const flatUnits = tree ? flattenTree(tree.roots) : [];
  const selectedChildren = flatUnits.filter((u) => u.parentId === selected?.id).length;
  const activeUnits = flatUnits.filter((u) => u.status === 'ACTIVE').length;

  const toggleCollapse = (id: string) =>
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** Expand every branch, or collapse every node that has children. */
  const setAllCollapsed = (collapse: boolean) => {
    if (!collapse) {
      setCollapsedIds(new Set());
      return;
    }
    const withChildren = (nodes: readonly HrOrganizationNode[]): string[] =>
      nodes.flatMap((n) => (n.children.length > 0 ? [n.id, ...withChildren(n.children)] : []));
    setCollapsedIds(new Set(withChildren(tree?.roots ?? [])));
  };

  const zoomClamped = (value: number) => Math.min(150, Math.max(50, value));

  /** «تطبیق اندازه»: scale the unscaled content width into the visible canvas. */
  const fitZoom = () => {
    const outer = canvasOuterRef.current;
    const inner = canvasInnerRef.current;
    if (!outer || !inner) return;
    const naturalWidth = inner.scrollWidth / (chartZoom / 100);
    if (naturalWidth === 0) return;
    setChartZoom(zoomClamped(Math.floor((outer.clientWidth / naturalWidth) * 100)));
  };
  const shownFrom = items.length === 0 ? 0 : (query.page - 1) * HR_DEFAULT_PAGE_SIZE + 1;
  const shownTo = (query.page - 1) * HR_DEFAULT_PAGE_SIZE + items.length;

  return (
    <div data-testid="hr-organization" className="space-y-6">
      {/* Hero: heading on the right (RTL start), view toggle + create on the left */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Network className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl font-bold text-foreground sm:text-2xl">چارت سازمانی</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              واحد‌های سازمانی، ساختار سلسله‌مراتبی و پایش وضعیت عملیاتی هر واحد
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Segmented view switch — نمای درختی / نمای کارتی */}
          <div
            className="inline-flex rounded-xl border border-border bg-muted/50 p-1"
            role="group"
            aria-label="حالت نمایش"
          >
            <button
              type="button"
              data-testid="hr-org-view-tree"
              onClick={() => setViewMode('tree')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                viewMode === 'tree'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              نمای درختی
            </button>
            <button
              type="button"
              data-testid="hr-org-view-cards"
              onClick={() => setViewMode('cards')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                viewMode === 'cards'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              نمای کارتی
            </button>
          </div>

          <Link
            href="/home/hr/organization/chart"
            data-testid="hr-org-open-studio-hero"
            title="انتقال به صفحه نمای پیشرفته چارت سازمانی"
            className="flex items-center gap-1.5 rounded-lg border border-primary/30 bg-muted/60 px-4 py-2 text-sm font-semibold text-primary shadow-sm transition-colors hover:bg-muted"
          >
            <ExternalLink className="h-4 w-4" />
            ورود به نمای گسترده چارت
          </Link>

          {canManage && (
            <Button
              type="button"
              data-testid="hr-unit-create-open"
              onClick={() => {
                setFormError(null);
                setNotice(null);
                setSelected(null);
                setCreateParentId('');
                setPanel((prev) => (prev === 'create' ? null : 'create'));
              }}
            >
              <Plus className="h-4 w-4" />
              {panel === 'create' ? 'بستن فرم' : 'واحد سازمانی جدید'}
            </Button>
          )}
        </div>
      </div>

      {notice && <HrNotice tone="ok" message={notice} />}
      {rowError && <HrNotice tone="error" message={rowError} />}

      {panel === 'edit' && (
        <UnitFormPanel
          // A key per edited unit, so the panel's own state re-initialises from THAT unit
          // instead of keeping the previously selected one's fields.
          key={selected?.id ?? 'none'}
          mode="edit"
          unit={selected}
          parentOptions={parentOptions}
          isSaving={isSaving}
          error={formError}
          onCancel={() => setPanel(null)}
          onSubmit={handleUpdate}
        />
      )}

      {panel === 'create' && (
        <UnitFormPanel
          // The preset parent participates in the key so opening «افزودن زیرواحد»
          // for a different unit re-seeds the form.
          key={`create-${createParentId || 'root'}`}
          mode="create"
          unit={null}
          presetParentId={createParentId}
          parentOptions={parentOptions}
          isSaving={isSaving}
          error={formError}
          onCancel={() => setPanel(null)}
          onSubmit={handleCreate}
        />
      )}

      {/* Primary split: hierarchy graph (7) + selected unit detail (5) */}
      <div className="grid gap-6 lg:grid-cols-12">
        <HrCard className="lg:col-span-7" testId="hr-org-tree-card">
          {/* Card header: identity + count chip / depth pills + fold controls + نمای گسترده */}
          <div className="mb-4 flex flex-col gap-3 border-b border-border/60 pb-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/15 text-primary">
                <Network className="h-5 w-5" />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-foreground">
                    نمودار ساختاری سلسله‌مراتبی
                  </h2>
                  <span
                    data-testid="hr-org-tree-total"
                    className="rounded-full border border-primary/20 bg-muted px-2 py-0.5 text-[10.5px] font-semibold text-primary"
                  >
                    {faNum(activeUnits)} واحد فعال سازمانی
                  </span>
                </div>
                <p className="text-[10.5px] text-muted-foreground">
                  ساختار چندسطحی هولدینگ و دپارتمان‌های تابعه
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {/* Depth quick filter */}
              <div className="flex items-center gap-0.5 rounded-lg border border-border/60 bg-muted/40 p-1 text-[10.5px] text-muted-foreground">
                <span className="px-1.5">سطح نمایش:</span>
                <button
                  type="button"
                  data-testid="hr-org-depth-3"
                  onClick={() => setDepthLimit(3)}
                  className={`rounded px-2 py-1 font-semibold transition-colors ${
                    depthLimit === 3
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'hover:bg-muted hover:text-foreground'
                  }`}
                >
                  سطح ۱-۳
                </button>
                <button
                  type="button"
                  data-testid="hr-org-depth-2"
                  onClick={() => setDepthLimit(2)}
                  className={`rounded px-2 py-1 transition-colors ${
                    depthLimit === 2
                      ? 'bg-primary text-primary-foreground font-semibold shadow-sm'
                      : 'hover:bg-muted hover:text-foreground'
                  }`}
                >
                  سطح ۱-۲
                </button>
              </div>

              <button
                type="button"
                data-testid="hr-org-expand-all"
                title="گسترش همه شاخه‌ها"
                onClick={() => setAllCollapsed(false)}
                className="rounded-lg border border-border/60 bg-muted/40 p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <UnfoldVertical className="h-4 w-4" />
              </button>
              <button
                type="button"
                data-testid="hr-org-collapse-all"
                title="جمع‌کردن همه شاخه‌ها"
                onClick={() => setAllCollapsed(true)}
                className="rounded-lg border border-border/60 bg-muted/40 p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <FoldVertical className="h-4 w-4" />
              </button>

              <Link
                href={
                  selected
                    ? `/home/hr/organization/chart?unit=${encodeURIComponent(selected.code)}`
                    : '/home/hr/organization/chart'
                }
                data-testid="hr-org-open-studio"
                title="ورود به نمای گسترده و تمام‌صفحه اختصاصی چارت"
                className="flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1 text-[10.5px] font-semibold text-primary shadow-sm transition-colors hover:bg-primary hover:text-primary-foreground"
              >
                <Expand className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">نمای گسترده</span>
              </Link>
            </div>
          </div>

          {isTreeLoading ? (
            <CoreLoading lines={6} />
          ) : tree === null || tree.roots.length === 0 ? (
            <CoreEmpty message="هنوز واحد سازمانی ثبت نشده است." />
          ) : viewMode === 'tree' ? (
            <>
              {/* Canvas controls: zoom + fit on one side, in-chart search on the other */}
              <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-border/40 bg-muted/30 p-1.5">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="hr-org-zoom-in"
                    title="بزرگ‌نمایی (+)"
                    onClick={() => setChartZoom((z) => zoomClamped(z + 10))}
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted/60 text-foreground transition-colors hover:bg-muted"
                  >
                    <ZoomIn className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    data-testid="hr-org-zoom-out"
                    title="کوچک‌نمایی (-)"
                    onClick={() => setChartZoom((z) => zoomClamped(z - 10))}
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted/60 text-foreground transition-colors hover:bg-muted"
                  >
                    <ZoomOut className="h-4 w-4" />
                  </button>
                  <span
                    data-testid="hr-org-zoom-level"
                    className="px-2 text-[10.5px] text-muted-foreground"
                  >
                    {faNum(chartZoom)}٪
                  </span>
                  <button
                    type="button"
                    data-testid="hr-org-zoom-fit"
                    onClick={fitZoom}
                    className="flex items-center gap-1 rounded-lg bg-muted/60 px-2.5 py-1 text-[10.5px] text-foreground transition-colors hover:bg-muted"
                  >
                    <Expand className="h-3.5 w-3.5" />
                    تطبیق اندازه
                  </button>
                </div>

                <div className="relative flex items-center">
                  <Filter className="pointer-events-none absolute end-2 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    data-testid="hr-org-chart-search"
                    aria-label="پیدا کردن واحد یا مدیر"
                    placeholder="پیدا کردن واحد یا مدیر..."
                    value={chartSearch}
                    onChange={(event) => setChartSearch(event.target.value)}
                    className="w-48 rounded-lg border border-border/40 bg-muted/40 py-1 pe-7 ps-3 text-xs text-foreground transition-all placeholder:text-muted-foreground focus:bg-card focus:outline-none"
                  />
                </div>
              </div>

              {/* Scalable canvas: scaled content scrolls horizontally when zoomed in */}
              <div
                ref={canvasOuterRef}
                className="relative min-h-[460px] overflow-x-auto rounded-xl border border-border/30 bg-muted/20 p-4 shadow-inner select-none"
              >
                <div
                  ref={canvasInnerRef}
                  className="mx-auto flex w-fit min-w-full flex-col items-center transition-transform duration-200"
                  style={{
                    transform: `scale(${chartZoom / 100})`,
                    transformOrigin: 'top center',
                  }}
                >
                  <ul
                    data-testid="hr-org-tree"
                    className="flex flex-wrap items-start justify-center gap-6 py-2"
                  >
                    {tree.roots.map((root) => (
                      <li key={root.id} className="flex flex-col items-center">
                        <TreeNode
                          node={root}
                          depth={0}
                          depthLimit={depthLimit}
                          collapsedIds={collapsedIds}
                          selectedId={selected?.id ?? null}
                          onSelect={setSelected}
                          onToggleCollapse={toggleCollapse}
                          matchIds={chartMatchIds}
                        />
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Minimap overview, bottom-left (end side in RTL flow reads left) */}
                <div
                  data-testid="hr-org-minimap"
                  className="absolute bottom-3 left-3 flex w-28 flex-col gap-1 rounded-lg border border-border/60 bg-card/95 p-2 shadow-lg backdrop-blur-md"
                >
                  <span className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Map className="h-3 w-3" />
                      دید کلی
                    </span>
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  </span>
                  <span className="relative flex h-10 w-full flex-col items-center justify-center gap-1 overflow-hidden rounded border border-border/40 bg-muted/30 p-0.5">
                    <span className="h-1.5 w-4 rounded-sm bg-primary/80" />
                    <span className="flex gap-1">
                      {tree.roots
                        .flatMap((root) => root.children)
                        .slice(0, 4)
                        .map((child) => (
                          <span
                            key={child.id}
                            className={`h-1.5 w-2.5 rounded-sm ${
                              ACCENT[nodeAccent(child, false)].dot
                            } opacity-80`}
                          />
                        ))}
                    </span>
                    <span className="pointer-events-none absolute inset-0 rounded border border-primary/60" />
                  </span>
                </div>
              </div>

              {/* Legend footer */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 text-[10.5px] text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Hand className="h-3.5 w-3.5" />
                  قابلیت درگ، جابجایی افقی و کلیک روی دپارتمان‌ها فعال است.
                </span>
                <span className="flex items-center gap-4">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-primary" />
                    دفتر مرکزی
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-blue-500" />
                    واحد‌های فنی
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    واحد‌های ستادی و عملیاتی
                  </span>
                </span>
              </div>
            </>
          ) : (
            <ul data-testid="hr-org-cards" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {flatUnits.map((u) => (
                <li key={u.id} data-testid={`hr-org-node-${u.code}`} data-depth="0">
                  <BranchNodeCard
                    node={{ ...u, children: [] }}
                    selectedId={selected?.id ?? null}
                    onSelect={setSelected}
                    matchIds={null}
                  />
                </li>
              ))}
            </ul>
          )}
        </HrCard>

        <HrCard className="lg:col-span-5" testId="hr-org-selected-card">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <Info className="h-4 w-4 text-primary" />
              مشخصات واحد سازمانی
            </h2>
            {selected && (
              <span className="text-xs text-muted-foreground">
                وضعیت: {hrRecordStatusLabel(selected.status)}
              </span>
            )}
          </div>

          {selected === null ? (
            <CoreEmpty message="برای دیدن جزئیات و اقدامات، یک واحد را از چارت انتخاب کنید." />
          ) : (
            <div className="space-y-5">
              <div className="flex items-center gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Building2 className="h-6 w-6" />
                </span>
                <div className="min-w-0">
                  <h3 className="truncate text-base font-bold text-foreground">{selected.name}</h3>
                  <p className="text-xs text-muted-foreground">
                    شناسه سازمانی: <span dir="ltr">{selected.code}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {selected.managerName
                      ? `سرپرست مستقیم: ${selected.managerName}`
                      : parentName
                        ? `واحد بالادستی: ${parentName}`
                        : 'ریشهٔ چارت'}
                  </p>
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-border bg-muted/30 p-3">
                  <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Users className="h-3.5 w-3.5" />
                    تعداد نیرو‌ها
                  </dt>
                  <dd className="mt-1.5 text-sm font-semibold text-foreground">
                    {selected.headcount !== undefined
                      ? `${faNum(selected.headcount)} نفر`
                      : '—'}
                  </dd>
                </div>
                <div className="rounded-xl border border-border bg-muted/30 p-3">
                  <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5" />
                    موقعیت استقرار
                  </dt>
                  <dd className="mt-1.5 text-sm font-semibold text-foreground">
                    {selected.location ?? '—'}
                  </dd>
                </div>
                <div className="rounded-xl border border-border bg-muted/30 p-3">
                  <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CircleDollarSign className="h-3.5 w-3.5" />
                    سقف بودجه ماهانه
                  </dt>
                  <dd className="mt-1.5 text-sm font-semibold text-foreground">
                    {budgetLabel(selected)}
                  </dd>
                </div>
                <div className="rounded-xl border border-border bg-muted/30 p-3">
                  <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <GitBranch className="h-3.5 w-3.5" />
                    واحد‌های زیرمجموعه
                  </dt>
                  <dd className="mt-1.5 text-sm font-semibold text-foreground">
                    {faNum(selectedChildren)} زیرشاخه رسمی
                  </dd>
                </div>
              </dl>

              {selected.responsibility && (
                <p className="rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-xs leading-6 text-muted-foreground">
                  <span className="font-medium text-foreground">مسئولیت اصلی: </span>
                  {selected.responsibility}
                </p>
              )}

              {canManage && (
                <div className="flex flex-wrap gap-2 border-t border-border pt-4">
                  <Button
                    type="button"
                    data-testid="hr-unit-edit-open"
                    onClick={() => {
                      setFormError(null);
                      setNotice(null);
                      setPanel('edit');
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                    ویرایش مشخصات
                  </Button>
                  <Button
                    type="button"
                    data-testid="hr-unit-add-child"
                    onClick={() => {
                      setFormError(null);
                      setNotice(null);
                      setCreateParentId(selected.id);
                      setPanel('create');
                    }}
                    className="bg-muted text-foreground hover:bg-muted/80"
                  >
                    <Plus className="h-4 w-4" />
                    افزودن زیرواحد
                  </Button>
                  <Button
                    type="button"
                    data-testid="hr-unit-toggle-status"
                    disabled={busyId === selected.id}
                    onClick={() => handleToggleStatus(selected)}
                    className="bg-muted text-foreground hover:bg-muted/80 disabled:opacity-40"
                  >
                    {busyId === selected.id
                      ? 'در حال اعمال...'
                      : selected.status === 'ACTIVE'
                        ? 'غیر‌فعال کردن'
                        : 'فعال کردن'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </HrCard>
      </div>

      {/* Search & filter strip with quick stats */}
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-3 lg:flex-row lg:items-center">
        <div className="flex-1">
          <Input
            id="hr-unit-search"
            name="unitSearch"
            aria-label="جستجو"
            placeholder="جستجو بر اساس نام یا کد سازمانی…"
            value={searchInput}
            icon={<Search className="h-4 w-4" />}
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </div>
        <div className="w-full lg:w-56">
          <Select
            id="hr-unit-status-filter"
            name="unitStatusFilter"
            aria-label="وضعیت"
            value={query.filters.status}
            options={statusOptions}
            onChange={(event) => applyFilter('status', event.target.value as Filters['status'])}
          />
        </div>
        <div className="flex items-center gap-5 px-1 text-xs text-muted-foreground lg:ms-auto">
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            مجموع واحد‌ها: {faNum(summary?.units ?? total)}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-primary" />
            کل شاغلین: {summary ? `${faNum(summary.activeEmployees)} نفر` : '—'}
          </span>
        </div>
      </div>

      {/* Units data table */}
      <div>
        {error ? (
          <CoreError message={error} onRetry={reload} />
        ) : isLoading ? (
          <CoreLoading lines={6} />
        ) : items.length === 0 ? (
          <CoreEmpty
            message={
              hasFilters ? 'هیچ واحدی با این فیلتر‌ها یافت نشد.' : 'هنوز واحد سازمانی ثبت نشده است.'
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border bg-card">
            <table className="w-full min-w-[56rem] text-right" data-testid="hr-unit-table">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">نام واحد سازمانی</th>
                  <th className="px-4 py-3 font-medium">کد شناسایی</th>
                  <th className="px-4 py-3 font-medium">سرپرست دپارتمان</th>
                  <th className="px-4 py-3 font-medium">تعداد شاغلین</th>
                  <th className="px-4 py-3 font-medium">موقعیت فیزیکی</th>
                  <th className="px-4 py-3 font-medium">وضعیت</th>
                  <th className="px-4 py-3 font-medium">اقدامات</th>
                </tr>
              </thead>
              <tbody>
                {items.map((u) => {
                  const RowIcon = u.parentId
                    ? u.kind === 'STAFF'
                      ? Users
                      : GitBranch
                    : Building2;
                  return (
                    <tr
                      key={u.id}
                      data-testid={`hr-unit-row-${u.code}`}
                      onClick={() => {
                        setSelected(u);
                        setNotice(null);
                      }}
                      className={`cursor-pointer border-b border-border/60 last:border-0 transition-colors hover:bg-muted/40 ${
                        selected?.id === u.id ? 'bg-primary/5' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        <span className="flex items-center gap-2.5 text-sm font-medium text-foreground">
                          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                            <RowIcon className="h-4 w-4" />
                          </span>
                          {u.name}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-muted-foreground" dir="ltr">
                        {u.code}
                      </td>
                      <td className="px-4 py-3 text-sm text-muted-foreground">
                        {u.managerName ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-sm text-muted-foreground">
                        {u.headcount !== undefined ? `${faNum(u.headcount)} نفر` : '—'}
                      </td>
                      <td className="px-4 py-3 text-sm text-muted-foreground">
                        {u.location ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        <HrRecordStatusBadge status={u.status} />
                      </td>
                      <td className="px-4 py-3">
                        <span className="flex items-center gap-1">
                          <button
                            type="button"
                            data-testid={`hr-unit-select-row-${u.code}`}
                            aria-label={`انتخاب ${u.name}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelected(u);
                              setNotice(null);
                            }}
                            className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-emerald-600"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                          </button>
                          {canManage && (
                            <button
                              type="button"
                              data-testid={`hr-unit-edit-row-${u.code}`}
                              aria-label={`ویرایش ${u.name}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setSelected(u);
                                setFormError(null);
                                setNotice(null);
                                setPanel('edit');
                              }}
                              className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pagination footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="text-muted-foreground" data-testid="hr-unit-total">
          {total === 0
            ? 'واحدی یافت نشد'
            : `نمایش ${faNum(shownFrom)} تا ${faNum(shownTo)} از مجموع ${faNum(total)} واحد تعریف‌شده`}
        </p>
        {/* A one-page pager is furniture — the controls render only when a
            second page actually exists; the count line above stays. */}
        {pageCount > 1 && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            data-testid="hr-unit-prev"
            disabled={query.page <= 1 || isLoading}
            onClick={() => {
              // Always moves `page` down (disabled at page 1), so the list
              // effect refires — arm in the same commit.
              setLoading(true);
              setError(null);
              setStatus(null);
              setQuery((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }));
            }}
            className="bg-muted text-foreground hover:bg-muted/80 disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" />
            صفحه قبلی
          </Button>
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-xs font-semibold text-primary-foreground">
            {faNum(query.page)}
          </span>
          <Button
            type="button"
            data-testid="hr-unit-next"
            disabled={query.page >= pageCount || isLoading}
            onClick={() => {
              // Same: always moves `page` up, so the list effect refires.
              setLoading(true);
              setError(null);
              setStatus(null);
              setQuery((prev) => ({ ...prev, page: prev.page + 1 }));
            }}
            className="bg-muted text-foreground hover:bg-muted/80 disabled:opacity-40"
          >
            صفحه بعدی
            <ChevronLeft className="h-4 w-4" />
          </Button>
        </div>
        )}
      </div>
    </div>
  );
}
